/**
 * 第 6 阶段：会员档案、会员等级、积分兑换/调整、储值充值/退储值、充值规则与赊账挂账 Zod Schema
 */

import { z } from 'zod';

/** 1. 会员列表查询 */
export const queryMembersSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  keyword: z.string().trim().optional().default(''),
  levelId: z.number().int().positive().nullable().optional(),
  birthdayTodayOnly: z.boolean().default(false),
  includeDisabled: z.boolean().default(true),
});
export type QueryMembersInput = z.infer<typeof queryMembersSchema>;

/** 2. 新增 / 编辑会员档案 */
export const saveMemberSchema = z.object({
  id: z.number().int().positive().optional(),
  cardNo: z.string().trim().max(32).optional().default(''),
  phone: z
    .string()
    .trim()
    .regex(/^1\d{10}$/, '请输入正确的 11 位手机号码'),
  name: z.string().trim().min(1, '请输入会员姓名').max(30),
  gender: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
  birthday: z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, '生日格式应为 YYYY-MM-DD')
    .optional()
    .default(''),
  levelId: z.number().int().positive().optional(),
  /** 设置或重置储值支付密码（空字符串表示不修改；传入 '__CLEAR__' 表示取消密码） */
  payPassword: z.string().max(32).optional().default(''),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
  remark: z.string().trim().max(200).default(''),
});
export type SaveMemberInput = z.infer<typeof saveMemberSchema>;

/** 3. 会员等级保存 */
export const saveMemberLevelSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入等级名称').max(20),
  sort: z.number().int().min(0).default(10),
  upgradeSpentFen: z.number().int().min(0).nullable().default(null),
  upgradePoints: z.number().int().min(0).nullable().default(null),
  discountBp: z.number().int().min(100).max(10000).default(10000),
  useMemberPrice: z.boolean().default(true),
  birthdayDiscountBp: z.number().int().min(100).max(10000).nullable().default(null),
});
export type SaveMemberLevelInput = z.infer<typeof saveMemberLevelSchema>;

/** 4. 充值赠送规则保存 */
export const saveRechargeRuleSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入活动名称').max(40),
  minAmountFen: z.number().int().positive('充值门槛必须大于 0'),
  giftAmountFen: z.number().int().min(0).default(0),
  giftPoints: z.number().int().min(0).default(0),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
});
export type SaveRechargeRuleInput = z.infer<typeof saveRechargeRuleSchema>;

/** 5. 会员储值充值 */
export const memberRechargeSchema = z.object({
  memberId: z.number().int().positive(),
  principalAmountFen: z.number().int().positive('充值本金必须大于 0'),
  giftAmountFen: z.number().int().min(0).default(0),
  giftPoints: z.number().int().min(0).default(0),
  ruleId: z.number().int().positive().nullable().optional(),
  payMethod: z.string().trim().min(1).default('cash'),
  remark: z.string().trim().max(150).default(''),
});
export type MemberRechargeInput = z.infer<typeof memberRechargeSchema>;

/** 6. 会员退卡 / 退储值（仅退本金，赠送金不退现金，需权限或店长授权） */
export const memberRechargeRefundSchema = z.object({
  memberId: z.number().int().positive(),
  refundPrincipalFen: z.number().int().positive('退还本金必须大于 0'),
  clearRemainingGift: z.boolean().default(true),
  payMethod: z.string().trim().min(1).default('cash'),
  reason: z.string().trim().min(1, '请填写退储值原因').max(150),
  grantToken: z.string().optional(),
});
export type MemberRechargeRefundInput = z.infer<typeof memberRechargeRefundSchema>;

/** 7. 积分手动调整 / 积分兑换礼品 */
export const memberPointsAdjustSchema = z.object({
  memberId: z.number().int().positive(),
  mode: z.enum(['adjust', 'exchange']),
  /** adjust 模式可正可负；exchange 模式为正数表示扣除兑换所需积分 */
  pointsDelta: z.number().int().refine((v) => v !== 0, '积分变动不能为 0'),
  reason: z.string().trim().min(1, '请填写调整或兑换礼品说明').max(150),
  grantToken: z.string().optional(),
});
export type MemberPointsAdjustInput = z.infer<typeof memberPointsAdjustSchema>;

/** 8. 赊账 / 挂账客户保存与还款 */
export const saveCreditAccountSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入挂账客户姓名/单位').max(40),
  phone: z.string().trim().max(20).default(''),
  memberId: z.number().int().positive().nullable().optional(),
  creditLimitFen: z.number().int().min(0).nullable().default(null),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
  remark: z.string().trim().max(150).default(''),
});
export type SaveCreditAccountInput = z.infer<typeof saveCreditAccountSchema>;

export const repayCreditAccountSchema = z.object({
  creditAccountId: z.number().int().positive(),
  amountFen: z.number().int().positive('还款金额必须大于 0'),
  payMethod: z.string().trim().min(1).default('cash'),
  remark: z.string().trim().max(150).default(''),
});
export type RepayCreditAccountInput = z.infer<typeof repayCreditAccountSchema>;

export const queryCreditAccountsSchema = z.object({
  keyword: z.string().trim().optional().default(''),
  onlyWithDebt: z.boolean().default(false),
});
export type QueryCreditAccountsInput = z.infer<typeof queryCreditAccountsSchema>;
