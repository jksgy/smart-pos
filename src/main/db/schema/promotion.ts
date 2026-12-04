/**
 * 促销规则引擎、适用范围与代金券表定义
 */

import { sqliteTable, integer, text, index } from 'drizzle-orm/sqlite-core';
import { employee } from './org';
import { productSku } from './product';

/** 促销活动主表 */
export const promotion = sqliteTable(
  'promotion',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    type: text('type').notNull(),
    // special_price | item_discount | member_price | full_reduce | full_discount
    // nth_discount | buy_gift | bundle_price | n_for_price | coupon
    status: text('status').notNull().default('draft'), // draft | active | paused | ended
    priority: integer('priority').notNull().default(100), // 数字越小优先级越高
    stackMode: text('stack_mode').notNull().default('exclusive'), // exclusive | stackable
    targetType: text('target_type').notNull().default('all'), // all | member | levels
    targetLevels: text('target_levels'), // JSON 会员等级 id 列表
    startAt: integer('start_at'),
    endAt: integer('end_at'),
    weekdays: integer('weekdays').notNull().default(127), // 周一=1 ... 周日=64，全周=127
    timeRanges: text('time_ranges'), // JSON 时段区间列表 [["20:00","23:59"]]
    limitPerOrder: integer('limit_per_order'), // 每单限购（千分位）
    limitPerMember: integer('limit_per_member'), // 每会员限购
    printName: text('print_name').notNull().default(''),
    remark: text('remark').notNull().default(''),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_promotion_status').on(t.status, t.startAt, t.endAt)],
);

/** 促销阶梯与参数规则表 */
export const promotionRule = sqliteTable(
  'promotion_rule',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    promotionId: integer('promotion_id')
      .notNull()
      .references(() => promotion.id, { onDelete: 'cascade' }),
    tier: integer('tier').notNull().default(1),
    thresholdAmount: integer('threshold_amount'), // 满 X 分
    thresholdQty: integer('threshold_qty'), // 满 N 件（千分位）
    discountAmount: integer('discount_amount'), // 减 Y 分
    discountBp: integer('discount_bp'), // 折扣万分比
    specialPrice: integer('special_price'), // 特价/组合价/任选总价（分）
    giftSkuId: integer('gift_sku_id').references(() => productSku.id),
    giftQty: integer('gift_qty'),
    repeatable: integer('repeatable').notNull().default(0), // 每满可重复
    extra: text('extra'), // JSON 扩展配置
  },
  (t) => [index('idx_promo_rule').on(t.promotionId)],
);

/** 促销适用商品/分类/品牌范围表 */
export const promotionScope = sqliteTable(
  'promotion_scope',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    promotionId: integer('promotion_id')
      .notNull()
      .references(() => promotion.id, { onDelete: 'cascade' }),
    scopeType: text('scope_type').notNull(), // all | category | brand | sku | exclude_category | exclude_brand | exclude_sku
    refId: integer('ref_id'),
    groupKey: text('group_key'), // 捆绑组合分组 A/B
    qty: integer('qty'),
  },
  (t) => [
    index('idx_promo_scope').on(t.promotionId),
    index('idx_promo_scope_ref').on(t.scopeType, t.refId),
  ],
);

/** 预制代金券表 */
export const coupon = sqliteTable('coupon', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),
  faceAmount: integer('face_amount').notNull(),
  minAmount: integer('min_amount').notNull().default(0),
  validFrom: integer('valid_from'),
  validTo: integer('valid_to'),
  status: text('status').notNull().default('unused'), // unused | used | void
  usedOrderId: text('used_order_id'),
  usedAt: integer('used_at'),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});
