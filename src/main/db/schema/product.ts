/**
 * 商品分类、品牌、单位、供应商、SPU/SKU、条码、组合商品、调价历史与快捷面板表定义
 */

import { sqliteTable, integer, text, index, uniqueIndex, AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { employee } from './org';

/** 商品分类（最多 3 级，物化路径加速子树查询） */
export const category = sqliteTable(
  'category',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    parentId: integer('parent_id').references((): AnySQLiteColumn => category.id),
    code: text('code').unique(),
    name: text('name').notNull(),
    level: integer('level').notNull().default(1),
    path: text('path').notNull().default('/'),
    sort: integer('sort').notNull().default(0),
    deletedAt: integer('deleted_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_category_path').on(t.path)],
);

/** 品牌表 */
export const brand = sqliteTable('brand', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  deletedAt: integer('deleted_at'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 计量单位表 */
export const unit = sqliteTable('unit', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 供应商表 */
export const supplier = sqliteTable('supplier', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').unique(),
  name: text('name').notNull(),
  contact: text('contact').notNull().default(''),
  phone: text('phone').notNull().default(''),
  address: text('address').notNull().default(''),
  bankInfo: text('bank_info').notNull().default(''),
  payableAmount: integer('payable_amount').notNull().default(0), // 当前应付余额（分）
  status: integer('status').notNull().default(1),
  remark: text('remark').notNull().default(''),
  deletedAt: integer('deleted_at'),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 商品 SPU 主表 */
export const product = sqliteTable(
  'product',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    shortName: text('short_name').notNull().default(''),
    pinyin: text('pinyin').notNull().default(''), // 拼音首字母（支持多音字 | 分隔）
    categoryId: integer('category_id').references(() => category.id),
    brandId: integer('brand_id').references(() => brand.id),
    unitId: integer('unit_id').references(() => unit.id),
    supplierId: integer('supplier_id').references(() => supplier.id),
    productType: text('product_type').notNull().default('normal'), // normal | weighted | combo | service
    specMode: text('spec_mode').notNull().default('single'), // single | multi
    specDef: text('spec_def'), // JSON 规格维度定义
    allowDiscount: integer('allow_discount').notNull().default(1),
    earnPoints: integer('earn_points').notNull().default(1),
    shelfLifeDays: integer('shelf_life_days'),
    origin: text('origin').notNull().default(''),
    imagePath: text('image_path').notNull().default(''),
    status: integer('status').notNull().default(1), // 1 在售 0 停售
    remark: text('remark').notNull().default(''),
    deletedAt: integer('deleted_at'),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_product_pinyin').on(t.pinyin),
    index('idx_product_name').on(t.name),
    index('idx_product_category').on(t.categoryId),
  ],
);

/** 商品 SKU 表（库存、价格、条码均挂在 SKU 上） */
export const productSku = sqliteTable(
  'product_sku',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    productId: integer('product_id')
      .notNull()
      .references(() => product.id),
    skuCode: text('sku_code').notNull().unique(),
    specText: text('spec_text').notNull().default(''),
    specValues: text('spec_values'),
    retailPrice: integer('retail_price').notNull(), // 零售价（分；称重商品为每千克价）
    memberPrice: integer('member_price'),
    wholesalePrice: integer('wholesale_price'),
    refPurchasePrice: integer('ref_purchase_price'),
    stockBaseSkuId: integer('stock_base_sku_id').references((): AnySQLiteColumn => productSku.id),
    stockRatio: integer('stock_ratio').notNull().default(1), // 拆零换算比例
    minStock: integer('min_stock'), // 库存下限（千分位）
    maxStock: integer('max_stock'), // 库存上限（千分位）
    isDefault: integer('is_default').notNull().default(1),
    status: integer('status').notNull().default(1),
    deletedAt: integer('deleted_at'),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_sku_product').on(t.productId)],
);

/** 一品多码表（扫码主索引） */
export const productBarcode = sqliteTable(
  'product_barcode',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    barcode: text('barcode').notNull().unique(),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    isPrimary: integer('is_primary').notNull().default(0),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_barcode_sku').on(t.skuId)],
);

/** 组合商品/套餐子项表 */
export const productComboItem = sqliteTable(
  'product_combo_item',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    comboSkuId: integer('combo_sku_id')
      .notNull()
      .references(() => productSku.id),
    childSkuId: integer('child_sku_id')
      .notNull()
      .references(() => productSku.id),
    qty: integer('qty').notNull(), // 千分位
    priceWeight: integer('price_weight').notNull().default(0),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [uniqueIndex('uq_combo_child').on(t.comboSkuId, t.childSkuId)],
);

/** 调价历史表 */
export const priceHistory = sqliteTable(
  'price_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    skuId: integer('sku_id')
      .notNull()
      .references(() => productSku.id),
    priceType: text('price_type').notNull(), // retail | member | wholesale | purchase
    oldPrice: integer('old_price'),
    newPrice: integer('new_price').notNull(),
    source: text('source').notNull(), // manual | batch | import | pos_quick_create
    reason: text('reason').notNull().default(''),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_price_history_sku').on(t.skuId, t.createdAt)],
);

/** 收银台无码快捷商品分组 */
export const quickPanelGroup = sqliteTable('quick_panel_group', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  color: text('color').notNull().default('#1677ff'),
  sort: integer('sort').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 收银台无码快捷商品按钮 */
export const quickPanelItem = sqliteTable('quick_panel_item', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  groupId: integer('group_id')
    .notNull()
    .references(() => quickPanelGroup.id, { onDelete: 'cascade' }),
  itemType: text('item_type').notNull().default('sku'), // sku | temp
  skuId: integer('sku_id').references(() => productSku.id),
  label: text('label').notNull(),
  color: text('color').notNull().default(''),
  sort: integer('sort').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
