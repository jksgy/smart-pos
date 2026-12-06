/**
 * 第 4 阶段：销售退货退款原子事务 Service（支持按原单部分/多次/整单退货 & 无原单授权退货）
 *
 * 严格遵循需求第 3 节与第 4 阶段规范：
 * 1. 按原单退货自动分摊计算应退金额，末次退清消除四舍五入尾差，正抹零整单封顶保护；
 * 2. 退货单 + 明细 + 退款支付 + 原单状态更新 + 库存回补/残次转报损 + 库存流水 + 会员扣减积分 + 班次累加 + 日汇总 + 审计日志
 *    全部在同一个同步事务（fullSync = true）中原子落库；
 * 3. 超出系统退货天数（refundMaxDays）或无原单退货自动触发店长单次授权校验并记录授权人；
 * 4. 良品回库自动拆解组合商品与整箱换算比，残次转报损自动生成已审核报损单且台账严丝合缝。
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound, fenToYuanString } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import { calcStoredValueRefundSplit } from '@shared/pricing/member-calc';
import { calcOriginOrderRefundPlan } from '@shared/pricing/refund-shift-calc';
import type {
  RefundableOrderDTO,
  RefundReceiptDTO,
  RefundResultDTO,
  RefundStockMode,
} from '@shared/types/refund-shift';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  LookupRefundableOrderInput,
  SubmitManualRefundInput,
  SubmitOrderRefundInput,
} from '@shared/validation/refund-shift-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, DrizzleDb, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { PosRepository } from '../db/repositories/pos-repo';
import { RefundShiftRepository } from '../db/repositories/refund-shift-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { buildRefundReceiptOutput } from '../hardware/printer/biz-receipts-encoder';
import { receiptPrintQueue } from '../hardware/printer/receipt-printer-service';
import { productIndexCache } from './product-index-cache';

interface ExpandedRefundStockUnit {
  targetSkuId: number;
  barcode: string;
  productName: string;
  specText: string;
  qtyMilli: number;
  costAmountFen: number;
  refundLineId: number;
}

export class RefundService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 扫描或输入原销售单号查询可退商品明细 */
  lookupRefundableOrder(input: LookupRefundableOrderInput): RefundableOrderDTO {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'pos.access', session.isOwner) ||
      hasPermission(session.permissions, 'admin.access', session.isOwner) ||
      hasPermission(session.permissions, 'pos.refund_with_order', session.isOwner);
    if (!allowed) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: '当前账号无权查询销售订单',
      });
    }

    const settingRepo = new SettingRepository(this.ctx.db);
    const bizSettings = settingRepo.getBusinessSettings();
    const currentBizDate = computeBizDate(Date.now(), bizSettings.bizDayCutoff);

    const repo = new RefundShiftRepository(this.ctx.db);
    const dto = repo.getRefundableOrder(
      { orderNo: input.orderNo.trim() },
      currentBizDate,
      bizSettings.refundMaxDays,
    );
    if (!dto) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: `未找到销售订单「${input.orderNo.trim()}」`,
        suggestion: '请核对小票上的 15 位订单号是否正确。',
      });
    }
    return dto;
  }

  /** 按原单退货（支持部分退货、多次退货、整单退清） */
  submitWithOrder(input: SubmitOrderRefundInput): RefundResultDTO {
    // 1. 权限与一次性店长授权校验
    const permCheck = sessionManager.requirePermission('pos.refund_with_order', input.grantToken);
    const session = permCheck.session;
    let authorizerId = permCheck.authorizerId;

    // 校验明细行是否存在重复 originItemId
    const seenIds = new Set<number>();
    for (const item of input.items) {
      if (seenIds.has(item.originItemId)) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          message: '退货商品列表中存在重复的原订单明细行',
        });
      }
      seenIds.add(item.originItemId);
    }

    const settingOuter = new SettingRepository(this.ctx.db);
    const printerConfig = settingOuter.getPrinterConfig(0);
    const bizOuter = settingOuter.getBusinessSettings();
    const currentBizDateOuter = computeBizDate(Date.now(), bizOuter.bizDayCutoff);

    // 预检超期退货风控：若超期且当前操作人非店主/店长且刚才未消费店长授权码，则强制要求店长授权
    const preOrder = this.ctx.db
      .select({ bizDate: schema.salesOrder.bizDate })
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, input.originOrderId))
      .get();
    if (!preOrder) {
      throw new AppError({ code: 'NOT_FOUND', message: '原销售订单不存在' });
    }
    const daysDiff = RefundShiftRepository.diffBizDays(currentBizDateOuter, preOrder.bizDate);
    if (bizOuter.refundMaxDays > 0 && daysDiff > bizOuter.refundMaxDays && authorizerId === null) {
      const riskCheck = sessionManager.requireSupervisorForRiskRule(
        'pos.refund_with_order',
        `该订单距今已 ${daysDiff} 天（超出退货期限 ${bizOuter.refundMaxDays} 天），需店长或店主授权`,
        input.grantToken,
      );
      authorizerId =
        riskCheck.authorizerId === session.employee.id ? null : riskCheck.authorizerId;
    }

    // 2. 原子事务落库
    const txResult = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const posRepo = new PosRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const rsRepo = new RefundShiftRepository(txCtx.db);

        const bizSettings = settingRepo.getBusinessSettings();
        const bizDate = computeBizDate(now, bizSettings.bizDayCutoff);

        this.assertBizDateUnlocked(txCtx.db, bizDate);

        const orderRow = txCtx.db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, input.originOrderId))
          .get();
        if (!orderRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '原销售订单不存在' });
        }
        if (orderRow.status === 'refunded') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `订单「${orderRow.orderNo}」已全部退货完毕，不可重复退货`,
          });
        }

        const allOrderItems = txCtx.db
          .select()
          .from(schema.salesOrderItem)
          .where(eq(schema.salesOrderItem.orderId, orderRow.id))
          .all();
        const itemById = new Map(allOrderItems.map((it) => [it.id, it]));

        const calcInputs = input.items.map((req) => {
          const orig = itemById.get(req.originItemId);
          if (!orig) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              message: `原订单中不存在明细行 ID=${req.originItemId}`,
            });
          }
          const remainingQty = orig.qty - orig.refundedQty;
          if (req.qtyMilli > remainingQty) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${orig.productName}」本次退货数量超过剩余可退数量`,
            });
          }
          return {
            originItemId: orig.id,
            originQtyMilli: orig.qty,
            refundedQtyMilli: orig.refundedQty,
            originAmountFen: orig.amount,
            refundedAmountFen: orig.refundedAmount,
            requestQtyMilli: req.qtyMilli,
          };
        });

        const plan = calcOriginOrderRefundPlan(
          calcInputs,
          orderRow.payableAmount,
          orderRow.refundedAmount,
        );

        const normalizedPayments = this.validateRefundPayments(
          txCtx.db,
          input.payments,
          plan.finalRefundTotalFen,
        );

        // 判断本次退完后整张原订单是否全部退清
        const requestedMap = new Map(input.items.map((i) => [i.originItemId, i.qtyMilli]));
        const allItemsReturned = allOrderItems.every((orig) => {
          const addRefundQty = requestedMap.get(orig.id) ?? 0;
          return orig.refundedQty + addRefundQty >= orig.qty;
        });
        const newOrderStatus = allItemsReturned ? 'refunded' : 'part_refunded';
        const isPractice = orderRow.isPractice === 1;

        // 计算应扣回会员积分（非练习单且原单有关联会员并产生了积分）
        let actualPointsDeducted = 0;
        let memberRow: typeof schema.member.$inferSelect | undefined;
        if (!isPractice && orderRow.memberId) {
          memberRow = txCtx.db
            .select()
            .from(schema.member)
            .where(eq(schema.member.id, orderRow.memberId))
            .get();

          if (memberRow && orderRow.pointsEarned > 0 && orderRow.payableAmount > 0) {
            const priorDeductAgg = txCtx.db
              .select({
                pts: sql<number>`coalesce(sum(${schema.refundOrder.pointsDeducted}), 0)`,
              })
              .from(schema.refundOrder)
              .where(eq(schema.refundOrder.originOrderId, orderRow.id))
              .get();
            const remainingOrderPts = Math.max(
              0,
              orderRow.pointsEarned - Number(priorDeductAgg?.pts ?? 0),
            );

            const targetDeduct = allItemsReturned
              ? remainingOrderPts
              : Math.min(
                  remainingOrderPts,
                  divRound(orderRow.pointsEarned * plan.finalRefundTotalFen, orderRow.payableAmount),
                );
            actualPointsDeducted = Math.min(Math.max(0, memberRow.points), targetDeduct);
          }
        }

        // 计算每行对应的历史出库成本与总成本
        const lineDetails = plan.lineAmounts.map((la) => {
          const orig = itemById.get(la.originItemId)!;
          const itemCost =
            orig.refundedQty === 0 && la.requestQtyMilli === orig.qty
              ? orig.costAmount
              : divRound(orig.unitCost * la.requestQtyMilli, 1000);
          return {
            orig,
            qtyMilli: la.requestQtyMilli,
            refundAmountFen: la.lineRefundAmountFen,
            unitCostFen: orig.unitCost,
            costAmountFen: itemCost,
          };
        });

        const totalQtyMilli = lineDetails.reduce((s, d) => s + d.qtyMilli, 0);
        const totalCostFen = lineDetails.reduce((s, d) => s + d.costAmountFen, 0);

        const activeShift = posRepo.ensureOrOpenShift({
          terminalId: session.terminal.id,
          cashierId: session.employee.id,
          bizDate,
        });

        const refundId = generateUuidV7();
        const refundSeq = catRepo.nextSequence(`TH:${bizDate}`, 1);
        const refundNo = formatBizDocNo('TH', bizDate, refundSeq);

        // 写入退货主表 refund_order
        txCtx.db
          .insert(schema.refundOrder)
          .values({
            id: refundId,
            refundNo,
            type: 'with_order',
            originOrderId: orderRow.id,
            originOrderNo: orderRow.orderNo,
            terminalId: session.terminal.id,
            shiftId: activeShift.id,
            cashierId: session.employee.id,
            authorizerId,
            memberId: orderRow.memberId,
            bizDate,
            totalQty: totalQtyMilli,
            refundAmount: plan.finalRefundTotalFen,
            costAmount: totalCostFen,
            stockMode: input.stockMode,
            pointsDeducted: actualPointsDeducted,
            reasonCode: input.reasonCode,
            reason: input.reason,
            isPractice: isPractice ? 1 : 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        // 写入退货明细行并同步更新原订单明细行已退数量/金额
        const stockSourceLines: Array<{
          refundLineId: number;
          skuId: number | null;
          barcode: string;
          productName: string;
          specText: string;
          qtyMilli: number;
          costAmountFen: number;
        }> = [];

        for (let idx = 0; idx < lineDetails.length; idx++) {
          const ld = lineDetails[idx]!;
          const insertedItem = txCtx.db
            .insert(schema.refundOrderItem)
            .values({
              refundId,
              lineNo: idx + 1,
              originItemId: ld.orig.id,
              bizDate,
              skuId: ld.orig.skuId,
              categoryId: ld.orig.categoryId,
              barcode: ld.orig.barcode,
              productName: ld.orig.productName,
              specText: ld.orig.specText,
              qty: ld.qtyMilli,
              amount: ld.refundAmountFen,
              unitCost: ld.unitCostFen,
              costAmount: ld.costAmountFen,
            })
            .returning({ id: schema.refundOrderItem.id })
            .get();

          txCtx.db
            .update(schema.salesOrderItem)
            .set({
              refundedQty: ld.orig.refundedQty + ld.qtyMilli,
              refundedAmount: ld.orig.refundedAmount + ld.refundAmountFen,
            })
            .where(eq(schema.salesOrderItem.id, ld.orig.id))
            .run();

          stockSourceLines.push({
            refundLineId: insertedItem.id,
            skuId: ld.orig.skuId,
            barcode: ld.orig.barcode,
            productName: ld.orig.productName,
            specText: ld.orig.specText,
            qtyMilli: ld.qtyMilli,
            costAmountFen: ld.costAmountFen,
          });
        }

        // 更新原销售订单主表状态与累计退款金额
        txCtx.db
          .update(schema.salesOrder)
          .set({
            refundedAmount: orderRow.refundedAmount + plan.finalRefundTotalFen,
            status: newOrderStatus,
            updatedAt: now,
          })
          .where(eq(schema.salesOrder.id, orderRow.id))
          .run();

        // 写入退货支付明细表 refund_payment
        let cashRefundFen = 0;
        for (const p of normalizedPayments) {
          if (p.payMethod === 'cash') {
            cashRefundFen += p.amountFen;
          }
          txCtx.db
            .insert(schema.refundPayment)
            .values({
              refundId,
              payMethod: p.payMethod,
              amount: p.amountFen,
              memberId: orderRow.memberId,
              bizDate,
              createdAt: now,
            })
            .run();
        }

        // 非练习单执行库存处理、预制券退还（整单全退时）、会员回滚、班次累加与日汇总更新
        if (!isPractice) {
          if (newOrderStatus === 'refunded') {
            txCtx.db
              .update(schema.coupon)
              .set({
                status: 'unused',
                usedOrderId: null,
                usedAt: null,
                updatedAt: now,
              })
              .where(
                and(
                  eq(schema.coupon.usedOrderId, orderRow.id),
                  eq(schema.coupon.status, 'used'),
                ),
              )
              .run();
          }

          if (input.stockMode !== 'no_restock') {
            this.applyRefundStockMovement({
              db: txCtx.db,
              stockMode: input.stockMode,
              refundId,
              refundNo,
              bizDate,
              terminalId: session.terminal.id,
              operatorId: session.employee.id,
              authorizerId,
              now,
              lines: stockSourceLines,
            });
          }

          if (memberRow) {
            let runningPoints = memberRow.points - actualPointsDeducted;
            let principalAfter = memberRow.balancePrincipal;
            let giftAfter = memberRow.balanceGift;
            const spentAfter = Math.max(0, memberRow.totalSpent - plan.finalRefundTotalFen);

            if (actualPointsDeducted > 0) {
              txCtx.db
                .insert(schema.memberPointsLedger)
                .values({
                  memberId: memberRow.id,
                  bizType: 'refund_deduct',
                  bizId: refundId,
                  bizNo: refundNo,
                  pointsChange: -actualPointsDeducted,
                  pointsAfter: runningPoints,
                  remark: `退货扣回积分（原单 ${orderRow.orderNo}）`,
                  operatorId: session.employee.id,
                  createdAt: now,
                })
                .run();
            }

            // 若原单使用了积分抵现，按退货比例退还抵扣积分
            const origPointsPay = txCtx.db
              .select({
                pts: sql<number>`coalesce(sum(${schema.salesPayment.pointsUsed}), 0)`,
              })
              .from(schema.salesPayment)
              .where(
                and(
                  eq(schema.salesPayment.orderId, orderRow.id),
                  eq(schema.salesPayment.payMethod, 'points'),
                ),
              )
              .get();
            const totalOrigPointsUsed = Number(origPointsPay?.pts ?? 0);
            if (totalOrigPointsUsed > 0 && orderRow.payableAmount > 0) {
              const returnPts = allItemsReturned
                ? totalOrigPointsUsed
                : divRound(totalOrigPointsUsed * plan.finalRefundTotalFen, orderRow.payableAmount);
              if (returnPts > 0) {
                runningPoints += returnPts;
                txCtx.db
                  .insert(schema.memberPointsLedger)
                  .values({
                    memberId: memberRow.id,
                    bizType: 'refund_return',
                    bizId: refundId,
                    bizNo: refundNo,
                    pointsChange: returnPts,
                    pointsAfter: runningPoints,
                    remark: `退货返还抵现积分（原单 ${orderRow.orderNo}）`,
                    operatorId: session.employee.id,
                    createdAt: now,
                  })
                  .run();
              }
            }

            // 若本次退款包含原路退回会员储值（balance），按原消费本金/赠送金比例双轨退回
            const balanceRefundFen = normalizedPayments
              .filter((p) => p.payMethod === 'balance')
              .reduce((s, p) => s + p.amountFen, 0);
            if (balanceRefundFen > 0) {
              const origConsume = txCtx.db
                .select()
                .from(schema.memberBalanceLedger)
                .where(
                  and(
                    eq(schema.memberBalanceLedger.memberId, memberRow.id),
                    eq(schema.memberBalanceLedger.bizType, 'consume'),
                    eq(schema.memberBalanceLedger.bizId, orderRow.id),
                  ),
                )
                .get();

              const priorRefundIds = txCtx.db
                .select({ id: schema.refundOrder.id })
                .from(schema.refundOrder)
                .where(eq(schema.refundOrder.originOrderId, orderRow.id))
                .all()
                .map((x) => x.id)
                .filter((id) => id !== refundId);

              let alreadyRefP = 0;
              let alreadyRefG = 0;
              if (priorRefundIds.length > 0) {
                const priorBal = txCtx.db
                  .select({
                    p: sql<number>`coalesce(sum(${schema.memberBalanceLedger.principalChange}), 0)`,
                    g: sql<number>`coalesce(sum(${schema.memberBalanceLedger.giftChange}), 0)`,
                  })
                  .from(schema.memberBalanceLedger)
                  .where(
                    and(
                      eq(schema.memberBalanceLedger.bizType, 'refund'),
                      inArray(schema.memberBalanceLedger.bizId, priorRefundIds),
                    ),
                  )
                  .get();
                alreadyRefP = Number(priorBal?.p ?? 0);
                alreadyRefG = Number(priorBal?.g ?? 0);
              }

              const refSplit = calcStoredValueRefundSplit({
                origPrincipalUsedFen: Math.abs(origConsume?.principalChange ?? 0),
                origGiftUsedFen: Math.abs(origConsume?.giftChange ?? 0),
                alreadyRefundedPrincipalFen: alreadyRefP,
                alreadyRefundedGiftFen: alreadyRefG,
                refundAmountFen: balanceRefundFen,
              });

              principalAfter += refSplit.refundPrincipalFen;
              giftAfter += refSplit.refundGiftFen;

              txCtx.db
                .insert(schema.memberBalanceLedger)
                .values({
                  memberId: memberRow.id,
                  bizType: 'refund',
                  bizId: refundId,
                  bizNo: refundNo,
                  principalChange: refSplit.refundPrincipalFen,
                  giftChange: refSplit.refundGiftFen,
                  principalAfter,
                  giftAfter,
                  terminalId: session.terminal.id,
                  operatorId: session.employee.id,
                  remark: `退货原路退回储值（原单 ${orderRow.orderNo}：本金 +¥${fenToYuanString(refSplit.refundPrincipalFen)}，赠送金 +¥${fenToYuanString(refSplit.refundGiftFen)}）`,
                  createdAt: now,
                })
                .run();
            }

            txCtx.db
              .update(schema.member)
              .set({
                points: runningPoints,
                balancePrincipal: principalAfter,
                balanceGift: giftAfter,
                totalSpent: spentAfter,
                updatedAt: now,
              })
              .where(eq(schema.member.id, memberRow.id))
              .run();
          }

          // 若本次退款选择冲减赊账挂账（credit），自动冲减原单对应客户的欠款余额
          const creditRefundFen = normalizedPayments
            .filter((p) => p.payMethod === 'credit')
            .reduce((s, p) => s + p.amountFen, 0);
          if (creditRefundFen > 0) {
            const origCreditPay = txCtx.db
              .select()
              .from(schema.salesPayment)
              .where(
                and(
                  eq(schema.salesPayment.orderId, orderRow.id),
                  eq(schema.salesPayment.payMethod, 'credit'),
                ),
              )
              .get();
            if (origCreditPay?.creditAccountId) {
              const acc = txCtx.db
                .select()
                .from(schema.creditAccount)
                .where(eq(schema.creditAccount.id, origCreditPay.creditAccountId))
                .get();
              if (acc) {
                const nextDebt = Math.max(0, acc.balance - creditRefundFen);
                txCtx.db
                  .update(schema.creditAccount)
                  .set({ balance: nextDebt, updatedAt: now })
                  .where(eq(schema.creditAccount.id, acc.id))
                  .run();
                txCtx.db
                  .insert(schema.creditLedger)
                  .values({
                    creditAccountId: acc.id,
                    bizType: 'refund',
                    bizId: refundId,
                    bizNo: refundNo,
                    amountChange: -creditRefundFen,
                    balanceAfter: nextDebt,
                    payMethod: 'credit',
                    shiftId: activeShift.id,
                    remark: `销售退货冲减赊账欠款（原单 ${orderRow.orderNo}）`,
                    createdBy: session.employee.id,
                    createdAt: now,
                    updatedAt: now,
                  })
                  .run();
              }
            }
          }

          this.updateShiftAndDailySummaryOnRefund({
            db: txCtx.db,
            shiftId: activeShift.id,
            bizDate,
            totalRefundFen: plan.finalRefundTotalFen,
            cashRefundFen,
            stockMode: input.stockMode,
            now,
            summaryItems: lineDetails.map((ld) => ({
              skuId: ld.orig.skuId ?? 0,
              categoryId: ld.orig.categoryId,
              brandId: ld.orig.brandId,
              qtyMilli: ld.qtyMilli,
              amountFen: ld.refundAmountFen,
              costFen: input.stockMode === 'restock' ? ld.costAmountFen : 0,
            })),
          });
        }

        auditRepo.insert({
          action: 'pos.refund_with_order',
          module: 'pos',
          targetType: 'refund_order',
          targetId: refundNo,
          beforeValue: {
            originOrderNo: orderRow.orderNo,
            prevStatus: orderRow.status,
            prevRefundedFen: orderRow.refundedAmount,
          },
          afterValue: {
            refundNo,
            refundAmountFen: plan.finalRefundTotalFen,
            stockMode: input.stockMode,
            newStatus: newOrderStatus,
          },
          reason: input.reason,
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });

        const receipt = rsRepo.buildRefundReceipt({ refundId }, false)!;
        return {
          refundId,
          refundNo,
          refundAmountFen: plan.finalRefundTotalFen,
          pointsDeducted: actualPointsDeducted,
          hasCashRefund: cashRefundFen > 0,
          receipt,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);

    const shouldOpenDrawer = txResult.hasCashRefund && printerConfig.openDrawerOnCash;
    const { rawBuffer, previewText } = buildRefundReceiptOutput(txResult.receipt, {
      paperWidth: printerConfig.paperWidth,
      appendDrawerPulse: shouldOpenDrawer ? printerConfig.drawerPulseCommand : undefined,
    });

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'refund',
      refNo: txResult.refundNo,
      refId: txResult.refundId,
      isReprint: false,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    return {
      refundId: txResult.refundId,
      refundNo: txResult.refundNo,
      refundAmountFen: txResult.refundAmountFen,
      pointsDeducted: txResult.pointsDeducted,
      drawerOpened: shouldOpenDrawer,
      printPreviewText: previewText,
      receipt: txResult.receipt,
    };
  }

  /** 无原单退货（必须具备 pos.refund_without_order 或经店长单次授权） */
  submitWithoutOrder(input: SubmitManualRefundInput): RefundResultDTO {
    const { session, authorizerId } = sessionManager.requirePermission(
      'pos.refund_without_order',
      input.grantToken,
    );

    const settingOuter = new SettingRepository(this.ctx.db);
    const printerConfig = settingOuter.getPrinterConfig(0);

    const txResult = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const posRepo = new PosRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const rsRepo = new RefundShiftRepository(txCtx.db);

        const bizSettings = settingRepo.getBusinessSettings();
        const bizDate = computeBizDate(now, bizSettings.bizDayCutoff);

        this.assertBizDateUnlocked(txCtx.db, bizDate);

        const totalRefundAmountFen = input.items.reduce((s, it) => s + it.refundAmountFen, 0);
        const normalizedPayments = this.validateRefundPayments(
          txCtx.db,
          input.payments,
          totalRefundAmountFen,
        );

        // 解析每个商品当前的分类、品牌与参考单位成本
        const resolvedLines = input.items.map((it) => {
          let categoryId: number | null = null;
          let brandId: number | null = null;
          let unitCostFen = 0;

          if (it.skuId) {
            const skuMeta = txCtx.db
              .select({
                refPurchasePrice: schema.productSku.refPurchasePrice,
                categoryId: schema.product.categoryId,
                brandId: schema.product.brandId,
              })
              .from(schema.productSku)
              .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
              .where(eq(schema.productSku.id, it.skuId))
              .get();
            if (skuMeta) {
              categoryId = skuMeta.categoryId;
              brandId = skuMeta.brandId;
              const inv = txCtx.db
                .select()
                .from(schema.inventory)
                .where(eq(schema.inventory.skuId, it.skuId))
                .get();
              if (inv && inv.qty > 0 && inv.costAmount > 0) {
                unitCostFen = divRound(inv.costAmount * 1000, inv.qty);
              } else {
                unitCostFen = skuMeta.refPurchasePrice ?? 0;
              }
            }
          }

          const costAmountFen = divRound(unitCostFen * it.qtyMilli, 1000);
          return {
            ...it,
            categoryId,
            brandId,
            unitCostFen,
            costAmountFen,
          };
        });

        const totalQtyMilli = resolvedLines.reduce((s, l) => s + l.qtyMilli, 0);
        const totalCostFen = resolvedLines.reduce((s, l) => s + l.costAmountFen, 0);

        const activeShift = posRepo.ensureOrOpenShift({
          terminalId: session.terminal.id,
          cashierId: session.employee.id,
          bizDate,
        });

        const refundId = generateUuidV7();
        const refundSeq = catRepo.nextSequence(`TH:${bizDate}`, 1);
        const refundNo = formatBizDocNo('TH', bizDate, refundSeq);

        txCtx.db
          .insert(schema.refundOrder)
          .values({
            id: refundId,
            refundNo,
            type: 'without_order',
            originOrderId: null,
            originOrderNo: null,
            terminalId: session.terminal.id,
            shiftId: activeShift.id,
            cashierId: session.employee.id,
            authorizerId,
            memberId: null,
            bizDate,
            totalQty: totalQtyMilli,
            refundAmount: totalRefundAmountFen,
            costAmount: totalCostFen,
            stockMode: input.stockMode,
            pointsDeducted: 0,
            reasonCode: input.reasonCode,
            reason: input.reason,
            isPractice: input.isPractice ? 1 : 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        const stockSourceLines: Array<{
          refundLineId: number;
          skuId: number | null;
          barcode: string;
          productName: string;
          specText: string;
          qtyMilli: number;
          costAmountFen: number;
        }> = [];

        for (let idx = 0; idx < resolvedLines.length; idx++) {
          const rl = resolvedLines[idx]!;
          const inserted = txCtx.db
            .insert(schema.refundOrderItem)
            .values({
              refundId,
              lineNo: idx + 1,
              originItemId: null,
              bizDate,
              skuId: rl.skuId,
              categoryId: rl.categoryId,
              barcode: rl.barcode,
              productName: rl.productName,
              specText: rl.specText,
              qty: rl.qtyMilli,
              amount: rl.refundAmountFen,
              unitCost: rl.unitCostFen,
              costAmount: rl.costAmountFen,
            })
            .returning({ id: schema.refundOrderItem.id })
            .get();

          stockSourceLines.push({
            refundLineId: inserted.id,
            skuId: rl.skuId,
            barcode: rl.barcode,
            productName: rl.productName,
            specText: rl.specText,
            qtyMilli: rl.qtyMilli,
            costAmountFen: rl.costAmountFen,
          });
        }

        let cashRefundFen = 0;
        for (const p of normalizedPayments) {
          if (p.payMethod === 'cash') {
            cashRefundFen += p.amountFen;
          }
          txCtx.db
            .insert(schema.refundPayment)
            .values({
              refundId,
              payMethod: p.payMethod,
              amount: p.amountFen,
              memberId: null,
              bizDate,
              createdAt: now,
            })
            .run();
        }

        if (!input.isPractice) {
          if (input.stockMode !== 'no_restock') {
            this.applyRefundStockMovement({
              db: txCtx.db,
              stockMode: input.stockMode,
              refundId,
              refundNo,
              bizDate,
              terminalId: session.terminal.id,
              operatorId: session.employee.id,
              authorizerId,
              now,
              lines: stockSourceLines,
            });
          }

          this.updateShiftAndDailySummaryOnRefund({
            db: txCtx.db,
            shiftId: activeShift.id,
            bizDate,
            totalRefundFen: totalRefundAmountFen,
            cashRefundFen,
            stockMode: input.stockMode,
            now,
            summaryItems: resolvedLines.map((rl) => ({
              skuId: rl.skuId ?? 0,
              categoryId: rl.categoryId,
              brandId: rl.brandId,
              qtyMilli: rl.qtyMilli,
              amountFen: rl.refundAmountFen,
              costFen: input.stockMode === 'restock' ? rl.costAmountFen : 0,
            })),
          });
        }

        auditRepo.insert({
          action: 'pos.refund_without_order',
          module: 'pos',
          targetType: 'refund_order',
          targetId: refundNo,
          afterValue: {
            refundNo,
            refundAmountFen: totalRefundAmountFen,
            stockMode: input.stockMode,
            itemCount: resolvedLines.length,
          },
          reason: input.reason,
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });

        const receipt = rsRepo.buildRefundReceipt({ refundId }, false)!;
        return {
          refundId,
          refundNo,
          refundAmountFen: totalRefundAmountFen,
          hasCashRefund: cashRefundFen > 0,
          receipt,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);

    const shouldOpenDrawer = txResult.hasCashRefund && printerConfig.openDrawerOnCash;
    const { rawBuffer, previewText } = buildRefundReceiptOutput(txResult.receipt, {
      paperWidth: printerConfig.paperWidth,
      appendDrawerPulse: shouldOpenDrawer ? printerConfig.drawerPulseCommand : undefined,
    });

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'refund',
      refNo: txResult.refundNo,
      refId: txResult.refundId,
      isReprint: false,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    return {
      refundId: txResult.refundId,
      refundNo: txResult.refundNo,
      refundAmountFen: txResult.refundAmountFen,
      pointsDeducted: 0,
      drawerOpened: shouldOpenDrawer,
      printPreviewText: previewText,
      receipt: txResult.receipt,
    };
  }

  /** 重打退货凭证小票 */
  reprintRefund(input: { refundNo?: string }): { previewText: string; receipt: RefundReceiptDTO } {
    const { session } = sessionManager.requirePermission('pos.reprint');
    const rsRepo = new RefundShiftRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);

    const receipt = input.refundNo?.trim()
      ? rsRepo.buildRefundReceipt({ refundNo: input.refundNo.trim() }, true)
      : rsRepo.buildRefundReceipt({ latestOnTerminalId: session.terminal.id }, true);

    if (!receipt) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: input.refundNo
          ? `未找到退货单「${input.refundNo}」`
          : '本台收银机暂无历史退货单可重打',
      });
    }

    const printerConfig = settingRepo.getPrinterConfig(0);
    const { rawBuffer, previewText } = buildRefundReceiptOutput(receipt, {
      paperWidth: printerConfig.paperWidth,
    });

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'refund',
      refNo: receipt.refundNo,
      refId: receipt.refundId,
      isReprint: true,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    return { previewText, receipt };
  }

  // ==================== 内部原子事务辅助方法 ====================

  private assertBizDateUnlocked(db: DrizzleDb, bizDate: string): void {
    const settled = db
      .select()
      .from(schema.dailySettlement)
      .where(eq(schema.dailySettlement.bizDate, bizDate))
      .get();
    if (settled) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `营业日 ${bizDate} 已完成日结锁定，禁止新增该日退货单`,
        suggestion: '请核对系统营业日期或跨天切换设置。',
      });
    }
  }

  private validateRefundPayments(
    db: DrizzleDb,
    payments: Array<{ payMethod: string; amountFen: number }>,
    expectedTotalFen: number,
  ): Array<{ payMethod: string; amountFen: number }> {
    const enabledRows = db
      .select()
      .from(schema.payMethod)
      .where(eq(schema.payMethod.enabled, 1))
      .all();
    const validCodes = new Set(enabledRows.map((r) => r.code));

    for (const p of payments) {
      if (!validCodes.has(p.payMethod)) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          message: `不支持或已停用的退款方式：${p.payMethod}`,
        });
      }
    }

    const sumFen = payments.reduce((s, p) => s + p.amountFen, 0);
    if (sumFen !== expectedTotalFen) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `退款金额合计（¥${fenToYuanString(sumFen)}）与应退总额（¥${fenToYuanString(expectedTotalFen)}）不一致`,
      });
    }

    if (expectedTotalFen === 0) {
      return [{ payMethod: payments[0]?.payMethod ?? 'cash', amountFen: 0 }];
    }
    return payments.filter((p) => p.amountFen > 0);
  }

  /**
   * 展开组合商品与整箱拆零比例，执行退货库存回补（restock）或残次转报损（damage）
   */
  private applyRefundStockMovement(params: {
    db: DrizzleDb;
    stockMode: Exclude<RefundStockMode, 'no_restock'>;
    refundId: string;
    refundNo: string;
    bizDate: string;
    terminalId: number;
    operatorId: number;
    authorizerId: number | null;
    now: number;
    lines: Array<{
      refundLineId: number;
      skuId: number | null;
      barcode: string;
      productName: string;
      specText: string;
      qtyMilli: number;
      costAmountFen: number;
    }>;
  }): void {
    const expanded: ExpandedRefundStockUnit[] = [];

    for (const line of params.lines) {
      if (!line.skuId) continue;

      const skuMeta = params.db
        .select({
          sku: schema.productSku,
          prodType: schema.product.productType,
        })
        .from(schema.productSku)
        .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
        .where(eq(schema.productSku.id, line.skuId))
        .get();

      if (!skuMeta) continue;

      if (skuMeta.prodType === 'combo') {
        const children = params.db
          .select({
            ci: schema.productComboItem,
            childSku: schema.productSku,
            childName: schema.product.name,
          })
          .from(schema.productComboItem)
          .innerJoin(
            schema.productSku,
            eq(schema.productComboItem.childSkuId, schema.productSku.id),
          )
          .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
          .where(eq(schema.productComboItem.comboSkuId, line.skuId))
          .all();

        if (children.length === 0) continue;

        const childQtys = children.map((c) => divRound(c.ci.qty * line.qtyMilli, 1000));
        const weights = children.map((c, idx) =>
          Math.max(1, divRound((c.childSku.refPurchasePrice ?? 100) * childQtys[idx]!, 1000)),
        );
        const weightSum = weights.reduce((s, w) => s + w, 0);
        const allocCosts = weights.map((w) =>
          weightSum > 0 ? divRound(line.costAmountFen * w, weightSum) : 0,
        );
        const costTail = line.costAmountFen - allocCosts.reduce((s, v) => s + v, 0);
        if (allocCosts.length > 0 && costTail !== 0) {
          allocCosts[0] = Math.max(0, allocCosts[0]! + costTail);
        }

        for (let i = 0; i < children.length; i++) {
          const ch = children[i]!;
          expanded.push({
            targetSkuId: ch.ci.childSkuId,
            barcode: line.barcode,
            productName: ch.childName,
            specText: ch.childSku.specText,
            qtyMilli: childQtys[i]!,
            costAmountFen: allocCosts[i]!,
            refundLineId: line.refundLineId,
          });
        }
      } else if (skuMeta.sku.stockBaseSkuId) {
        expanded.push({
          targetSkuId: skuMeta.sku.stockBaseSkuId,
          barcode: line.barcode,
          productName: line.productName,
          specText: line.specText,
          qtyMilli: line.qtyMilli * skuMeta.sku.stockRatio,
          costAmountFen: line.costAmountFen,
          refundLineId: line.refundLineId,
        });
      } else {
        expanded.push({
          targetSkuId: line.skuId,
          barcode: line.barcode,
          productName: line.productName,
          specText: line.specText,
          qtyMilli: line.qtyMilli,
          costAmountFen: line.costAmountFen,
          refundLineId: line.refundLineId,
        });
      }
    }

    if (expanded.length === 0) return;

    if (params.stockMode === 'restock') {
      for (const u of expanded) {
        const invRow = params.db
          .select()
          .from(schema.inventory)
          .where(eq(schema.inventory.skuId, u.targetSkuId))
          .get();

        if (invRow?.frozen === 1) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `商品「${u.productName}」正在盘点冻结中，无法办理良品回库`,
            suggestion: '请先结束盘点，或在退货时选择其他库存处理方式。',
          });
        }

        const curQty = invRow?.qty ?? 0;
        const curCost = invRow?.costAmount ?? 0;
        const qtyAfter = curQty + u.qtyMilli;
        const costAfter = curCost + u.costAmountFen;

        params.db
          .insert(schema.inventory)
          .values({
            skuId: u.targetSkuId,
            qty: qtyAfter,
            costAmount: costAfter,
            frozen: 0,
            lastInAt: params.now,
            updatedAt: params.now,
          })
          .onConflictDoUpdate({
            target: schema.inventory.skuId,
            set: {
              qty: qtyAfter,
              costAmount: costAfter,
              lastInAt: params.now,
              updatedAt: params.now,
            },
          })
          .run();

        params.db
          .insert(schema.inventoryLedger)
          .values({
            skuId: u.targetSkuId,
            bizType: 'sale_refund',
            bizId: params.refundId,
            bizNo: params.refundNo,
            bizLineId: u.refundLineId,
            qtyChange: u.qtyMilli,
            qtyAfter,
            costChange: u.costAmountFen,
            costAmountAfter: costAfter,
            bizDate: params.bizDate,
            terminalId: params.terminalId,
            operatorId: params.operatorId,
            remark: '销售退货良品回库',
            createdAt: params.now,
          })
          .run();
      }
      return;
    }

    // stockMode === 'damage'：退货残次自动生成已审核报损单，并写入 +退货回库 与 -残次报损 双流水，确保可售库存不变且台账平衡
    const catRepo = new CatalogRepository(params.db);
    const adjustSeq = catRepo.nextSequence(`BS:${params.bizDate}`, 1);
    const adjustNo = formatBizDocNo('BS', params.bizDate, adjustSeq);
    const adjustId = generateUuidV7();
    const totalDamageQty = expanded.reduce((s, u) => s + u.qtyMilli, 0);
    const totalDamageCost = expanded.reduce((s, u) => s + u.costAmountFen, 0);

    params.db
      .insert(schema.stockAdjust)
      .values({
        id: adjustId,
        adjustNo,
        type: 'damage',
        reasonCode: 'broken',
        status: 'approved',
        totalQty: totalDamageQty,
        totalCostAmount: totalDamageCost,
        bizDate: params.bizDate,
        approvedBy: params.authorizerId ?? params.operatorId,
        approvedAt: params.now,
        remark: `前台退货残次自动转报损（退货单 ${params.refundNo}）`,
        createdBy: params.operatorId,
        createdAt: params.now,
        updatedAt: params.now,
      })
      .run();

    for (const u of expanded) {
      const invRow = params.db
        .select()
        .from(schema.inventory)
        .where(eq(schema.inventory.skuId, u.targetSkuId))
        .get();
      const curQty = invRow?.qty ?? 0;
      const curCost = invRow?.costAmount ?? 0;
      const unitCost = u.qtyMilli > 0 ? divRound(u.costAmountFen * 1000, u.qtyMilli) : 0;

      params.db
        .insert(schema.stockAdjustItem)
        .values({
          stockAdjustId: adjustId,
          skuId: u.targetSkuId,
          barcode: u.barcode,
          productName: u.productName,
          specText: u.specText,
          qty: u.qtyMilli,
          unitCost,
          costAmount: u.costAmountFen,
          remark: `退货单 ${params.refundNo} 残次转入`,
        })
        .run();

      // 流水 1：退货入库 (+qty)
      params.db
        .insert(schema.inventoryLedger)
        .values({
          skuId: u.targetSkuId,
          bizType: 'sale_refund',
          bizId: params.refundId,
          bizNo: params.refundNo,
          bizLineId: u.refundLineId,
          qtyChange: u.qtyMilli,
          qtyAfter: curQty + u.qtyMilli,
          costChange: u.costAmountFen,
          costAmountAfter: curCost + u.costAmountFen,
          bizDate: params.bizDate,
          terminalId: params.terminalId,
          operatorId: params.operatorId,
          remark: '退货入库（残次待转报损）',
          createdAt: params.now,
        })
        .run();

      // 流水 2：报损出库 (-qty)，期末可售库存保持 curQty 不变
      params.db
        .insert(schema.inventoryLedger)
        .values({
          skuId: u.targetSkuId,
          bizType: 'damage',
          bizId: adjustId,
          bizNo: adjustNo,
          bizLineId: null,
          qtyChange: -u.qtyMilli,
          qtyAfter: curQty,
          costChange: -u.costAmountFen,
          costAmountAfter: curCost,
          bizDate: params.bizDate,
          terminalId: params.terminalId,
          operatorId: params.operatorId,
          remark: `退货残次自动报损（关联 ${params.refundNo}）`,
          createdAt: params.now,
        })
        .run();
    }
  }

  private updateShiftAndDailySummaryOnRefund(params: {
    db: DrizzleDb;
    shiftId: string;
    bizDate: string;
    totalRefundFen: number;
    cashRefundFen: number;
    stockMode: RefundStockMode;
    now: number;
    summaryItems: Array<{
      skuId: number;
      categoryId: number | null;
      brandId: number | null;
      qtyMilli: number;
      amountFen: number;
      costFen: number;
    }>;
  }): void {
    params.db
      .update(schema.shift)
      .set({
        refundCount: sql`${schema.shift.refundCount} + 1`,
        refundAmount: sql`${schema.shift.refundAmount} + ${params.totalRefundFen}`,
        cashRefund: sql`${schema.shift.cashRefund} + ${params.cashRefundFen}`,
        updatedAt: params.now,
      })
      .where(eq(schema.shift.id, params.shiftId))
      .run();

    for (const item of params.summaryItems) {
      params.db
        .insert(schema.dailySalesSummary)
        .values({
          bizDate: params.bizDate,
          skuId: item.skuId,
          categoryId: item.categoryId,
          brandId: item.brandId,
          saleQty: 0,
          saleAmount: 0,
          saleCost: 0,
          discountAmount: 0,
          refundQty: item.qtyMilli,
          refundAmount: item.amountFen,
          refundCost: item.costFen,
          orderCount: 0,
        })
        .onConflictDoUpdate({
          target: [schema.dailySalesSummary.bizDate, schema.dailySalesSummary.skuId],
          set: {
            refundQty: sql`${schema.dailySalesSummary.refundQty} + ${item.qtyMilli}`,
            refundAmount: sql`${schema.dailySalesSummary.refundAmount} + ${item.amountFen}`,
            refundCost: sql`${schema.dailySalesSummary.refundCost} + ${item.costFen}`,
          },
        })
        .run();
    }
  }
}
