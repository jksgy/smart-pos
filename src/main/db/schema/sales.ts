/**
 * 支付方式、挂账客户、班次与日结、销售订单/明细/支付/优惠分摊、退货单、挂单与实时购物车表定义
 */

import { sqliteTable, integer, text, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { employee, posTerminal } from './org';
import { productSku } from './product';
import { member } from './member';
import { promotion } from './promotion';

/** 支付方式字典表 */
export const payMethod = sqliteTable('pay_method', {
  code: text('code').primaryKey(), // cash | wechat | alipay | bankcard | balance | points | coupon | credit | 自定义
  name: text('name').notNull(),
  kind: text('kind').notNull(), // cash | record | balance | points | coupon | credit
  openDrawer: integer('open_drawer').notNull().default(0),
  allowChange: integer('allow_change').notNull().default(0),
  enabled: integer('enabled').notNull().default(1),
  isSystem: integer('is_system').notNull().default(0),
  sort: integer('sort').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 赊账/挂账客户表 */
export const creditAccount = sqliteTable('credit_account', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  memberId: integer('member_id').references(() => member.id),
  creditLimit: integer('credit_limit'),
  balance: integer('balance').notNull().default(0), // 当前欠款余额（分）
  status: integer('status').notNull().default(1),
  remark: text('remark').notNull().default(''),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 赊账往来流水表 */
export const creditLedger = sqliteTable('credit_ledger', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  creditAccountId: integer('credit_account_id')
    .notNull()
    .references(() => creditAccount.id),
  bizType: text('biz_type').notNull(), // sale | refund | repay | adjust
  bizId: text('biz_id').notNull(),
  bizNo: text('biz_no').notNull(),
  amountChange: integer('amount_change').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  payMethod: text('pay_method'),
  shiftId: text('shift_id'),
  remark: text('remark').notNull().default(''),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 营业日结汇总表（日结后该营业日单据锁定） */
export const dailySettlement = sqliteTable('daily_settlement', {
  id: text('id').primaryKey(),
  bizDate: text('biz_date').notNull().unique(),
  shiftCount: integer('shift_count').notNull(),
  orderCount: integer('order_count').notNull(),
  salesAmount: integer('sales_amount').notNull(),
  refundAmount: integer('refund_amount').notNull(),
  netAmount: integer('net_amount').notNull(),
  discountAmount: integer('discount_amount').notNull(),
  roundingAmount: integer('rounding_amount').notNull(),
  costAmount: integer('cost_amount').notNull(),
  grossProfit: integer('gross_profit').notNull(),
  rechargeAmount: integer('recharge_amount').notNull().default(0),
  cashDiff: integer('cash_diff').notNull().default(0),
  summaryJson: text('summary_json'),
  settledBy: integer('settled_by')
    .notNull()
    .references(() => employee.id),
  settledAt: integer('settled_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 收银员交接班表（禁止物理删除） */
export const shift = sqliteTable(
  'shift',
  {
    id: text('id').primaryKey(),
    shiftNo: text('shift_no').notNull().unique(),
    terminalId: integer('terminal_id')
      .notNull()
      .references(() => posTerminal.id),
    cashierId: integer('cashier_id')
      .notNull()
      .references(() => employee.id),
    bizDate: text('biz_date').notNull(),
    startAt: integer('start_at').notNull(),
    endAt: integer('end_at'),
    status: text('status').notNull().default('open'), // open | closed
    openingCash: integer('opening_cash').notNull().default(0), // 备用金（分）
    orderCount: integer('order_count').notNull().default(0),
    salesAmount: integer('sales_amount').notNull().default(0),
    refundCount: integer('refund_count').notNull().default(0),
    refundAmount: integer('refund_amount').notNull().default(0),
    rechargeAmount: integer('recharge_amount').notNull().default(0),
    cashIncome: integer('cash_income').notNull().default(0),
    cashRefund: integer('cash_refund').notNull().default(0),
    expectedCash: integer('expected_cash'),
    countedCash: integer('counted_cash'),
    cashDiff: integer('cash_diff'), // 正为长款，负为短款
    denominationJson: text('denomination_json'),
    dailySettlementId: text('daily_settlement_id').references(() => dailySettlement.id),
    remark: text('remark').notNull().default(''),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_shift_terminal').on(t.terminalId, t.status),
    index('idx_shift_date').on(t.bizDate),
  ],
);

/** 班次各支付方式汇总表 */
export const shiftPaymentSummary = sqliteTable(
  'shift_payment_summary',
  {
    shiftId: text('shift_id')
      .notNull()
      .references(() => shift.id),
    payMethod: text('pay_method').notNull(),
    salesAmount: integer('sales_amount').notNull().default(0),
    refundAmount: integer('refund_amount').notNull().default(0),
    rechargeAmount: integer('recharge_amount').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.shiftId, t.payMethod] })],
);

/** 销售订单主表（禁止物理删除） */
export const salesOrder = sqliteTable(
  'sales_order',
  {
    id: text('id').primaryKey(), // UUIDv7（亦可作 cartId 幂等键）
    orderNo: text('order_no').notNull().unique(),
    terminalId: integer('terminal_id')
      .notNull()
      .references(() => posTerminal.id),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shift.id),
    cashierId: integer('cashier_id')
      .notNull()
      .references(() => employee.id),
    memberId: integer('member_id').references(() => member.id),
    memberSnapshot: text('member_snapshot'),
    bizDate: text('biz_date').notNull(),
    saleHour: integer('sale_hour').notNull(), // 0 ~ 23
    status: text('status').notNull().default('completed'), // completed | part_refunded | refunded
    isPractice: integer('is_practice').notNull().default(0),
    lineCount: integer('line_count').notNull(),
    totalQty: integer('total_qty').notNull(),
    originalAmount: integer('original_amount').notNull(),
    promoDiscount: integer('promo_discount').notNull().default(0),
    memberDiscount: integer('member_discount').notNull().default(0),
    manualDiscount: integer('manual_discount').notNull().default(0),
    couponDiscount: integer('coupon_discount').notNull().default(0),
    roundingAmount: integer('rounding_amount').notNull().default(0),
    payableAmount: integer('payable_amount').notNull(),
    paidAmount: integer('paid_amount').notNull(),
    changeAmount: integer('change_amount').notNull().default(0),
    costAmount: integer('cost_amount').notNull().default(0),
    refundedAmount: integer('refunded_amount').notNull().default(0),
    pointsEarned: integer('points_earned').notNull().default(0),
    authorizerId: integer('authorizer_id').references(() => employee.id),
    printCount: integer('print_count').notNull().default(0),
    source: text('source').notNull().default('local'), // local | offline_upload
    remark: text('remark').notNull().default(''),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_so_date').on(t.bizDate, t.isPractice),
    index('idx_so_terminal_date').on(t.terminalId, t.bizDate),
    index('idx_so_shift').on(t.shiftId),
    index('idx_so_member').on(t.memberId, t.createdAt),
    index('idx_so_cashier').on(t.cashierId, t.bizDate),
  ],
);

/** 销售订单明细行表（冗余保存历史快照，禁止物理删除） */
export const salesOrderItem = sqliteTable(
  'sales_order_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: text('order_id')
      .notNull()
      .references(() => salesOrder.id),
    lineNo: integer('line_no').notNull(),
    bizDate: text('biz_date').notNull(),
    skuId: integer('sku_id').references(() => productSku.id),
    productId: integer('product_id'),
    categoryId: integer('category_id'),
    brandId: integer('brand_id'),
    barcode: text('barcode').notNull().default(''),
    productName: text('product_name').notNull(),
    specText: text('spec_text').notNull().default(''),
    unitName: text('unit_name').notNull().default(''),
    itemType: text('item_type').notNull().default('normal'), // normal | weighted | combo | temp | gift
    qty: integer('qty').notNull(),
    retailPrice: integer('retail_price').notNull(),
    salePrice: integer('sale_price').notNull(),
    originalAmount: integer('original_amount').notNull(),
    lineDiscount: integer('line_discount').notNull().default(0),
    allocDiscount: integer('alloc_discount').notNull().default(0),
    amount: integer('amount').notNull(), // 实际成交额
    unitCost: integer('unit_cost').notNull().default(0),
    costAmount: integer('cost_amount').notNull().default(0),
    isGift: integer('is_gift').notNull().default(0),
    earnPoints: integer('earn_points').notNull().default(1),
    priceChangedBy: integer('price_changed_by').references(() => employee.id),
    refundedQty: integer('refunded_qty').notNull().default(0),
    refundedAmount: integer('refunded_amount').notNull().default(0),
  },
  (t) => [
    uniqueIndex('uq_soi_order_line').on(t.orderId, t.lineNo),
    index('idx_soi_sku_date').on(t.skuId, t.bizDate),
    index('idx_soi_date_cat').on(t.bizDate, t.categoryId),
  ],
);

/** 销售收款明细表（支持组合支付，禁止物理删除） */
export const salesPayment = sqliteTable(
  'sales_payment',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: text('order_id')
      .notNull()
      .references(() => salesOrder.id),
    payMethod: text('pay_method')
      .notNull()
      .references(() => payMethod.code),
    amount: integer('amount').notNull(), // 实入账金额（现金 = tendered - change）
    tenderedAmount: integer('tendered_amount'),
    refNo: text('ref_no').notNull().default(''),
    memberId: integer('member_id'),
    pointsUsed: integer('points_used'),
    creditAccountId: integer('credit_account_id'),
    bizDate: text('biz_date').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_sp_order').on(t.orderId),
    index('idx_sp_date_method').on(t.bizDate, t.payMethod),
  ],
);

/** 订单优惠明细表 */
export const salesOrderDiscount = sqliteTable(
  'sales_order_discount',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: text('order_id')
      .notNull()
      .references(() => salesOrder.id),
    sourceType: text('source_type').notNull(), // promotion | member | manual_item | manual_order | coupon | points | rounding
    promotionId: integer('promotion_id').references(() => promotion.id),
    name: text('name').notNull(),
    amount: integer('amount').notNull(),
    detail: text('detail'),
  },
  (t) => [
    index('idx_sod_order').on(t.orderId),
    index('idx_sod_promo').on(t.promotionId),
  ],
);

/** 优惠分摊到商品行明细表 */
export const salesOrderDiscountAlloc = sqliteTable(
  'sales_order_discount_alloc',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    discountId: integer('discount_id')
      .notNull()
      .references(() => salesOrderDiscount.id),
    orderId: text('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    amount: integer('amount').notNull(),
  },
  (t) => [index('idx_soda_order').on(t.orderId, t.lineNo)],
);

/** 销售退货单主表（禁止物理删除） */
export const refundOrder = sqliteTable(
  'refund_order',
  {
    id: text('id').primaryKey(),
    refundNo: text('refund_no').notNull().unique(),
    type: text('type').notNull(), // with_order | without_order
    originOrderId: text('origin_order_id').references(() => salesOrder.id),
    originOrderNo: text('origin_order_no'),
    terminalId: integer('terminal_id')
      .notNull()
      .references(() => posTerminal.id),
    shiftId: text('shift_id')
      .notNull()
      .references(() => shift.id),
    cashierId: integer('cashier_id')
      .notNull()
      .references(() => employee.id),
    authorizerId: integer('authorizer_id').references(() => employee.id),
    memberId: integer('member_id').references(() => member.id),
    bizDate: text('biz_date').notNull(),
    totalQty: integer('total_qty').notNull(),
    refundAmount: integer('refund_amount').notNull(),
    costAmount: integer('cost_amount').notNull().default(0),
    stockMode: text('stock_mode').notNull().default('restock'), // restock | no_restock | damage
    pointsDeducted: integer('points_deducted').notNull().default(0),
    reasonCode: text('reason_code').notNull().default(''),
    reason: text('reason').notNull().default(''),
    isPractice: integer('is_practice').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_ro_origin').on(t.originOrderId),
    index('idx_ro_date').on(t.bizDate),
    index('idx_ro_shift').on(t.shiftId),
  ],
);

/** 销售退货单明细表（禁止物理删除） */
export const refundOrderItem = sqliteTable(
  'refund_order_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    refundId: text('refund_id')
      .notNull()
      .references(() => refundOrder.id),
    lineNo: integer('line_no').notNull(),
    originItemId: integer('origin_item_id').references(() => salesOrderItem.id),
    bizDate: text('biz_date').notNull(),
    skuId: integer('sku_id').references(() => productSku.id),
    categoryId: integer('category_id'),
    barcode: text('barcode').notNull().default(''),
    productName: text('product_name').notNull(),
    specText: text('spec_text').notNull().default(''),
    qty: integer('qty').notNull(),
    amount: integer('amount').notNull(),
    unitCost: integer('unit_cost').notNull().default(0),
    costAmount: integer('cost_amount').notNull().default(0),
  },
  (t) => [
    index('idx_roi_refund').on(t.refundId),
    index('idx_roi_sku').on(t.skuId, t.bizDate),
  ],
);

/** 销售退货退款支付表（禁止物理删除） */
export const refundPayment = sqliteTable(
  'refund_payment',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    refundId: text('refund_id')
      .notNull()
      .references(() => refundOrder.id),
    payMethod: text('pay_method')
      .notNull()
      .references(() => payMethod.code),
    amount: integer('amount').notNull(),
    memberId: integer('member_id'),
    creditAccountId: integer('credit_account_id'),
    bizDate: text('biz_date').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_rp_refund').on(t.refundId)],
);

/** 挂单持久化表（重启后仍存在） */
export const suspendedOrder = sqliteTable(
  'suspended_order',
  {
    id: text('id').primaryKey(),
    terminalId: integer('terminal_id')
      .notNull()
      .references(() => posTerminal.id),
    cashierId: integer('cashier_id')
      .notNull()
      .references(() => employee.id),
    memberId: integer('member_id'),
    totalQty: integer('total_qty').notNull(),
    amount: integer('amount').notNull(),
    remark: text('remark').notNull().default(''),
    cartJson: text('cart_json').notNull(),
    status: text('status').notNull().default('suspended'), // suspended | resumed | cancelled
    resumedAt: integer('resumed_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_suspended').on(t.terminalId, t.status)],
);

/** 当前收银台购物车防崩溃实时持久化表 */
export const currentCart = sqliteTable('current_cart', {
  terminalId: integer('terminal_id')
    .primaryKey()
    .references(() => posTerminal.id),
  cashierId: integer('cashier_id'),
  cartJson: text('cart_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
