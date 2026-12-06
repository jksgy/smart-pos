/**
 * 第 7 阶段：促销活动与代金券管理 Zod 校验 Schema
 */

import { z } from 'zod';

export const promotionTypeEnum = z.enum([
  'special_price',
  'item_discount',
  'member_price',
  'full_reduce',
  'full_discount',
  'nth_discount',
  'buy_gift',
  'bundle_price',
  'n_for_price',
]);

export const promotionStatusEnum = z.enum(['draft', 'active', 'paused', 'ended']);
export const promotionStackModeEnum = z.enum(['exclusive', 'stackable']);
export const promotionTargetTypeEnum = z.enum(['all', 'member', 'levels']);
export const promotionScopeTypeEnum = z.enum([
  'all',
  'category',
  'brand',
  'sku',
  'exclude_category',
  'exclude_brand',
  'exclude_sku',
]);

const hhmmRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

export const timeRangeTupleSchema = z.tuple([
  z.string().regex(hhmmRegex, '时间格式须为 HH:mm'),
  z.string().regex(hhmmRegex, '时间格式须为 HH:mm'),
]);

export const promotionRuleInputSchema = z.object({
  tier: z.number().int().min(1).max(20).default(1),
  thresholdAmountFen: z.number().int().min(0).nullable().default(null),
  thresholdQtyMilli: z.number().int().min(1).nullable().default(null),
  discountAmountFen: z.number().int().min(0).nullable().default(null),
  discountBp: z.number().int().min(0).max(10000).nullable().default(null),
  specialPriceFen: z.number().int().min(0).nullable().default(null),
  giftSkuId: z.number().int().positive().nullable().default(null),
  giftQtyMilli: z.number().int().min(1).nullable().default(null),
  repeatable: z.boolean().default(false),
  extra: z
    .object({
      maxRepeats: z.number().int().min(1).max(999).nullable().optional(),
    })
    .nullable()
    .optional(),
});

export const promotionScopeInputSchema = z.object({
  scopeType: promotionScopeTypeEnum,
  refId: z.number().int().positive().nullable().default(null),
  groupKey: z.string().trim().max(16).nullable().default(null),
  qtyMilli: z.number().int().min(1).nullable().default(null),
});

/** 保存（新建/编辑）促销活动 Schema */
export const savePromotionSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入促销活动名称').max(60),
  type: promotionTypeEnum,
  status: promotionStatusEnum.default('active'),
  priority: z.number().int().min(1).max(9999).default(100),
  stackMode: promotionStackModeEnum.default('exclusive'),
  targetType: promotionTargetTypeEnum.default('all'),
  targetLevelIds: z.array(z.number().int().positive()).default([]),
  startAt: z.number().int().nullable().default(null),
  endAt: z.number().int().nullable().default(null),
  weekdays: z.number().int().min(1, '请至少勾选一天生效星期').max(127).default(127),
  timeRanges: z.array(timeRangeTupleSchema).max(6).default([]),
  limitPerOrderMilli: z.number().int().positive().nullable().default(null),
  limitPerMemberMilli: z.number().int().positive().nullable().default(null),
  printName: z.string().trim().max(30).default(''),
  remark: z.string().trim().max(200).default(''),
  rules: z.array(promotionRuleInputSchema).min(1, '请至少配置一条促销规则参数'),
  scopes: z.array(promotionScopeInputSchema).min(1, '请至少配置一项适用商品范围'),
});
export type SavePromotionInput = z.infer<typeof savePromotionSchema>;

/** 查询促销列表筛选 Schema */
export const listPromotionsSchema = z.object({
  keyword: z.string().trim().max(60).optional(),
  type: promotionTypeEnum.optional(),
  status: promotionStatusEnum.optional(),
});
export type ListPromotionsInput = z.infer<typeof listPromotionsSchema>;

/** 切换促销状态 Schema */
export const updatePromotionStatusSchema = z.object({
  id: z.number().int().positive(),
  status: promotionStatusEnum,
});
export type UpdatePromotionStatusInput = z.infer<typeof updatePromotionStatusSchema>;

/** 查询会员已用限购额度 Schema */
export const queryMemberPromoUsageSchema = z.object({
  memberId: z.number().int().positive(),
});
export type QueryMemberPromoUsageInput = z.infer<typeof queryMemberPromoUsageSchema>;

// ==================== 代金券 / 优惠券 Schema ====================

/** 批量生成或单张创建预制代金券 Schema */
export const createCouponsSchema = z.object({
  /** 若填写 customCode 则生成单张指定券码；否则按 prefix + 随机码生成 count 张 */
  customCode: z.string().trim().max(32).optional(),
  prefix: z.string().trim().max(12).default('CP'),
  count: z.number().int().min(1).max(500).default(10),
  faceAmountFen: z.number().int().min(1, '券面额必须大于 0'),
  minAmountFen: z.number().int().min(0).default(0),
  validFrom: z.number().int().nullable().default(null),
  validTo: z.number().int().nullable().default(null),
});
export type CreateCouponsInput = z.infer<typeof createCouponsSchema>;

/** 查询代金券列表 Schema */
export const listCouponsSchema = z.object({
  keyword: z.string().trim().max(40).optional(),
  status: z.enum(['unused', 'used', 'void']).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export type ListCouponsInput = z.infer<typeof listCouponsSchema>;

/** 作废代金券 Schema */
export const voidCouponSchema = z.object({
  id: z.number().int().positive(),
});
export type VoidCouponInput = z.infer<typeof voidCouponSchema>;

/** 收银台查验预制代金券可用性 Schema */
export const verifyCouponCodeSchema = z.object({
  code: z.string().trim().min(1, '请输入或扫描代金券码').max(40),
  currentSubtotalFen: z.number().int().min(0).optional(),
});
export type VerifyCouponCodeInput = z.infer<typeof verifyCouponCodeSchema>;
