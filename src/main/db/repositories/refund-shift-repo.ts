/**
 * 第 4 阶段：退货退款、交接班实时对账、营业日结与后台销售/退货/班次单据查询 Repository
 */

import { and, asc, desc, eq, inArray, like, or, sql } from 'drizzle-orm';
import { calcShiftCashReconciliation } from '@shared/pricing/refund-shift-calc';
import type { PaginatedResult } from '@shared/types/domain';
import type {
  DailySettlementPreviewDTO,
  PaymentMethodSummaryItem,
  RefundableOrderDTO,
  RefundOrderListItemDTO,
  RefundReceiptDTO,
  RefundStockMode,
  RefundType,
  SalesOrderListItemDTO,
  ShiftOverviewDTO,
  ShiftRecordListItemDTO,
} from '@shared/types/refund-shift';
import type { QueryBizDocsInput } from '@shared/validation/refund-shift-schemas';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';

export class RefundShiftRepository {
  constructor(private readonly db: DrizzleDb) {}

  /** 计算两个 YYYY-MM-DD 营业日之间相差的自然天数 */
  static diffBizDays(laterBizDate: string, earlierBizDate: string): number {
    const t1 = Date.parse(`${laterBizDate}T00:00:00Z`);
    const t0 = Date.parse(`${earlierBizDate}T00:00:00Z`);
    if (Number.isNaN(t1) || Number.isNaN(t0)) return 0;
    return Math.max(0, Math.round((t1 - t0) / 86_400_000));
  }

  /** 按订单号或订单 ID 查询可退货的原销售订单详情 */
  getRefundableOrder(
    criteria: { orderNo?: string; orderId?: string },
    currentBizDate: string,
    refundMaxDays: number,
  ): RefundableOrderDTO | null {
    const orderRow = criteria.orderId
      ? this.db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, criteria.orderId))
          .get()
      : criteria.orderNo
        ? this.db
            .select()
            .from(schema.salesOrder)
            .where(eq(schema.salesOrder.orderNo, criteria.orderNo))
            .get()
        : undefined;

    if (!orderRow) return null;

    const cashierRow = this.db
      .select({ name: schema.employee.name })
      .from(schema.employee)
      .where(eq(schema.employee.id, orderRow.cashierId))
      .get();

    const termRow = this.db
      .select({ code: schema.posTerminal.code })
      .from(schema.posTerminal)
      .where(eq(schema.posTerminal.id, orderRow.terminalId))
      .get();

    let memberName: string | null = null;
    let memberCardNo: string | null = null;
    if (orderRow.memberId) {
      const mRow = this.db
        .select({ name: schema.member.name, cardNo: schema.member.cardNo })
        .from(schema.member)
        .where(eq(schema.member.id, orderRow.memberId))
        .get();
      if (mRow) {
        memberName = mRow.name || '会员顾客';
        memberCardNo = mRow.cardNo;
      }
    }

    const items = this.db
      .select()
      .from(schema.salesOrderItem)
      .where(eq(schema.salesOrderItem.orderId, orderRow.id))
      .orderBy(asc(schema.salesOrderItem.lineNo))
      .all();

    const payRows = this.db
      .select({
        sp: schema.salesPayment,
        methodName: schema.payMethod.name,
      })
      .from(schema.salesPayment)
      .leftJoin(schema.payMethod, eq(schema.salesPayment.payMethod, schema.payMethod.code))
      .where(eq(schema.salesPayment.orderId, orderRow.id))
      .all();

    const daysSinceOrder = RefundShiftRepository.diffBizDays(currentBizDate, orderRow.bizDate);
    const isOverdue = refundMaxDays > 0 && daysSinceOrder > refundMaxDays;

    return {
      orderId: orderRow.id,
      orderNo: orderRow.orderNo,
      bizDate: orderRow.bizDate,
      createdAt: orderRow.createdAt,
      cashierName: cashierRow?.name ?? '-',
      terminalCode: termRow?.code ?? '01',
      status: orderRow.status as RefundableOrderDTO['status'],
      isPractice: orderRow.isPractice === 1,
      memberId: orderRow.memberId,
      memberName,
      memberCardNo,
      payableAmountFen: orderRow.payableAmount,
      refundedAmountFen: orderRow.refundedAmount,
      remainingRefundableAmountFen: Math.max(0, orderRow.payableAmount - orderRow.refundedAmount),
      roundingAmountFen: orderRow.roundingAmount,
      pointsEarned: orderRow.pointsEarned,
      isOverdue,
      daysSinceOrder,
      payments: payRows.map((p) => ({
        payMethod: p.sp.payMethod,
        methodName: p.methodName ?? p.sp.payMethod,
        amountFen: p.sp.amount,
      })),
      items: items.map((it) => ({
        originItemId: it.id,
        lineNo: it.lineNo,
        skuId: it.skuId,
        barcode: it.barcode,
        productName: it.productName,
        specText: it.specText,
        unitName: it.unitName,
        isWeighted: it.itemType === 'weighted',
        isGift: it.isGift === 1,
        originQtyMilli: it.qty,
        refundedQtyMilli: it.refundedQty,
        remainingQtyMilli: Math.max(0, it.qty - it.refundedQty),
        salePriceFen: it.salePrice,
        originAmountFen: it.amount,
        refundedAmountFen: it.refundedAmount,
        unitCostFen: it.unitCost,
      })),
    };
  }

  /** 组装退货单小票数据包 */
  buildRefundReceipt(
    criteria: { refundId?: string; refundNo?: string; latestOnTerminalId?: number },
    isReprint = false,
  ): RefundReceiptDTO | null {
    const refundRow = criteria.refundId
      ? this.db
          .select()
          .from(schema.refundOrder)
          .where(eq(schema.refundOrder.id, criteria.refundId))
          .get()
      : criteria.refundNo
        ? this.db
            .select()
            .from(schema.refundOrder)
            .where(eq(schema.refundOrder.refundNo, criteria.refundNo))
            .get()
        : criteria.latestOnTerminalId
          ? this.db
              .select()
              .from(schema.refundOrder)
              .where(eq(schema.refundOrder.terminalId, criteria.latestOnTerminalId))
              .orderBy(desc(schema.refundOrder.createdAt))
              .get()
          : undefined;

    if (!refundRow) return null;

    const storeRow = this.db.select().from(schema.store).where(eq(schema.store.id, 1)).get()!;
    const termRow = this.db
      .select()
      .from(schema.posTerminal)
      .where(eq(schema.posTerminal.id, refundRow.terminalId))
      .get()!;
    const cashierRow = this.db
      .select()
      .from(schema.employee)
      .where(eq(schema.employee.id, refundRow.cashierId))
      .get()!;

    let authorizerName: string | null = null;
    if (refundRow.authorizerId) {
      const authRow = this.db
        .select({ name: schema.employee.name })
        .from(schema.employee)
        .where(eq(schema.employee.id, refundRow.authorizerId))
        .get();
      authorizerName = authRow?.name ?? null;
    }

    const itemRows = this.db
      .select({
        roi: schema.refundOrderItem,
        prodType: schema.product.productType,
      })
      .from(schema.refundOrderItem)
      .leftJoin(schema.productSku, eq(schema.refundOrderItem.skuId, schema.productSku.id))
      .leftJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(eq(schema.refundOrderItem.refundId, refundRow.id))
      .orderBy(asc(schema.refundOrderItem.lineNo))
      .all();

    const payRows = this.db
      .select({
        rp: schema.refundPayment,
        methodName: schema.payMethod.name,
      })
      .from(schema.refundPayment)
      .leftJoin(schema.payMethod, eq(schema.refundPayment.payMethod, schema.payMethod.code))
      .where(eq(schema.refundPayment.refundId, refundRow.id))
      .all();

    return {
      refundId: refundRow.id,
      refundNo: refundRow.refundNo,
      type: refundRow.type as RefundType,
      originOrderNo: refundRow.originOrderNo,
      storeName: storeRow.name,
      terminalCode: termRow.code,
      cashierName: cashierRow.name,
      authorizerName,
      createdAt: refundRow.createdAt,
      isReprint,
      isPractice: refundRow.isPractice === 1,
      stockMode: refundRow.stockMode as RefundStockMode,
      reason: refundRow.reason,
      lines: itemRows.map((it) => ({
        lineNo: it.roi.lineNo,
        name: it.roi.specText ? `${it.roi.productName}(${it.roi.specText})` : it.roi.productName,
        barcode: it.roi.barcode,
        isWeighted: it.prodType === 'weighted',
        qtyMilli: it.roi.qty,
        amountFen: it.roi.amount,
      })),
      totalRefundAmountFen: refundRow.refundAmount,
      pointsDeducted: refundRow.pointsDeducted,
      payments: payRows.map((p) => ({
        methodName: p.methodName ?? p.rp.payMethod,
        amountFen: p.rp.amount,
      })),
    };
  }

  /**
   * 实时精准聚合指定班次的对账总览（直接从原始非练习销售单/退货单/支付明细聚合，确保100%零偏差）
   */
  buildShiftOverview(shiftId: string): ShiftOverviewDTO | null {
    const shiftRow = this.db
      .select({
        s: schema.shift,
        terminalCode: schema.posTerminal.code,
        cashierCode: schema.employee.code,
        cashierName: schema.employee.name,
      })
      .from(schema.shift)
      .innerJoin(schema.posTerminal, eq(schema.shift.terminalId, schema.posTerminal.id))
      .innerJoin(schema.employee, eq(schema.shift.cashierId, schema.employee.id))
      .where(eq(schema.shift.id, shiftId))
      .get();

    if (!shiftRow) return null;

    // 1. 非练习销售单聚合
    const salesAgg = this.db
      .select({
        cnt: sql<number>`count(*)`,
        totalPayable: sql<number>`coalesce(sum(${schema.salesOrder.payableAmount}), 0)`,
      })
      .from(schema.salesOrder)
      .where(
        and(eq(schema.salesOrder.shiftId, shiftId), eq(schema.salesOrder.isPractice, 0)),
      )
      .get();

    // 2. 非练习退货单聚合
    const refundAgg = this.db
      .select({
        cnt: sql<number>`count(*)`,
        totalRefund: sql<number>`coalesce(sum(${schema.refundOrder.refundAmount}), 0)`,
      })
      .from(schema.refundOrder)
      .where(
        and(eq(schema.refundOrder.shiftId, shiftId), eq(schema.refundOrder.isPractice, 0)),
      )
      .get();

    // 3. 会员充值/退储值聚合（兼容第 6 阶段储值接入）
    const rechargeRows = this.db
      .select({
        type: schema.memberRecharge.type,
        payMethod: schema.memberRecharge.payMethod,
        amt: sql<number>`coalesce(sum(${schema.memberRecharge.principalAmount}), 0)`,
      })
      .from(schema.memberRecharge)
      .where(eq(schema.memberRecharge.shiftId, shiftId))
      .groupBy(schema.memberRecharge.type, schema.memberRecharge.payMethod)
      .all();

    // 4. 支付方式维度销售收款聚合
    const salesPayRows = this.db
      .select({
        payMethod: schema.salesPayment.payMethod,
        amt: sql<number>`coalesce(sum(${schema.salesPayment.amount}), 0)`,
      })
      .from(schema.salesPayment)
      .innerJoin(schema.salesOrder, eq(schema.salesPayment.orderId, schema.salesOrder.id))
      .where(
        and(eq(schema.salesOrder.shiftId, shiftId), eq(schema.salesOrder.isPractice, 0)),
      )
      .groupBy(schema.salesPayment.payMethod)
      .all();

    // 5. 支付方式维度退货退款聚合
    const refundPayRows = this.db
      .select({
        payMethod: schema.refundPayment.payMethod,
        amt: sql<number>`coalesce(sum(${schema.refundPayment.amount}), 0)`,
      })
      .from(schema.refundPayment)
      .innerJoin(schema.refundOrder, eq(schema.refundPayment.refundId, schema.refundOrder.id))
      .where(
        and(eq(schema.refundOrder.shiftId, shiftId), eq(schema.refundOrder.isPractice, 0)),
      )
      .groupBy(schema.refundPayment.payMethod)
      .all();

    const methodDict = this.db
      .select()
      .from(schema.payMethod)
      .orderBy(asc(schema.payMethod.sort))
      .all();

    const salesMap = new Map<string, number>();
    for (const r of salesPayRows) salesMap.set(r.payMethod, Number(r.amt ?? 0));

    const refundMap = new Map<string, number>();
    for (const r of refundPayRows) refundMap.set(r.payMethod, Number(r.amt ?? 0));

    const rechargeMap = new Map<string, number>();
    let totalRechargeNetFen = 0;
    for (const r of rechargeRows) {
      const val = Number(r.amt ?? 0) * (r.type === 'refund' ? -1 : 1);
      rechargeMap.set(r.payMethod, (rechargeMap.get(r.payMethod) ?? 0) + val);
      totalRechargeNetFen += val;
    }

    const paymentSummaries: PaymentMethodSummaryItem[] = [];
    for (const pm of methodDict) {
      const sAmt = salesMap.get(pm.code) ?? 0;
      const rAmt = refundMap.get(pm.code) ?? 0;
      const rcAmt = rechargeMap.get(pm.code) ?? 0;
      const isBaseChannel = pm.kind === 'cash' || pm.kind === 'record';
      if (isBaseChannel || sAmt !== 0 || rAmt !== 0 || rcAmt !== 0) {
        paymentSummaries.push({
          payMethod: pm.code,
          methodName: pm.name,
          salesAmountFen: sAmt,
          refundAmountFen: rAmt,
          rechargeAmountFen: rcAmt,
          netAmountFen: sAmt + rcAmt - rAmt,
        });
      }
    }

    const cashSalesFen = salesMap.get('cash') ?? 0;
    const cashRefundFen = refundMap.get('cash') ?? 0;
    const cashRechargeFen = rechargeMap.get('cash') ?? 0;
    const recon = calcShiftCashReconciliation({
      openingCashFen: shiftRow.s.openingCash,
      cashSalesFen,
      cashRechargeFen,
      cashRefundFen,
      countedCashFen: shiftRow.s.countedCash ?? 0,
    });

    const orderCount = Number(salesAgg?.cnt ?? 0);
    const salesAmountFen = Number(salesAgg?.totalPayable ?? 0);
    const refundCount = Number(refundAgg?.cnt ?? 0);
    const refundAmountFen = Number(refundAgg?.totalRefund ?? 0);

    // 6. 当班最近 30 笔订单（含练习单标记，方便收银员点选重打或按原单退货）
    const recentOrderRows = this.db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.shiftId, shiftId))
      .orderBy(desc(schema.salesOrder.createdAt))
      .limit(30)
      .all();

    const methodNameMap = new Map(methodDict.map((m) => [m.code, m.name]));
    const recentOrderIds = recentOrderRows.map((o) => o.id);
    const orderPayLabelMap = new Map<string, string[]>();
    if (recentOrderIds.length > 0) {
      const recentPays = this.db
        .select()
        .from(schema.salesPayment)
        .where(inArray(schema.salesPayment.orderId, recentOrderIds))
        .all();
      for (const p of recentPays) {
        const arr = orderPayLabelMap.get(p.orderId) ?? [];
        arr.push(methodNameMap.get(p.payMethod) ?? p.payMethod);
        orderPayLabelMap.set(p.orderId, arr);
      }
    }

    // 7. 当班最近 20 笔退货记录
    const recentRefundRows = this.db
      .select()
      .from(schema.refundOrder)
      .where(eq(schema.refundOrder.shiftId, shiftId))
      .orderBy(desc(schema.refundOrder.createdAt))
      .limit(20)
      .all();

    return {
      shiftId: shiftRow.s.id,
      shiftNo: shiftRow.s.shiftNo,
      terminalCode: shiftRow.terminalCode,
      cashierCode: shiftRow.cashierCode,
      cashierName: shiftRow.cashierName,
      bizDate: shiftRow.s.bizDate,
      startAt: shiftRow.s.startAt,
      endAt: shiftRow.s.endAt,
      status: shiftRow.s.status as 'open' | 'closed',
      openingCashFen: shiftRow.s.openingCash,
      orderCount,
      salesAmountFen,
      refundCount,
      refundAmountFen,
      netSalesAmountFen: salesAmountFen - refundAmountFen,
      rechargeAmountFen: totalRechargeNetFen,
      cashSalesFen,
      cashRefundFen,
      expectedCashFen: recon.expectedCashFen,
      countedCashFen: shiftRow.s.countedCash,
      cashDiffFen: shiftRow.s.cashDiff,
      paymentSummaries,
      recentOrders: recentOrderRows.map((o) => ({
        orderId: o.id,
        orderNo: o.orderNo,
        createdAt: o.createdAt,
        lineCount: o.lineCount,
        payableAmountFen: o.payableAmount,
        refundedAmountFen: o.refundedAmount,
        status: o.status,
        isPractice: o.isPractice === 1,
        paySummary: Array.from(new Set(orderPayLabelMap.get(o.id) ?? [])).join('+') || '-',
      })),
      recentRefunds: recentRefundRows.map((r) => ({
        refundId: r.id,
        refundNo: r.refundNo,
        originOrderNo: r.originOrderNo,
        createdAt: r.createdAt,
        refundAmountFen: r.refundAmount,
        stockMode: r.stockMode as RefundStockMode,
        reason: r.reason,
      })),
    };
  }

  /**
   * 聚合指定营业日的日结预览数据
   */
  buildDailySettlementPreview(
    bizDate: string,
    canViewProfit: boolean,
  ): DailySettlementPreviewDTO & { rawCostAmountFen: number; rawGrossProfitFen: number } {
    const existingSettled = this.db
      .select()
      .from(schema.dailySettlement)
      .where(eq(schema.dailySettlement.bizDate, bizDate))
      .get();

    const shiftRows = this.db
      .select()
      .from(schema.shift)
      .where(eq(schema.shift.bizDate, bizDate))
      .all();

    const openShiftCount = shiftRows.filter((s) => s.status === 'open').length;
    const closedShiftCount = shiftRows.filter((s) => s.status === 'closed').length;
    const cashDiffFen = shiftRows
      .filter((s) => s.status === 'closed')
      .reduce((acc, s) => acc + (s.cashDiff ?? 0), 0);

    const salesAgg = this.db
      .select({
        cnt: sql<number>`count(*)`,
        payable: sql<number>`coalesce(sum(${schema.salesOrder.payableAmount}), 0)`,
        cost: sql<number>`coalesce(sum(${schema.salesOrder.costAmount}), 0)`,
        disc: sql<number>`coalesce(sum(${schema.salesOrder.promoDiscount} + ${schema.salesOrder.memberDiscount} + ${schema.salesOrder.manualDiscount} + ${schema.salesOrder.couponDiscount}), 0)`,
        rounding: sql<number>`coalesce(sum(${schema.salesOrder.roundingAmount}), 0)`,
      })
      .from(schema.salesOrder)
      .where(and(eq(schema.salesOrder.bizDate, bizDate), eq(schema.salesOrder.isPractice, 0)))
      .get();

    const refundAgg = this.db
      .select({
        refundAmt: sql<number>`coalesce(sum(${schema.refundOrder.refundAmount}), 0)`,
        restockedCost: sql<number>`coalesce(sum(case when ${schema.refundOrder.stockMode} = 'restock' then ${schema.refundOrder.costAmount} else 0 end), 0)`,
      })
      .from(schema.refundOrder)
      .where(and(eq(schema.refundOrder.bizDate, bizDate), eq(schema.refundOrder.isPractice, 0)))
      .get();

    const rechargeRows = this.db
      .select({
        type: schema.memberRecharge.type,
        payMethod: schema.memberRecharge.payMethod,
        amt: sql<number>`coalesce(sum(${schema.memberRecharge.principalAmount}), 0)`,
      })
      .from(schema.memberRecharge)
      .where(eq(schema.memberRecharge.bizDate, bizDate))
      .groupBy(schema.memberRecharge.type, schema.memberRecharge.payMethod)
      .all();

    const salesPayRows = this.db
      .select({
        payMethod: schema.salesPayment.payMethod,
        amt: sql<number>`coalesce(sum(${schema.salesPayment.amount}), 0)`,
      })
      .from(schema.salesPayment)
      .innerJoin(schema.salesOrder, eq(schema.salesPayment.orderId, schema.salesOrder.id))
      .where(and(eq(schema.salesOrder.bizDate, bizDate), eq(schema.salesOrder.isPractice, 0)))
      .groupBy(schema.salesPayment.payMethod)
      .all();

    const refundPayRows = this.db
      .select({
        payMethod: schema.refundPayment.payMethod,
        amt: sql<number>`coalesce(sum(${schema.refundPayment.amount}), 0)`,
      })
      .from(schema.refundPayment)
      .innerJoin(schema.refundOrder, eq(schema.refundPayment.refundId, schema.refundOrder.id))
      .where(and(eq(schema.refundOrder.bizDate, bizDate), eq(schema.refundOrder.isPractice, 0)))
      .groupBy(schema.refundPayment.payMethod)
      .all();

    const methodDict = this.db
      .select()
      .from(schema.payMethod)
      .orderBy(asc(schema.payMethod.sort))
      .all();

    const salesMap = new Map(salesPayRows.map((r) => [r.payMethod, Number(r.amt ?? 0)]));
    const refundMap = new Map(refundPayRows.map((r) => [r.payMethod, Number(r.amt ?? 0)]));
    const rechargeMap = new Map<string, number>();
    let rechargeAmountFen = 0;
    for (const r of rechargeRows) {
      const val = Number(r.amt ?? 0) * (r.type === 'refund' ? -1 : 1);
      rechargeMap.set(r.payMethod, (rechargeMap.get(r.payMethod) ?? 0) + val);
      rechargeAmountFen += val;
    }

    const paymentSummaries: PaymentMethodSummaryItem[] = [];
    for (const pm of methodDict) {
      const sAmt = salesMap.get(pm.code) ?? 0;
      const rAmt = refundMap.get(pm.code) ?? 0;
      const rcAmt = rechargeMap.get(pm.code) ?? 0;
      if (pm.kind === 'cash' || pm.kind === 'record' || sAmt !== 0 || rAmt !== 0 || rcAmt !== 0) {
        paymentSummaries.push({
          payMethod: pm.code,
          methodName: pm.name,
          salesAmountFen: sAmt,
          refundAmountFen: rAmt,
          rechargeAmountFen: rcAmt,
          netAmountFen: sAmt + rcAmt - rAmt,
        });
      }
    }

    const orderCount = Number(salesAgg?.cnt ?? 0);
    const salesAmountFen = Number(salesAgg?.payable ?? 0);
    const refundAmountFen = Number(refundAgg?.refundAmt ?? 0);
    const netAmountFen = salesAmountFen - refundAmountFen;
    const rawCostAmountFen = Math.max(
      0,
      Number(salesAgg?.cost ?? 0) - Number(refundAgg?.restockedCost ?? 0),
    );
    const rawGrossProfitFen = netAmountFen - rawCostAmountFen;

    return {
      bizDate,
      alreadySettled: Boolean(existingSettled),
      openShiftCount,
      closedShiftCount,
      orderCount,
      salesAmountFen,
      refundAmountFen,
      netAmountFen,
      discountAmountFen: Number(salesAgg?.disc ?? 0),
      roundingAmountFen: Number(salesAgg?.rounding ?? 0),
      costAmountFen: canViewProfit ? rawCostAmountFen : null,
      grossProfitFen: canViewProfit ? rawGrossProfitFen : null,
      rechargeAmountFen,
      cashDiffFen,
      paymentSummaries,
      rawCostAmountFen,
      rawGrossProfitFen,
    };
  }

  // ==================== 后台销售单 / 退货单 / 交接班记录分页查询 ====================

  querySalesOrders(input: QueryBizDocsInput): PaginatedResult<SalesOrderListItemDTO> {
    const conds = [];
    if (!input.includePractice) {
      conds.push(eq(schema.salesOrder.isPractice, 0));
    }
    if (input.bizDate) {
      conds.push(eq(schema.salesOrder.bizDate, input.bizDate));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      conds.push(or(like(schema.salesOrder.orderNo, kw), like(schema.salesOrder.remark, kw))!);
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;

    const countRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.salesOrder)
      .where(whereClause)
      .get();
    const total = Number(countRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.db
      .select({
        so: schema.salesOrder,
        terminalCode: schema.posTerminal.code,
        cashierName: schema.employee.name,
        memberName: schema.member.name,
      })
      .from(schema.salesOrder)
      .innerJoin(schema.posTerminal, eq(schema.salesOrder.terminalId, schema.posTerminal.id))
      .innerJoin(schema.employee, eq(schema.salesOrder.cashierId, schema.employee.id))
      .leftJoin(schema.member, eq(schema.salesOrder.memberId, schema.member.id))
      .where(whereClause)
      .orderBy(desc(schema.salesOrder.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    return {
      items: rows.map((r) => ({
        id: r.so.id,
        orderNo: r.so.orderNo,
        bizDate: r.so.bizDate,
        terminalCode: r.terminalCode,
        cashierName: r.cashierName,
        memberName: r.memberName ?? null,
        lineCount: r.so.lineCount,
        originalAmountFen: r.so.originalAmount,
        payableAmountFen: r.so.payableAmount,
        refundedAmountFen: r.so.refundedAmount,
        status: r.so.status,
        isPractice: r.so.isPractice === 1,
        printCount: r.so.printCount,
        createdAt: r.so.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  queryRefundOrders(input: QueryBizDocsInput): PaginatedResult<RefundOrderListItemDTO> {
    const conds = [];
    if (!input.includePractice) {
      conds.push(eq(schema.refundOrder.isPractice, 0));
    }
    if (input.bizDate) {
      conds.push(eq(schema.refundOrder.bizDate, input.bizDate));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      conds.push(
        or(
          like(schema.refundOrder.refundNo, kw),
          like(schema.refundOrder.originOrderNo, kw),
          like(schema.refundOrder.reason, kw),
        )!,
      );
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const countRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.refundOrder)
      .where(whereClause)
      .get();
    const total = Number(countRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.db
      .select({
        ro: schema.refundOrder,
        terminalCode: schema.posTerminal.code,
        cashierName: schema.employee.name,
      })
      .from(schema.refundOrder)
      .innerJoin(schema.posTerminal, eq(schema.refundOrder.terminalId, schema.posTerminal.id))
      .innerJoin(schema.employee, eq(schema.refundOrder.cashierId, schema.employee.id))
      .where(whereClause)
      .orderBy(desc(schema.refundOrder.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const authIds = Array.from(
      new Set(rows.map((r) => r.ro.authorizerId).filter((id): id is number => id !== null)),
    );
    const authMap = new Map<number, string>();
    if (authIds.length > 0) {
      const authRows = this.db
        .select({ id: schema.employee.id, name: schema.employee.name })
        .from(schema.employee)
        .where(inArray(schema.employee.id, authIds))
        .all();
      for (const a of authRows) authMap.set(a.id, a.name);
    }

    return {
      items: rows.map((r) => ({
        id: r.ro.id,
        refundNo: r.ro.refundNo,
        type: r.ro.type as RefundType,
        originOrderNo: r.ro.originOrderNo,
        bizDate: r.ro.bizDate,
        terminalCode: r.terminalCode,
        cashierName: r.cashierName,
        authorizerName: r.ro.authorizerId ? (authMap.get(r.ro.authorizerId) ?? null) : null,
        refundAmountFen: r.ro.refundAmount,
        stockMode: r.ro.stockMode as RefundStockMode,
        reason: r.ro.reason,
        isPractice: r.ro.isPractice === 1,
        createdAt: r.ro.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  queryShiftHistory(input: QueryBizDocsInput): PaginatedResult<ShiftRecordListItemDTO> {
    const conds = [];
    if (input.bizDate) {
      conds.push(eq(schema.shift.bizDate, input.bizDate));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      conds.push(or(like(schema.shift.shiftNo, kw), like(schema.shift.remark, kw))!);
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const countRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.shift)
      .where(whereClause)
      .get();
    const total = Number(countRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.db
      .select({
        s: schema.shift,
        terminalCode: schema.posTerminal.code,
        cashierName: schema.employee.name,
      })
      .from(schema.shift)
      .innerJoin(schema.posTerminal, eq(schema.shift.terminalId, schema.posTerminal.id))
      .innerJoin(schema.employee, eq(schema.shift.cashierId, schema.employee.id))
      .where(whereClause)
      .orderBy(desc(schema.shift.startAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    return {
      items: rows.map((r) => {
        // 对进行中的班次实时计算当前订单/退货与应有现金
        if (r.s.status === 'open') {
          const live = this.buildShiftOverview(r.s.id);
          if (live) {
            return {
              id: r.s.id,
              shiftNo: r.s.shiftNo,
              bizDate: r.s.bizDate,
              terminalCode: r.terminalCode,
              cashierName: r.cashierName,
              startAt: r.s.startAt,
              endAt: null,
              status: 'open',
              openingCashFen: r.s.openingCash,
              orderCount: live.orderCount,
              salesAmountFen: live.salesAmountFen,
              refundCount: live.refundCount,
              refundAmountFen: live.refundAmountFen,
              expectedCashFen: live.expectedCashFen,
              countedCashFen: null,
              cashDiffFen: null,
              settled: Boolean(r.s.dailySettlementId),
            };
          }
        }
        return {
          id: r.s.id,
          shiftNo: r.s.shiftNo,
          bizDate: r.s.bizDate,
          terminalCode: r.terminalCode,
          cashierName: r.cashierName,
          startAt: r.s.startAt,
          endAt: r.s.endAt,
          status: r.s.status as 'open' | 'closed',
          openingCashFen: r.s.openingCash,
          orderCount: r.s.orderCount,
          salesAmountFen: r.s.salesAmount,
          refundCount: r.s.refundCount,
          refundAmountFen: r.s.refundAmount,
          expectedCashFen: r.s.expectedCash,
          countedCashFen: r.s.countedCash,
          cashDiffFen: r.s.cashDiff,
          settled: Boolean(r.s.dailySettlementId),
        };
      }),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }
}
