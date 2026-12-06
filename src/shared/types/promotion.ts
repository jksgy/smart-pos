/**
 * 第 7 阶段：促销引擎与代金券共享类型定义（前后端 100% 共用）
 *
 * 完整覆盖需求 5.4 节全部 11 项促销与优惠能力：
 * 1. special_price   单品特价（指定商品在指定时间段以特价销售，支持每单/每会员限购）
 * 2. item_discount   单品/分类/品牌/全场折扣（指定范围打 N 折，支持排除范围与限时时段）
 * 3. member_price    会员专享促销价/专享折（叠加商品档案会员价与等级折扣能力）
 * 4. full_reduce     满减（整单或指定范围满 X 元减 Y 元，支持多阶梯与每满减）
 * 5. full_discount   满折（满 X 元或满 N 件打 N 折，支持多阶梯）
 * 6. nth_discount    第 N 件 M 折 / 第二件半价 / 第 N 件特价
 * 7. buy_gift        买 N 送 M（支持送同款商品自动免单，或送指定赠品 SKU + 凑单提醒）
 * 8. bundle_price    组合价 / 捆绑价（A 组 + B 组一起买一口价 ¥X）
 * 9. n_for_price     N 元任选 M 件（如 10 元任选 3 件，支持多组循环）
 * 10. 限时促销维度   所有类型均支持起止日期、星期几位掩码（周一~周日）与每日多时段区间（如 20:00~23:59 晚间清货）
 * 11. coupon         代金券 / 优惠券（支持预制券码校验核销与现场手工面额核销）
 */

export type PromotionType =
  | 'special_price'
  | 'item_discount'
  | 'member_price'
  | 'full_reduce'
  | 'full_discount'
  | 'nth_discount'
  | 'buy_gift'
  | 'bundle_price'
  | 'n_for_price';

export const PROMOTION_TYPE_LABELS: Record<PromotionType, string> = {
  special_price: '单品特价',
  item_discount: '单品/分类/品牌折扣',
  member_price: '会员专享价/折',
  full_reduce: '满额立减（阶梯/每满）',
  full_discount: '满额/满件打折',
  nth_discount: '第N件打折/第二件半价',
  buy_gift: '买N送M（买赠）',
  bundle_price: '捆绑组合一口价',
  n_for_price: 'N元任选M件',
};

export type PromotionStatus = 'draft' | 'active' | 'paused' | 'ended';

export const PROMOTION_STATUS_LABELS: Record<PromotionStatus, string> = {
  draft: '草稿',
  active: '进行中',
  paused: '已暂停',
  ended: '已结束',
};

/** 叠加模式：exclusive 同层互斥，stackable 可叠加 */
export type PromotionStackMode = 'exclusive' | 'stackable';

/** 适用顾客对象：all 所有人 | member 全部会员 | levels 指定会员等级 */
export type PromotionTargetType = 'all' | 'member' | 'levels';

/** 同商品命中多个互斥促销时的决策策略：默认自动取对顾客最优惠方案，可配置为按优先级 */
export type ConflictResolutionMode = 'best_saving' | 'priority';

/** 适用范围条目类型 */
export type PromotionScopeType =
  | 'all'
  | 'category'
  | 'brand'
  | 'sku'
  | 'exclude_category'
  | 'exclude_brand'
  | 'exclude_sku';

/** 每日时段区间，格式如 ["20:00", "23:59"] */
export type TimeRangeTuple = [string, string];

/** 促销规则阶梯扩展 JSON 参数 */
export interface PromotionRuleExtra {
  /** 每满减最大重复封顶次数（可选，不填表示不封顶） */
  maxRepeats?: number | null;
}

/** 促销阶梯规则 DTO */
export interface PromotionRuleDTO {
  id?: number;
  tier: number;
  /** 满 X 分（金额门槛） */
  thresholdAmountFen: number | null;
  /** 满 N 件 / 第 N 件 / 买 N 件 / 任选 M 件（千分位，1 件 = 1000） */
  thresholdQtyMilli: number | null;
  /** 立减 Y 分 */
  discountAmountFen: number | null;
  /** 折扣万分比（如 5000 = 5 折 / 半价，8500 = 8.5 折） */
  discountBp: number | null;
  /** 特价单价 / 捆绑一口价 / N元任选总价（分） */
  specialPriceFen: number | null;
  /** 指定赠品 SKU ID（为空代表送同款） */
  giftSkuId: number | null;
  /** 冗余展示名（用于后台回显与前台凑单提示） */
  giftSkuName?: string;
  giftSkuBarcode?: string;
  /** 赠送数量（千分位，1 件 = 1000） */
  giftQtyMilli: number | null;
  /** 是否每满可重复触发（如每满100减15、买4享2组第二件半价） */
  repeatable: boolean;
  extra?: PromotionRuleExtra | null;
}

/** 促销适用商品/分类/品牌范围 DTO */
export interface PromotionScopeDTO {
  id?: number;
  scopeType: PromotionScopeType;
  refId: number | null;
  /** 冗余展示名（商品名称/分类名/品牌名） */
  refName?: string;
  /** 捆绑组合价分组标识（如 "A"、"B"） */
  groupKey: string | null;
  /** 捆绑组合价中该组所需数量（千分位，默认 1000） */
  qtyMilli: number | null;
}

/**
 * 促销活动完整定义 DTO（既用于后台管理，也直接喂给纯函数计价引擎）
 */
export interface PromotionDefDTO {
  id: number;
  name: string;
  type: PromotionType;
  status: PromotionStatus;
  /** 数字越小优先级越高 */
  priority: number;
  stackMode: PromotionStackMode;
  targetType: PromotionTargetType;
  /** targetType = 'levels' 时允许享受的会员等级 ID 数组 */
  targetLevelIds: number[];
  startAt: number | null;
  endAt: number | null;
  /** 星期位掩码：周一=1, 周二=2, 周三=4, 周四=8, 周五=16, 周六=32, 周日=64，全周=127 */
  weekdays: number;
  /** 每日生效时段区间列表，空数组代表全天生效 */
  timeRanges: TimeRangeTuple[];
  /** 每单限购数量（千分位，null 不限） */
  limitPerOrderMilli: number | null;
  /** 每位会员活动期内限购数量（千分位，null 不限） */
  limitPerMemberMilli: number | null;
  /** 小票打印简称（为空时默认取活动名称） */
  printName: string;
  remark: string;
  rules: PromotionRuleDTO[];
  scopes: PromotionScopeDTO[];
  /**
   * 后端预展开后的包含/排除分类 ID 集合（含 3 级子孙分类），
   * 使纯函数计价引擎无需依赖数据库即可精准匹配父级分类促销！
   */
  expandedIncludeCategoryIds?: number[];
  expandedExcludeCategoryIds?: number[];
  createdAt?: number;
  updatedAt?: number;
}

/** 预制代金券/优惠券 DTO */
export type CouponStatus = 'unused' | 'used' | 'void';

export interface CouponDTO {
  id: number;
  code: string;
  /** 券面额（分） */
  faceAmountFen: number;
  /** 最低消费门槛（分，0 表示无门槛） */
  minAmountFen: number;
  validFrom: number | null;
  validTo: number | null;
  status: CouponStatus;
  usedOrderId: string | null;
  usedOrderNo?: string | null;
  usedAt: number | null;
  createdAt: number;
}

/** 购物车当前应用的代金券/优惠券（支持预制券码或手工录入面额券） */
export interface AppliedCouponDTO {
  /** 预制券 ID（手工面额券为 null） */
  couponId: number | null;
  /** 券码（手工面额券可为自动标识如 MANUAL-xxx） */
  code: string;
  name: string;
  faceAmountFen: number;
  minAmountFen: number;
  isManual: boolean;
  authorizerId?: number | null;
}

/** 收银台实时促销提示/买赠建议（如“再买 ¥12 享满100减15”或“已满买2送1资格，请扫赠品”） */
export interface PromoHintDTO {
  promotionId: number;
  promotionName: string;
  kind: 'upsell' | 'gift_available';
  message: string;
  giftSkuId?: number | null;
  giftBarcode?: string | null;
  giftQtyMilli?: number | null;
}
