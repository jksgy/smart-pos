/**
 * 第 3 阶段：收银前台购物车、计价引擎、挂单取单、快捷面板、当班与结账小票共享类型定义
 */

import type { RoundingMode } from '../money';
import type {
  AppliedCouponDTO,
  ConflictResolutionMode,
  PromoHintDTO,
  PromotionDefDTO,
} from './promotion';

export type CartItemType = 'normal' | 'weighted' | 'combo' | 'temp' | 'service';

/** 收银台当前绑定的会员快照 */
export interface CartMemberSnapshot {
  id: number;
  cardNo: string;
  phone: string;
  name: string;
  levelId: number;
  levelName: string;
  /** 生效折扣万分比（已自动取等级折扣与生日特惠折扣中的更优项，如 9500 = 9.5 折） */
  discountBp: number;
  useMemberPrice: boolean;
  points: number;
  /** 储值可用总余额（本金 + 赠送金，分） */
  totalBalanceFen: number;
  /** 储值本金余额（分） */
  balancePrincipalFen?: number;
  /** 储值赠送金余额（分） */
  balanceGiftFen?: number;
  /** 是否已设置储值消费支付密码 */
  hasPayPassword?: boolean;
  /** 今日是否为会员生日 */
  isBirthdayToday?: boolean;
}

/** 购物车单行原始输入状态 */
export interface CartLineInput {
  lineId: string;
  /** 临时无码商品为 null */
  skuId: number | null;
  productId: number | null;
  categoryId: number | null;
  brandId: number | null;
  barcode: string;
  productName: string;
  shortName: string;
  specText: string;
  unitName: string;
  itemType: CartItemType;
  /** 原零售单价（分；称重商品为每千克分） */
  retailPriceFen: number;
  /** 商品档案配置的会员特惠价（分，可选） */
  memberPriceFen: number | null;
  /** 数量（千分位，1 件 = 1000，1.250kg = 1250） */
  qtyMilli: number;
  allowDiscount: boolean;
  earnPoints: boolean;
  /** 是否标记为赠品（金额为 0，照常扣减库存） */
  isGift: boolean;
  /** 手工单品改价后的目标单价（分，可选） */
  manualUnitPriceFen: number | null;
  /** 手工单品折扣万分比（如 9000 = 9 折，可选） */
  manualDiscountBp: number | null;
  /** 电子秤条码直接带来的固定总金额（分，若未手工改价改量则优先保持电子秤标签金额一致） */
  fixedWeightedAmountFen: number | null;
  /** 单品改价/打折授权人 ID */
  priceChangedBy: number | null;
}

/** 计价引擎输出的单行结算明细 */
export interface CartCalculatedLine extends CartLineInput {
  lineNo: number;
  /** 生效行单价（分） */
  effectiveUnitPriceFen: number;
  /** 原价行小计（retailPriceFen × qty） */
  originalAmountFen: number;
  /** 行级直接优惠（会员价优惠 / 单品改价优惠 / 单品折扣 / 赠品减免） */
  lineDiscountFen: number;
  /** 行级优惠来源标签（展示在购物车或小票） */
  lineDiscountLabel: string;
  /** 参与整单优惠分摊前的行金额 */
  subtotalAfterLineDiscountFen: number;
  /** 整单折扣/议价分摊到本行的优惠金额（分） */
  allocDiscountFen: number;
  /** 本行最终成交金额（分）= original - lineDiscount - allocDiscount */
  finalAmountFen: number;
}

/** 整单优惠明细项（用于收银台展示、落库追溯与小票打印） */
export interface CartDiscountItem {
  sourceType: 'promotion' | 'coupon' | 'member' | 'manual_item' | 'manual_order' | 'rounding';
  name: string;
  amountFen: number;
  promotionId?: number | null;
  couponId?: number | null;
  couponCode?: string | null;
  detail?: string;
  /** 本条优惠按比例或归属分摊到各商品行的明细（用于退货与促销报表精准归因） */
  lineAllocs?: Array<{ lineNo: number; amountFen: number }>;
}

/** 购物车整单手工调价配置（整单打折 或 整单议价二选一） */
export interface OrderLevelManualAdjustment {
  mode: 'none' | 'discount_bp' | 'bargain_amount';
  /** mode = 'discount_bp' 时的万分比（如 8800 = 8.8 折） */
  discountBp?: number;
  /** mode = 'bargain_amount' 时的目标整单金额（分） */
  bargainAmountFen?: number;
  authorizerId?: number | null;
  reason?: string;
}

/** 纯函数计价引擎完整输出结果 */
export interface CartCalculationResult {
  lines: CartCalculatedLine[];
  lineCount: number;
  /** 总件数（千分位合计） */
  totalQtyMilli: number;
  /** 展示用总件数（计件商品按件累加，称重商品每行计 1 份） */
  displayPieceCount: number;
  /** 原零售价合计（分） */
  originalAmountFen: number;
  /** 促销活动带来的总优惠（分，含单品/组合级促销与整单满减/满折） */
  promoDiscountFen: number;
  /** 会员价与会员等级折扣带来的总优惠（分） */
  memberDiscountFen: number;
  /** 手工改价/单品折/赠品/整单折/整单议价带来的总优惠（分） */
  manualDiscountFen: number;
  /** 代金券/优惠券抵扣带来的总优惠（分） */
  couponDiscountFen: number;
  /** 抹零前应收金额（分） */
  beforeRoundingFen: number;
  /** 抹零减免金额（分，正数表示少收，四舍五入五入时可为负） */
  roundingAmountFen: number;
  /** 最终顾客应付金额（分） */
  payableAmountFen: number;
  /** 整单总优惠合计（不含五入负抹零） */
  totalSavedFen: number;
  discounts: CartDiscountItem[];
  /** 收银台实时凑单与买赠提醒 */
  promoHints: PromoHintDTO[];
}

/** 实时持久化与挂单保存的完整购物车快照 */
export interface CartSnapshot {
  /** 购物车唯一幂等 ID（UUIDv7，同一购物车结账提交防重） */
  cartId: string;
  lines: CartLineInput[];
  member: CartMemberSnapshot | null;
  orderAdjustment: OrderLevelManualAdjustment;
  /** 当前购物车已绑定的优惠券/代金券列表（可选，兼容历史挂单快照） */
  appliedCoupons?: AppliedCouponDTO[];
  isPractice: boolean;
  remark: string;
  updatedAt: number;
}

/** 支付方式配置 DTO */
export interface PayMethodDTO {
  code: string;
  name: string;
  kind: 'cash' | 'record' | 'balance' | 'points' | 'coupon' | 'credit';
  openDrawer: boolean;
  allowChange: boolean;
  sort: number;
}

/** 结账提交的支付行输入（支持多方式组合支付） */
export interface PaymentLineInput {
  payMethod: string;
  /** 顾客实掏金额（分；非现金方式等于入账金额，现金方式可大于应收用于找零） */
  tenderedAmountFen: number;
  refNo?: string;
}

/** 支付校验与找零计算结果 */
export interface ValidatedPaymentPlan {
  items: Array<{
    payMethod: string;
    /** 计入订单收款的净额（现金已扣除找零） */
    amountFen: number;
    tenderedAmountFen: number;
    refNo: string;
  }>;
  paidTotalTenderedFen: number;
  changeAmountFen: number;
  hasCash: boolean;
}

/** 挂单记录 DTO */
export interface SuspendedOrderDTO {
  id: string;
  terminalId: number;
  cashierId: number;
  cashierName: string;
  memberId: number | null;
  memberName: string | null;
  totalQty: number;
  amountFen: number;
  lineCount: number;
  remark: string;
  cart: CartSnapshot;
  createdAt: number;
}

/** 收银台无码快捷商品面板按钮与分组 */
export interface QuickPanelItemDTO {
  id: number;
  groupId: number;
  itemType: 'sku' | 'temp';
  skuId: number | null;
  label: string;
  retailPriceFen: number | null;
  barcode: string | null;
  color: string;
  sort: number;
}

export interface QuickPanelGroupDTO {
  id: number;
  name: string;
  color: string;
  sort: number;
  items: QuickPanelItemDTO[];
}

/** 当前收银班次状态 DTO */
export interface ActiveShiftDTO {
  id: string;
  shiftNo: string;
  cashierId: number;
  cashierName: string;
  bizDate: string;
  startAt: number;
  openingCashFen: number;
  orderCount: number;
  salesAmountFen: number;
}

/** 小票完整排版数据包（首次结账打印与 F8 重打共用） */
export interface SalesReceiptDTO {
  orderId: string;
  orderNo: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  receiptFooter: string;
  terminalCode: string;
  cashierCode: string;
  cashierName: string;
  createdAt: number;
  isReprint: boolean;
  isPractice: boolean;
  lines: Array<{
    lineNo: number;
    name: string;
    barcode: string;
    specText: string;
    isWeighted: boolean;
    isGift: boolean;
    qtyMilli: number;
    unitPriceFen: number;
    originalPriceFen: number;
    amountFen: number;
  }>;
  displayPieceCount: number;
  originalAmountFen: number;
  totalSavedFen: number;
  roundingAmountFen: number;
  payableAmountFen: number;
  paidAmountFen: number;
  changeAmountFen: number;
  discounts: Array<{ name: string; amountFen: number }>;
  payments: Array<{ methodName: string; amountFen: number; tenderedAmountFen?: number | null }>;
  memberInfo?: {
    name: string;
    cardNo: string;
    pointsEarned: number;
    pointsAfter: number;
  } | null;
}

/** 结账提交成功返回结构 */
export interface CheckoutResultDTO {
  orderId: string;
  orderNo: string;
  payableAmountFen: number;
  paidAmountFen: number;
  changeAmountFen: number;
  pointsEarned: number;
  drawerOpened: boolean;
  printStatus: 'queued' | 'skipped' | 'failed';
  printPreviewText: string;
  printError?: string;
  receipt: SalesReceiptDTO;
}

export interface CalculateCartOptions {
  roundingMode: RoundingMode;
  /** 当前配置中的促销活动列表（纯函数入参，可选） */
  promotions?: readonly PromotionDefDTO[];
  /** 当前购物车应用的优惠券/代金券（若未在 CartSnapshot 上也可从此传入，可选） */
  appliedCoupons?: readonly AppliedCouponDTO[];
  /** 当前判定时间戳（毫秒，纯函数由外部传入，默认取 0 时不限制起止时间或取传入值） */
  nowMs?: number;
  /** 同商品命中多个互斥促销时的决策策略：默认 best_saving（自动取对顾客最优惠方案） */
  conflictResolution?: ConflictResolutionMode;
  /** 当前绑定会员在各促销活动已享受的数量（千分位，key = promotionId，用于校验 limitPerMemberMilli） */
  memberPromoUsedQtyMap?: Readonly<Record<number, number>>;
}
