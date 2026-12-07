/**
 * 第 8 阶段：报表中心与营业概况仪表盘共享类型定义（完整覆盖需求 5.6 节全部 13 张报表 + 5 重交叉对账核验）
 *
 * 精度与权限铁律：
 * - 所有金额均为整数“分（Fen）”；
 * - 所有数量均为整数“千分位（Milli）”；
 * - 所有百分比/毛利率/同环比涨跌幅均为整数“万分比（Bp，如 2530 = 25.30%，-1200 = -12.00%）”；
 * - 涉及成本与毛利的字段在无 `report.profit.view` 权限时由后端直接物理脱敏置为 `null`。
 */

/** 通用多维报表筛选回显信息 */
export interface ReportFilterMetaDTO {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  cashierId: number | null;
  terminalId: number | null;
  categoryId: number | null;
  canViewProfit: boolean;
}

/** 报表中心筛选下拉字典（收银员列表、收银终端机列表） */
export interface ReportFilterOptionsDTO {
  cashiers: Array<{ id: number; code: string; name: string }>;
  terminals: Array<{ id: number; code: string; name: string }>;
}

/** 5 重报表与明细交叉对账一致性自检结果 */
export interface ReportCrossCheckDTO {
  allMatched: boolean;
  checks: Array<{
    key: string;
    label: string;
    leftValueFenOrMilli: number;
    rightValueFenOrMilli: number;
    diff: number;
    passed: boolean;
  }>;
}

// ==================== 1. 营业概况（首页仪表盘） ====================

export interface DashboardKpiDTO {
  /** 销售总额（应收实付合计，分） */
  salesAmountFen: number;
  /** 退货总额（分） */
  refundAmountFen: number;
  /** 净销售额 = 销售总额 - 退货总额（分） */
  netSalesAmountFen: number;
  /** 销售有效订单笔数 */
  orderCount: number;
  /** 退货笔数 */
  refundCount: number;
  /** 客单价 = round(销售总额 / 订单数)（分） */
  avgTicketFen: number;
  /** 总优惠让利金额（促销+会员+手工+代金券+正抹零，分） */
  totalDiscountFen: number;
  /** 净销售成本（无 report.profit.view 权限时为 null） */
  netCostFen: number | null;
  /** 净毛利额（无 report.profit.view 权限时为 null） */
  grossProfitFen: number | null;
  /** 净毛利率万分比（无 report.profit.view 权限时为 null） */
  grossMarginBp: number | null;

  /** 环比涨跌幅万分比（相对上一等长周期净销售额，null 代表基期为 0） */
  momGrowthBp: number | null;
  prevPeriodNetSalesFen: number;
  /** 同比涨跌幅万分比（单日对比上周同星期，区间对比前移 7/30 天同期，null 代表基期为 0） */
  yoyGrowthBp: number | null;
  yoyBaseNetSalesFen: number;
}

export interface TrendPointDTO {
  bizDate: string;
  salesAmountFen: number;
  refundAmountFen: number;
  netSalesAmountFen: number;
  orderCount: number;
  grossProfitFen: number | null;
}

export interface PayMethodShareDTO {
  payMethod: string;
  payMethodName: string;
  salesAmountFen: number;
  refundAmountFen: number;
  rechargeAmountFen: number;
  netInflowFen: number;
  txCount: number;
  /** 占总净收款比例（万分比） */
  shareBp: number;
}

export interface HourlySalesPointDTO {
  hour: number; // 0 ~ 23
  orderCount: number;
  salesAmountFen: number;
}

export interface DashboardReportDTO {
  meta: ReportFilterMetaDTO;
  kpi: DashboardKpiDTO;
  /** 近 7 天或 30 天（或当前所选区间逐日）销售趋势 */
  trend: TrendPointDTO[];
  /** 支付方式占比 */
  paymentShares: PayMethodShareDTO[];
  /** 24 小时时段销售分布 */
  hourlySales: HourlySalesPointDTO[];
  /** 交叉对账自检徽标 */
  crossCheck: ReportCrossCheckDTO;
}

// ==================== 2. 销售明细报表 ====================

export interface SalesDetailOrderLineDTO {
  lineNo: number;
  barcode: string;
  productName: string;
  specText: string;
  unitName: string;
  qtyMilli: number;
  isWeighted: boolean;
  retailPriceFen: number;
  salePriceFen: number;
  discountFen: number;
  amountFen: number;
  costAmountFen: number | null;
  grossProfitFen: number | null;
  refundedQtyMilli: number;
}

export interface SalesDetailOrderRowDTO {
  orderId: string;
  orderNo: string;
  bizDate: string;
  createdAt: number;
  terminalName: string;
  cashierName: string;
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
  costAmountFen: number | null;
  grossProfitFen: number | null;
  paySummary: string;
  lines: SalesDetailOrderLineDTO[];
}

export interface SalesDetailReportDTO {
  meta: ReportFilterMetaDTO;
  totalOrders: number;
  sumPayableFen: number;
  sumRefundedFen: number;
  sumDiscountFen: number;
  sumGrossProfitFen: number | null;
  items: SalesDetailOrderRowDTO[];
}

// ==================== 3. 商品销售排行 & 滞销商品报表 ====================

export interface ProductRankingRowDTO {
  rank: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  categoryName: string;
  unitName: string;
  isWeighted: boolean;
  saleQtyMilli: number;
  refundQtyMilli: number;
  netQtyMilli: number;
  saleAmountFen: number;
  refundAmountFen: number;
  netAmountFen: number;
  orderCount: number;
  netCostFen: number | null;
  grossProfitFen: number | null;
  grossMarginBp: number | null;
}

export interface SlowMovingProductRowDTO {
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  categoryName: string;
  isWeighted: boolean;
  currentStockQtyMilli: number;
  stockCostAmountFen: number | null;
  retailPriceFen: number;
  lastSoldDate: string | null;
  idleDays: number | null;
}

export interface ProductRankingReportDTO {
  meta: ReportFilterMetaDTO;
  topItems: ProductRankingRowDTO[];
  slowMovingItems: SlowMovingProductRowDTO[];
}

// ==================== 4. 分类销售报表 ====================

export interface CategorySalesRowDTO {
  categoryId: number;
  categoryName: string;
  netQtyMilli: number;
  saleAmountFen: number;
  refundAmountFen: number;
  netAmountFen: number;
  shareBp: number;
  netCostFen: number | null;
  grossProfitFen: number | null;
  grossMarginBp: number | null;
}

export interface CategorySalesReportDTO {
  meta: ReportFilterMetaDTO;
  totalNetAmountFen: number;
  totalGrossProfitFen: number | null;
  rows: CategorySalesRowDTO[];
}

// ==================== 5. 收银员业绩报表 ====================

export interface CashierPerformanceRowDTO {
  cashierId: number;
  cashierCode: string;
  cashierName: string;
  orderCount: number;
  salesAmountFen: number;
  refundCount: number;
  refundAmountFen: number;
  netSalesAmountFen: number;
  avgTicketFen: number;
  cashSalesFen: number;
  manualDiscountFen: number;
}

export interface CashierPerformanceReportDTO {
  meta: ReportFilterMetaDTO;
  rows: CashierPerformanceRowDTO[];
}

// ==================== 6. 支付方式汇总报表 ====================

export interface PaymentSummaryReportDTO {
  meta: ReportFilterMetaDTO;
  totalSalesFen: number;
  totalRefundFen: number;
  totalRechargeFen: number;
  totalNetInflowFen: number;
  rows: PayMethodShareDTO[];
}

// ==================== 7. 交接班 / 日结报表 ====================

export interface ShiftReportRowDTO {
  shiftId: string;
  shiftNo: string;
  bizDate: string;
  terminalName: string;
  cashierName: string;
  status: string;
  startAt: number;
  endAt: number | null;
  openingCashFen: number;
  salesAmountFen: number;
  refundAmountFen: number;
  rechargeAmountFen: number;
  expectedCashFen: number | null;
  countedCashFen: number | null;
  cashDiffFen: number | null;
}

export interface DailySettlementRowDTO {
  id: string;
  bizDate: string;
  shiftCount: number;
  orderCount: number;
  salesAmountFen: number;
  refundAmountFen: number;
  netAmountFen: number;
  discountAmountFen: number;
  rechargeAmountFen: number;
  cashDiffFen: number;
  grossProfitFen: number | null;
  settledByName: string;
  settledAt: number;
}

export interface ShiftAndSettlementReportDTO {
  meta: ReportFilterMetaDTO;
  shifts: ShiftReportRowDTO[];
  settlements: DailySettlementRowDTO[];
}

// ==================== 8. 退货原因分析报表 ====================

export interface RefundReasonStatDTO {
  reasonCode: string;
  reasonLabel: string;
  refundCount: number;
  totalQtyMilli: number;
  refundAmountFen: number;
  shareBp: number;
}

export interface RefundProductTopDTO {
  skuId: number;
  barcode: string;
  productName: string;
  refundQtyMilli: number;
  refundAmountFen: number;
  refundCount: number;
}

export interface RefundAnalysisReportDTO {
  meta: ReportFilterMetaDTO;
  totalRefundCount: number;
  totalRefundAmountFen: number;
  byReason: RefundReasonStatDTO[];
  topRefundProducts: RefundProductTopDTO[];
}

// ==================== 9. 毛利分析报表（需 report.profit.view 权限） ====================

export type ProfitGroupDimension = 'date' | 'product' | 'category';

export interface GrossProfitRowDTO {
  key: string;
  label: string;
  subLabel: string;
  netQtyMilli: number;
  saleAmountFen: number;
  refundAmountFen: number;
  netSalesFen: number;
  netCostFen: number;
  grossProfitFen: number;
  grossMarginBp: number;
}

export interface GrossProfitReportDTO {
  meta: ReportFilterMetaDTO;
  groupBy: ProfitGroupDimension;
  totalNetSalesFen: number;
  totalNetCostFen: number;
  totalGrossProfitFen: number;
  overallMarginBp: number;
  rows: GrossProfitRowDTO[];
}

// ==================== 10. 库存与进销存汇总报表（期初 + 入库 - 出库 = 期末） ====================

export interface JxcSummaryRowDTO {
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  categoryName: string;
  unitName: string;
  isWeighted: boolean;
  openingQtyMilli: number;
  openingCostFen: number | null;
  inQtyMilli: number;
  inCostFen: number | null;
  outQtyMilli: number;
  outCostFen: number | null;
  closingQtyMilli: number;
  closingCostFen: number | null;
  /** 恒等式校验：opening + in - out === closing */
  balanced: boolean;
}

export interface InventoryJxcReportDTO {
  meta: ReportFilterMetaDTO;
  totalSkus: number;
  totalOpeningCostFen: number | null;
  totalInCostFen: number | null;
  totalOutCostFen: number | null;
  totalClosingCostFen: number | null;
  allBalanced: boolean;
  rows: JxcSummaryRowDTO[];
}

// ==================== 11. 会员统计报表 ====================

export interface MemberTopConsumerDTO {
  memberId: number;
  cardNo: string;
  name: string;
  phone: string;
  levelName: string;
  orderCount: number;
  spentAmountFen: number;
  currentBalanceFen: number;
  currentPoints: number;
}

export interface MemberReportDTO {
  meta: ReportFilterMetaDTO;
  totalMembers: number;
  newMembersInPeriod: number;
  memberOrderCount: number;
  guestOrderCount: number;
  memberSalesFen: number;
  guestSalesFen: number;
  /** 会员销售额占总销售额万分比 */
  memberSalesShareBp: number;
  /** 全店当前储值本金沉淀总额（分） */
  totalStoredPrincipalFen: number;
  /** 全店当前储值赠送金沉淀总额（分） */
  totalStoredGiftFen: number;
  /** 区间充值本金总额（分） */
  periodRechargePrincipalFen: number;
  /** 区间充值赠送总额（分） */
  periodRechargeGiftFen: number;
  /** 区间积分发放总数 */
  pointsIssued: number;
  /** 区间积分消耗总数（抵现 + 兑换 + 退货扣回） */
  pointsConsumed: number;
  topConsumers: MemberTopConsumerDTO[];
}

// ==================== 12. 促销效果报表 ====================

export interface PromotionEffectRowDTO {
  key: string;
  promotionId: number | null;
  promotionName: string;
  sourceType: 'promotion' | 'coupon';
  orderCount: number;
  /** 参与该活动/用券的订单带来的成交总额（分） */
  drivenSalesFen: number;
  /** 该活动/优惠券让利减免总额（分） */
  discountAmountFen: number;
  /** 优惠费效比（discount / (drivenSales + discount)，万分比） */
  discountRateBp: number;
}

export interface PromotionEffectReportDTO {
  meta: ReportFilterMetaDTO;
  totalPromoOrders: number;
  totalPromoDiscountFen: number;
  totalCouponDiscountFen: number;
  rows: PromotionEffectRowDTO[];
}

// ==================== 统一导出报表枚举 ====================

export type ExportableReportKind =
  | 'dashboard'
  | 'sales_detail'
  | 'product_ranking'
  | 'slow_moving'
  | 'category_sales'
  | 'cashier_performance'
  | 'payment_summary'
  | 'shift_settlement'
  | 'refund_analysis'
  | 'gross_profit'
  | 'inventory_jxc'
  | 'member_report'
  | 'promotion_effect'
  | 'audit_log';
