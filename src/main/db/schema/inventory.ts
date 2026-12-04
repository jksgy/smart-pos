/**
 * 库存快照、库存台账流水、采购入库/退货、供应商往来、盘点、报损报溢表定义
 */

import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { employee, posTerminal } from './org';
import { productSku, supplier } from './product';

/** 当前库存快照表（必须与 inventory_ledger 在同一数据库事务中更新） */
export const inventory = sqliteTable('inventory', {
  skuId: integer('sku_id')
    .primaryKey()
    .references(() => productSku.id),
  qty: integer('qty').notNull().default(0), // 千分位，允许负库存时可为负
  costAmount: integer('cost_amount').notNull().default(0), // 当前库存总成本（分）
  frozen: integer('frozen').notNull().default(0), // 盘点冻结标记
  lastInAt: integer('last_in_at'),
  lastOutAt: integer('last_out_at'),
  updatedAt: integer('updated_at').notNull(),
});

/** 库存变动流水表（台账，触发器保护禁止物理删除） */
export const inventoryLedger = sqliteTable(
  'inventory_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    bizType: text('biz_type').notNull(), // sale | sale_refund | purchase_in | purchase_return | stocktake | damage | overflow | adjust | init
    bizId: text('biz_id').notNull(),
    bizNo: text('biz_no').notNull(),
    bizLineId: integer('biz_line_id'),
    qtyChange: integer('qty_change').notNull(),
    qtyAfter: integer('qty_after').notNull(),
    costChange: integer('cost_change').notNull(),
    costAmountAfter: integer('cost_amount_after').notNull(),
    bizDate: text('biz_date').notNull(),
    terminalId: integer('terminal_id').references(() => posTerminal.id),
    operatorId: integer('operator_id').references(() => employee.id),
    remark: text('remark').notNull().default(''),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_ledger_sku_time').on(t.skuId, t.createdAt),
    index('idx_ledger_biz').on(t.bizType, t.bizId),
    index('idx_ledger_date').on(t.bizDate),
  ],
);

/** 采购入库 / 采购退货主表 */
export const purchaseOrder = sqliteTable(
  'purchase_order',
  {
    id: text('id').primaryKey(), // UUIDv7
    orderNo: text('order_no').notNull().unique(),
    type: text('type').notNull(), // in | return
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => supplier.id),
    status: text('status').notNull().default('draft'), // draft | approved | void
    totalQty: integer('total_qty').notNull().default(0),
    totalAmount: integer('total_amount').notNull().default(0),
    bizDate: text('biz_date').notNull(),
    approvedBy: integer('approved_by').references(() => employee.id),
    approvedAt: integer('approved_at'),
    remark: text('remark').notNull().default(''),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_po_supplier').on(t.supplierId, t.bizDate)],
);

/** 采购单明细表 */
export const purchaseOrderItem = sqliteTable(
  'purchase_order_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    purchaseOrderId: text('purchase_order_id')
      .notNull()
      .references(() => purchaseOrder.id),
    lineNo: integer('line_no').notNull(),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    barcode: text('barcode').notNull().default(''),
    productName: text('product_name').notNull(),
    specText: text('spec_text').notNull().default(''),
    unitName: text('unit_name').notNull().default(''),
    qty: integer('qty').notNull(),
    price: integer('price').notNull(),
    amount: integer('amount').notNull(),
    remark: text('remark').notNull().default(''),
  },
  (t) => [index('idx_poi_order').on(t.purchaseOrderId)],
);

/** 供应商应付款往来台账 */
export const supplierLedger = sqliteTable(
  'supplier_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => supplier.id),
    bizType: text('biz_type').notNull(), // purchase_in | purchase_return | payment | adjust
    bizId: text('biz_id').notNull(),
    bizNo: text('biz_no').notNull(),
    amountChange: integer('amount_change').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    remark: text('remark').notNull().default(''),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_supplier_ledger').on(t.supplierId, t.createdAt)],
);

/** 供应商付款结算单 */
export const supplierPayment = sqliteTable('supplier_payment', {
  id: text('id').primaryKey(),
  paymentNo: text('payment_no').notNull().unique(),
  supplierId: integer('supplier_id')
    .notNull()
    .references(() => supplier.id),
  amount: integer('amount').notNull(),
  payMethod: text('pay_method').notNull(),
  remark: text('remark').notNull().default(''),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 库存盘点单主表 */
export const stocktake = sqliteTable('stocktake', {
  id: text('id').primaryKey(),
  stocktakeNo: text('stocktake_no').notNull().unique(),
  scopeType: text('scope_type').notNull(), // full | category | sample
  scopeValue: text('scope_value'),
  freezeSales: integer('freeze_sales').notNull().default(0),
  status: text('status').notNull().default('counting'), // counting | approved | void
  snapshotAt: integer('snapshot_at').notNull(),
  profitQty: integer('profit_qty').notNull().default(0),
  profitAmount: integer('profit_amount').notNull().default(0),
  lossQty: integer('loss_qty').notNull().default(0),
  lossAmount: integer('loss_amount').notNull().default(0),
  approvedBy: integer('approved_by').references(() => employee.id),
  approvedAt: integer('approved_at'),
  remark: text('remark').notNull().default(''),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 库存盘点汇总明细表 */
export const stocktakeItem = sqliteTable(
  'stocktake_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    stocktakeId: text('stocktake_id')
      .notNull()
      .references(() => stocktake.id),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    barcode: text('barcode').notNull().default(''),
    productName: text('product_name').notNull(),
    specText: text('spec_text').notNull().default(''),
    bookQty: integer('book_qty').notNull(),
    countedQty: integer('counted_qty'),
    diffQty: integer('diff_qty'),
    unitCost: integer('unit_cost'),
    diffAmount: integer('diff_amount'),
  },
  (t) => [uniqueIndex('uq_stocktake_sku').on(t.stocktakeId, t.skuId)],
);

/** 多人分区盘点扫码原始记录表 */
export const stocktakeCountRecord = sqliteTable(
  'stocktake_count_record',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    stocktakeId: text('stocktake_id')
      .notNull()
      .references(() => stocktake.id),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    zone: text('zone').notNull().default(''),
    qty: integer('qty').notNull(),
    countedBy: integer('counted_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_stocktake_rec').on(t.stocktakeId, t.skuId)],
);

/** 报损 / 报溢单主表 */
export const stockAdjust = sqliteTable('stock_adjust', {
  id: text('id').primaryKey(),
  adjustNo: text('adjust_no').notNull().unique(),
  type: text('type').notNull(), // damage | overflow
  reasonCode: text('reason_code').notNull(), // expired | broken | lost | gift | self_use | other
  status: text('status').notNull().default('draft'), // draft | approved | void
  totalQty: integer('total_qty').notNull().default(0),
  totalCostAmount: integer('total_cost_amount').notNull().default(0),
  bizDate: text('biz_date').notNull(),
  approvedBy: integer('approved_by').references(() => employee.id),
  approvedAt: integer('approved_at'),
  remark: text('remark').notNull().default(''),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 报损 / 报溢单明细表 */
export const stockAdjustItem = sqliteTable('stock_adjust_item', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  stockAdjustId: text('stock_adjust_id')
    .notNull()
    .references(() => stockAdjust.id),
  skuId: integer('sku_id')
    .notNull()
    .references(() => productSku.id),
  barcode: text('barcode').notNull().default(''),
  productName: text('product_name').notNull(),
  specText: text('spec_text').notNull().default(''),
  qty: integer('qty').notNull(),
  unitCost: integer('unit_cost').notNull().default(0),
  costAmount: integer('cost_amount').notNull().default(0),
  remark: text('remark').notNull().default(''),
});
