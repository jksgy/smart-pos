/**
 * 第 3 阶段：收银台购物车持久化、挂单取单、快捷面板、现场建档、会员速查与结账提交 Zod Schema
 */

import { z } from 'zod';

export const cartMemberSnapshotSchema = z.object({
  id: z.number().int().positive(),
  cardNo: z.string(),
  phone: z.string(),
  name: z.string(),
  levelId: z.number().int().positive(),
  levelName: z.string(),
  discountBp: z.number().int().min(0).max(10000),
  useMemberPrice: z.boolean(),
  points: z.number().int(),
  totalBalanceFen: z.number().int(),
  balancePrincipalFen: z.number().int().optional(),
  balanceGiftFen: z.number().int().optional(),
  hasPayPassword: z.boolean().optional(),
  isBirthdayToday: z.boolean().optional(),
});

export const cartLineInputSchema = z.object({
  lineId: z.string().min(1),
  skuId: z.number().int().positive().nullable(),
  productId: z.number().int().positive().nullable(),
  categoryId: z.number().int().positive().nullable(),
  brandId: z.number().int().positive().nullable(),
  barcode: z.string(),
  productName: z.string().min(1, '商品名称不能为空'),
  shortName: z.string().default(''),
  specText: z.string().default(''),
  unitName: z.string().default(''),
  itemType: z.enum(['normal', 'weighted', 'combo', 'temp', 'service']),
  retailPriceFen: z.number().int().min(0),
  memberPriceFen: z.number().int().min(0).nullable().default(null),
  qtyMilli: z.number().int().positive('商品数量必须大于 0'),
  allowDiscount: z.boolean().default(true),
  earnPoints: z.boolean().default(true),
  isGift: z.boolean().default(false),
  manualUnitPriceFen: z.number().int().min(0).nullable().default(null),
  manualDiscountBp: z.number().int().min(0).max(10000).nullable().default(null),
  fixedWeightedAmountFen: z.number().int().min(0).nullable().default(null),
  priceChangedBy: z.number().int().positive().nullable().default(null),
});

export const orderAdjustmentSchema = z.object({
  mode: z.enum(['none', 'discount_bp', 'bargain_amount']).default('none'),
  discountBp: z.number().int().min(0).max(10000).optional(),
  bargainAmountFen: z.number().int().min(0).optional(),
  authorizerId: z.number().int().positive().nullable().optional(),
  reason: z.string().max(100).optional(),
});

export const appliedCouponSchema = z.object({
  couponId: z.number().int().positive().nullable(),
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(60),
  faceAmountFen: z.number().int().min(1),
  minAmountFen: z.number().int().min(0).default(0),
  isManual: z.boolean().default(false),
  authorizerId: z.number().int().positive().nullable().optional(),
});

export const cartSnapshotSchema = z.object({
  cartId: z.string().min(8),
  lines: z.array(cartLineInputSchema),
  member: cartMemberSnapshotSchema.nullable().default(null),
  orderAdjustment: orderAdjustmentSchema.default({ mode: 'none' }),
  appliedCoupons: z.array(appliedCouponSchema).optional(),
  isPractice: z.boolean().default(false),
  remark: z.string().max(200).default(''),
  updatedAt: z.number().int(),
});

/** 挂单提交 Schema */
export const suspendCartSchema = z.object({
  cart: cartSnapshotSchema,
  remark: z.string().trim().max(100).default(''),
});
export type SuspendCartInput = z.infer<typeof suspendCartSchema>;

/** 收银台现场快速建档 Schema */
export const posQuickCreateProductSchema = z.object({
  barcode: z
    .string()
    .trim()
    .min(1, '条码不能为空')
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/, '条码仅允许字母、数字、短横线或下划线'),
  name: z.string().trim().min(1, '请输入商品名称').max(60),
  retailPriceFen: z.number().int().min(0, '售价不能为负'),
  unitName: z.string().trim().max(15).default('个'),
  isWeighted: z.boolean().default(false),
  grantToken: z.string().optional(),
});
export type PosQuickCreateProductInput = z.infer<typeof posQuickCreateProductSchema>;

/** 收银台会员快速搜索 Schema（支持卡号 / 手机号 / 后4位 / 姓名） */
export const posSearchMemberSchema = z.object({
  keyword: z.string().trim().min(1, '请输入手机号、手机后4位或卡号').max(40),
});
export type PosSearchMemberInput = z.infer<typeof posSearchMemberSchema>;

/** 收银台快速新增会员 Schema */
export const posQuickCreateMemberSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^1\d{10}$/, '请输入正确的 11 位手机号码'),
  name: z.string().trim().max(30).default(''),
});
export type PosQuickCreateMemberInput = z.infer<typeof posQuickCreateMemberSchema>;

/** 开班登记备用金 Schema */
export const openShiftSchema = z.object({
  openingCashFen: z.number().int().min(0).default(0),
});
export type OpenShiftInput = z.infer<typeof openShiftSchema>;

/** 结账提交 Schema */
export const submitCheckoutSchema = z.object({
  cart: cartSnapshotSchema,
  /** 前端展示的应付金额（主进程复算后核对一致性，防止界面滞后） */
  expectedPayableFen: z.number().int().min(0),
  payments: z
    .array(
      z.object({
        payMethod: z.string().trim().min(1),
        tenderedAmountFen: z.number().int().min(0),
        refNo: z.string().trim().max(60).optional(),
      }),
    )
    .min(1, '请至少选择一种支付方式'),
  /** 会员储值支付密码（仅当该会员设置了支付密码且本次使用 balance 支付时校验） */
  memberPayPassword: z.string().max(32).optional(),
  /** 挂账/赊账支付关联的挂账客户 ID（使用 credit 支付时必填） */
  creditAccountId: z.number().int().positive().optional(),
  /** 若包含未事先绑定的单次店长授权令牌 */
  grantToken: z.string().optional(),
});
export type SubmitCheckoutInput = z.infer<typeof submitCheckoutSchema>;

/** 重打小票请求 Schema（传 orderNo 按单号重打，不传则重打本机上一单） */
export const reprintReceiptSchema = z.object({
  orderNo: z.string().trim().max(30).optional(),
});
export type ReprintReceiptInput = z.infer<typeof reprintReceiptSchema>;

/** 收银台审计记录辅助 Schema（删行 / 清空购物车等留痕） */
export const posRecordAuditSchema = z.object({
  action: z.enum(['pos.delete_line', 'pos.clear_cart', 'pos.change_price', 'pos.discount', 'pos.mark_gift']),
  targetId: z.string().optional(),
  beforeValue: z.unknown().optional(),
  afterValue: z.unknown().optional(),
  reason: z.string().max(120).optional(),
  grantToken: z.string().optional(),
});
export type PosRecordAuditInput = z.infer<typeof posRecordAuditSchema>;
