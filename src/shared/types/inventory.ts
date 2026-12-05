/**
 * 第 5 阶段：采购入库/退货、移动加权平均成本、供应商往来、库存盘点、报损报溢、库存流水与预警共享类型定义
 */

export type PurchaseOrderType = 'in' | 'return';
export type InventoryDocStatus = 'draft' | 'approved' | 'void';
export type StocktakeScopeType = 'full' | 'category' | 'sample';
export type StocktakeStatus = 'counting' | 'approved' | 'void';
export type StockAdjustType = 'damage' | 'overflow';
export type StockAdjustReasonCode = 'expired' | 'broken' | 'lost' | 'gift' | 'self_use' | 'other';

export const STOCK_ADJUST_REASONS: ReadonlyArray<{
  code: StockAdjustReasonCode;
  label: string;
}> = [
  { code: 'expired', label: '商品过期临期下架' },
  { code: 'broken', label: '包装破损 / 挤压残次' },
  { code: 'lost', label: '货架丢失 / 盘亏损耗' },
  { code: 'gift', label: '客情试吃 / 活动赠出' },
  { code: 'self_use', label: '门店日常自用消耗' },
  { code: 'other', label: '其他原因报损/报溢' },
];

export const LEDGER_BIZ_TYPE_LABELS: Record<string, string> = {
  init: '期初建档库存',
  purchase_in: '采购入库',
  purchase_return: '采购退货',
  sale: '前台零售出库',
  sale_refund: '销售退货回库',
  stocktake: '库存盘点调账',
  damage: '商品报损出库',
  overflow: '商品报溢入库',
  adjust: '手工库存调整',
};

/** 1. 库存实时快照与预警列表项 DTO */
export interface InventoryOverviewItemDTO {
  skuId: number;
  productId: number;
  productCode: string;
  skuCode: string;
  barcode: string;
  productName: string;
  specText: string;
  unitName: string;
  categoryId: number | null;
  categoryName: string;
  supplierId: number | null;
  supplierName: string;
  isWeighted: boolean;
  qtyMilli: number;
  retailPriceFen: number;
  /** 当前零售总市值（分） */
  retailValueFen: number;
  /** 无成本查看权限时为 null */
  unitCostFen: number | null;
  costAmountFen: number | null;
  minStockMilli: number | null;
  maxStockMilli: number | null;
  shelfLifeDays: number | null;
  frozen: boolean;
  stockAlert: 'normal' | 'low' | 'high' | 'negative';
  expiryAlert: 'none' | 'near_expiry' | 'expired';
  daysToExpiry: number | null;
  latestProductionDate: string | null;
  lastInAt: number | null;
  lastOutAt: number | null;
}

/** 库存全局汇总与进销存平衡自检指标 DTO */
export interface InventorySummaryBannerDTO {
  totalSkuCount: number;
  totalRetailValueFen: number;
  /** 无成本查看权限时为 null */
  totalCostValueFen: number | null;
  lowStockCount: number;
  highStockCount: number;
  negativeStockCount: number;
  nearExpiryCount: number;
  expiredCount: number;
  frozenCount: number;
  /** 进销存台账平衡自检：Σ流水变动 === 当前库存快照 */
  ledgerBalanced: boolean;
  unbalancedSkuCount: number;
}

/** 登录或进入后台时的轻量库存预警提醒 DTO */
export interface StockAlertDigestDTO {
  lowStockCount: number;
  highStockCount: number;
  nearExpiryCount: number;
  expiredCount: number;
  totalAttentionCount: number;
  topItems: Array<{
    skuId: number;
    barcode: string;
    productName: string;
    qtyMilli: number;
    isWeighted: boolean;
    alertTag: 'expired' | 'near_expiry' | 'low' | 'high';
    detailText: string;
  }>;
}

/** 2. 库存变动台账流水项 DTO */
export interface InventoryLedgerItemDTO {
  id: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  isWeighted: boolean;
  bizType: string;
  bizTypeLabel: string;
  bizId: string;
  bizNo: string;
  bizDate: string;
  qtyChangeMilli: number;
  qtyAfterMilli: number;
  costChangeFen: number | null;
  costAmountAfterFen: number | null;
  operatorName: string | null;
  remark: string;
  createdAt: number;
}

/** 3. 采购入库 / 采购退货单 DTO */
export interface PurchaseOrderLineDTO {
  id: number;
  lineNo: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  unitName: string;
  isWeighted: boolean;
  qtyMilli: number;
  priceFen: number;
  amountFen: number;
  productionDate: string | null;
  remark: string;
}

export interface PurchaseOrderDTO {
  id: string;
  orderNo: string;
  type: PurchaseOrderType;
  supplierId: number;
  supplierName: string;
  status: InventoryDocStatus;
  totalQtyMilli: number;
  totalAmountFen: number;
  bizDate: string;
  remark: string;
  createdByName: string | null;
  approvedByName: string | null;
  approvedAt: number | null;
  createdAt: number;
  items?: PurchaseOrderLineDTO[];
}

/** 4. 供应商应付往来台账与付款结算单 DTO */
export interface SupplierLedgerItemDTO {
  id: number;
  supplierId: number;
  supplierName: string;
  bizType: 'purchase_in' | 'purchase_return' | 'payment' | 'adjust';
  bizNo: string;
  amountChangeFen: number;
  balanceAfterFen: number;
  remark: string;
  operatorName: string | null;
  createdAt: number;
}

export interface SupplierPaymentDTO {
  id: string;
  paymentNo: string;
  supplierId: number;
  supplierName: string;
  amountFen: number;
  payMethod: string;
  payMethodName: string;
  remark: string;
  operatorName: string | null;
  createdAt: number;
}

/** 5. 库存盘点单（含多人分区扫码记录）DTO */
export interface StocktakeItemDTO {
  id: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  isWeighted: boolean;
  bookQtyMilli: number;
  countedQtyMilli: number | null;
  diffQtyMilli: number | null;
  unitCostFen: number | null;
  diffAmountFen: number | null;
}

export interface StocktakeCountRecordDTO {
  id: number;
  skuId: number;
  barcode: string;
  productName: string;
  zone: string;
  qtyMilli: number;
  countedByName: string | null;
  createdAt: number;
}

export interface StocktakeDTO {
  id: string;
  stocktakeNo: string;
  scopeType: StocktakeScopeType;
  scopeValue: string | null;
  scopeLabel: string;
  freezeSales: boolean;
  status: StocktakeStatus;
  snapshotAt: number;
  itemCount: number;
  countedItemCount: number;
  profitQtyMilli: number;
  profitAmountFen: number | null;
  lossQtyMilli: number;
  lossAmountFen: number | null;
  remark: string;
  createdByName: string | null;
  approvedByName: string | null;
  approvedAt: number | null;
  createdAt: number;
  items?: StocktakeItemDTO[];
  recentScanRecords?: StocktakeCountRecordDTO[];
}

/** 6. 商品报损 / 报溢单 DTO */
export interface StockAdjustItemDTO {
  id: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  isWeighted: boolean;
  qtyMilli: number;
  unitCostFen: number | null;
  costAmountFen: number | null;
  remark: string;
}

export interface StockAdjustDTO {
  id: string;
  adjustNo: string;
  type: StockAdjustType;
  reasonCode: StockAdjustReasonCode;
  reasonLabel: string;
  status: InventoryDocStatus;
  totalQtyMilli: number;
  totalCostAmountFen: number | null;
  bizDate: string;
  remark: string;
  createdByName: string | null;
  approvedByName: string | null;
  approvedAt: number | null;
  createdAt: number;
  items?: StockAdjustItemDTO[];
}
