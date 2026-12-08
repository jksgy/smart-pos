/**
 * 收银前台核心业务与结账原子事务 Service
 *
 * 严格遵循需求第 3 节全局业务规则：
 * - 结账全流程（订单 + 明细 + 支付 + 优惠分摊 + 库存扣减与流水 + 会员积分 + 班次累加 + 日汇总）在一个同步数据库事务中完成，任何一步异常整体回滚；
 * - 组合商品自动拆解扣减子商品库存，拆零商品自动按换算比扣减基础单品库存；
 * - cartId 幂等键防止重复提交生成两笔订单；
 * - 打印与钱箱脉冲在事务 COMMIT 成功后异步入队，打印异常不影响已落库订单。
 */

import bcrypt from 'bcryptjs';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound, fenToYuanString, milliToQtyString } from '@shared/money';
import { calculateCart, validatePaymentsAndCalcChange } from '@shared/pricing/cart-calculator';
import {
  calcPointsNeededForFen,
  calcStoredValueConsume,
  resolveUpgradedMemberLevel,
} from '@shared/pricing/member-calc';
import type {
  ActiveShiftDTO,
  CartMemberSnapshot,
  CartSnapshot,
  CheckoutResultDTO,
  PayMethodDTO,
  QuickPanelGroupDTO,
  SalesReceiptDTO,
  SuspendedOrderDTO,
} from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import type { ConflictResolutionMode, PromotionDefDTO } from '@shared/types/promotion';
import { computeBizDate, formatSalesOrderNo, getShanghaiParts } from '@shared/utils/biz-date';
import type {
  OpenShiftInput,
  PosQuickCreateMemberInput,
  PosQuickCreateProductInput,
  PosRecordAuditInput,
  PosSearchMemberInput,
  ReprintReceiptInput,
  SubmitCheckoutInput,
  SuspendCartInput,
} from '@shared/validation/pos-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { PosRepository } from '../db/repositories/pos-repo';
import { ProductRepository } from '../db/repositories/product-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { toPinyinInitials } from '../db/seed';
import { receiptPrintQueue } from '../hardware/printer/receipt-printer-service';
import { lanClusterManager, LanClusterService } from '../lan/lan-cluster-service';
import { productIndexCache } from './product-index-cache';
import {
  computeMemberPromoUsedQtyMapFromDb,
  loadActivePromotionsFromDb,
  readPromoConflictModeFromDb,
} from './promotion-service';

interface StockDeductUnit {
  targetSkuId: number;
  deductQtyMilli: number;
  displayName: string;
  isWeighted: boolean;
}

export class PosService {
  constructor(
    private readonly ctx: DbContext = getDbContext(),
    private readonly lanSvc: LanClusterService = lanClusterManager,
  ) {}

  /** 收银台初始化加载：支付方式、快捷商品面板、当班状态、未完成崩溃恢复购物车、挂单计数与生效促销 */
  getInitData(): {
    payMethods: PayMethodDTO[];
    quickGroups: QuickPanelGroupDTO[];
    activeShift: ActiveShiftDTO | null;
    restoredCart: CartSnapshot | null;
    suspendedCount: number;
    activePromotions: PromotionDefDTO[];
    conflictResolution: ConflictResolutionMode;
  } {
    const { session } = sessionManager.requirePermission('pos.access');
    const posRepo = new PosRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);
    const bizSettings = settingRepo.getBusinessSettings();
    const bizDate = computeBizDate(Date.now(), bizSettings.bizDayCutoff);

    // 若当前营业日尚未日结锁定且尚无开启中的班次，自动为当班收银员开启班次
    const isSettled = Boolean(
      this.ctx.db
        .select({ id: schema.dailySettlement.id })
        .from(schema.dailySettlement)
        .where(eq(schema.dailySettlement.bizDate, bizDate))
        .get(),
    );
    const activeShift = isSettled
      ? posRepo.getActiveShift(session.terminal.id)
      : posRepo.ensureOrOpenShift({
          terminalId: session.terminal.id,
          cashierId: session.employee.id,
          bizDate,
        });

    return {
      payMethods: posRepo.listEnabledPayMethods(true),
      quickGroups: posRepo.listQuickPanelGroups(),
      activeShift,
      restoredCart: posRepo.getCurrentCart(session.terminal.id),
      suspendedCount: posRepo.countSuspendedOrders(session.terminal.id),
      activePromotions: loadActivePromotionsFromDb(this.ctx.db),
      conflictResolution: readPromoConflictModeFromDb(this.ctx.db),
    };
  }

  /** 登记/修改本班备用金 */
  openShift(input: OpenShiftInput): ActiveShiftDTO {
    const { session } = sessionManager.requirePermission('pos.access');
    const posRepo = new PosRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);

    const settled = this.ctx.db
      .select({ id: schema.dailySettlement.id })
      .from(schema.dailySettlement)
      .where(eq(schema.dailySettlement.bizDate, bizDate))
      .get();
    if (settled) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `营业日 ${bizDate} 已完成日结锁定，禁止开启该日新班次`,
      });
    }

    return posRepo.ensureOrOpenShift({
      terminalId: session.terminal.id,
      cashierId: session.employee.id,
      bizDate,
      openingCashFen: input.openingCashFen,
    });
  }

  /** 实时防崩溃保存当前购物车 */
  saveCurrentCart(cart: CartSnapshot): { saved: true } {
    const session = sessionManager.requireActiveSession();
    const posRepo = new PosRepository(this.ctx.db);
    posRepo.saveCurrentCart(session.terminal.id, session.employee.id, cart);
    return { saved: true };
  }

  clearCurrentCart(): { cleared: true } {
    const session = sessionManager.requireActiveSession();
    const posRepo = new PosRepository(this.ctx.db);
    posRepo.clearCurrentCart(session.terminal.id);
    return { cleared: true };
  }

  // ==================== 挂单 / 取单 ====================

  suspendCart(input: SuspendCartInput): SuspendedOrderDTO {
    const { session } = sessionManager.requirePermission('pos.suspend');
    if (input.cart.lines.length === 0) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '空购物车无法挂单',
      });
    }

    const settingRepo = new SettingRepository(this.ctx.db);
    const activePromos = loadActivePromotionsFromDb(this.ctx.db);
    const conflictResolution = readPromoConflictModeFromDb(this.ctx.db);
    const memberPromoUsedQtyMap = input.cart.member
      ? computeMemberPromoUsedQtyMapFromDb(this.ctx.db, input.cart.member.id, activePromos)
      : undefined;

    const calc = calculateCart(
      input.cart.lines,
      input.cart.member,
      input.cart.orderAdjustment,
      {
        roundingMode: settingRepo.getBusinessSettings().roundingMode,
        promotions: activePromos,
        appliedCoupons: input.cart.appliedCoupons,
        nowMs: Date.now(),
        conflictResolution,
        memberPromoUsedQtyMap,
      },
    );

    return runInTransaction(
      (txCtx) => {
        const posRepo = new PosRepository(txCtx.db);
        return posRepo.createSuspendedOrder({
          terminalId: session.terminal.id,
          cashierId: session.employee.id,
          totalQty: calc.totalQtyMilli,
          amountFen: calc.payableAmountFen,
          remark: input.remark,
          cart: input.cart,
        });
      },
      { ctx: this.ctx },
    );
  }

  listSuspended(): SuspendedOrderDTO[] {
    const { session } = sessionManager.requirePermission('pos.suspend');
    const posRepo = new PosRepository(this.ctx.db);
    return posRepo.listSuspendedOrders(session.terminal.id);
  }

  resumeSuspended(id: string): CartSnapshot {
    const { session } = sessionManager.requirePermission('pos.suspend');
    return runInTransaction(
      (txCtx) => {
        const posRepo = new PosRepository(txCtx.db);
        const cart = posRepo.resumeSuspendedOrder(id, session.terminal.id);
        if (!cart) {
          throw new AppError({
            code: 'NOT_FOUND',
            message: '该挂单不存在或已被取回',
          });
        }
        posRepo.saveCurrentCart(session.terminal.id, session.employee.id, cart);
        return cart;
      },
      { ctx: this.ctx },
    );
  }

  cancelSuspended(id: string): { cancelled: true } {
    const { session } = sessionManager.requirePermission('pos.suspend');
    const posRepo = new PosRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);
    posRepo.cancelSuspendedOrder(id, session.terminal.id);
    auditRepo.insert({
      action: 'pos.cancel_suspended',
      module: 'pos',
      targetType: 'suspended_order',
      targetId: id,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });
    return { cancelled: true };
  }

  // ==================== 收银台现场快速建档 ====================

  quickCreateProduct(input: PosQuickCreateProductInput): PosSkuHitDTO {
    const { session, authorizerId } = sessionManager.requirePermission(
      'pos.quick_create_product',
      input.grantToken,
    );

    runInTransaction(
      (txCtx) => {
        const prodRepo = new ProductRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        if (prodRepo.barcodeExists(input.barcode)) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `条码「${input.barcode}」已存在，无需重复建档`,
          });
        }

        const unitDto = catRepo.saveUnit(
          undefined,
          input.unitName || (input.isWeighted ? '千克' : '个'),
        );

        let code = '';
        if (input.isWeighted && /^\d{4,6}$/.test(input.barcode)) {
          code = input.barcode;
        } else {
          for (let i = 0; i < 1000; i++) {
            const seq = catRepo.nextSequence('SEQ_PRODUCT_CODE', 51);
            const candidate = `P${String(seq).padStart(5, '0')}`;
            if (!prodRepo.productCodeExists(candidate)) {
              code = candidate;
              break;
            }
          }
        }

        const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
        const productId = prodRepo.saveProduct({
          input: {
            code,
            name: input.name,
            shortName: input.name.slice(0, 14),
            pinyin: toPinyinInitials(input.name),
            categoryId: null,
            brandId: null,
            unitId: unitDto.id,
            supplierId: null,
            productType: input.isWeighted ? 'weighted' : 'normal',
            specMode: 'single',
            specDef: [],
            allowDiscount: true,
            earnPoints: true,
            shelfLifeDays: null,
            origin: '',
            imagePath: '',
            status: 1,
            remark: '收银台现场快速建档',
            priceChangeReason: '收银台现场建档定价',
            skus: [
              {
                skuCode: `${code}-01`,
                specText: '',
                specValues: null,
                barcodes: [input.barcode],
                retailPrice: input.retailPriceFen,
                memberPrice: null,
                wholesalePrice: null,
                refPurchasePrice: null,
                stockBaseSkuId: null,
                stockRatio: 1,
                minStock: null,
                maxStock: null,
                initStockQty: 0,
                isDefault: true,
                status: 1,
              },
            ],
            comboItems: [],
          },
          resolvedCode: code,
          resolvedPinyin: toPinyinInitials(input.name),
          operatorId: session.employee.id,
          canEditCost: false,
          bizDate,
        });

        auditRepo.insert({
          action: 'pos.quick_create_product',
          module: 'pos',
          targetType: 'product',
          targetId: productId,
          afterValue: {
            barcode: input.barcode,
            name: input.name,
            retailPriceFen: input.retailPriceFen,
          },
          reason: '收银台扫码未命中现场快速建档',
          operatorId: session.employee.id,
          authorizerId,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx },
    );

    productIndexCache.rebuild(this.ctx);
    const lookup = productIndexCache.lookupBarcode(input.barcode, this.ctx);
    if (!lookup.hit) {
      throw new AppError({
        code: 'INTERNAL_ERROR',
        message: '快速建档成功但索引读取失败，请重新扫码',
      });
    }
    return lookup.hit;
  }

  // ==================== 收银台会员快速查询与新增 ====================

  searchMember(input: PosSearchMemberInput): CartMemberSnapshot[] {
    sessionManager.requirePermission('member.view');
    const posRepo = new PosRepository(this.ctx.db);
    return posRepo.searchMembersForPos(input.keyword);
  }

  quickCreateMember(input: PosQuickCreateMemberInput): CartMemberSnapshot {
    const { session } = sessionManager.requirePermission('member.create');

    return runInTransaction(
      (txCtx) => {
        const existing = txCtx.db
          .select()
          .from(schema.member)
          .where(eq(schema.member.phone, input.phone))
          .get();
        if (existing) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `手机号「${input.phone}」已注册会员（卡号：${existing.cardNo}）`,
            suggestion: '请直接搜索该手机号绑定会员。',
          });
        }

        const posRepo = new PosRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const created = posRepo.quickCreateMember(input.phone, input.name, session.employee.id);

        auditRepo.insert({
          action: 'member.pos_quick_create',
          module: 'member',
          targetType: 'member',
          targetId: created.id,
          afterValue: created,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return created;
      },
      { ctx: this.ctx },
    );
  }

  // ==================== 收银台敏感动作审计记录 ====================

  recordPosAudit(input: PosRecordAuditInput): { recorded: true; authorizerId: number | null } {
    const { session, authorizerId } = sessionManager.requirePermission(
      input.action,
      input.grantToken,
    );
    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: input.action,
      module: 'pos',
      targetType: 'cart',
      targetId: input.targetId ?? session.terminal.code,
      beforeValue: input.beforeValue,
      afterValue: input.afterValue,
      reason: input.reason,
      operatorId: session.employee.id,
      authorizerId,
      terminalId: session.terminal.id,
    });
    return { recorded: true, authorizerId };
  }

  // ==================== 核心结账原子事务 ====================

  submitCheckout(input: SubmitCheckoutInput): CheckoutResultDTO {
    const { session } = sessionManager.requirePermission('pos.checkout');
    if (input.cart.lines.length === 0) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '购物车为空，无法结账',
      });
    }

    // 若包含赊账/挂账收款，提前校验 pos.credit_sale 权限（支持店长单次授权）
    let creditAuthorizerId: number | null = null;
    if (input.payments.some((p) => p.payMethod === 'credit' && p.tenderedAmountFen > 0)) {
      const creditCheck = sessionManager.requirePermission('pos.credit_sale', input.grantToken);
      creditAuthorizerId = creditCheck.authorizerId;
    }

    const settingRepoOuter = new SettingRepository(this.ctx.db);
    const printerConfig = settingRepoOuter.getPrinterConfig(0);

    // 在单一同步数据库事务中完成全部落库操作（fullSync = true 断电保护）
    const txResult = runInTransaction(
      (txCtx) => {
        const posRepo = new PosRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        // 1. 幂等防重复提交检查：若该 cartId 已经生成过订单，直接返回已有结果
        const dupOrder = txCtx.db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, input.cart.cartId))
          .get();
        if (dupOrder) {
          const existingReceipt = posRepo.buildSalesReceiptByOrder({ orderId: dupOrder.id }, false)!;
          return {
            orderRow: dupOrder,
            receipt: existingReceipt,
            hasCash: false,
            alreadyExisted: true,
          };
        }

        const now = Date.now();
        const bizSettings = settingRepo.getBusinessSettings();
        const bizDate = computeBizDate(now, bizSettings.bizDayCutoff);
        const shanghaiParts = getShanghaiParts(now);

        // 2. 检查当前营业日是否已日结锁定
        const settled = txCtx.db
          .select()
          .from(schema.dailySettlement)
          .where(eq(schema.dailySettlement.bizDate, bizDate))
          .get();
        if (settled) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `营业日 ${bizDate} 已完成日结锁定，禁止新增该日单据`,
            suggestion: '请检查系统时间或营业日跨天切换设置。',
          });
        }

        // 3. 主进程加载生效促销、校验预制代金券可用性并复算整单金额与优惠分摊，绝不信任客户端传来的汇总数字
        const activePromos = loadActivePromotionsFromDb(txCtx.db);
        const conflictResolution = readPromoConflictModeFromDb(txCtx.db);
        const memberPromoUsedQtyMap = input.cart.member
          ? computeMemberPromoUsedQtyMapFromDb(txCtx.db, input.cart.member.id, activePromos)
          : undefined;

        const appliedCoupons = input.cart.appliedCoupons ?? [];
        for (const cp of appliedCoupons) {
          if (cp.couponId !== null) {
            const cpRow = txCtx.db
              .select()
              .from(schema.coupon)
              .where(eq(schema.coupon.id, cp.couponId))
              .get();
            if (!cpRow || cpRow.status !== 'unused') {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: `代金券「${cp.code}」不可用或已被核销`,
              });
            }
            if (cpRow.validFrom !== null && now < cpRow.validFrom) {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: `代金券「${cp.code}」尚未生效`,
              });
            }
            if (cpRow.validTo !== null && now > cpRow.validTo) {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: `代金券「${cp.code}」已过期失效`,
              });
            }
          }
        }

        // 若前端快照更新时间在 60 秒正常结账交互窗口内，沿用快照判定时间消除跨分钟边界抖动；否则强制使用服务端最新时间
        const evalNowMs =
          input.cart.updatedAt > 0 && Math.abs(now - input.cart.updatedAt) <= 60_000
            ? input.cart.updatedAt
            : now;

        const calc = calculateCart(
          input.cart.lines,
          input.cart.member,
          input.cart.orderAdjustment,
          {
            roundingMode: bizSettings.roundingMode,
            promotions: activePromos,
            appliedCoupons,
            nowMs: evalNowMs,
            conflictResolution,
            memberPromoUsedQtyMap,
          },
        );

        if (calc.payableAmountFen !== input.expectedPayableFen) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '订单应收金额发生变化，请重新确认结账金额',
          });
        }

        const methodDefs = posRepo.listEnabledPayMethods(true);
        const payPlan = validatePaymentsAndCalcChange(
          calc.payableAmountFen,
          input.payments,
          methodDefs,
        );

        // 4. 确保存在活跃班次
        const shiftRow = posRepo.ensureOrOpenShift({
          terminalId: session.terminal.id,
          cashierId: session.employee.id,
          bizDate,
        });

        // 5. 生成标准 15 位本机唯一订单号
        const seqKey = `SO:${session.terminal.code}:${bizDate}`;
        const orderSeq = catRepo.nextSequence(seqKey, 1);
        const orderNo = formatSalesOrderNo(session.terminal.code, bizDate, orderSeq);
        const orderId = input.cart.cartId;
        const isPractice = input.cart.isPractice;

        // 6. 预先计算每行的库存扣减计划与移动加权平均成本（练习模式不扣库存）
        const lineCosts: Array<{ unitCost: number; costAmount: number }> = [];
        const pendingLedgerEntries: Array<{
          skuId: number;
          lineIndex: number;
          deductQty: number;
          qtyAfter: number;
          costChange: number;
          costAfter: number;
        }> = [];

        if (!isPractice) {
          for (let idx = 0; idx < calc.lines.length; idx++) {
            const line = calc.lines[idx]!;
            if (!line.skuId || line.itemType === 'temp' || line.itemType === 'service') {
              lineCosts.push({ unitCost: 0, costAmount: 0 });
              continue;
            }

            const deductUnits: StockDeductUnit[] = [];

            if (line.itemType === 'combo') {
              const comboChildren = txCtx.db
                .select({
                  ci: schema.productComboItem,
                  childName: schema.product.name,
                  childType: schema.product.productType,
                })
                .from(schema.productComboItem)
                .innerJoin(
                  schema.productSku,
                  eq(schema.productComboItem.childSkuId, schema.productSku.id),
                )
                .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
                .where(eq(schema.productComboItem.comboSkuId, line.skuId))
                .all();

              for (const child of comboChildren) {
                const totalChildQty = divRound(child.ci.qty * line.qtyMilli, 1000);
                deductUnits.push({
                  targetSkuId: child.ci.childSkuId,
                  deductQtyMilli: totalChildQty,
                  displayName: child.childName,
                  isWeighted: child.childType === 'weighted',
                });
              }
            } else {
              const skuRow = txCtx.db
                .select()
                .from(schema.productSku)
                .where(eq(schema.productSku.id, line.skuId))
                .get();

              if (skuRow && skuRow.stockBaseSkuId) {
                // 整箱拆零商品：按换算比扣减基础单品 SKU 库存
                deductUnits.push({
                  targetSkuId: skuRow.stockBaseSkuId,
                  deductQtyMilli: line.qtyMilli * skuRow.stockRatio,
                  displayName: line.productName,
                  isWeighted: false,
                });
              } else {
                deductUnits.push({
                  targetSkuId: line.skuId,
                  deductQtyMilli: line.qtyMilli,
                  displayName: line.productName,
                  isWeighted: line.itemType === 'weighted',
                });
              }
            }

            let lineTotalCost = 0;

            for (const unit of deductUnits) {
              const invRow = txCtx.db
                .select()
                .from(schema.inventory)
                .where(eq(schema.inventory.skuId, unit.targetSkuId))
                .get();

              if (invRow?.frozen === 1) {
                throw new AppError({
                  code: 'BUSINESS_RULE_VIOLATION',
                  message: `商品「${unit.displayName}」正在盘点冻结中，暂时无法销售`,
                  suggestion: '请先完成或取消该商品的库存盘点单。',
                });
              }

              const currentQty = invRow?.qty ?? 0;
              const currentCostAmt = invRow?.costAmount ?? 0;

              if (!bizSettings.allowNegativeStock && currentQty < unit.deductQtyMilli) {
                throw new AppError({
                  code: 'BUSINESS_RULE_VIOLATION',
                  message: `商品「${unit.displayName}」库存不足（剩余 ${milliToQtyString(currentQty, unit.isWeighted)}）`,
                  suggestion: '系统当前设置为禁止负库存销售，请先入库或在业务参数中开启负库存销售。',
                });
              }

              let outCost = 0;
              if (currentQty > 0 && currentCostAmt > 0) {
                // 恰好全部售罄时直接取完剩余成本消除四舍五入尾差
                outCost =
                  unit.deductQtyMilli === currentQty
                    ? currentCostAmt
                    : divRound(currentCostAmt * unit.deductQtyMilli, currentQty);
              } else {
                const refSku = txCtx.db
                  .select({ refPurchasePrice: schema.productSku.refPurchasePrice })
                  .from(schema.productSku)
                  .where(eq(schema.productSku.id, unit.targetSkuId))
                  .get();
                outCost = divRound((refSku?.refPurchasePrice ?? 0) * unit.deductQtyMilli, 1000);
              }

              const qtyAfter = currentQty - unit.deductQtyMilli;
              const costAfter = currentCostAmt - outCost;

              txCtx.db
                .insert(schema.inventory)
                .values({
                  skuId: unit.targetSkuId,
                  qty: qtyAfter,
                  costAmount: costAfter,
                  frozen: 0,
                  lastOutAt: now,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: schema.inventory.skuId,
                  set: {
                    qty: qtyAfter,
                    costAmount: costAfter,
                    lastOutAt: now,
                    updatedAt: now,
                  },
                })
                .run();

              pendingLedgerEntries.push({
                skuId: unit.targetSkuId,
                lineIndex: idx,
                deductQty: unit.deductQtyMilli,
                qtyAfter,
                costChange: -outCost,
                costAfter,
              });

              lineTotalCost += outCost;
            }

            const unitCost =
              line.qtyMilli > 0 ? divRound(lineTotalCost * 1000, line.qtyMilli) : 0;
            lineCosts.push({ unitCost, costAmount: lineTotalCost });
          }
        } else {
          for (let i = 0; i < calc.lines.length; i++) {
            lineCosts.push({ unitCost: 0, costAmount: 0 });
          }
        }

        const totalOrderCostFen = lineCosts.reduce((s, c) => s + c.costAmount, 0);

        // 7. 计算本单会员应得积分（按参与积分商品的实际成交金额计算）
        let pointsEarned = 0;
        if (!isPractice && input.cart.member && bizSettings.pointsPerFen > 0) {
          const earnableFen = calc.lines
            .filter((l) => l.earnPoints && !l.isGift)
            .reduce((s, l) => s + l.finalAmountFen, 0);
          const adjustedEarnable = Math.max(0, earnableFen - Math.max(0, calc.roundingAmountFen));
          pointsEarned = Math.floor(adjustedEarnable / bizSettings.pointsPerFen);
        }

        // 8. 写入销售订单主表 sales_order
        const authorizerId = input.cart.orderAdjustment.authorizerId ?? null;
        txCtx.db
          .insert(schema.salesOrder)
          .values({
            id: orderId,
            orderNo,
            terminalId: session.terminal.id,
            shiftId: shiftRow.id,
            cashierId: session.employee.id,
            memberId: input.cart.member?.id ?? null,
            memberSnapshot: input.cart.member ? JSON.stringify(input.cart.member) : null,
            bizDate,
            saleHour: shanghaiParts.hour,
            status: 'completed',
            isPractice: isPractice ? 1 : 0,
            lineCount: calc.lineCount,
            totalQty: calc.totalQtyMilli,
            originalAmount: calc.originalAmountFen,
            promoDiscount: calc.promoDiscountFen,
            memberDiscount: calc.memberDiscountFen,
            manualDiscount: calc.manualDiscountFen,
            couponDiscount: calc.couponDiscountFen,
            roundingAmount: calc.roundingAmountFen,
            payableAmount: calc.payableAmountFen,
            paidAmount: payPlan.paidTotalTenderedFen,
            changeAmount: payPlan.changeAmountFen,
            costAmount: totalOrderCostFen,
            refundedAmount: 0,
            pointsEarned,
            authorizerId,
            printCount: printerConfig.autoPrint && printerConfig.copies > 0 ? 1 : 0,
            source: 'local',
            remark: input.cart.remark,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        // 9. 写入订单明细行 sales_order_item 并拿到每行自增主键写库存流水
        const insertedLineIds: number[] = [];
        for (let idx = 0; idx < calc.lines.length; idx++) {
          const l = calc.lines[idx]!;
          const lc = lineCosts[idx]!;

          const insertedItem = txCtx.db
            .insert(schema.salesOrderItem)
            .values({
              orderId,
              lineNo: l.lineNo,
              bizDate,
              skuId: l.skuId,
              productId: l.productId,
              categoryId: l.categoryId,
              brandId: l.brandId,
              barcode: l.barcode,
              productName: l.productName,
              specText: l.specText,
              unitName: l.unitName,
              itemType: l.isGift ? 'gift' : l.itemType,
              qty: l.qtyMilli,
              retailPrice: l.retailPriceFen,
              salePrice: l.effectiveUnitPriceFen,
              originalAmount: l.originalAmountFen,
              lineDiscount: l.lineDiscountFen,
              allocDiscount: l.allocDiscountFen,
              amount: l.finalAmountFen,
              unitCost: lc.unitCost,
              costAmount: lc.costAmount,
              isGift: l.isGift ? 1 : 0,
              earnPoints: l.earnPoints ? 1 : 0,
              priceChangedBy: l.priceChangedBy,
              refundedQty: 0,
              refundedAmount: 0,
            })
            .returning({ id: schema.salesOrderItem.id })
            .get();

          insertedLineIds.push(insertedItem.id);
        }

        // 10. 写入库存变动台账流水 inventory_ledger
        for (const le of pendingLedgerEntries) {
          txCtx.db
            .insert(schema.inventoryLedger)
            .values({
              skuId: le.skuId,
              bizType: 'sale',
              bizId: orderId,
              bizNo: orderNo,
              bizLineId: insertedLineIds[le.lineIndex] ?? null,
              qtyChange: -le.deductQty,
              qtyAfter: le.qtyAfter,
              costChange: le.costChange,
              costAmountAfter: le.costAfter,
              bizDate,
              terminalId: session.terminal.id,
              operatorId: session.employee.id,
              remark: '前台零售出库',
              createdAt: now,
            })
            .run();
        }

        // 11. 写入支付明细 sales_payment，并同步执行储值分账扣款、积分抵现与挂账入账
        let cashNetIncome = 0;
        let totalBalancePayFen = 0;
        let totalPointsPayFen = 0;
        let totalPointsRedeemed = 0;
        let totalCreditPayFen = 0;

        for (const p of payPlan.items) {
          if (p.payMethod === 'cash') cashNetIncome += p.amountFen;
          if (p.payMethod === 'balance') totalBalancePayFen += p.amountFen;
          if (p.payMethod === 'points') totalPointsPayFen += p.amountFen;
          if (p.payMethod === 'credit') totalCreditPayFen += p.amountFen;
        }

        if (totalPointsPayFen > 0) {
          if (!input.cart.member) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              message: '使用积分抵现支付前，请先绑定会员',
            });
          }
          totalPointsRedeemed = calcPointsNeededForFen(
            totalPointsPayFen,
            bizSettings.pointsRedeemRate,
          );
        }

        if (totalBalancePayFen > 0 && !input.cart.member) {
          throw new AppError({
            code: 'VALIDATION_ERROR',
            message: '使用会员储值支付前，请先绑定会员',
          });
        }

        if (totalCreditPayFen > 0 && !input.creditAccountId) {
          throw new AppError({
            code: 'VALIDATION_ERROR',
            message: '使用赊账/挂账收款时必须选择挂账客户',
          });
        }

        for (const p of payPlan.items) {
          const linePointsUsed =
            p.payMethod === 'points'
              ? calcPointsNeededForFen(p.amountFen, bizSettings.pointsRedeemRate)
              : null;

          txCtx.db
            .insert(schema.salesPayment)
            .values({
              orderId,
              payMethod: p.payMethod,
              amount: p.amountFen,
              tenderedAmount: p.tenderedAmountFen,
              refNo: p.refNo,
              memberId: input.cart.member?.id ?? null,
              pointsUsed: linePointsUsed,
              creditAccountId: p.payMethod === 'credit' ? (input.creditAccountId ?? null) : null,
              bizDate,
              createdAt: now,
            })
            .run();
        }

        // 12. 写入优惠明细与各商品行优惠分摊归因表，并原子核销已生效预制代金券
        for (const d of calc.discounts) {
          const insertedDisc = txCtx.db
            .insert(schema.salesOrderDiscount)
            .values({
              orderId,
              sourceType: d.sourceType,
              promotionId: d.promotionId ?? null,
              name: d.name,
              amount: d.amountFen,
              detail: d.couponCode ?? d.detail ?? null,
            })
            .returning({ id: schema.salesOrderDiscount.id })
            .get();

          if (d.lineAllocs && d.lineAllocs.length > 0) {
            for (const la of d.lineAllocs) {
              if (la.amountFen > 0) {
                txCtx.db
                  .insert(schema.salesOrderDiscountAlloc)
                  .values({
                    discountId: insertedDisc.id,
                    orderId,
                    lineNo: la.lineNo,
                    amount: la.amountFen,
                  })
                  .run();
              }
            }
          }

          if (!isPractice && d.sourceType === 'coupon' && d.couponId) {
            txCtx.db
              .update(schema.coupon)
              .set({
                status: 'used',
                usedOrderId: orderId,
                usedAt: now,
                updatedAt: now,
              })
              .where(eq(schema.coupon.id, d.couponId))
              .run();
          }
        }

        // 若支付行中选择了 coupon 支付方式且填写了预制代金券码，同步校验并核销该券
        for (const p of payPlan.items) {
          if (p.payMethod === 'coupon' && p.refNo) {
            const cpCode = p.refNo.trim().toUpperCase();
            const cpRow = txCtx.db
              .select()
              .from(schema.coupon)
              .where(eq(schema.coupon.code, cpCode))
              .get();
            if (cpRow) {
              if (cpRow.status !== 'unused') {
                throw new AppError({
                  code: 'BUSINESS_RULE_VIOLATION',
                  message: `收款代金券「${cpCode}」已被使用或已作废`,
                });
              }
              if (!isPractice) {
                txCtx.db
                  .update(schema.coupon)
                  .set({
                    status: 'used',
                    usedOrderId: orderId,
                    usedAt: now,
                    updatedAt: now,
                  })
                  .where(eq(schema.coupon.id, cpRow.id))
                  .run();
              }
            }
          }
        }

        // 13. 非练习模式下：更新会员储值/积分/消费统计与自动升级、赊账挂账、当班汇总与按日商品销售汇总表
        if (!isPractice) {
          if (input.cart.member) {
            const mRow = txCtx.db
              .select()
              .from(schema.member)
              .where(eq(schema.member.id, input.cart.member.id))
              .get();
            if (mRow) {
              let principalAfter = mRow.balancePrincipal;
              let giftAfter = mRow.balanceGift;
              let runningPoints = mRow.points;

              // 13.1 储值分账扣款与支付密码校验
              if (totalBalancePayFen > 0) {
                if (mRow.payPasswordHash) {
                  const pwdOk = Boolean(
                    input.memberPayPassword &&
                      bcrypt.compareSync(input.memberPayPassword, mRow.payPasswordHash),
                  );
                  if (!pwdOk) {
                    throw new AppError({
                      code: 'VALIDATION_ERROR',
                      message: '会员储值支付密码不正确，请核对后重试',
                    });
                  }
                }
                const split = calcStoredValueConsume({
                  principalFen: mRow.balancePrincipal,
                  giftFen: mRow.balanceGift,
                  payAmountFen: totalBalancePayFen,
                });
                principalAfter = split.principalAfterFen;
                giftAfter = split.giftAfterFen;

                txCtx.db
                  .insert(schema.memberBalanceLedger)
                  .values({
                    memberId: mRow.id,
                    bizType: 'consume',
                    bizId: orderId,
                    bizNo: orderNo,
                    principalChange: -split.principalUsedFen,
                    giftChange: -split.giftUsedFen,
                    principalAfter,
                    giftAfter,
                    terminalId: session.terminal.id,
                    operatorId: session.employee.id,
                    remark: `前台储值消费（本金 -¥${fenToYuanString(split.principalUsedFen)}，赠送金 -¥${fenToYuanString(split.giftUsedFen)}）`,
                    createdAt: now,
                  })
                  .run();
              }

              // 13.2 积分抵现扣减
              if (totalPointsRedeemed > 0) {
                if (runningPoints < totalPointsRedeemed) {
                  throw new AppError({
                    code: 'BUSINESS_RULE_VIOLATION',
                    message: `会员当前可用积分（${runningPoints}）不足以抵扣 ${totalPointsRedeemed} 积分`,
                  });
                }
                runningPoints -= totalPointsRedeemed;
                txCtx.db
                  .insert(schema.memberPointsLedger)
                  .values({
                    memberId: mRow.id,
                    bizType: 'redeem',
                    bizId: orderId,
                    bizNo: orderNo,
                    pointsChange: -totalPointsRedeemed,
                    pointsAfter: runningPoints,
                    remark: `结账积分抵现 ¥${fenToYuanString(totalPointsPayFen)}（单号 ${orderNo}）`,
                    operatorId: session.employee.id,
                    createdAt: now,
                  })
                  .run();
              }

              // 13.3 消费获赠积分
              if (pointsEarned > 0) {
                runningPoints += pointsEarned;
                txCtx.db
                  .insert(schema.memberPointsLedger)
                  .values({
                    memberId: mRow.id,
                    bizType: 'earn',
                    bizId: orderId,
                    bizNo: orderNo,
                    pointsChange: pointsEarned,
                    pointsAfter: runningPoints,
                    remark: `消费得积分（单号 ${orderNo}）`,
                    operatorId: session.employee.id,
                    createdAt: now,
                  })
                  .run();
              }

              // 13.4 累计消费与会员等级自动升级判定
              const nextTotalSpent = mRow.totalSpent + calc.payableAmountFen;
              const allLevels = txCtx.db
                .select()
                .from(schema.memberLevel)
                .orderBy(asc(schema.memberLevel.sort))
                .all();
              const nextLevelId = resolveUpgradedMemberLevel({
                currentLevelId: mRow.levelId,
                totalSpentFen: nextTotalSpent,
                points: runningPoints,
                levels: allLevels.map((l) => ({
                  id: l.id,
                  sort: l.sort,
                  upgradeSpentFen: l.upgradeSpent,
                  upgradePoints: l.upgradePoints,
                })),
              });

              txCtx.db
                .update(schema.member)
                .set({
                  levelId: nextLevelId,
                  points: runningPoints,
                  balancePrincipal: principalAfter,
                  balanceGift: giftAfter,
                  totalSpent: nextTotalSpent,
                  totalOrders: mRow.totalOrders + 1,
                  lastVisitAt: now,
                  updatedAt: now,
                })
                .where(eq(schema.member.id, mRow.id))
                .run();
            }
          }

          // 13.5 赊账 / 挂账客户欠款记账与授信额度保护
          if (totalCreditPayFen > 0 && input.creditAccountId) {
            const acc = txCtx.db
              .select()
              .from(schema.creditAccount)
              .where(eq(schema.creditAccount.id, input.creditAccountId))
              .get();
            if (!acc || acc.status !== 1) {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: '所选挂账客户不存在或已停用',
              });
            }
            const nextDebt = acc.balance + totalCreditPayFen;
            if (acc.creditLimit !== null && nextDebt > acc.creditLimit) {
              throw new AppError({
                code: 'BUSINESS_RULE_VIOLATION',
                message: `挂账金额超出客户「${acc.name}」的授信额度（限额 ¥${fenToYuanString(acc.creditLimit)}，当前欠款 ¥${fenToYuanString(acc.balance)}）`,
              });
            }
            txCtx.db
              .update(schema.creditAccount)
              .set({ balance: nextDebt, updatedAt: now })
              .where(eq(schema.creditAccount.id, acc.id))
              .run();
            txCtx.db
              .insert(schema.creditLedger)
              .values({
                creditAccountId: acc.id,
                bizType: 'sale',
                bizId: orderId,
                bizNo: orderNo,
                amountChange: totalCreditPayFen,
                balanceAfter: nextDebt,
                payMethod: 'credit',
                shiftId: shiftRow.id,
                remark: `前台赊账挂账消费（单号 ${orderNo}）`,
                createdBy: session.employee.id,
                createdAt: now,
                updatedAt: now,
              })
              .run();
            auditRepo.insert({
              action: 'pos.credit_sale',
              module: 'pos',
              targetType: 'sales_order',
              targetId: orderNo,
              afterValue: { creditAccountId: acc.id, creditAmountFen: totalCreditPayFen, nextDebt },
              operatorId: session.employee.id,
              authorizerId: creditAuthorizerId,
              terminalId: session.terminal.id,
            });
          }

          // 更新当前班次累计订单数与收款金额
          txCtx.db
            .update(schema.shift)
            .set({
              orderCount: sql`${schema.shift.orderCount} + 1`,
              salesAmount: sql`${schema.shift.salesAmount} + ${calc.payableAmountFen}`,
              cashIncome: sql`${schema.shift.cashIncome} + ${cashNetIncome}`,
              updatedAt: now,
            })
            .where(eq(schema.shift.id, shiftRow.id))
            .run();

          // 增量更新 daily_sales_summary 按日商品汇总
          const seenSkuInOrder = new Set<number>();
          for (let idx = 0; idx < calc.lines.length; idx++) {
            const l = calc.lines[idx]!;
            const lc = lineCosts[idx]!;
            const summarySkuId = l.skuId ?? 0;
            const incOrderCnt = seenSkuInOrder.has(summarySkuId) ? 0 : 1;
            seenSkuInOrder.add(summarySkuId);
            const lineDiscTotal = l.lineDiscountFen + l.allocDiscountFen;

            txCtx.db
              .insert(schema.dailySalesSummary)
              .values({
                bizDate,
                skuId: summarySkuId,
                categoryId: l.categoryId,
                brandId: l.brandId,
                saleQty: l.qtyMilli,
                saleAmount: l.finalAmountFen,
                saleCost: lc.costAmount,
                discountAmount: lineDiscTotal,
                refundQty: 0,
                refundAmount: 0,
                refundCost: 0,
                orderCount: incOrderCnt,
              })
              .onConflictDoUpdate({
                target: [schema.dailySalesSummary.bizDate, schema.dailySalesSummary.skuId],
                set: {
                  saleQty: sql`${schema.dailySalesSummary.saleQty} + ${l.qtyMilli}`,
                  saleAmount: sql`${schema.dailySalesSummary.saleAmount} + ${l.finalAmountFen}`,
                  saleCost: sql`${schema.dailySalesSummary.saleCost} + ${lc.costAmount}`,
                  discountAmount: sql`${schema.dailySalesSummary.discountAmount} + ${lineDiscTotal}`,
                  orderCount: sql`${schema.dailySalesSummary.orderCount} + ${incOrderCnt}`,
                },
              })
              .run();
          }
        }

        // 14. 若含手工改价、折扣或赠品，写入审计日志
        if (calc.manualDiscountFen > 0 || calc.lines.some((l) => l.isGift || l.manualUnitPriceFen !== null)) {
          auditRepo.insert({
            action: 'pos.checkout_with_manual_discount',
            module: 'pos',
            targetType: 'sales_order',
            targetId: orderNo,
            afterValue: {
              originalAmountFen: calc.originalAmountFen,
              manualDiscountFen: calc.manualDiscountFen,
              payableAmountFen: calc.payableAmountFen,
            },
            reason: input.cart.orderAdjustment.reason || '收银结账含改价/折扣/赠品',
            operatorId: session.employee.id,
            authorizerId,
            terminalId: session.terminal.id,
          });
        }

        // 15. 清空当前购物车持久化表
        posRepo.clearCurrentCart(session.terminal.id);

        // 15.5 局域网副机模式下：将本单原子写入本地 sync_outbox 待上传队列（主机在线秒级直传，断网自动离线暂存防丢单）
        const curPrimaryTerm = txCtx.db
          .select()
          .from(schema.posTerminal)
          .where(eq(schema.posTerminal.id, session.terminal.id))
          .get();

        if (curPrimaryTerm?.mode === 'client') {
          const clientCfg = this.lanSvc.readClientConfig();
          let creditAccName: string | null = null;
          if (totalCreditPayFen > 0 && input.creditAccountId) {
            const caRow = txCtx.db
              .select({ name: schema.creditAccount.name })
              .from(schema.creditAccount)
              .where(eq(schema.creditAccount.id, input.creditAccountId))
              .get();
            creditAccName = caRow?.name ?? null;
          }

          let authEmpCode: string | null = null;
          if (authorizerId) {
            const authEmp = txCtx.db
              .select({ code: schema.employee.code })
              .from(schema.employee)
              .where(eq(schema.employee.id, authorizerId))
              .get();
            authEmpCode = authEmp?.code ?? null;
          }

          this.lanSvc.enqueueOrderInTx(txCtx, {
            orderId,
            orderNo,
            clientCode: curPrimaryTerm.code,
            clientName: curPrimaryTerm.name,
            deviceFingerprint: clientCfg.deviceFingerprint,
            cashierCode: session.employee.code,
            authorizerCode: authEmpCode,
            memberCardNo: input.cart.member?.cardNo ?? null,
            bizDate,
            saleHour: shanghaiParts.hour,
            isPractice,
            isOfflineUpload: false,
            lineCount: calc.lineCount,
            totalQty: calc.totalQtyMilli,
            originalAmount: calc.originalAmountFen,
            promoDiscount: calc.promoDiscountFen,
            memberDiscount: calc.memberDiscountFen,
            manualDiscount: calc.manualDiscountFen,
            couponDiscount: calc.couponDiscountFen,
            roundingAmount: calc.roundingAmountFen,
            payableAmount: calc.payableAmountFen,
            paidAmount: payPlan.paidTotalTenderedFen,
            changeAmount: payPlan.changeAmountFen,
            pointsEarned,
            remark: input.cart.remark,
            createdAt: now,
            items: calc.lines.map((l) => ({
              lineNo: l.lineNo,
              skuId: l.skuId,
              productId: l.productId,
              categoryId: l.categoryId,
              brandId: l.brandId,
              barcode: l.barcode,
              productName: l.productName,
              specText: l.specText,
              unitName: l.unitName,
              itemType: l.isGift ? 'gift' : l.itemType,
              qty: l.qtyMilli,
              retailPrice: l.retailPriceFen,
              salePrice: l.effectiveUnitPriceFen,
              originalAmount: l.originalAmountFen,
              lineDiscount: l.lineDiscountFen,
              allocDiscount: l.allocDiscountFen,
              amount: l.finalAmountFen,
              isGift: l.isGift ? 1 : 0,
              earnPoints: l.earnPoints ? 1 : 0,
            })),
            payments: payPlan.items.map((p) => ({
              payMethod: p.payMethod,
              amount: p.amountFen,
              tenderedAmount: p.tenderedAmountFen,
              refNo: p.refNo,
              pointsUsed:
                p.payMethod === 'points'
                  ? calcPointsNeededForFen(p.amountFen, bizSettings.pointsRedeemRate)
                  : null,
              creditAccountName: p.payMethod === 'credit' ? creditAccName : null,
            })),
            discounts: calc.discounts.map((d) => ({
              sourceType: d.sourceType,
              promotionId: d.promotionId ?? null,
              name: d.name,
              amount: d.amountFen,
              detail: d.couponCode ?? d.detail ?? null,
              couponCode: d.couponCode ?? null,
              lineAllocs: (d.lineAllocs ?? []).map((la) => ({
                lineNo: la.lineNo,
                amount: la.amountFen,
              })),
            })),
          });
        }

        const savedOrder = txCtx.db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, orderId))
          .get()!;

        const receipt = posRepo.buildSalesReceiptByOrder({ orderId }, false)!;
        return {
          orderRow: savedOrder,
          receipt,
          hasCash: payPlan.hasCash,
          alreadyExisted: false,
        };
      },
      { ctx: this.ctx, fullSync: true },
    );

    // 事务已安全提交！刷新内存商品库存快照、触发局域网多机实时同步，并异步入队小票打印与钱箱脉冲
    if (!txResult.alreadyExisted) {
      productIndexCache.rebuild(this.ctx);
      this.lanSvc.notifyLocalBusinessCommitted('pos_checkout');
    }

    const shouldOpenDrawer =
      !txResult.alreadyExisted && txResult.hasCash && printerConfig.openDrawerOnCash;

    const printEnqueued = txResult.alreadyExisted
      ? { previewText: '', queued: false }
      : receiptPrintQueue.enqueueReceipt({
          receipt: txResult.receipt,
          printerConfig,
          openDrawer: shouldOpenDrawer,
          operatorId: session.employee.id,
        });

    return {
      orderId: txResult.orderRow.id,
      orderNo: txResult.orderRow.orderNo,
      payableAmountFen: txResult.orderRow.payableAmount,
      paidAmountFen: txResult.orderRow.paidAmount,
      changeAmountFen: txResult.orderRow.changeAmount,
      pointsEarned: txResult.orderRow.pointsEarned,
      drawerOpened: shouldOpenDrawer,
      printStatus: printEnqueued.queued ? 'queued' : 'skipped',
      printPreviewText: printEnqueued.previewText,
      receipt: txResult.receipt,
    };
  }

  // ==================== 重打小票 (F8) ====================

  async reprintReceipt(
    input: ReprintReceiptInput,
  ): Promise<{ previewText: string; receipt: SalesReceiptDTO }> {
    const { session } = sessionManager.requirePermission('pos.reprint');
    const posRepo = new PosRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);

    const receipt = input.orderNo?.trim()
      ? posRepo.buildSalesReceiptByOrder({ orderNo: input.orderNo.trim() }, true)
      : posRepo.buildSalesReceiptByOrder({ latestOnTerminalId: session.terminal.id }, true);

    if (!receipt) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: input.orderNo ? `未找到订单号「${input.orderNo}」` : '本台收银机暂无历史订单可重打',
      });
    }

    // 递增订单重打计数
    this.ctx.db
      .update(schema.salesOrder)
      .set({
        printCount: sql`${schema.salesOrder.printCount} + 1`,
        updatedAt: Date.now(),
      })
      .where(and(eq(schema.salesOrder.id, receipt.orderId)))
      .run();

    const printerConfig = settingRepo.getPrinterConfig(0);
    const printed = await receiptPrintQueue.printImmediately({
      receipt,
      printerConfig,
      openDrawer: false, // 重打小票不弹钱箱
      operatorId: session.employee.id,
    });

    return {
      previewText: printed.previewText,
      receipt,
    };
  }
}
