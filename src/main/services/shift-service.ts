/**
 * 第 4 阶段：收银员交接班对账核算、营业日结锁单与后台单据查询 Service
 */

import { eq } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { hasPermission } from '@shared/permissions';
import { calcShiftCashReconciliation } from '@shared/pricing/refund-shift-calc';
import type { PaginatedResult } from '@shared/types/domain';
import type {
  DailySettlementPreviewDTO,
  DailySettlementResultDTO,
  RefundOrderListItemDTO,
  SalesOrderListItemDTO,
  ShiftHandoverResultDTO,
  ShiftOverviewDTO,
  ShiftRecordListItemDTO,
} from '@shared/types/refund-shift';
import { computeBizDate } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  DailySettlementInput,
  QueryBizDocsInput,
  SubmitShiftHandoverInput,
} from '@shared/validation/refund-shift-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { PosRepository } from '../db/repositories/pos-repo';
import { RefundShiftRepository } from '../db/repositories/refund-shift-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import {
  buildDailySettlementReceiptOutput,
  buildShiftReceiptOutput,
} from '../hardware/printer/biz-receipts-encoder';
import { receiptPrintQueue } from '../hardware/printer/receipt-printer-service';
import { triggerAutoBackupAfterSettlement } from './backup-service';

export class ShiftService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 获取当前收银机活跃班次的实时对账总览 */
  getCurrentShiftOverview(): ShiftOverviewDTO {
    const { session } = sessionManager.requirePermission('pos.shift_handover');
    const posRepo = new PosRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);
    const rsRepo = new RefundShiftRepository(this.ctx.db);

    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
    let activeShift = posRepo.getActiveShift(session.terminal.id);

    if (!activeShift) {
      const settled = this.ctx.db
        .select()
        .from(schema.dailySettlement)
        .where(eq(schema.dailySettlement.bizDate, bizDate))
        .get();
      if (settled) {
        throw new AppError({
          code: 'BUSINESS_RULE_VIOLATION',
          message: `营业日 ${bizDate} 已完成日结锁定，当前无进行中的班次`,
          suggestion: '如需查看历史交班单，请前往后台「销售/退货/班次核对」页面。',
        });
      }
      activeShift = posRepo.ensureOrOpenShift({
        terminalId: session.terminal.id,
        cashierId: session.employee.id,
        bizDate,
      });
    }

    const overview = rsRepo.buildShiftOverview(activeShift.id);
    if (!overview) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到当前活跃班次记录' });
    }
    return overview;
  }

  /** 查看任意指定班次的对账详情（供后台核对弹窗使用） */
  getShiftDetailOverview(shiftId: string): ShiftOverviewDTO {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'pos.shift_handover', session.isOwner) ||
      hasPermission(session.permissions, 'report.shift.view', session.isOwner) ||
      hasPermission(session.permissions, 'admin.access', session.isOwner);
    if (!allowed) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查看班次详情' });
    }

    const rsRepo = new RefundShiftRepository(this.ctx.db);
    const overview = rsRepo.buildShiftOverview(shiftId);
    if (!overview) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到指定交接班记录' });
    }
    return overview;
  }

  /** 提交实点现金并完成当班交接班（事务固化对账汇总并打印交班小票） */
  submitHandover(input: SubmitShiftHandoverInput): ShiftHandoverResultDTO {
    const { session } = sessionManager.requirePermission('pos.shift_handover');
    const settingOuter = new SettingRepository(this.ctx.db);
    const printerConfig = settingOuter.getPrinterConfig(0);

    const txResult = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const posRepo = new PosRepository(txCtx.db);
        const rsRepo = new RefundShiftRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const activeShift = posRepo.getActiveShift(session.terminal.id);
        if (!activeShift) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '当前收银机暂无开启中的班次，无需重复交班',
          });
        }

        const liveOverview = rsRepo.buildShiftOverview(activeShift.id)!;
        const cashRechargeFen =
          liveOverview.paymentSummaries.find((p) => p.payMethod === 'cash')?.rechargeAmountFen ?? 0;

        const recon = calcShiftCashReconciliation({
          openingCashFen: liveOverview.openingCashFen,
          cashSalesFen: liveOverview.cashSalesFen,
          cashRechargeFen,
          cashRefundFen: liveOverview.cashRefundFen,
          countedCashFen: input.countedCashFen,
        });

        // 固化班次各支付渠道收支汇总表 shift_payment_summary
        for (const pm of liveOverview.paymentSummaries) {
          txCtx.db
            .insert(schema.shiftPaymentSummary)
            .values({
              shiftId: activeShift.id,
              payMethod: pm.payMethod,
              salesAmount: pm.salesAmountFen,
              refundAmount: pm.refundAmountFen,
              rechargeAmount: pm.rechargeAmountFen,
            })
            .onConflictDoUpdate({
              target: [schema.shiftPaymentSummary.shiftId, schema.shiftPaymentSummary.payMethod],
              set: {
                salesAmount: pm.salesAmountFen,
                refundAmount: pm.refundAmountFen,
                rechargeAmount: pm.rechargeAmountFen,
              },
            })
            .run();
        }

        // 更新并关闭当前班次主表记录
        txCtx.db
          .update(schema.shift)
          .set({
            status: 'closed',
            endAt: now,
            orderCount: liveOverview.orderCount,
            salesAmount: liveOverview.salesAmountFen,
            refundCount: liveOverview.refundCount,
            refundAmount: liveOverview.refundAmountFen,
            rechargeAmount: liveOverview.rechargeAmountFen,
            cashIncome: liveOverview.cashSalesFen + cashRechargeFen,
            cashRefund: liveOverview.cashRefundFen,
            expectedCash: recon.expectedCashFen,
            countedCash: recon.countedCashFen,
            cashDiff: recon.cashDiffFen,
            denominationJson: JSON.stringify(input.denominations ?? {}),
            remark: input.remark,
            updatedAt: now,
          })
          .where(eq(schema.shift.id, activeShift.id))
          .run();

        auditRepo.insert({
          action: 'pos.shift_handover',
          module: 'pos',
          targetType: 'shift',
          targetId: liveOverview.shiftNo,
          afterValue: {
            shiftNo: liveOverview.shiftNo,
            orderCount: liveOverview.orderCount,
            salesAmountFen: liveOverview.salesAmountFen,
            refundCount: liveOverview.refundCount,
            refundAmountFen: liveOverview.refundAmountFen,
            expectedCashFen: recon.expectedCashFen,
            countedCashFen: recon.countedCashFen,
            cashDiffFen: recon.cashDiffFen,
          },
          reason: input.remark || '收银员正常交接班',
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        const closedOverview = rsRepo.buildShiftOverview(activeShift.id)!;
        return {
          closedOverview,
          recon,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );

    const { rawBuffer, previewText } = buildShiftReceiptOutput(
      txResult.closedOverview,
      session.store.name,
      {
        paperWidth: printerConfig.paperWidth,
        isReprint: false,
        remark: input.remark,
      },
    );

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'shift',
      refNo: txResult.closedOverview.shiftNo,
      refId: txResult.closedOverview.shiftId,
      isReprint: false,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    return {
      shiftId: txResult.closedOverview.shiftId,
      shiftNo: txResult.closedOverview.shiftNo,
      expectedCashFen: txResult.recon.expectedCashFen,
      countedCashFen: txResult.recon.countedCashFen,
      cashDiffFen: txResult.recon.cashDiffFen,
      printPreviewText: previewText,
    };
  }

  /** 重打交接班对账小票 */
  reprintShift(shiftId: string): { previewText: string } {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'pos.reprint', session.isOwner) ||
      hasPermission(session.permissions, 'pos.shift_handover', session.isOwner) ||
      hasPermission(session.permissions, 'report.shift.view', session.isOwner);
    if (!allowed) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权重打交班单' });
    }

    const rsRepo = new RefundShiftRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);
    const overview = rsRepo.buildShiftOverview(shiftId);
    if (!overview) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到交接班单记录' });
    }

    const shiftRow = this.ctx.db
      .select({ remark: schema.shift.remark })
      .from(schema.shift)
      .where(eq(schema.shift.id, shiftId))
      .get();

    const printerConfig = settingRepo.getPrinterConfig(0);
    const { rawBuffer, previewText } = buildShiftReceiptOutput(overview, session.store.name, {
      paperWidth: printerConfig.paperWidth,
      isReprint: true,
      remark: shiftRow?.remark ?? '',
    });

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'shift',
      refNo: overview.shiftNo,
      refId: overview.shiftId,
      isReprint: true,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    return { previewText };
  }

  // ==================== 营业日结预览与锁单执行 ====================

  previewDailySettlement(input: DailySettlementInput): DailySettlementPreviewDTO {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'pos.access', session.isOwner) ||
      hasPermission(session.permissions, 'pos.shift_handover', session.isOwner) ||
      hasPermission(session.permissions, 'pos.daily_settlement', session.isOwner) ||
      hasPermission(session.permissions, 'report.shift.view', session.isOwner);
    if (!allowed) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查看营业日结预览' });
    }

    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate =
      input.bizDate || computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
    const canViewProfit = hasPermission(session.permissions, 'report.profit.view', session.isOwner);

    const rsRepo = new RefundShiftRepository(this.ctx.db);
    const full = rsRepo.buildDailySettlementPreview(bizDate, canViewProfit);
    const { rawCostAmountFen: _rc, rawGrossProfitFen: _rg, ...dto } = full;
    return dto;
  }

  executeDailySettlement(input: DailySettlementInput): DailySettlementResultDTO {
    const { session, authorizerId } = sessionManager.requirePermission(
      'pos.daily_settlement',
      input.grantToken,
    );

    const settingOuter = new SettingRepository(this.ctx.db);
    const printerConfig = settingOuter.getPrinterConfig(0);
    const bizDate =
      input.bizDate || computeBizDate(Date.now(), settingOuter.getBusinessSettings().bizDayCutoff);

    const txResult = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const rsRepo = new RefundShiftRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const full = rsRepo.buildDailySettlementPreview(bizDate, true);
        if (full.alreadySettled) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `营业日 ${bizDate} 已完成日结锁定，请勿重复执行`,
          });
        }

        if (full.openShiftCount > 0) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `营业日 ${bizDate} 尚有 ${full.openShiftCount} 个收银班次未交班，请先完成交接班后再执行日结`,
            suggestion: '请在「当班交接班」页签完成点钞交班，再来执行营业日结。',
          });
        }

        const settlementId = generateUuidV7();
        txCtx.db
          .insert(schema.dailySettlement)
          .values({
            id: settlementId,
            bizDate,
            shiftCount: full.closedShiftCount,
            orderCount: full.orderCount,
            salesAmount: full.salesAmountFen,
            refundAmount: full.refundAmountFen,
            netAmount: full.netAmountFen,
            discountAmount: full.discountAmountFen,
            roundingAmount: full.roundingAmountFen,
            costAmount: full.rawCostAmountFen,
            grossProfit: full.rawGrossProfitFen,
            rechargeAmount: full.rechargeAmountFen,
            cashDiff: full.cashDiffFen,
            summaryJson: JSON.stringify(full.paymentSummaries),
            settledBy: authorizerId ?? session.employee.id,
            settledAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        txCtx.db
          .update(schema.shift)
          .set({
            dailySettlementId: settlementId,
            updatedAt: now,
          })
          .where(eq(schema.shift.bizDate, bizDate))
          .run();

        auditRepo.insert({
          action: 'pos.daily_settlement',
          module: 'pos',
          targetType: 'daily_settlement',
          targetId: bizDate,
          afterValue: {
            settlementId,
            bizDate,
            shiftCount: full.closedShiftCount,
            orderCount: full.orderCount,
            netAmountFen: full.netAmountFen,
            cashDiffFen: full.cashDiffFen,
          },
          reason: `${bizDate} 营业日结锁单`,
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });

        const { rawCostAmountFen: _rc, rawGrossProfitFen: _rg, ...previewDto } = full;
        return {
          settlementId,
          previewDto: { ...previewDto, alreadySettled: true },
        };
      },
      { ctx: this.ctx, fullSync: true },
    );

    const { rawBuffer, previewText } = buildDailySettlementReceiptOutput(
      txResult.previewDto,
      session.store.name,
      session.employee.name,
      printerConfig.paperWidth,
    );

    receiptPrintQueue.enqueueCustomSlip({
      jobType: 'settlement',
      refNo: `RJ${bizDate.replace(/-/g, '')}`,
      refId: txResult.settlementId,
      isReprint: false,
      rawBuffer,
      previewText,
      printerConfig,
      operatorId: session.employee.id,
    });

    // 日结成功后触发在线自动热备份（见需求第 5.9 节）
    triggerAutoBackupAfterSettlement(this.ctx);

    return {
      id: txResult.settlementId,
      bizDate,
      netAmountFen: txResult.previewDto.netAmountFen,
      orderCount: txResult.previewDto.orderCount,
      printPreviewText: previewText,
    };
  }

  // ==================== 后台销售单 / 退货单 / 班次记录查询 ====================

  querySalesOrders(input: QueryBizDocsInput): PaginatedResult<SalesOrderListItemDTO> {
    this.requireDocQueryAccess();
    const rsRepo = new RefundShiftRepository(this.ctx.db);
    return rsRepo.querySalesOrders(input);
  }

  queryRefundOrders(input: QueryBizDocsInput): PaginatedResult<RefundOrderListItemDTO> {
    this.requireDocQueryAccess();
    const rsRepo = new RefundShiftRepository(this.ctx.db);
    return rsRepo.queryRefundOrders(input);
  }

  queryShiftHistory(input: QueryBizDocsInput): PaginatedResult<ShiftRecordListItemDTO> {
    this.requireDocQueryAccess();
    const rsRepo = new RefundShiftRepository(this.ctx.db);
    return rsRepo.queryShiftHistory(input);
  }

  private requireDocQueryAccess(): void {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'admin.access', session.isOwner) ||
      hasPermission(session.permissions, 'report.sales.view', session.isOwner) ||
      hasPermission(session.permissions, 'report.shift.view', session.isOwner) ||
      hasPermission(session.permissions, 'pos.access', session.isOwner);
    if (!allowed) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查询业务单据记录' });
    }
  }
}
