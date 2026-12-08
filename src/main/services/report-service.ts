/**
 * 第 8 阶段：报表中心、营业概况仪表盘、5 重交叉对账自检与 Excel 导出核心 Service
 *
 * 性能与安全设计：
 * 1. 无收银员/终端机特定过滤时，商品排行、分类销售与商品毛利自动走 `daily_sales_summary` 预聚合表，百万级明细秒级响应；
 * 2. 严格执行后端 RBAC 成本/毛利物理脱敏：无 `report.profit.view` 权限的账号所有成本、毛利、毛利率字段一律返回 `null`，直接访问毛利报表返回 `PERMISSION_DENIED`；
 * 3. 内置 5 重报表与原始明细交叉对账引擎（订单 vs 支付、退单 vs 退付、行合计-抹零 vs 应收、按日汇总表 vs 原始行、进销存期初+入-出 vs 期末）。
 */

import ExcelJS from 'exceljs';
import { AppError } from '@shared/errors';
import { fenToYuanString, milliToQtyString } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import {
  bpToPercentString,
  calcAvgTicketFen,
  calcGrossMarginBp,
  calcGrowthBp,
  calcShareBpList,
  computeComparisonPeriods,
  computeJxcClosingAndCheck,
  diffYmdDaysInclusive,
  enumerateDateRange,
  shiftYmdDate,
} from '@shared/pricing/report-calc';
import type {
  CashierPerformanceReportDTO,
  CashierPerformanceRowDTO,
  CategorySalesReportDTO,
  CategorySalesRowDTO,
  DailySettlementRowDTO,
  DashboardReportDTO,
  GrossProfitReportDTO,
  GrossProfitRowDTO,
  HourlySalesPointDTO,
  InventoryJxcReportDTO,
  JxcSummaryRowDTO,
  MemberReportDTO,
  PayMethodShareDTO,
  PaymentSummaryReportDTO,
  ProductRankingReportDTO,
  ProductRankingRowDTO,
  PromotionEffectReportDTO,
  PromotionEffectRowDTO,
  RefundAnalysisReportDTO,
  ReportCrossCheckDTO,
  ReportFilterMetaDTO,
  ReportFilterOptionsDTO,
  SalesDetailOrderRowDTO,
  SalesDetailReportDTO,
  ShiftAndSettlementReportDTO,
  ShiftReportRowDTO,
  SlowMovingProductRowDTO,
  TrendPointDTO,
} from '@shared/types/report';
import { computeBizDate, formatDateTime } from '@shared/utils/biz-date';
import type {
  BaseReportFilterInput,
  ExportReportExcelInput,
  QueryDashboardInput,
  QueryGrossProfitReportInput,
  QueryInventoryJxcReportInput,
  QueryProductRankingInput,
  QuerySalesDetailReportInput,
} from '@shared/validation/report-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext } from '../db/client';
import { SettingRepository } from '../db/repositories/setting-repo';

const REFUND_REASON_LABELS: Record<string, string> = {
  customer_return: '顾客无理由退换',
  quality_issue: '商品质量/包装破损',
  wrong_item: '顾客买错/收银扫错',
  near_expiry: '临期或保质期问题',
  price_dispute: '价格/促销优惠异议',
  manual_refund: '无原单授权退货',
  other: '其他原因',
};

/** 将 YYYY-MM-DD (Asia/Shanghai) 起止日期转换为闭区间毫秒时间戳 [startMs, endMs] */
function ymdRangeToEpochMs(startDate: string, endDate: string): { startMs: number; endMs: number } {
  const startMs = new Date(`${startDate}T00:00:00.000+08:00`).getTime();
  const endMs = new Date(`${endDate}T23:59:59.999+08:00`).getTime();
  return { startMs, endMs };
}

export class ReportService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  private checkCanViewProfit(): boolean {
    const session = sessionManager.requireActiveSession();
    return hasPermission(session.permissions, 'report.profit.view', session.isOwner);
  }

  private buildMeta(filter: BaseReportFilterInput, canViewProfit: boolean): ReportFilterMetaDTO {
    return {
      startDate: filter.startDate,
      endDate: filter.endDate,
      cashierId: filter.cashierId ?? null,
      terminalId: filter.terminalId ?? null,
      categoryId: filter.categoryId ?? null,
      canViewProfit,
    };
  }

  /** 若传入了父级分类 ID，递归展开包含其全部子孙分类的 ID 列表 */
  private expandCategoryIds(categoryId: number | null | undefined): number[] | null {
    if (!categoryId) return null;
    const allCats = this.ctx.sqlite
      .prepare('SELECT id, parent_id AS parentId FROM category WHERE deleted_at IS NULL')
      .all() as Array<{ id: number; parentId: number | null }>;

    const childrenMap = new Map<number, number[]>();
    for (const c of allCats) {
      if (c.parentId !== null) {
        const list = childrenMap.get(c.parentId);
        if (list) list.push(c.id);
        else childrenMap.set(c.parentId, [c.id]);
      }
    }

    const res = new Set<number>();
    const queue = [categoryId];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      if (res.has(cur)) continue;
      res.add(cur);
      const kids = childrenMap.get(cur);
      if (kids) {
        for (const k of kids) queue.push(k);
      }
    }
    return Array.from(res);
  }

  /** 获取收银员与终端机筛选选项字典 */
  getFilterOptions(): ReportFilterOptionsDTO {
    sessionManager.requirePermission('admin.access');
    const cashiers = this.ctx.sqlite
      .prepare('SELECT id, code, name FROM employee WHERE deleted_at IS NULL ORDER BY code ASC')
      .all() as Array<{ id: number; code: string; name: string }>;

    const terminals = this.ctx.sqlite
      .prepare('SELECT id, code, name FROM pos_terminal ORDER BY code ASC')
      .all() as Array<{ id: number; code: string; name: string }>;

    return { cashiers, terminals };
  }

  // ==================== 5 重报表与明细交叉对账引擎 ====================

  getCrossCheck(filter: BaseReportFilterInput): ReportCrossCheckDTO {
    sessionManager.requireActiveSession();
    const { startDate, endDate } = filter;

    // 校验 1：区间销售订单应收合计 === 销售收款明细净额合计
    const soPayableRow = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(payable_amount), 0) AS totalPayable,
                COALESCE(SUM(rounding_amount), 0) AS totalRounding
         FROM sales_order
         WHERE is_practice = 0 AND biz_date >= ? AND biz_date <= ?`,
      )
      .get(startDate, endDate) as { totalPayable: number; totalRounding: number };

    // 先利用 idx_so_prac_date_agg 覆盖索引在 <0.5ms 内检测区间内是否存在练习单，避免百万级明细无谓跨表随机回表 JOIN
    const practiceCntRow = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sales_order WHERE is_practice = 1 AND biz_date >= ? AND biz_date <= ?`,
      )
      .get(startDate, endDate) as { cnt: number };

    let totalPaid = 0;
    let totalLineAmt = 0;
    if (practiceCntRow.cnt === 0) {
      // 零练习单快速通道：100% 走覆盖索引 idx_sp_date_method_amt & idx_soi_date_order_amt 纯顺序扫描（零回表）
      const spDirect = this.ctx.sqlite
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS totalPaid FROM sales_payment WHERE biz_date >= ? AND biz_date <= ?`,
        )
        .get(startDate, endDate) as { totalPaid: number };
      const soiDirect = this.ctx.sqlite
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS totalLineAmt FROM sales_order_item WHERE biz_date >= ? AND biz_date <= ?`,
        )
        .get(startDate, endDate) as { totalLineAmt: number };
      totalPaid = spDirect.totalPaid;
      totalLineAmt = soiDirect.totalLineAmt;
    } else {
      // 含少量练习单：全量覆盖索引和减去练习单子集（数学 100% 等价且依然亚秒级）
      const spAll = this.ctx.sqlite
        .prepare(
          `SELECT (SELECT COALESCE(SUM(amount), 0) FROM sales_payment WHERE biz_date >= ? AND biz_date <= ?) -
                  (SELECT COALESCE(SUM(sp.amount), 0) FROM sales_payment sp INNER JOIN sales_order so ON so.id = sp.order_id WHERE so.is_practice = 1 AND so.biz_date >= ? AND so.biz_date <= ?) AS totalPaid`,
        )
        .get(startDate, endDate, startDate, endDate) as { totalPaid: number };
      const soiAll = this.ctx.sqlite
        .prepare(
          `SELECT (SELECT COALESCE(SUM(amount), 0) FROM sales_order_item WHERE biz_date >= ? AND biz_date <= ?) -
                  (SELECT COALESCE(SUM(soi.amount), 0) FROM sales_order_item soi INNER JOIN sales_order so ON so.id = soi.order_id WHERE so.is_practice = 1 AND so.biz_date >= ? AND so.biz_date <= ?) AS totalLineAmt`,
        )
        .get(startDate, endDate, startDate, endDate) as { totalLineAmt: number };
      totalPaid = spAll.totalPaid;
      totalLineAmt = soiAll.totalLineAmt;
    }
    const spSumRow = { totalPaid };
    const soiSumRow = { totalLineAmt };

    // 校验 3：区间退货单退款总额 === 退货支付渠道明细总额
    const roSumRow = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(refund_amount), 0) AS totalRefund
         FROM refund_order
         WHERE is_practice = 0 AND biz_date >= ? AND biz_date <= ?`,
      )
      .get(startDate, endDate) as { totalRefund: number };

    const rpSumRow = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(rp.amount), 0) AS totalRefundPaid
         FROM refund_payment rp
         INNER JOIN refund_order ro ON ro.id = rp.refund_id
         WHERE ro.is_practice = 0 AND ro.biz_date >= ? AND ro.biz_date <= ?`,
      )
      .get(startDate, endDate) as { totalRefundPaid: number };

    // 校验 4：daily_sales_summary 按日汇总表销售额 === 原始销售订单明细行总额
    const dssSumRow = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(sale_amount), 0) AS dssSaleAmt,
                COALESCE(SUM(refund_amount), 0) AS dssRefundAmt
         FROM daily_sales_summary
         WHERE biz_date >= ? AND biz_date <= ?`,
      )
      .get(startDate, endDate) as { dssSaleAmt: number; dssRefundAmt: number };

    // 校验 5：全库库存台账 Σ qty_change === 当前 inventory 快照总库存
    const ledgerStockRow = this.ctx.sqlite
      .prepare('SELECT COALESCE(SUM(qty_change), 0) AS ledgerQty FROM inventory_ledger')
      .get() as { ledgerQty: number };
    const snapStockRow = this.ctx.sqlite
      .prepare('SELECT COALESCE(SUM(qty), 0) AS snapQty FROM inventory')
      .get() as { snapQty: number };

    const lineMinusRounding = soiSumRow.totalLineAmt - soPayableRow.totalRounding;

    const checks: ReportCrossCheckDTO['checks'] = [
      {
        key: 'order_vs_payment',
        label: '销售订单应收总额 vs 支付渠道净收款总额',
        leftValueFenOrMilli: soPayableRow.totalPayable,
        rightValueFenOrMilli: spSumRow.totalPaid,
        diff: soPayableRow.totalPayable - spSumRow.totalPaid,
        passed: soPayableRow.totalPayable === spSumRow.totalPaid,
      },
      {
        key: 'lines_vs_order',
        label: '销售商品明细行总额(-抹零) vs 订单应收总额',
        leftValueFenOrMilli: lineMinusRounding,
        rightValueFenOrMilli: soPayableRow.totalPayable,
        diff: lineMinusRounding - soPayableRow.totalPayable,
        passed: lineMinusRounding === soPayableRow.totalPayable,
      },
      {
        key: 'refund_vs_payment',
        label: '退货单退款总额 vs 退款支付明细总额',
        leftValueFenOrMilli: roSumRow.totalRefund,
        rightValueFenOrMilli: rpSumRow.totalRefundPaid,
        diff: roSumRow.totalRefund - rpSumRow.totalRefundPaid,
        passed: roSumRow.totalRefund === rpSumRow.totalRefundPaid,
      },
      {
        key: 'summary_vs_detail',
        label: '按日加速汇总表(daily_sales_summary) vs 原始订单明细行总额',
        leftValueFenOrMilli: dssSumRow.dssSaleAmt,
        rightValueFenOrMilli: soiSumRow.totalLineAmt,
        diff: dssSumRow.dssSaleAmt - soiSumRow.totalLineAmt,
        passed:
          dssSumRow.dssSaleAmt === soiSumRow.totalLineAmt &&
          dssSumRow.dssRefundAmt === roSumRow.totalRefund,
      },
      {
        key: 'jxc_ledger_vs_snapshot',
        label: '进销存历史台账累计数量 vs 当前库存快照总数量',
        leftValueFenOrMilli: ledgerStockRow.ledgerQty,
        rightValueFenOrMilli: snapStockRow.snapQty,
        diff: ledgerStockRow.ledgerQty - snapStockRow.snapQty,
        passed: ledgerStockRow.ledgerQty === snapStockRow.snapQty,
      },
    ];

    return {
      allMatched: checks.every((c) => c.passed),
      checks,
    };
  }

  /** 内部辅助：按区间及收银员/终端机/分类聚合销售与退货总指标 */
  private aggregatePeriodKpi(params: {
    startDate: string;
    endDate: string;
    cashierId: number | null;
    terminalId: number | null;
    catIds: number[] | null;
  }): {
    salesAmountFen: number;
    refundAmountFen: number;
    netSalesAmountFen: number;
    orderCount: number;
    refundCount: number;
    totalDiscountFen: number;
    netCostFen: number;
  } {
    const { startDate, endDate, cashierId, terminalId, catIds } = params;

    if (catIds && catIds.length > 0) {
      // 指定了商品分类过滤：按商品行粒度精确汇总该分类的销售与退货
      const catPlaceholders = catIds.map(() => '?').join(',');
      const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
      const soArgs: Array<string | number> = [startDate, endDate];
      if (cashierId) {
        soConds.push('so.cashier_id = ?');
        soArgs.push(cashierId);
      }
      if (terminalId) {
        soConds.push('so.terminal_id = ?');
        soArgs.push(terminalId);
      }

      const saleRow = this.ctx.sqlite
        .prepare(
          `SELECT COUNT(DISTINCT so.id) AS orderCnt,
                  COALESCE(SUM(soi.amount), 0) AS saleAmt,
                  COALESCE(SUM(soi.cost_amount), 0) AS saleCost,
                  COALESCE(SUM(soi.line_discount + soi.alloc_discount), 0) AS discAmt
           FROM sales_order_item soi
           INNER JOIN sales_order so ON so.id = soi.order_id
           WHERE ${soConds.join(' AND ')} AND soi.category_id IN (${catPlaceholders})`,
        )
        .get(...soArgs, ...catIds) as {
        orderCnt: number;
        saleAmt: number;
        saleCost: number;
        discAmt: number;
      };

      const roConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?'];
      const roArgs: Array<string | number> = [startDate, endDate];
      if (cashierId) {
        roConds.push('ro.cashier_id = ?');
        roArgs.push(cashierId);
      }
      if (terminalId) {
        roConds.push('ro.terminal_id = ?');
        roArgs.push(terminalId);
      }

      const refRow = this.ctx.sqlite
        .prepare(
          `SELECT COUNT(DISTINCT ro.id) AS refCnt,
                  COALESCE(SUM(roi.amount), 0) AS refAmt,
                  COALESCE(SUM(CASE WHEN ro.stock_mode = 'restock' THEN roi.cost_amount ELSE 0 END), 0) AS refCost
           FROM refund_order_item roi
           INNER JOIN refund_order ro ON ro.id = roi.refund_id
           WHERE ${roConds.join(' AND ')} AND roi.category_id IN (${catPlaceholders})`,
        )
        .get(...roArgs, ...catIds) as {
        refCnt: number;
        refAmt: number;
        refCost: number;
      };

      return {
        salesAmountFen: saleRow.saleAmt,
        refundAmountFen: refRow.refAmt,
        netSalesAmountFen: saleRow.saleAmt - refRow.refAmt,
        orderCount: saleRow.orderCnt,
        refundCount: refRow.refCnt,
        totalDiscountFen: saleRow.discAmt,
        netCostFen: saleRow.saleCost - refRow.refCost,
      };
    }

    // 整单口径（含抹零，与交班/日结/收款完全一致）
    const soConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
    const soArgs: Array<string | number> = [startDate, endDate];
    if (cashierId) {
      soConds.push('cashier_id = ?');
      soArgs.push(cashierId);
    }
    if (terminalId) {
      soConds.push('terminal_id = ?');
      soArgs.push(terminalId);
    }

    const soAgg = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS orderCnt,
                COALESCE(SUM(payable_amount), 0) AS saleAmt,
                COALESCE(SUM(cost_amount), 0) AS saleCost,
                COALESCE(SUM(promo_discount + member_discount + manual_discount + coupon_discount + CASE WHEN rounding_amount > 0 THEN rounding_amount ELSE 0 END), 0) AS discAmt
         FROM sales_order
         WHERE ${soConds.join(' AND ')}`,
      )
      .get(...soArgs) as {
      orderCnt: number;
      saleAmt: number;
      saleCost: number;
      discAmt: number;
    };

    const roConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
    const roArgs: Array<string | number> = [startDate, endDate];
    if (cashierId) {
      roConds.push('cashier_id = ?');
      roArgs.push(cashierId);
    }
    if (terminalId) {
      roConds.push('terminal_id = ?');
      roArgs.push(terminalId);
    }

    const roAgg = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS refCnt,
                COALESCE(SUM(refund_amount), 0) AS refAmt,
                COALESCE(SUM(CASE WHEN stock_mode = 'restock' THEN cost_amount ELSE 0 END), 0) AS refCost
         FROM refund_order
         WHERE ${roConds.join(' AND ')}`,
      )
      .get(...roArgs) as {
      refCnt: number;
      refAmt: number;
      refCost: number;
    };

    return {
      salesAmountFen: soAgg.saleAmt,
      refundAmountFen: roAgg.refAmt,
      netSalesAmountFen: soAgg.saleAmt - roAgg.refAmt,
      orderCount: soAgg.orderCnt,
      refundCount: roAgg.refCnt,
      totalDiscountFen: soAgg.discAmt,
      netCostFen: soAgg.saleCost - roAgg.refCost,
    };
  }

  // ==================== 1. 营业概况（首页仪表盘） ====================

  getDashboard(input: QueryDashboardInput): DashboardReportDTO {
    sessionManager.requirePermission('report.dashboard.view');
    const canViewProfit = this.checkCanViewProfit();
    const catIds = this.expandCategoryIds(input.categoryId);
    const cashierId = input.cashierId ?? null;
    const terminalId = input.terminalId ?? null;

    const cur = this.aggregatePeriodKpi({
      startDate: input.startDate,
      endDate: input.endDate,
      cashierId,
      terminalId,
      catIds,
    });

    const cmp = computeComparisonPeriods(input.startDate, input.endDate);
    const momBase = this.aggregatePeriodKpi({
      startDate: cmp.momStart,
      endDate: cmp.momEnd,
      cashierId,
      terminalId,
      catIds,
    });
    const yoyBase = this.aggregatePeriodKpi({
      startDate: cmp.yoyStart,
      endDate: cmp.yoyEnd,
      cashierId,
      terminalId,
      catIds,
    });

    const avgTicketFen = calcAvgTicketFen(cur.salesAmountFen, cur.orderCount);
    const grossProfitVal = cur.netSalesAmountFen - cur.netCostFen;
    const grossMarginVal = calcGrossMarginBp(cur.netSalesAmountFen, cur.netCostFen);

    // 确定趋势图起止区间（支持近 7 天、近 30 天或跟随所选自定义区间）
    let trendStart = input.startDate;
    const trendEnd = input.endDate;
    if (input.trendDays === '7') {
      trendStart = shiftYmdDate(trendEnd, -6);
    } else if (input.trendDays === '30') {
      trendStart = shiftYmdDate(trendEnd, -29);
    }

    const soConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
    const soArgs: Array<string | number> = [trendStart, trendEnd];
    if (cashierId) {
      soConds.push('cashier_id = ?');
      soArgs.push(cashierId);
    }
    if (terminalId) {
      soConds.push('terminal_id = ?');
      soArgs.push(terminalId);
    }

    const dailySalesRows = this.ctx.sqlite
      .prepare(
        `SELECT biz_date AS bizDate,
                COUNT(*) AS orderCnt,
                COALESCE(SUM(payable_amount), 0) AS saleAmt,
                COALESCE(SUM(cost_amount), 0) AS saleCost
         FROM sales_order
         WHERE ${soConds.join(' AND ')}
         GROUP BY biz_date`,
      )
      .all(...soArgs) as Array<{
      bizDate: string;
      orderCnt: number;
      saleAmt: number;
      saleCost: number;
    }>;

    const dailyRefundRows = this.ctx.sqlite
      .prepare(
        `SELECT biz_date AS bizDate,
                COALESCE(SUM(refund_amount), 0) AS refAmt,
                COALESCE(SUM(CASE WHEN stock_mode = 'restock' THEN cost_amount ELSE 0 END), 0) AS refCost
         FROM refund_order
         WHERE ${soConds.join(' AND ')}
         GROUP BY biz_date`,
      )
      .all(...soArgs) as Array<{ bizDate: string; refAmt: number; refCost: number }>;

    const saleMap = new Map(dailySalesRows.map((r) => [r.bizDate, r]));
    const refMap = new Map(dailyRefundRows.map((r) => [r.bizDate, r]));
    const dateList = enumerateDateRange(trendStart, trendEnd);

    const trend: TrendPointDTO[] = dateList.map((d) => {
      const s = saleMap.get(d);
      const r = refMap.get(d);
      const saleAmt = s?.saleAmt ?? 0;
      const refAmt = r?.refAmt ?? 0;
      const netSale = saleAmt - refAmt;
      const netCost = (s?.saleCost ?? 0) - (r?.refCost ?? 0);
      return {
        bizDate: d,
        salesAmountFen: saleAmt,
        refundAmountFen: refAmt,
        netSalesAmountFen: netSale,
        orderCount: s?.orderCnt ?? 0,
        grossProfitFen: canViewProfit ? netSale - netCost : null,
      };
    });

    // 24 小时时段销售柱状图
    const curConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
    const curArgs: Array<string | number> = [input.startDate, input.endDate];
    if (cashierId) {
      curConds.push('cashier_id = ?');
      curArgs.push(cashierId);
    }
    if (terminalId) {
      curConds.push('terminal_id = ?');
      curArgs.push(terminalId);
    }

    const hourRows = this.ctx.sqlite
      .prepare(
        `SELECT sale_hour AS hour,
                COUNT(*) AS orderCnt,
                COALESCE(SUM(payable_amount), 0) AS saleAmt
         FROM sales_order
         WHERE ${curConds.join(' AND ')}
         GROUP BY sale_hour`,
      )
      .all(...curArgs) as Array<{ hour: number; orderCnt: number; saleAmt: number }>;

    const hourMap = new Map(hourRows.map((h) => [h.hour, h]));
    const hourlySales: HourlySalesPointDTO[] = [];
    for (let h = 0; h < 24; h++) {
      const hit = hourMap.get(h);
      hourlySales.push({
        hour: h,
        orderCount: hit?.orderCnt ?? 0,
        salesAmountFen: hit?.saleAmt ?? 0,
      });
    }

    const payReport = this.buildPaymentSharesInternal(input);

    return {
      meta: this.buildMeta(input, canViewProfit),
      kpi: {
        salesAmountFen: cur.salesAmountFen,
        refundAmountFen: cur.refundAmountFen,
        netSalesAmountFen: cur.netSalesAmountFen,
        orderCount: cur.orderCount,
        refundCount: cur.refundCount,
        avgTicketFen,
        totalDiscountFen: cur.totalDiscountFen,
        netCostFen: canViewProfit ? cur.netCostFen : null,
        grossProfitFen: canViewProfit ? grossProfitVal : null,
        grossMarginBp: canViewProfit ? grossMarginVal : null,
        momGrowthBp: calcGrowthBp(cur.netSalesAmountFen, momBase.netSalesAmountFen),
        prevPeriodNetSalesFen: momBase.netSalesAmountFen,
        yoyGrowthBp: calcGrowthBp(cur.netSalesAmountFen, yoyBase.netSalesAmountFen),
        yoyBaseNetSalesFen: yoyBase.netSalesAmountFen,
      },
      trend,
      paymentShares: payReport.rows,
      hourlySales,
      crossCheck: this.getCrossCheck(input),
    };
  }

  // ==================== 2. 销售明细报表 ====================

  getSalesDetailReport(input: QuerySalesDetailReportInput): SalesDetailReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();
    const catIds = this.expandCategoryIds(input.categoryId);

    const conds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
    const args: Array<string | number> = [input.startDate, input.endDate];

    if (input.cashierId) {
      conds.push('so.cashier_id = ?');
      args.push(input.cashierId);
    }
    if (input.terminalId) {
      conds.push('so.terminal_id = ?');
      args.push(input.terminalId);
    }
    if (input.keyword && input.keyword.trim()) {
      const kw = `%${input.keyword.trim()}%`;
      conds.push(
        '(so.order_no LIKE ? OR EXISTS (SELECT 1 FROM sales_order_item x WHERE x.order_id = so.id AND (x.product_name LIKE ? OR x.barcode LIKE ?)))',
      );
      args.push(kw, kw, kw);
    }
    if (catIds && catIds.length > 0) {
      const ph = catIds.map(() => '?').join(',');
      conds.push(
        `EXISTS (SELECT 1 FROM sales_order_item c WHERE c.order_id = so.id AND c.category_id IN (${ph}))`,
      );
      args.push(...catIds);
    }

    const whereSql = conds.join(' AND ');
    const summaryRow = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt,
                COALESCE(SUM(so.payable_amount), 0) AS sumPayable,
                COALESCE(SUM(so.refunded_amount), 0) AS sumRefunded,
                COALESCE(SUM(so.promo_discount + so.member_discount + so.manual_discount + so.coupon_discount + CASE WHEN so.rounding_amount > 0 THEN so.rounding_amount ELSE 0 END), 0) AS sumDisc,
                COALESCE(SUM(so.payable_amount - so.cost_amount), 0) AS sumProfit
         FROM sales_order so
         WHERE ${whereSql}`,
      )
      .get(...args) as {
      cnt: number;
      sumPayable: number;
      sumRefunded: number;
      sumDisc: number;
      sumProfit: number;
    };

    const offset = (input.page - 1) * input.pageSize;
    const orderRows = this.ctx.sqlite
      .prepare(
        `SELECT so.id AS orderId,
                so.order_no AS orderNo,
                so.biz_date AS bizDate,
                so.created_at AS createdAt,
                pt.name AS terminalName,
                emp.name AS cashierName,
                m.name AS memberName,
                so.status AS status,
                so.original_amount AS originalAmountFen,
                so.promo_discount AS promoDiscountFen,
                so.member_discount AS memberDiscountFen,
                so.manual_discount AS manualDiscountFen,
                so.coupon_discount AS couponDiscountFen,
                so.rounding_amount AS roundingAmountFen,
                so.payable_amount AS payableAmountFen,
                so.refunded_amount AS refundedAmountFen,
                so.cost_amount AS costAmountFen
         FROM sales_order so
         LEFT JOIN pos_terminal pt ON pt.id = so.terminal_id
         LEFT JOIN employee emp ON emp.id = so.cashier_id
         LEFT JOIN member m ON m.id = so.member_id
         WHERE ${whereSql}
         ORDER BY so.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...args, input.pageSize, offset) as Array<{
      orderId: string;
      orderNo: string;
      bizDate: string;
      createdAt: number;
      terminalName: string | null;
      cashierName: string | null;
      memberName: string | null;
      status: string;
      originalAmountFen: number;
      promoDiscountFen: number;
      memberDiscountFen: number;
      manualDiscountFen: number;
      couponDiscountFen: number;
      roundingAmountFen: number;
      payableAmountFen: number;
      refundedAmountFen: number;
      costAmountFen: number;
    }>;

    const orderIds = orderRows.map((o) => o.orderId);
    const linesByOrder = new Map<string, SalesDetailOrderRowDTO['lines']>();
    const paySummaryByOrder = new Map<string, string>();

    if (orderIds.length > 0) {
      const ph = orderIds.map(() => '?').join(',');
      const lineRows = this.ctx.sqlite
        .prepare(
          `SELECT order_id AS orderId,
                  line_no AS lineNo,
                  barcode,
                  product_name AS productName,
                  spec_text AS specText,
                  unit_name AS unitName,
                  item_type AS itemType,
                  qty AS qtyMilli,
                  retail_price AS retailPriceFen,
                  sale_price AS salePriceFen,
                  (line_discount + alloc_discount) AS discountFen,
                  amount AS amountFen,
                  cost_amount AS costAmountFen,
                  refunded_qty AS refundedQtyMilli
           FROM sales_order_item
           WHERE order_id IN (${ph})
           ORDER BY line_no ASC`,
        )
        .all(...orderIds) as Array<{
        orderId: string;
        lineNo: number;
        barcode: string;
        productName: string;
        specText: string;
        unitName: string;
        itemType: string;
        qtyMilli: number;
        retailPriceFen: number;
        salePriceFen: number;
        discountFen: number;
        amountFen: number;
        costAmountFen: number;
        refundedQtyMilli: number;
      }>;

      for (const lr of lineRows) {
        const dto = {
          lineNo: lr.lineNo,
          barcode: lr.barcode,
          productName: lr.productName,
          specText: lr.specText,
          unitName: lr.unitName,
          qtyMilli: lr.qtyMilli,
          isWeighted: lr.itemType === 'weighted',
          retailPriceFen: lr.retailPriceFen,
          salePriceFen: lr.salePriceFen,
          discountFen: lr.discountFen,
          amountFen: lr.amountFen,
          costAmountFen: canViewProfit ? lr.costAmountFen : null,
          grossProfitFen: canViewProfit ? lr.amountFen - lr.costAmountFen : null,
          refundedQtyMilli: lr.refundedQtyMilli,
        };
        const arr = linesByOrder.get(lr.orderId);
        if (arr) arr.push(dto);
        else linesByOrder.set(lr.orderId, [dto]);
      }

      const payRows = this.ctx.sqlite
        .prepare(
          `SELECT sp.order_id AS orderId,
                  COALESCE(pm.name, sp.pay_method) AS methodName,
                  sp.amount AS amountFen
           FROM sales_payment sp
           LEFT JOIN pay_method pm ON pm.code = sp.pay_method
           WHERE sp.order_id IN (${ph})`,
        )
        .all(...orderIds) as Array<{ orderId: string; methodName: string; amountFen: number }>;

      const payGroup = new Map<string, string[]>();
      for (const pr of payRows) {
        const txt = `${pr.methodName} ¥${fenToYuanString(pr.amountFen)}`;
        const arr = payGroup.get(pr.orderId);
        if (arr) arr.push(txt);
        else payGroup.set(pr.orderId, [txt]);
      }
      for (const [oid, parts] of payGroup.entries()) {
        paySummaryByOrder.set(oid, parts.join(' + '));
      }
    }

    const items: SalesDetailOrderRowDTO[] = orderRows.map((o) => ({
      orderId: o.orderId,
      orderNo: o.orderNo,
      bizDate: o.bizDate,
      createdAt: o.createdAt,
      terminalName: o.terminalName ?? '-',
      cashierName: o.cashierName ?? '-',
      memberName: o.memberName,
      status: o.status,
      originalAmountFen: o.originalAmountFen,
      promoDiscountFen: o.promoDiscountFen,
      memberDiscountFen: o.memberDiscountFen,
      manualDiscountFen: o.manualDiscountFen,
      couponDiscountFen: o.couponDiscountFen,
      roundingAmountFen: o.roundingAmountFen,
      payableAmountFen: o.payableAmountFen,
      refundedAmountFen: o.refundedAmountFen,
      costAmountFen: canViewProfit ? o.costAmountFen : null,
      grossProfitFen: canViewProfit ? o.payableAmountFen - o.costAmountFen : null,
      paySummary: paySummaryByOrder.get(o.orderId) ?? '-',
      lines: linesByOrder.get(o.orderId) ?? [],
    }));

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalOrders: summaryRow.cnt,
      sumPayableFen: summaryRow.sumPayable,
      sumRefundedFen: summaryRow.sumRefunded,
      sumDiscountFen: summaryRow.sumDisc,
      sumGrossProfitFen: canViewProfit ? summaryRow.sumProfit : null,
      items,
    };
  }

  // ==================== 3. 商品销售排行 & 滞销商品报表 ====================

  getProductRankingReport(input: QueryProductRankingInput): ProductRankingReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();
    const effectiveOrderBy = !canViewProfit && input.orderBy === 'profit' ? 'amount' : input.orderBy;
    const catIds = this.expandCategoryIds(input.categoryId);

    interface RawSkuStat {
      skuId: number;
      saleQty: number;
      refundQty: number;
      saleAmount: number;
      refundAmount: number;
      saleCost: number;
      refundCost: number;
      orderCount: number;
    }

    let rawStats: RawSkuStat[] = [];
    const useSummaryFastPath = !input.cashierId && !input.terminalId;

    if (useSummaryFastPath) {
      // 快速路径：直接查询 daily_sales_summary 按日预聚合表（100 万订单明细下 < 20ms）
      const conds = ['biz_date >= ?', 'biz_date <= ?', 'sku_id > 0'];
      const args: Array<string | number> = [input.startDate, input.endDate];
      if (catIds && catIds.length > 0) {
        conds.push(`category_id IN (${catIds.map(() => '?').join(',')})`);
        args.push(...catIds);
      }

      rawStats = this.ctx.sqlite
        .prepare(
          `SELECT sku_id AS skuId,
                  COALESCE(SUM(sale_qty), 0) AS saleQty,
                  COALESCE(SUM(refund_qty), 0) AS refundQty,
                  COALESCE(SUM(sale_amount), 0) AS saleAmount,
                  COALESCE(SUM(refund_amount), 0) AS refundAmount,
                  COALESCE(SUM(sale_cost), 0) AS saleCost,
                  COALESCE(SUM(refund_cost), 0) AS refundCost,
                  COALESCE(SUM(order_count), 0) AS orderCount
           FROM daily_sales_summary
           WHERE ${conds.join(' AND ')}
           GROUP BY sku_id`,
        )
        .all(...args) as RawSkuStat[];
    } else {
      // 收银员/终端机细分路径
      const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?', 'soi.sku_id IS NOT NULL'];
      const soArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        soConds.push('so.cashier_id = ?');
        soArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        soConds.push('so.terminal_id = ?');
        soArgs.push(input.terminalId);
      }
      if (catIds && catIds.length > 0) {
        soConds.push(`soi.category_id IN (${catIds.map(() => '?').join(',')})`);
        soArgs.push(...catIds);
      }

      const salePart = this.ctx.sqlite
        .prepare(
          `SELECT soi.sku_id AS skuId,
                  COALESCE(SUM(soi.qty), 0) AS saleQty,
                  COALESCE(SUM(soi.amount), 0) AS saleAmount,
                  COALESCE(SUM(soi.cost_amount), 0) AS saleCost,
                  COUNT(DISTINCT so.id) AS orderCount
           FROM sales_order_item soi
           INNER JOIN sales_order so ON so.id = soi.order_id
           WHERE ${soConds.join(' AND ')}
           GROUP BY soi.sku_id`,
        )
        .all(...soArgs) as Array<{
        skuId: number;
        saleQty: number;
        saleAmount: number;
        saleCost: number;
        orderCount: number;
      }>;

      const roConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?', 'roi.sku_id IS NOT NULL'];
      const roArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        roConds.push('ro.cashier_id = ?');
        roArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        roConds.push('ro.terminal_id = ?');
        roArgs.push(input.terminalId);
      }
      if (catIds && catIds.length > 0) {
        roConds.push(`roi.category_id IN (${catIds.map(() => '?').join(',')})`);
        roArgs.push(...catIds);
      }

      const refPart = this.ctx.sqlite
        .prepare(
          `SELECT roi.sku_id AS skuId,
                  COALESCE(SUM(roi.qty), 0) AS refundQty,
                  COALESCE(SUM(roi.amount), 0) AS refundAmount,
                  COALESCE(SUM(CASE WHEN ro.stock_mode = 'restock' THEN roi.cost_amount ELSE 0 END), 0) AS refundCost
           FROM refund_order_item roi
           INNER JOIN refund_order ro ON ro.id = roi.refund_id
           WHERE ${roConds.join(' AND ')}
           GROUP BY roi.sku_id`,
        )
        .all(...roArgs) as Array<{
        skuId: number;
        refundQty: number;
        refundAmount: number;
        refundCost: number;
      }>;

      const merged = new Map<number, RawSkuStat>();
      for (const s of salePart) {
        merged.set(s.skuId, {
          skuId: s.skuId,
          saleQty: s.saleQty,
          refundQty: 0,
          saleAmount: s.saleAmount,
          refundAmount: 0,
          saleCost: s.saleCost,
          refundCost: 0,
          orderCount: s.orderCount,
        });
      }
      for (const r of refPart) {
        const ex = merged.get(r.skuId);
        if (ex) {
          ex.refundQty = r.refundQty;
          ex.refundAmount = r.refundAmount;
          ex.refundCost = r.refundCost;
        } else {
          merged.set(r.skuId, {
            skuId: r.skuId,
            saleQty: 0,
            refundQty: r.refundQty,
            saleAmount: 0,
            refundAmount: r.refundAmount,
            saleCost: 0,
            refundCost: r.refundCost,
            orderCount: 0,
          });
        }
      }
      rawStats = Array.from(merged.values());
    }

    rawStats.sort((a, b) => {
      if (effectiveOrderBy === 'qty') {
        return b.saleQty - b.refundQty - (a.saleQty - a.refundQty);
      }
      if (effectiveOrderBy === 'profit') {
        const pa = a.saleAmount - a.refundAmount - (a.saleCost - a.refundCost);
        const pb = b.saleAmount - b.refundAmount - (b.saleCost - b.refundCost);
        return pb - pa;
      }
      return b.saleAmount - b.refundAmount - (a.saleAmount - a.refundAmount);
    });

    const topSlice = rawStats.slice(0, input.topN);
    const skuMetaMap = this.loadSkuDisplayMeta(topSlice.map((s) => s.skuId));

    const topItems: ProductRankingRowDTO[] = topSlice.map((st, idx) => {
      const meta = skuMetaMap.get(st.skuId);
      const netQty = st.saleQty - st.refundQty;
      const netAmt = st.saleAmount - st.refundAmount;
      const netCost = st.saleCost - st.refundCost;
      const profit = netAmt - netCost;
      return {
        rank: idx + 1,
        skuId: st.skuId,
        barcode: meta?.barcode ?? '-',
        productName: meta?.productName ?? `SKU#${st.skuId}`,
        specText: meta?.specText ?? '',
        categoryName: meta?.categoryName ?? '未分类',
        unitName: meta?.unitName ?? '件',
        isWeighted: meta?.isWeighted ?? false,
        saleQtyMilli: st.saleQty,
        refundQtyMilli: st.refundQty,
        netQtyMilli: netQty,
        saleAmountFen: st.saleAmount,
        refundAmountFen: st.refundAmount,
        netAmountFen: netAmt,
        orderCount: st.orderCount,
        netCostFen: canViewProfit ? netCost : null,
        grossProfitFen: canViewProfit ? profit : null,
        grossMarginBp: canViewProfit ? calcGrossMarginBp(netAmt, netCost) : null,
      };
    });

    // 滞销商品查询：近 slowMovingDays 天无销售记录且当前在售且库存 > 0 的商品
    const settingRepo = new SettingRepository(this.ctx.db);
    const todayBizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);
    const slowThresholdDate = shiftYmdDate(todayBizDate, -(input.slowMovingDays - 1));

    const slowCatFilterSql =
      catIds && catIds.length > 0
        ? `AND p.category_id IN (${catIds.map(() => '?').join(',')})`
        : '';
    const slowArgs: Array<string | number> = [slowThresholdDate];
    if (catIds && catIds.length > 0) {
      slowArgs.push(...catIds);
    }

    const slowRows = this.ctx.sqlite
      .prepare(
        `SELECT sku.id AS skuId,
                p.name AS productName,
                sku.spec_text AS specText,
                p.product_type AS productType,
                COALESCE(cat.name, '未分类') AS categoryName,
                sku.retail_price AS retailPriceFen,
                COALESCE(inv.qty, 0) AS stockQty,
                COALESCE(inv.cost_amount, 0) AS stockCost,
                (SELECT MAX(dss.biz_date) FROM daily_sales_summary dss WHERE dss.sku_id = sku.id AND dss.sale_qty > 0) AS lastSoldDate
         FROM product_sku sku
         INNER JOIN product p ON p.id = sku.product_id
         LEFT JOIN category cat ON cat.id = p.category_id
         LEFT JOIN inventory inv ON inv.sku_id = sku.id
         WHERE sku.deleted_at IS NULL AND sku.status = 1
           AND p.deleted_at IS NULL AND p.status = 1
           AND COALESCE(inv.qty, 0) > 0
           AND NOT EXISTS (
             SELECT 1 FROM daily_sales_summary d2
             WHERE d2.sku_id = sku.id AND d2.biz_date >= ? AND d2.sale_qty > 0
           )
           ${slowCatFilterSql}
         ORDER BY COALESCE(inv.cost_amount, 0) DESC
         LIMIT 100`,
      )
      .all(...slowArgs) as Array<{
      skuId: number;
      productName: string;
      specText: string;
      productType: string;
      categoryName: string;
      retailPriceFen: number;
      stockQty: number;
      stockCost: number;
      lastSoldDate: string | null;
    }>;

    const slowMeta = this.loadSkuDisplayMeta(slowRows.map((r) => r.skuId));
    const slowMovingItems: SlowMovingProductRowDTO[] = slowRows.map((r) => ({
      skuId: r.skuId,
      barcode: slowMeta.get(r.skuId)?.barcode ?? '-',
      productName: r.productName,
      specText: r.specText,
      categoryName: r.categoryName,
      isWeighted: r.productType === 'weighted',
      currentStockQtyMilli: r.stockQty,
      stockCostAmountFen: canViewProfit ? r.stockCost : null,
      retailPriceFen: r.retailPriceFen,
      lastSoldDate: r.lastSoldDate,
      idleDays: r.lastSoldDate ? diffYmdDaysInclusive(r.lastSoldDate, todayBizDate) - 1 : null,
    }));

    return {
      meta: this.buildMeta(input, canViewProfit),
      topItems,
      slowMovingItems,
    };
  }

  private loadSkuDisplayMeta(
    skuIds: readonly number[],
  ): Map<
    number,
    {
      barcode: string;
      productName: string;
      specText: string;
      categoryName: string;
      unitName: string;
      isWeighted: boolean;
    }
  > {
    const map = new Map<
      number,
      {
        barcode: string;
        productName: string;
        specText: string;
        categoryName: string;
        unitName: string;
        isWeighted: boolean;
      }
    >();
    if (skuIds.length === 0) return map;

    const ph = skuIds.map(() => '?').join(',');
    const rows = this.ctx.sqlite
      .prepare(
        `SELECT sku.id AS skuId,
                p.name AS productName,
                sku.spec_text AS specText,
                p.product_type AS productType,
                COALESCE(cat.name, '未分类') AS categoryName,
                COALESCE(u.name, '件') AS unitName,
                (SELECT pb.barcode FROM product_barcode pb WHERE pb.sku_id = sku.id ORDER BY pb.is_primary DESC, pb.id ASC LIMIT 1) AS barcode
         FROM product_sku sku
         INNER JOIN product p ON p.id = sku.product_id
         LEFT JOIN category cat ON cat.id = p.category_id
         LEFT JOIN unit u ON u.id = p.unit_id
         WHERE sku.id IN (${ph})`,
      )
      .all(...skuIds) as Array<{
      skuId: number;
      productName: string;
      specText: string;
      productType: string;
      categoryName: string;
      unitName: string;
      barcode: string | null;
    }>;

    for (const r of rows) {
      map.set(r.skuId, {
        barcode: r.barcode ?? '-',
        productName: r.productName,
        specText: r.specText,
        categoryName: r.categoryName,
        unitName: r.unitName,
        isWeighted: r.productType === 'weighted',
      });
    }
    return map;
  }

  // ==================== 4. 分类销售报表 ====================

  getCategorySalesReport(input: BaseReportFilterInput): CategorySalesReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();
    const catIds = this.expandCategoryIds(input.categoryId);

    interface RawCatStat {
      categoryId: number;
      saleQty: number;
      refundQty: number;
      saleAmt: number;
      refundAmt: number;
      saleCost: number;
      refundCost: number;
    }

    let rawCats: RawCatStat[] = [];
    if (!input.cashierId && !input.terminalId) {
      const conds = ['biz_date >= ?', 'biz_date <= ?'];
      const args: Array<string | number> = [input.startDate, input.endDate];
      if (catIds && catIds.length > 0) {
        conds.push(`category_id IN (${catIds.map(() => '?').join(',')})`);
        args.push(...catIds);
      }
      rawCats = this.ctx.sqlite
        .prepare(
          `SELECT COALESCE(category_id, 0) AS categoryId,
                  COALESCE(SUM(sale_qty), 0) AS saleQty,
                  COALESCE(SUM(refund_qty), 0) AS refundQty,
                  COALESCE(SUM(sale_amount), 0) AS saleAmt,
                  COALESCE(SUM(refund_amount), 0) AS refundAmt,
                  COALESCE(SUM(sale_cost), 0) AS saleCost,
                  COALESCE(SUM(refund_cost), 0) AS refundCost
           FROM daily_sales_summary
           WHERE ${conds.join(' AND ')}
           GROUP BY COALESCE(category_id, 0)`,
        )
        .all(...args) as RawCatStat[];
    } else {
      const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
      const soArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        soConds.push('so.cashier_id = ?');
        soArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        soConds.push('so.terminal_id = ?');
        soArgs.push(input.terminalId);
      }
      if (catIds && catIds.length > 0) {
        soConds.push(`soi.category_id IN (${catIds.map(() => '?').join(',')})`);
        soArgs.push(...catIds);
      }

      const sPart = this.ctx.sqlite
        .prepare(
          `SELECT COALESCE(soi.category_id, 0) AS categoryId,
                  COALESCE(SUM(soi.qty), 0) AS saleQty,
                  COALESCE(SUM(soi.amount), 0) AS saleAmt,
                  COALESCE(SUM(soi.cost_amount), 0) AS saleCost
           FROM sales_order_item soi
           INNER JOIN sales_order so ON so.id = soi.order_id
           WHERE ${soConds.join(' AND ')}
           GROUP BY COALESCE(soi.category_id, 0)`,
        )
        .all(...soArgs) as Array<{
        categoryId: number;
        saleQty: number;
        saleAmt: number;
        saleCost: number;
      }>;

      const roConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?'];
      const roArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        roConds.push('ro.cashier_id = ?');
        roArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        roConds.push('ro.terminal_id = ?');
        roArgs.push(input.terminalId);
      }
      if (catIds && catIds.length > 0) {
        roConds.push(`roi.category_id IN (${catIds.map(() => '?').join(',')})`);
        roArgs.push(...catIds);
      }

      const rPart = this.ctx.sqlite
        .prepare(
          `SELECT COALESCE(roi.category_id, 0) AS categoryId,
                  COALESCE(SUM(roi.qty), 0) AS refundQty,
                  COALESCE(SUM(roi.amount), 0) AS refundAmt,
                  COALESCE(SUM(CASE WHEN ro.stock_mode = 'restock' THEN roi.cost_amount ELSE 0 END), 0) AS refundCost
           FROM refund_order_item roi
           INNER JOIN refund_order ro ON ro.id = roi.refund_id
           WHERE ${roConds.join(' AND ')}
           GROUP BY COALESCE(roi.category_id, 0)`,
        )
        .all(...roArgs) as Array<{
        categoryId: number;
        refundQty: number;
        refundAmt: number;
        refundCost: number;
      }>;

      const map = new Map<number, RawCatStat>();
      for (const s of sPart) {
        map.set(s.categoryId, {
          categoryId: s.categoryId,
          saleQty: s.saleQty,
          refundQty: 0,
          saleAmt: s.saleAmt,
          refundAmt: 0,
          saleCost: s.saleCost,
          refundCost: 0,
        });
      }
      for (const r of rPart) {
        const ex = map.get(r.categoryId);
        if (ex) {
          ex.refundQty = r.refundQty;
          ex.refundAmt = r.refundAmt;
          ex.refundCost = r.refundCost;
        } else {
          map.set(r.categoryId, {
            categoryId: r.categoryId,
            saleQty: 0,
            refundQty: r.refundQty,
            saleAmt: 0,
            refundAmt: r.refundAmt,
            saleCost: 0,
            refundCost: r.refundCost,
          });
        }
      }
      rawCats = Array.from(map.values());
    }

    const catNameRows = this.ctx.sqlite
      .prepare('SELECT id, name FROM category')
      .all() as Array<{ id: number; name: string }>;
    const catNameMap = new Map(catNameRows.map((c) => [c.id, c.name]));

    rawCats.sort((a, b) => b.saleAmt - b.refundAmt - (a.saleAmt - a.refundAmt));
    const shares = calcShareBpList(rawCats.map((c) => Math.max(0, c.saleAmt - c.refundAmt)));

    let totalNetAmountFen = 0;
    let totalProfit = 0;

    const rows: CategorySalesRowDTO[] = rawCats.map((c, idx) => {
      const netAmt = c.saleAmt - c.refundAmt;
      const netCost = c.saleCost - c.refundCost;
      const profit = netAmt - netCost;
      totalNetAmountFen += netAmt;
      totalProfit += profit;

      return {
        categoryId: c.categoryId,
        categoryName: c.categoryId === 0 ? '临时/未分类商品' : (catNameMap.get(c.categoryId) ?? `分类#${c.categoryId}`),
        netQtyMilli: c.saleQty - c.refundQty,
        saleAmountFen: c.saleAmt,
        refundAmountFen: c.refundAmt,
        netAmountFen: netAmt,
        shareBp: shares[idx] ?? 0,
        netCostFen: canViewProfit ? netCost : null,
        grossProfitFen: canViewProfit ? profit : null,
        grossMarginBp: canViewProfit ? calcGrossMarginBp(netAmt, netCost) : null,
      };
    });

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalNetAmountFen,
      totalGrossProfitFen: canViewProfit ? totalProfit : null,
      rows,
    };
  }

  // ==================== 5. 收银员业绩报表 ====================

  getCashierPerformanceReport(input: BaseReportFilterInput): CashierPerformanceReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();

    const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
    const soArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      soConds.push('so.cashier_id = ?');
      soArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      soConds.push('so.terminal_id = ?');
      soArgs.push(input.terminalId);
    }

    const saleRows = this.ctx.sqlite
      .prepare(
        `SELECT so.cashier_id AS cashierId,
                COUNT(*) AS orderCount,
                COALESCE(SUM(so.payable_amount), 0) AS salesAmountFen,
                COALESCE(SUM(so.manual_discount), 0) AS manualDiscountFen,
                COALESCE(SUM((SELECT COALESCE(SUM(sp.amount), 0) FROM sales_payment sp WHERE sp.order_id = so.id AND sp.pay_method = 'cash')), 0) AS cashSalesFen
         FROM sales_order so
         WHERE ${soConds.join(' AND ')}
         GROUP BY so.cashier_id`,
      )
      .all(...soArgs) as Array<{
      cashierId: number;
      orderCount: number;
      salesAmountFen: number;
      manualDiscountFen: number;
      cashSalesFen: number;
    }>;

    const roConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?'];
    const roArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      roConds.push('ro.cashier_id = ?');
      roArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      roConds.push('ro.terminal_id = ?');
      roArgs.push(input.terminalId);
    }

    const refRows = this.ctx.sqlite
      .prepare(
        `SELECT ro.cashier_id AS cashierId,
                COUNT(*) AS refundCount,
                COALESCE(SUM(ro.refund_amount), 0) AS refundAmountFen
         FROM refund_order ro
         WHERE ${roConds.join(' AND ')}
         GROUP BY ro.cashier_id`,
      )
      .all(...roArgs) as Array<{
      cashierId: number;
      refundCount: number;
      refundAmountFen: number;
    }>;

    const empRows = this.ctx.sqlite
      .prepare('SELECT id, code, name FROM employee')
      .all() as Array<{ id: number; code: string; name: string }>;
    const empMap = new Map(empRows.map((e) => [e.id, e]));

    const cashierIds = new Set<number>([
      ...saleRows.map((r) => r.cashierId),
      ...refRows.map((r) => r.cashierId),
    ]);
    const saleByCashier = new Map(saleRows.map((r) => [r.cashierId, r]));
    const refByCashier = new Map(refRows.map((r) => [r.cashierId, r]));

    const rows: CashierPerformanceRowDTO[] = Array.from(cashierIds)
      .map((cid) => {
        const emp = empMap.get(cid);
        const s = saleByCashier.get(cid);
        const r = refByCashier.get(cid);
        const salesAmt = s?.salesAmountFen ?? 0;
        const refAmt = r?.refundAmountFen ?? 0;
        const orderCnt = s?.orderCount ?? 0;
        return {
          cashierId: cid,
          cashierCode: emp?.code ?? String(cid),
          cashierName: emp?.name ?? `员工#${cid}`,
          orderCount: orderCnt,
          salesAmountFen: salesAmt,
          refundCount: r?.refundCount ?? 0,
          refundAmountFen: refAmt,
          netSalesAmountFen: salesAmt - refAmt,
          avgTicketFen: calcAvgTicketFen(salesAmt, orderCnt),
          cashSalesFen: s?.cashSalesFen ?? 0,
          manualDiscountFen: s?.manualDiscountFen ?? 0,
        };
      })
      .sort((a, b) => b.netSalesAmountFen - a.netSalesAmountFen);

    return {
      meta: this.buildMeta(input, canViewProfit),
      rows,
    };
  }

  // ==================== 6. 支付方式汇总报表 ====================

  private buildPaymentSharesInternal(input: BaseReportFilterInput): {
    totalSalesFen: number;
    totalRefundFen: number;
    totalRechargeFen: number;
    totalNetInflowFen: number;
    rows: PayMethodShareDTO[];
  } {
    const pmDict = this.ctx.sqlite
      .prepare('SELECT code, name, sort FROM pay_method ORDER BY sort ASC')
      .all() as Array<{ code: string; name: string; sort: number }>;
    const pmNameMap = new Map(pmDict.map((p) => [p.code, p.name]));

    let salesPayRows: Array<{ payMethod: string; txCount: number; amountFen: number }>;
    if (!input.cashierId && !input.terminalId) {
      const pracRow = this.ctx.sqlite
        .prepare(
          `SELECT COUNT(*) AS cnt FROM sales_order WHERE is_practice = 1 AND biz_date >= ? AND biz_date <= ?`,
        )
        .get(input.startDate, input.endDate) as { cnt: number };

      if (pracRow.cnt === 0) {
        // 100% 走 idx_sp_date_method_amt 覆盖索引分组聚合，百万收款秒级完成
        salesPayRows = this.ctx.sqlite
          .prepare(
            `SELECT pay_method AS payMethod,
                    COUNT(*) AS txCount,
                    COALESCE(SUM(amount), 0) AS amountFen
             FROM sales_payment
             WHERE biz_date >= ? AND biz_date <= ?
             GROUP BY pay_method`,
          )
          .all(input.startDate, input.endDate) as Array<{
          payMethod: string;
          txCount: number;
          amountFen: number;
        }>;
      } else {
        salesPayRows = this.ctx.sqlite
          .prepare(
            `SELECT sp.pay_method AS payMethod,
                    COUNT(*) AS txCount,
                    COALESCE(SUM(sp.amount), 0) AS amountFen
             FROM sales_payment sp
             INNER JOIN sales_order so ON so.id = sp.order_id
             WHERE so.is_practice = 0 AND so.biz_date >= ? AND so.biz_date <= ?
             GROUP BY sp.pay_method`,
          )
          .all(input.startDate, input.endDate) as Array<{
          payMethod: string;
          txCount: number;
          amountFen: number;
        }>;
      }
    } else {
      const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
      const soArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        soConds.push('so.cashier_id = ?');
        soArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        soConds.push('so.terminal_id = ?');
        soArgs.push(input.terminalId);
      }
      salesPayRows = this.ctx.sqlite
        .prepare(
          `SELECT sp.pay_method AS payMethod,
                  COUNT(*) AS txCount,
                  COALESCE(SUM(sp.amount), 0) AS amountFen
           FROM sales_payment sp
           INNER JOIN sales_order so ON so.id = sp.order_id
           WHERE ${soConds.join(' AND ')}
           GROUP BY sp.pay_method`,
        )
        .all(...soArgs) as Array<{ payMethod: string; txCount: number; amountFen: number }>;
    }

    const roConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?'];
    const roArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      roConds.push('ro.cashier_id = ?');
      roArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      roConds.push('ro.terminal_id = ?');
      roArgs.push(input.terminalId);
    }

    const refPayRows = this.ctx.sqlite
      .prepare(
        `SELECT rp.pay_method AS payMethod,
                COALESCE(SUM(rp.amount), 0) AS amountFen
         FROM refund_payment rp
         INNER JOIN refund_order ro ON ro.id = rp.refund_id
         WHERE ${roConds.join(' AND ')}
         GROUP BY rp.pay_method`,
      )
      .all(...roArgs) as Array<{ payMethod: string; amountFen: number }>;

    const rcConds = ['mr.biz_date >= ?', 'mr.biz_date <= ?'];
    const rcArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.terminalId) {
      rcConds.push('mr.terminal_id = ?');
      rcArgs.push(input.terminalId);
    }
    if (input.cashierId) {
      rcConds.push('mr.created_by = ?');
      rcArgs.push(input.cashierId);
    }

    const rcRows = this.ctx.sqlite
      .prepare(
        `SELECT mr.pay_method AS payMethod,
                COALESCE(SUM(CASE WHEN mr.type = 'recharge' THEN mr.principal_amount ELSE -mr.principal_amount END), 0) AS netRechargeFen
         FROM member_recharge mr
         WHERE ${rcConds.join(' AND ')}
         GROUP BY mr.pay_method`,
      )
      .all(...rcArgs) as Array<{ payMethod: string; netRechargeFen: number }>;

    const codeSet = new Set<string>([
      ...pmDict.map((p) => p.code),
      ...salesPayRows.map((r) => r.payMethod),
      ...refPayRows.map((r) => r.payMethod),
      ...rcRows.map((r) => r.payMethod),
    ]);

    const sMap = new Map(salesPayRows.map((r) => [r.payMethod, r]));
    const rMap = new Map(refPayRows.map((r) => [r.payMethod, r.amountFen]));
    const cMap = new Map(rcRows.map((r) => [r.payMethod, r.netRechargeFen]));

    const draft = Array.from(codeSet)
      .map((code) => {
        const s = sMap.get(code);
        const salesFen = s?.amountFen ?? 0;
        const refundFen = rMap.get(code) ?? 0;
        const rechargeFen = cMap.get(code) ?? 0;
        const netInflowFen = salesFen - refundFen + rechargeFen;
        return {
          payMethod: code,
          payMethodName: pmNameMap.get(code) ?? code,
          salesAmountFen: salesFen,
          refundAmountFen: refundFen,
          rechargeAmountFen: rechargeFen,
          netInflowFen,
          txCount: s?.txCount ?? 0,
        };
      })
      .filter((x) => x.salesAmountFen !== 0 || x.refundAmountFen !== 0 || x.rechargeAmountFen !== 0)
      .sort((a, b) => b.salesAmountFen - a.salesAmountFen);

    const shares = calcShareBpList(draft.map((d) => Math.max(0, d.salesAmountFen)));

    const rows: PayMethodShareDTO[] = draft.map((d, idx) => ({
      ...d,
      shareBp: shares[idx] ?? 0,
    }));

    return {
      totalSalesFen: rows.reduce((s, r) => s + r.salesAmountFen, 0),
      totalRefundFen: rows.reduce((s, r) => s + r.refundAmountFen, 0),
      totalRechargeFen: rows.reduce((s, r) => s + r.rechargeAmountFen, 0),
      totalNetInflowFen: rows.reduce((s, r) => s + r.netInflowFen, 0),
      rows,
    };
  }

  getPaymentSummaryReport(input: BaseReportFilterInput): PaymentSummaryReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();
    const internal = this.buildPaymentSharesInternal(input);
    return {
      meta: this.buildMeta(input, canViewProfit),
      ...internal,
    };
  }

  // ==================== 7. 交接班 / 日结报表 ====================

  getShiftAndSettlementReport(input: BaseReportFilterInput): ShiftAndSettlementReportDTO {
    sessionManager.requirePermission('report.shift.view');
    const canViewProfit = this.checkCanViewProfit();

    const sConds = ['sh.biz_date >= ?', 'sh.biz_date <= ?'];
    const sArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      sConds.push('sh.cashier_id = ?');
      sArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      sConds.push('sh.terminal_id = ?');
      sArgs.push(input.terminalId);
    }

    const shifts = this.ctx.sqlite
      .prepare(
        `SELECT sh.id AS shiftId,
                sh.shift_no AS shiftNo,
                sh.biz_date AS bizDate,
                COALESCE(pt.name, '-') AS terminalName,
                COALESCE(emp.name, '-') AS cashierName,
                sh.status AS status,
                sh.start_at AS startAt,
                sh.end_at AS endAt,
                sh.opening_cash AS openingCashFen,
                sh.sales_amount AS salesAmountFen,
                sh.refund_amount AS refundAmountFen,
                sh.recharge_amount AS rechargeAmountFen,
                sh.expected_cash AS expectedCashFen,
                sh.counted_cash AS countedCashFen,
                sh.cash_diff AS cashDiffFen
         FROM shift sh
         LEFT JOIN pos_terminal pt ON pt.id = sh.terminal_id
         LEFT JOIN employee emp ON emp.id = sh.cashier_id
         WHERE ${sConds.join(' AND ')}
         ORDER BY sh.start_at DESC`,
      )
      .all(...sArgs) as ShiftReportRowDTO[];

    const rawSettlements = this.ctx.sqlite
      .prepare(
        `SELECT ds.id AS id,
                ds.biz_date AS bizDate,
                ds.shift_count AS shiftCount,
                ds.order_count AS orderCount,
                ds.sales_amount AS salesAmountFen,
                ds.refund_amount AS refundAmountFen,
                ds.net_amount AS netAmountFen,
                ds.discount_amount AS discountAmountFen,
                ds.recharge_amount AS rechargeAmountFen,
                ds.cash_diff AS cashDiffFen,
                ds.gross_profit AS grossProfitFen,
                COALESCE(emp.name, '-') AS settledByName,
                ds.settled_at AS settledAt
         FROM daily_settlement ds
         LEFT JOIN employee emp ON emp.id = ds.settled_by
         WHERE ds.biz_date >= ? AND ds.biz_date <= ?
         ORDER BY ds.biz_date DESC`,
      )
      .all(input.startDate, input.endDate) as Array<
      Omit<DailySettlementRowDTO, 'grossProfitFen'> & { grossProfitFen: number }
    >;

    const settlements: DailySettlementRowDTO[] = rawSettlements.map((s) => ({
      ...s,
      grossProfitFen: canViewProfit ? s.grossProfitFen : null,
    }));

    return {
      meta: this.buildMeta(input, canViewProfit),
      shifts,
      settlements,
    };
  }

  // ==================== 8. 退货原因分析报表 ====================

  getRefundAnalysisReport(input: BaseReportFilterInput): RefundAnalysisReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();

    const rConds = ['ro.is_practice = 0', 'ro.biz_date >= ?', 'ro.biz_date <= ?'];
    const rArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      rConds.push('ro.cashier_id = ?');
      rArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      rConds.push('ro.terminal_id = ?');
      rArgs.push(input.terminalId);
    }

    const reasonRows = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(NULLIF(ro.reason_code, ''), 'other') AS reasonCode,
                COUNT(*) AS refundCount,
                COALESCE(SUM(ro.total_qty), 0) AS totalQtyMilli,
                COALESCE(SUM(ro.refund_amount), 0) AS refundAmountFen
         FROM refund_order ro
         WHERE ${rConds.join(' AND ')}
         GROUP BY COALESCE(NULLIF(ro.reason_code, ''), 'other')
         ORDER BY refundAmountFen DESC`,
      )
      .all(...rArgs) as Array<{
      reasonCode: string;
      refundCount: number;
      totalQtyMilli: number;
      refundAmountFen: number;
    }>;

    const shares = calcShareBpList(reasonRows.map((r) => r.refundAmountFen));
    const byReason = reasonRows.map((r, idx) => ({
      reasonCode: r.reasonCode,
      reasonLabel: REFUND_REASON_LABELS[r.reasonCode] ?? r.reasonCode,
      refundCount: r.refundCount,
      totalQtyMilli: r.totalQtyMilli,
      refundAmountFen: r.refundAmountFen,
      shareBp: shares[idx] ?? 0,
    }));

    const topRefundProducts = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(roi.sku_id, 0) AS skuId,
                roi.barcode AS barcode,
                roi.product_name AS productName,
                COALESCE(SUM(roi.qty), 0) AS refundQtyMilli,
                COALESCE(SUM(roi.amount), 0) AS refundAmountFen,
                COUNT(DISTINCT ro.id) AS refundCount
         FROM refund_order_item roi
         INNER JOIN refund_order ro ON ro.id = roi.refund_id
         WHERE ${rConds.join(' AND ')}
         GROUP BY COALESCE(roi.sku_id, 0), roi.product_name
         ORDER BY refundAmountFen DESC
         LIMIT 30`,
      )
      .all(...rArgs) as RefundAnalysisReportDTO['topRefundProducts'];

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalRefundCount: byReason.reduce((s, r) => s + r.refundCount, 0),
      totalRefundAmountFen: byReason.reduce((s, r) => s + r.refundAmountFen, 0),
      byReason,
      topRefundProducts,
    };
  }

  // ==================== 9. 毛利分析报表（强制校验 report.profit.view 权限） ====================

  getGrossProfitReport(input: QueryGrossProfitReportInput): GrossProfitReportDTO {
    // 严格要求 report.profit.view 权限，无权限直接拒绝访问！
    sessionManager.requirePermission('report.profit.view');
    const catIds = this.expandCategoryIds(input.categoryId);

    const rows: GrossProfitRowDTO[] = [];

    if (input.groupBy === 'date') {
      const soConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
      const soArgs: Array<string | number> = [input.startDate, input.endDate];
      if (input.cashierId) {
        soConds.push('cashier_id = ?');
        soArgs.push(input.cashierId);
      }
      if (input.terminalId) {
        soConds.push('terminal_id = ?');
        soArgs.push(input.terminalId);
      }

      const sByDate = this.ctx.sqlite
        .prepare(
          `SELECT biz_date AS bizDate,
                  COALESCE(SUM(total_qty), 0) AS saleQty,
                  COALESCE(SUM(payable_amount), 0) AS saleAmt,
                  COALESCE(SUM(cost_amount), 0) AS saleCost
           FROM sales_order
           WHERE ${soConds.join(' AND ')}
           GROUP BY biz_date
           ORDER BY biz_date DESC`,
        )
        .all(...soArgs) as Array<{
        bizDate: string;
        saleQty: number;
        saleAmt: number;
        saleCost: number;
      }>;

      const rByDate = this.ctx.sqlite
        .prepare(
          `SELECT biz_date AS bizDate,
                  COALESCE(SUM(total_qty), 0) AS refQty,
                  COALESCE(SUM(refund_amount), 0) AS refAmt,
                  COALESCE(SUM(CASE WHEN stock_mode = 'restock' THEN cost_amount ELSE 0 END), 0) AS refCost
           FROM refund_order
           WHERE ${soConds.join(' AND ')}
           GROUP BY biz_date`,
        )
        .all(...soArgs) as Array<{
        bizDate: string;
        refQty: number;
        refAmt: number;
        refCost: number;
      }>;

      const allDates = Array.from(
        new Set([...sByDate.map((x) => x.bizDate), ...rByDate.map((x) => x.bizDate)]),
      ).sort((a, b) => (a < b ? 1 : -1));
      const sMap = new Map(sByDate.map((x) => [x.bizDate, x]));
      const rMap = new Map(rByDate.map((x) => [x.bizDate, x]));

      for (const d of allDates) {
        const s = sMap.get(d);
        const r = rMap.get(d);
        const saleAmt = s?.saleAmt ?? 0;
        const refAmt = r?.refAmt ?? 0;
        const netSales = saleAmt - refAmt;
        const netCost = (s?.saleCost ?? 0) - (r?.refCost ?? 0);
        rows.push({
          key: d,
          label: d,
          subLabel: '营业日汇总',
          netQtyMilli: (s?.saleQty ?? 0) - (r?.refQty ?? 0),
          saleAmountFen: saleAmt,
          refundAmountFen: refAmt,
          netSalesFen: netSales,
          netCostFen: netCost,
          grossProfitFen: netSales - netCost,
          grossMarginBp: calcGrossMarginBp(netSales, netCost),
        });
      }
    } else if (input.groupBy === 'category') {
      const catRep = this.getCategorySalesReport(input);
      for (const c of catRep.rows) {
        rows.push({
          key: String(c.categoryId),
          label: c.categoryName,
          subLabel: `占比 ${bpToPercentString(c.shareBp)}`,
          netQtyMilli: c.netQtyMilli,
          saleAmountFen: c.saleAmountFen,
          refundAmountFen: c.refundAmountFen,
          netSalesFen: c.netAmountFen,
          netCostFen: c.netCostFen ?? 0,
          grossProfitFen: c.grossProfitFen ?? 0,
          grossMarginBp: c.grossMarginBp ?? 0,
        });
      }
    } else {
      const prodRep = this.getProductRankingReport({
        ...input,
        orderBy: 'profit',
        topN: 200,
        slowMovingDays: 30,
      });
      for (const p of prodRep.topItems) {
        rows.push({
          key: String(p.skuId),
          label: p.productName,
          subLabel: `${p.barcode}${p.specText ? ` · ${p.specText}` : ''}`,
          netQtyMilli: p.netQtyMilli,
          saleAmountFen: p.saleAmountFen,
          refundAmountFen: p.refundAmountFen,
          netSalesFen: p.netAmountFen,
          netCostFen: p.netCostFen ?? 0,
          grossProfitFen: p.grossProfitFen ?? 0,
          grossMarginBp: p.grossMarginBp ?? 0,
        });
      }
    }

    // 针对整单或所选过滤汇总总净销售额与总成本
    const totalNetSalesFen = rows.reduce((s, r) => s + r.netSalesFen, 0);
    const totalNetCostFen = rows.reduce((s, r) => s + r.netCostFen, 0);
    const totalGrossProfitFen = totalNetSalesFen - totalNetCostFen;

    void catIds;
    return {
      meta: this.buildMeta(input, true),
      groupBy: input.groupBy,
      totalNetSalesFen,
      totalNetCostFen,
      totalGrossProfitFen,
      overallMarginBp: calcGrossMarginBp(totalNetSalesFen, totalNetCostFen),
      rows,
    };
  }

  // ==================== 10. 库存与进销存汇总报表（期初 + 入库 - 出库 = 期末） ====================

  getInventoryJxcReport(input: QueryInventoryJxcReportInput): InventoryJxcReportDTO {
    sessionManager.requirePermission('report.stock.view');
    const canViewProfit = this.checkCanViewProfit();
    const catIds = this.expandCategoryIds(input.categoryId);

    const skuConds = ['sku.deleted_at IS NULL', 'p.deleted_at IS NULL'];
    const skuArgs: Array<string | number> = [];
    if (catIds && catIds.length > 0) {
      skuConds.push(`p.category_id IN (${catIds.map(() => '?').join(',')})`);
      skuArgs.push(...catIds);
    }
    if (input.keyword && input.keyword.trim()) {
      const kw = `%${input.keyword.trim()}%`;
      skuConds.push(
        '(p.name LIKE ? OR p.pinyin LIKE ? OR EXISTS (SELECT 1 FROM product_barcode pb WHERE pb.sku_id = sku.id AND pb.barcode LIKE ?))',
      );
      skuArgs.push(kw, kw, kw);
    }

    const whereSku = skuConds.join(' AND ');
    const countRow = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM product_sku sku
         INNER JOIN product p ON p.id = sku.product_id
         WHERE ${whereSku}`,
      )
      .get(...skuArgs) as { cnt: number };

    const offset = (input.page - 1) * input.pageSize;
    const skuRows = this.ctx.sqlite
      .prepare(
        `SELECT sku.id AS skuId,
                p.name AS productName,
                sku.spec_text AS specText,
                p.product_type AS productType,
                COALESCE(cat.name, '未分类') AS categoryName,
                COALESCE(u.name, '件') AS unitName,
                (SELECT pb.barcode FROM product_barcode pb WHERE pb.sku_id = sku.id ORDER BY pb.is_primary DESC, pb.id ASC LIMIT 1) AS barcode
         FROM product_sku sku
         INNER JOIN product p ON p.id = sku.product_id
         LEFT JOIN category cat ON cat.id = p.category_id
         LEFT JOIN unit u ON u.id = p.unit_id
         WHERE ${whereSku}
         ORDER BY sku.id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...skuArgs, input.pageSize, offset) as Array<{
      skuId: number;
      productName: string;
      specText: string;
      productType: string;
      categoryName: string;
      unitName: string;
      barcode: string | null;
    }>;

    // 统计全部匹配商品的进销存汇总总额（基于台账精确计算）
    const totalAgg = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN il.biz_date < ? THEN il.cost_change ELSE 0 END), 0) AS openCost,
                COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND (il.qty_change > 0 OR (il.qty_change = 0 AND il.cost_change > 0)) THEN il.cost_change ELSE 0 END), 0) AS inCost,
                COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND (il.qty_change < 0 OR (il.qty_change = 0 AND il.cost_change < 0)) THEN -il.cost_change ELSE 0 END), 0) AS outCost,
                COALESCE(SUM(CASE WHEN il.biz_date <= ? THEN il.cost_change ELSE 0 END), 0) AS closeCost
         FROM inventory_ledger il
         INNER JOIN product_sku sku ON sku.id = il.sku_id
         INNER JOIN product p ON p.id = sku.product_id
         WHERE ${whereSku}`,
      )
      .get(
        input.startDate,
        input.startDate,
        input.endDate,
        input.startDate,
        input.endDate,
        input.endDate,
        ...skuArgs,
      ) as {
      openCost: number;
      inCost: number;
      outCost: number;
      closeCost: number;
    };

    const pageSkuIds = skuRows.map((r) => r.skuId);
    const ledgerBySku = new Map<
      number,
      {
        openQty: number;
        openCost: number;
        inQty: number;
        inCost: number;
        outQty: number;
        outCost: number;
        cumCloseQty: number;
        cumCloseCost: number;
      }
    >();

    if (pageSkuIds.length > 0) {
      const ph = pageSkuIds.map(() => '?').join(',');
      const aggRows = this.ctx.sqlite
        .prepare(
          `SELECT il.sku_id AS skuId,
                  COALESCE(SUM(CASE WHEN il.biz_date < ? THEN il.qty_change ELSE 0 END), 0) AS openQty,
                  COALESCE(SUM(CASE WHEN il.biz_date < ? THEN il.cost_change ELSE 0 END), 0) AS openCost,
                  COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND il.qty_change > 0 THEN il.qty_change ELSE 0 END), 0) AS inQty,
                  COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND (il.qty_change > 0 OR (il.qty_change = 0 AND il.cost_change > 0)) THEN il.cost_change ELSE 0 END), 0) AS inCost,
                  COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND il.qty_change < 0 THEN -il.qty_change ELSE 0 END), 0) AS outQty,
                  COALESCE(SUM(CASE WHEN il.biz_date >= ? AND il.biz_date <= ? AND (il.qty_change < 0 OR (il.qty_change = 0 AND il.cost_change < 0)) THEN -il.cost_change ELSE 0 END), 0) AS outCost,
                  COALESCE(SUM(CASE WHEN il.biz_date <= ? THEN il.qty_change ELSE 0 END), 0) AS cumCloseQty,
                  COALESCE(SUM(CASE WHEN il.biz_date <= ? THEN il.cost_change ELSE 0 END), 0) AS cumCloseCost
           FROM inventory_ledger il
           WHERE il.sku_id IN (${ph})
           GROUP BY il.sku_id`,
        )
        .all(
          input.startDate,
          input.startDate,
          input.startDate,
          input.endDate,
          input.startDate,
          input.endDate,
          input.startDate,
          input.endDate,
          input.startDate,
          input.endDate,
          input.endDate,
          input.endDate,
          ...pageSkuIds,
        ) as Array<{
        skuId: number;
        openQty: number;
        openCost: number;
        inQty: number;
        inCost: number;
        outQty: number;
        outCost: number;
        cumCloseQty: number;
        cumCloseCost: number;
      }>;

      for (const ar of aggRows) {
        ledgerBySku.set(ar.skuId, ar);
      }
    }

    let allBalanced = totalAgg.openCost + totalAgg.inCost - totalAgg.outCost === totalAgg.closeCost;

    const rows: JxcSummaryRowDTO[] = skuRows.map((sr) => {
      const lg = ledgerBySku.get(sr.skuId) ?? {
        openQty: 0,
        openCost: 0,
        inQty: 0,
        inCost: 0,
        outQty: 0,
        outCost: 0,
        cumCloseQty: 0,
        cumCloseCost: 0,
      };
      const chk = computeJxcClosingAndCheck({
        openingQtyMilli: lg.openQty,
        openingCostFen: lg.openCost,
        inQtyMilli: lg.inQty,
        inCostFen: lg.inCost,
        outQtyMilli: lg.outQty,
        outCostFen: lg.outCost,
        expectedClosingQtyMilli: lg.cumCloseQty,
        expectedClosingCostFen: lg.cumCloseCost,
      });
      if (!chk.balanced) allBalanced = false;

      return {
        skuId: sr.skuId,
        barcode: sr.barcode ?? '-',
        productName: sr.productName,
        specText: sr.specText,
        categoryName: sr.categoryName,
        unitName: sr.unitName,
        isWeighted: sr.productType === 'weighted',
        openingQtyMilli: lg.openQty,
        openingCostFen: canViewProfit ? lg.openCost : null,
        inQtyMilli: lg.inQty,
        inCostFen: canViewProfit ? lg.inCost : null,
        outQtyMilli: lg.outQty,
        outCostFen: canViewProfit ? lg.outCost : null,
        closingQtyMilli: chk.closingQtyMilli,
        closingCostFen: canViewProfit ? chk.closingCostFen : null,
        balanced: chk.balanced,
      };
    });

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalSkus: countRow.cnt,
      totalOpeningCostFen: canViewProfit ? totalAgg.openCost : null,
      totalInCostFen: canViewProfit ? totalAgg.inCost : null,
      totalOutCostFen: canViewProfit ? totalAgg.outCost : null,
      totalClosingCostFen: canViewProfit ? totalAgg.closeCost : null,
      allBalanced,
      rows,
    };
  }

  // ==================== 11. 会员统计报表 ====================

  getMemberReport(input: BaseReportFilterInput): MemberReportDTO {
    sessionManager.requirePermission('report.member.view');
    const canViewProfit = this.checkCanViewProfit();
    const { startMs, endMs } = ymdRangeToEpochMs(input.startDate, input.endDate);

    const memberBase = this.ctx.sqlite
      .prepare(
        `SELECT COUNT(*) AS totalCnt,
                COALESCE(SUM(CASE WHEN created_at >= ? AND created_at <= ? THEN 1 ELSE 0 END), 0) AS newCnt,
                COALESCE(SUM(balance_principal), 0) AS sumPrincipal,
                COALESCE(SUM(balance_gift), 0) AS sumGift
         FROM member
         WHERE deleted_at IS NULL`,
      )
      .get(startMs, endMs) as {
      totalCnt: number;
      newCnt: number;
      sumPrincipal: number;
      sumGift: number;
    };

    const soConds = ['is_practice = 0', 'biz_date >= ?', 'biz_date <= ?'];
    const soArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      soConds.push('cashier_id = ?');
      soArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      soConds.push('terminal_id = ?');
      soArgs.push(input.terminalId);
    }

    const memberVsGuest = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN member_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS memberOrders,
                COALESCE(SUM(CASE WHEN member_id IS NULL THEN 1 ELSE 0 END), 0) AS guestOrders,
                COALESCE(SUM(CASE WHEN member_id IS NOT NULL THEN payable_amount ELSE 0 END), 0) AS memberSales,
                COALESCE(SUM(CASE WHEN member_id IS NULL THEN payable_amount ELSE 0 END), 0) AS guestSales
         FROM sales_order
         WHERE ${soConds.join(' AND ')}`,
      )
      .get(...soArgs) as {
      memberOrders: number;
      guestOrders: number;
      memberSales: number;
      guestSales: number;
    };

    const rcAgg = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN type = 'recharge' THEN principal_amount ELSE -principal_amount END), 0) AS netPrincipal,
                COALESCE(SUM(CASE WHEN type = 'recharge' THEN gift_amount ELSE 0 END), 0) AS giftAmt
         FROM member_recharge
         WHERE biz_date >= ? AND biz_date <= ?`,
      )
      .get(input.startDate, input.endDate) as { netPrincipal: number; giftAmt: number };

    const ptsAgg = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN points_change > 0 THEN points_change ELSE 0 END), 0) AS issued,
                COALESCE(SUM(CASE WHEN points_change < 0 THEN -points_change ELSE 0 END), 0) AS consumed
         FROM member_points_ledger
         WHERE created_at >= ? AND created_at <= ?`,
      )
      .get(startMs, endMs) as { issued: number; consumed: number };

    const topConsumers = this.ctx.sqlite
      .prepare(
        `SELECT m.id AS memberId,
                m.card_no AS cardNo,
                COALESCE(NULLIF(m.name, ''), '会员') AS name,
                m.phone AS phone,
                COALESCE(lv.name, '普通会员') AS levelName,
                COUNT(so.id) AS orderCount,
                COALESCE(SUM(so.payable_amount), 0) AS spentAmountFen,
                (m.balance_principal + m.balance_gift) AS currentBalanceFen,
                m.points AS currentPoints
         FROM sales_order so
         INNER JOIN member m ON m.id = so.member_id
         LEFT JOIN member_level lv ON lv.id = m.level_id
         WHERE so.is_practice = 0 AND so.biz_date >= ? AND so.biz_date <= ?
         GROUP BY m.id
         ORDER BY spentAmountFen DESC
         LIMIT 20`,
      )
      .all(input.startDate, input.endDate) as MemberReportDTO['topConsumers'];

    const totalSales = memberVsGuest.memberSales + memberVsGuest.guestSales;
    const shareArr = calcShareBpList([memberVsGuest.memberSales, memberVsGuest.guestSales]);

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalMembers: memberBase.totalCnt,
      newMembersInPeriod: memberBase.newCnt,
      memberOrderCount: memberVsGuest.memberOrders,
      guestOrderCount: memberVsGuest.guestOrders,
      memberSalesFen: memberVsGuest.memberSales,
      guestSalesFen: memberVsGuest.guestSales,
      memberSalesShareBp: totalSales > 0 ? (shareArr[0] ?? 0) : 0,
      totalStoredPrincipalFen: memberBase.sumPrincipal,
      totalStoredGiftFen: memberBase.sumGift,
      periodRechargePrincipalFen: rcAgg.netPrincipal,
      periodRechargeGiftFen: rcAgg.giftAmt,
      pointsIssued: ptsAgg.issued,
      pointsConsumed: ptsAgg.consumed,
      topConsumers,
    };
  }

  // ==================== 12. 促销效果报表 ====================

  getPromotionEffectReport(input: BaseReportFilterInput): PromotionEffectReportDTO {
    sessionManager.requirePermission('report.sales.view');
    const canViewProfit = this.checkCanViewProfit();

    const soConds = ['so.is_practice = 0', 'so.biz_date >= ?', 'so.biz_date <= ?'];
    const soArgs: Array<string | number> = [input.startDate, input.endDate];
    if (input.cashierId) {
      soConds.push('so.cashier_id = ?');
      soArgs.push(input.cashierId);
    }
    if (input.terminalId) {
      soConds.push('so.terminal_id = ?');
      soArgs.push(input.terminalId);
    }

    const totalRow = this.ctx.sqlite
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN (so.promo_discount > 0 OR so.coupon_discount > 0) THEN 1 ELSE 0 END), 0) AS promoOrders,
                COALESCE(SUM(so.promo_discount), 0) AS sumPromo,
                COALESCE(SUM(so.coupon_discount), 0) AS sumCoupon
         FROM sales_order so
         WHERE ${soConds.join(' AND ')}`,
      )
      .get(...soArgs) as { promoOrders: number; sumPromo: number; sumCoupon: number };

    const promoRows = this.ctx.sqlite
      .prepare(
        `SELECT sod.source_type AS sourceType,
                sod.promotion_id AS promotionId,
                COALESCE(p.name, sod.name) AS promotionName,
                COUNT(DISTINCT so.id) AS orderCount,
                COALESCE(SUM(sod.amount), 0) AS discountAmountFen,
                COALESCE(SUM(so.payable_amount), 0) AS drivenSalesFen
         FROM sales_order_discount sod
         INNER JOIN sales_order so ON so.id = sod.order_id
         LEFT JOIN promotion p ON p.id = sod.promotion_id
         WHERE ${soConds.join(' AND ')} AND sod.source_type IN ('promotion', 'coupon')
         GROUP BY sod.source_type, COALESCE(sod.promotion_id, 0), COALESCE(p.name, sod.name)
         ORDER BY discountAmountFen DESC`,
      )
      .all(...soArgs) as Array<{
      sourceType: 'promotion' | 'coupon';
      promotionId: number | null;
      promotionName: string;
      orderCount: number;
      discountAmountFen: number;
      drivenSalesFen: number;
    }>;

    const rows: PromotionEffectRowDTO[] = promoRows.map((r, idx) => {
      const denom = r.drivenSalesFen + r.discountAmountFen;
      const rateBp = denom > 0 ? Math.round((r.discountAmountFen * 10000) / denom) : 0;
      return {
        key: `${r.sourceType}_${r.promotionId ?? idx}`,
        promotionId: r.promotionId,
        promotionName: r.promotionName,
        sourceType: r.sourceType,
        orderCount: r.orderCount,
        drivenSalesFen: r.drivenSalesFen,
        discountAmountFen: r.discountAmountFen,
        discountRateBp: rateBp,
      };
    });

    return {
      meta: this.buildMeta(input, canViewProfit),
      totalPromoOrders: totalRow.promoOrders,
      totalPromoDiscountFen: totalRow.sumPromo,
      totalCouponDiscountFen: totalRow.sumCoupon,
      rows,
    };
  }

  // ==================== 全部 14 种报表统一导出格式化 Excel ====================

  async exportReportToFile(input: ExportReportExcelInput, filePath: string): Promise<number> {
    sessionManager.requirePermission('report.export');
    const canViewProfit = this.checkCanViewProfit();

    if (input.reportKind === 'gross_profit' && !canViewProfit) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: '当前账号无毛利与成本查看权限，禁止导出毛利报表',
      });
    }

    const wb = new ExcelJS.Workbook();
    wb.creator = '智慧收银 · 本地单机版';
    wb.created = new Date();

    const addHeaderTitle = (ws: ExcelJS.Worksheet, title: string, colCount: number): void => {
      ws.mergeCells(1, 1, 1, Math.max(2, colCount));
      const titleCell = ws.getCell(1, 1);
      titleCell.value = `${title}（${input.startDate} 至 ${input.endDate}）`;
      titleCell.font = { size: 14, bold: true };
      titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
      ws.getRow(1).height = 26;
    };

    const styleTableHeader = (row: ExcelJS.Row): void => {
      row.font = { bold: true };
      row.height = 22;
      row.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF1F5F9' },
        };
      });
    };

    let exportedRows = 0;

    switch (input.reportKind) {
      case 'dashboard': {
        const data = this.getDashboard({ ...input, trendDays: 'custom' });
        const ws = wb.addWorksheet('营业概况趋势');
        const headers = canViewProfit
          ? ['营业日期', '订单笔数', '销售总额(元)', '退货总额(元)', '净销售额(元)', '净毛利(元)']
          : ['营业日期', '订单笔数', '销售总额(元)', '退货总额(元)', '净销售额(元)'];
        addHeaderTitle(ws, '营业概况每日趋势表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const t of data.trend) {
          const rowVals = [
            t.bizDate,
            t.orderCount,
            fenToYuanString(t.salesAmountFen),
            fenToYuanString(t.refundAmountFen),
            fenToYuanString(t.netSalesAmountFen),
          ];
          if (canViewProfit) rowVals.push(fenToYuanString(t.grossProfitFen ?? 0));
          ws.addRow(rowVals);
          exportedRows++;
        }
        break;
      }

      case 'sales_detail': {
        const data = this.getSalesDetailReport({
          ...input,
          keyword: input.keyword,
          page: 1,
          pageSize: 200,
        });
        const ws = wb.addWorksheet('销售明细报表');
        const headers = canViewProfit
          ? ['订单号', '营业日', '成交时间', '终端', '收银员', '会员', '条码', '商品名称', '数量', '成交小计(元)', '成本(元)', '毛利(元)', '支付方式']
          : ['订单号', '营业日', '成交时间', '终端', '收银员', '会员', '条码', '商品名称', '数量', '成交小计(元)', '支付方式'];
        addHeaderTitle(ws, '销售订单及商品明细报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const o of data.items) {
          for (const l of o.lines) {
            const r = [
              o.orderNo,
              o.bizDate,
              formatDateTime(o.createdAt),
              o.terminalName,
              o.cashierName,
              o.memberName ?? '散客',
              l.barcode,
              l.productName,
              milliToQtyString(l.qtyMilli, l.isWeighted),
              fenToYuanString(l.amountFen),
            ];
            if (canViewProfit) {
              r.push(fenToYuanString(l.costAmountFen ?? 0), fenToYuanString(l.grossProfitFen ?? 0));
            }
            r.push(o.paySummary);
            ws.addRow(r);
            exportedRows++;
          }
        }
        break;
      }

      case 'product_ranking':
      case 'slow_moving': {
        const data = this.getProductRankingReport({
          ...input,
          orderBy: input.orderBy ?? 'amount',
          topN: input.topN ?? 100,
          slowMovingDays: input.slowMovingDays ?? 30,
        });
        if (input.reportKind === 'product_ranking') {
          const ws = wb.addWorksheet('商品畅销排行');
          const headers = canViewProfit
            ? ['排名', '条码', '商品名称', '分类', '净销量', '销售额(元)', '退货额(元)', '净销售额(元)', '毛利额(元)', '毛利率']
            : ['排名', '条码', '商品名称', '分类', '净销量', '销售额(元)', '退货额(元)', '净销售额(元)'];
          addHeaderTitle(ws, '商品销售排行榜', headers.length);
          styleTableHeader(ws.addRow(headers));
          for (const p of data.topItems) {
            const r: Array<string | number> = [
              p.rank,
              p.barcode,
              p.productName,
              p.categoryName,
              milliToQtyString(p.netQtyMilli, p.isWeighted),
              fenToYuanString(p.saleAmountFen),
              fenToYuanString(p.refundAmountFen),
              fenToYuanString(p.netAmountFen),
            ];
            if (canViewProfit) {
              r.push(fenToYuanString(p.grossProfitFen ?? 0), bpToPercentString(p.grossMarginBp));
            }
            ws.addRow(r);
            exportedRows++;
          }
        } else {
          const ws = wb.addWorksheet('滞销商品清单');
          const headers = canViewProfit
            ? ['条码', '商品名称', '分类', '当前库存', '库存资金占用(元)', '零售单价(元)', '最后销售日', '滞销天数']
            : ['条码', '商品名称', '分类', '当前库存', '零售单价(元)', '最后销售日', '滞销天数'];
          addHeaderTitle(ws, `近 ${input.slowMovingDays ?? 30} 天滞销商品清单`, headers.length);
          styleTableHeader(ws.addRow(headers));
          for (const s of data.slowMovingItems) {
            const r: Array<string | number> = [
              s.barcode,
              s.productName,
              s.categoryName,
              milliToQtyString(s.currentStockQtyMilli, s.isWeighted),
            ];
            if (canViewProfit) r.push(fenToYuanString(s.stockCostAmountFen ?? 0));
            r.push(
              fenToYuanString(s.retailPriceFen),
              s.lastSoldDate ?? '从未销售',
              s.idleDays ?? '-',
            );
            ws.addRow(r);
            exportedRows++;
          }
        }
        break;
      }

      case 'category_sales': {
        const data = this.getCategorySalesReport(input);
        const ws = wb.addWorksheet('分类销售报表');
        const headers = canViewProfit
          ? ['分类名称', '净销量', '销售额(元)', '退货额(元)', '净销售额(元)', '销售占比', '毛利额(元)', '毛利率']
          : ['分类名称', '净销量', '销售额(元)', '退货额(元)', '净销售额(元)', '销售占比'];
        addHeaderTitle(ws, '商品分类销售报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const c of data.rows) {
          const r: Array<string | number> = [
            c.categoryName,
            milliToQtyString(c.netQtyMilli),
            fenToYuanString(c.saleAmountFen),
            fenToYuanString(c.refundAmountFen),
            fenToYuanString(c.netAmountFen),
            bpToPercentString(c.shareBp),
          ];
          if (canViewProfit) {
            r.push(fenToYuanString(c.grossProfitFen ?? 0), bpToPercentString(c.grossMarginBp));
          }
          ws.addRow(r);
          exportedRows++;
        }
        break;
      }

      case 'cashier_performance': {
        const data = this.getCashierPerformanceReport(input);
        const ws = wb.addWorksheet('收银员业绩');
        const headers = ['工号', '收银员', '销售单数', '销售总额(元)', '退货单数', '退货金额(元)', '净销售额(元)', '客单价(元)', '现金收款(元)', '手工折扣(元)'];
        addHeaderTitle(ws, '收银员业绩报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const c of data.rows) {
          ws.addRow([
            c.cashierCode,
            c.cashierName,
            c.orderCount,
            fenToYuanString(c.salesAmountFen),
            c.refundCount,
            fenToYuanString(c.refundAmountFen),
            fenToYuanString(c.netSalesAmountFen),
            fenToYuanString(c.avgTicketFen),
            fenToYuanString(c.cashSalesFen),
            fenToYuanString(c.manualDiscountFen),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'payment_summary': {
        const data = this.getPaymentSummaryReport(input);
        const ws = wb.addWorksheet('支付方式汇总');
        const headers = ['支付方式', '交易笔数', '销售收款(元)', '销售退款(元)', '储值充值净额(元)', '净入账总额(元)', '销售占比'];
        addHeaderTitle(ws, '支付方式收支汇总表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const p of data.rows) {
          ws.addRow([
            p.payMethodName,
            p.txCount,
            fenToYuanString(p.salesAmountFen),
            fenToYuanString(p.refundAmountFen),
            fenToYuanString(p.rechargeAmountFen),
            fenToYuanString(p.netInflowFen),
            bpToPercentString(p.shareBp),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'shift_settlement': {
        const data = this.getShiftAndSettlementReport(input);
        const ws1 = wb.addWorksheet('交接班记录');
        const h1 = ['班次号', '营业日', '终端', '收银员', '状态', '备用金(元)', '销售额(元)', '退货额(元)', '应有现金(元)', '实点现金(元)', '长短款(元)'];
        addHeaderTitle(ws1, '交接班明细报表', h1.length);
        styleTableHeader(ws1.addRow(h1));
        for (const s of data.shifts) {
          ws1.addRow([
            s.shiftNo,
            s.bizDate,
            s.terminalName,
            s.cashierName,
            s.status === 'closed' ? '已交班' : '当班中',
            fenToYuanString(s.openingCashFen),
            fenToYuanString(s.salesAmountFen),
            fenToYuanString(s.refundAmountFen),
            s.expectedCashFen !== null ? fenToYuanString(s.expectedCashFen) : '-',
            s.countedCashFen !== null ? fenToYuanString(s.countedCashFen) : '-',
            s.cashDiffFen !== null ? fenToYuanString(s.cashDiffFen) : '-',
          ]);
          exportedRows++;
        }

        const ws2 = wb.addWorksheet('营业日结报表');
        const h2 = ['营业日', '班次数', '订单数', '销售额(元)', '退货额(元)', '净销售额(元)', '充值额(元)', '现金长短款(元)', '日结人', '日结时间'];
        addHeaderTitle(ws2, '营业日结汇总报表', h2.length);
        styleTableHeader(ws2.addRow(h2));
        for (const d of data.settlements) {
          ws2.addRow([
            d.bizDate,
            d.shiftCount,
            d.orderCount,
            fenToYuanString(d.salesAmountFen),
            fenToYuanString(d.refundAmountFen),
            fenToYuanString(d.netAmountFen),
            fenToYuanString(d.rechargeAmountFen),
            fenToYuanString(d.cashDiffFen),
            d.settledByName,
            formatDateTime(d.settledAt),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'refund_analysis': {
        const data = this.getRefundAnalysisReport(input);
        const ws = wb.addWorksheet('退货原因分析');
        const headers = ['退货原因', '退货单数', '退货总数量', '退货总金额(元)', '金额占比'];
        addHeaderTitle(ws, '退货原因统计报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const r of data.byReason) {
          ws.addRow([
            r.reasonLabel,
            r.refundCount,
            milliToQtyString(r.totalQtyMilli),
            fenToYuanString(r.refundAmountFen),
            bpToPercentString(r.shareBp),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'gross_profit': {
        const data = this.getGrossProfitReport({
          ...input,
          groupBy: input.groupBy ?? 'product',
        });
        const ws = wb.addWorksheet('毛利分析报表');
        const headers = ['维度项', '附加信息', '净销量', '销售额(元)', '退货额(元)', '净销售额(元)', '移动加权净成本(元)', '毛利额(元)', '毛利率'];
        addHeaderTitle(ws, '移动加权平均毛利分析报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const r of data.rows) {
          ws.addRow([
            r.label,
            r.subLabel,
            milliToQtyString(r.netQtyMilli),
            fenToYuanString(r.saleAmountFen),
            fenToYuanString(r.refundAmountFen),
            fenToYuanString(r.netSalesFen),
            fenToYuanString(r.netCostFen),
            fenToYuanString(r.grossProfitFen),
            bpToPercentString(r.grossMarginBp),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'inventory_jxc': {
        const data = this.getInventoryJxcReport({
          ...input,
          keyword: input.keyword,
          page: 1,
          pageSize: 500,
        });
        const ws = wb.addWorksheet('进销存汇总');
        const headers = canViewProfit
          ? ['条码', '商品名称', '分类', '期初数量', '期初成本(元)', '期间入库量', '期间入库成本(元)', '期间出库量', '期间出库成本(元)', '期末数量', '期末成本(元)', '平衡校验']
          : ['条码', '商品名称', '分类', '期初数量', '期间入库量', '期间出库量', '期末数量', '平衡校验'];
        addHeaderTitle(ws, '进销存平衡汇总表 (期初+入库-出库=期末)', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const r of data.rows) {
          const vals: Array<string | number> = canViewProfit
            ? [
                r.barcode,
                r.productName,
                r.categoryName,
                milliToQtyString(r.openingQtyMilli, r.isWeighted),
                fenToYuanString(r.openingCostFen ?? 0),
                milliToQtyString(r.inQtyMilli, r.isWeighted),
                fenToYuanString(r.inCostFen ?? 0),
                milliToQtyString(r.outQtyMilli, r.isWeighted),
                fenToYuanString(r.outCostFen ?? 0),
                milliToQtyString(r.closingQtyMilli, r.isWeighted),
                fenToYuanString(r.closingCostFen ?? 0),
                r.balanced ? '平衡' : '异常',
              ]
            : [
                r.barcode,
                r.productName,
                r.categoryName,
                milliToQtyString(r.openingQtyMilli, r.isWeighted),
                milliToQtyString(r.inQtyMilli, r.isWeighted),
                milliToQtyString(r.outQtyMilli, r.isWeighted),
                milliToQtyString(r.closingQtyMilli, r.isWeighted),
                r.balanced ? '平衡' : '异常',
              ];
          ws.addRow(vals);
          exportedRows++;
        }
        break;
      }

      case 'member_report': {
        const data = this.getMemberReport(input);
        const ws = wb.addWorksheet('会员消费排行');
        const headers = ['会员卡号', '姓名', '手机号', '等级', '区间消费笔数', '区间消费额(元)', '当前储值余额(元)', '当前可用积分'];
        addHeaderTitle(ws, '会员消费统计与 TOP 排行', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const m of data.topConsumers) {
          ws.addRow([
            m.cardNo,
            m.name,
            m.phone,
            m.levelName,
            m.orderCount,
            fenToYuanString(m.spentAmountFen),
            fenToYuanString(m.currentBalanceFen),
            m.currentPoints,
          ]);
          exportedRows++;
        }
        break;
      }

      case 'promotion_effect': {
        const data = this.getPromotionEffectReport(input);
        const ws = wb.addWorksheet('促销效果报表');
        const headers = ['活动/优惠券名称', '类型', '参与订单数', '带动成交销售额(元)', '优惠让利金额(元)', '优惠费效比'];
        addHeaderTitle(ws, '促销营销效果统计报表', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const p of data.rows) {
          ws.addRow([
            p.promotionName,
            p.sourceType === 'coupon' ? '代金券/优惠券' : '促销活动',
            p.orderCount,
            fenToYuanString(p.drivenSalesFen),
            fenToYuanString(p.discountAmountFen),
            bpToPercentString(p.discountRateBp),
          ]);
          exportedRows++;
        }
        break;
      }

      case 'audit_log': {
        sessionManager.requirePermission('report.audit_log.view');
        const { startMs, endMs } = ymdRangeToEpochMs(input.startDate, input.endDate);
        const logConds = ['ol.created_at >= ?', 'ol.created_at <= ?'];
        const logArgs: Array<string | number> = [startMs, endMs];
        if (input.keyword && input.keyword.trim()) {
          const kw = `%${input.keyword.trim()}%`;
          logConds.push('(ol.action LIKE ? OR ol.reason LIKE ? OR op.name LIKE ?)');
          logArgs.push(kw, kw, kw);
        }
        const logRows = this.ctx.sqlite
          .prepare(
            `SELECT ol.created_at AS createdAt,
                    ol.module AS module,
                    ol.action AS action,
                    op.name AS operatorName,
                    au.name AS authorizerName,
                    ol.target_id AS targetId,
                    ol.reason AS reason
             FROM operation_log ol
             LEFT JOIN employee op ON op.id = ol.operator_id
             LEFT JOIN employee au ON au.id = ol.authorizer_id
             WHERE ${logConds.join(' AND ')}
             ORDER BY ol.created_at DESC
             LIMIT 500`,
          )
          .all(...logArgs) as Array<{
          createdAt: number;
          module: string;
          action: string;
          operatorName: string | null;
          authorizerName: string | null;
          targetId: string | null;
          reason: string | null;
        }>;

        const ws = wb.addWorksheet('操作审计日志');
        const headers = ['时间', '模块', '动作编码', '操作员', '授权店长', '目标ID', '原因说明'];
        addHeaderTitle(ws, '系统敏感操作审计日志', headers.length);
        styleTableHeader(ws.addRow(headers));
        for (const l of logRows) {
          ws.addRow([
            formatDateTime(l.createdAt),
            l.module,
            l.action,
            l.operatorName ?? '-',
            l.authorizerName ?? '-',
            l.targetId ?? '-',
            l.reason ?? '-',
          ]);
          exportedRows++;
        }
        break;
      }
    }

    // 自适应设置合理列宽
    for (const ws of wb.worksheets) {
      ws.columns.forEach((col) => {
        col.width = 18;
      });
    }

    await wb.xlsx.writeFile(filePath);
    return exportedRows;
  }
}
