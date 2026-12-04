/**
 * 第 4 阶段：退货退款、当班销售查询、交接班点钞核算与营业日结共享类型定义
 */

export type RefundType = 'with_order' | 'without_order';
export type RefundStockMode = 'restock' | 'damage' | 'no_restock';

/** 人民币 8 种常用点钞面额键（单位：分） */
export const RMB_DENOMINATIONS = [
  { key: '10000', label: '¥100 纸币', valueFen: 10000 },
  { key: '5000', label: '¥50 纸币', valueFen: 5000 },
  { key: '2000', label: '¥20 纸币', valueFen: 2000 },
  { key: '1000', label: '¥10 纸币', valueFen: 1000 },
  { key: '500', label: '¥5 纸币', valueFen: 500 },
  { key: '100', label: '¥1 纸/硬币', valueFen: 100 },
  { key: '50', label: '¥0.5 硬/纸币', valueFen: 50 },
  { key: '10', label: '¥0.1 硬/纸币', valueFen: 10 },
] as const;

export type DenominationCountMap = Partial<Record<(typeof RMB_DENOMINATIONS)[number]['key'], number>>;

/** 原销售订单可退详情 DTO（用于按原单退货勾选商品） */
export interface RefundableOrderDTO {
  orderId: string;
  orderNo: string;
  bizDate: string;
  createdAt: number;
  cashierName: string;
  terminalCode: string;
  status: 'completed' | 'part_refunded' | 'refunded';
  isPractice: boolean;
  memberId: number | null;
  memberName: string | null;
  memberCardNo: string | null;
  payableAmountFen: number;
  refundedAmountFen: number;
  remainingRefundableAmountFen: number;
  roundingAmountFen: number;
  pointsEarned: number;
  /** 是否超出系统设置的允许退货期限天数 */
  isOverdue: boolean;
  daysSinceOrder: number;
  payments: Array<{
    payMethod: string;
    methodName: string;
    amountFen: number;
  }>;
  items: Array<{
    originItemId: number;
    lineNo: number;
    skuId: number | null;
    barcode: string;
    productName: string;
    specText: string;
    unitName: string;
    isWeighted: boolean;
    isGift: boolean;
    originQtyMilli: number;
    refundedQtyMilli: number;
    remainingQtyMilli: number;
    salePriceFen: number;
    /** 原成交行净额（已扣除行优惠与整单分摊优惠） */
    originAmountFen: number;
    refundedAmountFen: number;
    unitCostFen: number;
  }>;
}

/** 退货小票排版数据包 */
export interface RefundReceiptDTO {
  refundId: string;
  refundNo: string;
  type: RefundType;
  originOrderNo: string | null;
  storeName: string;
  terminalCode: string;
  cashierName: string;
  authorizerName: string | null;
  createdAt: number;
  isReprint: boolean;
  isPractice: boolean;
  stockMode: RefundStockMode;
  reason: string;
  lines: Array<{
    lineNo: number;
    name: string;
    barcode: string;
    isWeighted: boolean;
    qtyMilli: number;
    amountFen: number;
  }>;
  totalRefundAmountFen: number;
  pointsDeducted: number;
  payments: Array<{ methodName: string; amountFen: number }>;
}

/** 退货执行结果 DTO */
export interface RefundResultDTO {
  refundId: string;
  refundNo: string;
  refundAmountFen: number;
  pointsDeducted: number;
  drawerOpened: boolean;
  printPreviewText: string;
  receipt: RefundReceiptDTO;
}

/** 支付渠道收支汇总项 */
export interface PaymentMethodSummaryItem {
  payMethod: string;
  methodName: string;
  salesAmountFen: number;
  refundAmountFen: number;
  rechargeAmountFen: number;
  netAmountFen: number;
}

/** 班次实时对账与交接班预览 DTO */
export interface ShiftOverviewDTO {
  shiftId: string;
  shiftNo: string;
  terminalCode: string;
  cashierCode: string;
  cashierName: string;
  bizDate: string;
  startAt: number;
  endAt: number | null;
  status: 'open' | 'closed';
  openingCashFen: number;
  orderCount: number;
  salesAmountFen: number;
  refundCount: number;
  refundAmountFen: number;
  netSalesAmountFen: number;
  rechargeAmountFen: number;
  cashSalesFen: number;
  cashRefundFen: number;
  /** 应有钱箱现金 = 备用金 + 现金销售 + 现金充值 - 现金退款 */
  expectedCashFen: number;
  countedCashFen: number | null;
  cashDiffFen: number | null;
  paymentSummaries: PaymentMethodSummaryItem[];
  recentOrders: Array<{
    orderId: string;
    orderNo: string;
    createdAt: number;
    lineCount: number;
    payableAmountFen: number;
    refundedAmountFen: number;
    status: string;
    isPractice: boolean;
    paySummary: string;
  }>;
  recentRefunds: Array<{
    refundId: string;
    refundNo: string;
    originOrderNo: string | null;
    createdAt: number;
    refundAmountFen: number;
    stockMode: RefundStockMode;
    reason: string;
  }>;
}

/** 交接班完成结果与小票 DTO */
export interface ShiftHandoverResultDTO {
  shiftId: string;
  shiftNo: string;
  expectedCashFen: number;
  countedCashFen: number;
  cashDiffFen: number;
  printPreviewText: string;
}

/** 营业日结预览 DTO */
export interface DailySettlementPreviewDTO {
  bizDate: string;
  alreadySettled: boolean;
  openShiftCount: number;
  closedShiftCount: number;
  orderCount: number;
  salesAmountFen: number;
  refundAmountFen: number;
  netAmountFen: number;
  discountAmountFen: number;
  roundingAmountFen: number;
  /** 无利润查看权限时为 null */
  costAmountFen: number | null;
  grossProfitFen: number | null;
  rechargeAmountFen: number;
  cashDiffFen: number;
  paymentSummaries: PaymentMethodSummaryItem[];
}

/** 营业日结执行结果 DTO */
export interface DailySettlementResultDTO {
  id: string;
  bizDate: string;
  netAmountFen: number;
  orderCount: number;
  printPreviewText: string;
}

/** 后台销售订单列表项 DTO */
export interface SalesOrderListItemDTO {
  id: string;
  orderNo: string;
  bizDate: string;
  terminalCode: string;
  cashierName: string;
  memberName: string | null;
  lineCount: number;
  originalAmountFen: number;
  payableAmountFen: number;
  refundedAmountFen: number;
  status: string;
  isPractice: boolean;
  printCount: number;
  createdAt: number;
}

/** 后台退货单列表项 DTO */
export interface RefundOrderListItemDTO {
  id: string;
  refundNo: string;
  type: RefundType;
  originOrderNo: string | null;
  bizDate: string;
  terminalCode: string;
  cashierName: string;
  authorizerName: string | null;
  refundAmountFen: number;
  stockMode: RefundStockMode;
  reason: string;
  isPractice: boolean;
  createdAt: number;
}

/** 后台历史班次列表项 DTO */
export interface ShiftRecordListItemDTO {
  id: string;
  shiftNo: string;
  bizDate: string;
  terminalCode: string;
  cashierName: string;
  startAt: number;
  endAt: number | null;
  status: 'open' | 'closed';
  openingCashFen: number;
  orderCount: number;
  salesAmountFen: number;
  refundCount: number;
  refundAmountFen: number;
  expectedCashFen: number | null;
  countedCashFen: number | null;
  cashDiffFen: number | null;
  settled: boolean;
}
