/**
 * 会员等级、会员档案、积分流水、储值流水（本金与赠送金分账）及充值规则表定义
 */

import { sqliteTable, integer, text, index } from 'drizzle-orm/sqlite-core';
import { employee, posTerminal } from './org';

/** 会员等级表 */
export const memberLevel = sqliteTable('member_level', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  sort: integer('sort').notNull().default(0),
  upgradeSpent: integer('upgrade_spent'), // 累计消费升级门槛（分）
  upgradePoints: integer('upgrade_points'),
  discountBp: integer('discount_bp').notNull().default(10000), // 等级折扣万分比
  useMemberPrice: integer('use_member_price').notNull().default(1),
  birthdayDiscountBp: integer('birthday_discount_bp'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 会员主表 */
export const member = sqliteTable(
  'member',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    cardNo: text('card_no').notNull().unique(),
    phone: text('phone').notNull().unique(),
    phoneLast4: text('phone_last4').notNull(),
    name: text('name').notNull().default(''),
    gender: integer('gender').notNull().default(0), // 0 未知 1 男 2 女
    birthday: text('birthday'), // YYYY-MM-DD
    birthdayMd: text('birthday_md'), // MM-DD
    levelId: integer('level_id')
      .notNull()
      .references(() => memberLevel.id),
    points: integer('points').notNull().default(0),
    balancePrincipal: integer('balance_principal').notNull().default(0), // 储值本金（分）
    balanceGift: integer('balance_gift').notNull().default(0), // 储值赠送金（分，独立核算）
    totalSpent: integer('total_spent').notNull().default(0),
    totalOrders: integer('total_orders').notNull().default(0),
    payPasswordHash: text('pay_password_hash'),
    lastVisitAt: integer('last_visit_at'),
    status: integer('status').notNull().default(1),
    remark: text('remark').notNull().default(''),
    deletedAt: integer('deleted_at'),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_member_last4').on(t.phoneLast4),
    index('idx_member_birthday').on(t.birthdayMd),
  ],
);

/** 会员积分流水表（禁止物理删除） */
export const memberPointsLedger = sqliteTable(
  'member_points_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id')
      .notNull()
      .references(() => member.id),
    bizType: text('biz_type').notNull(), // earn | redeem | exchange | refund_deduct | refund_return | adjust | expire
    bizId: text('biz_id'),
    bizNo: text('biz_no'),
    pointsChange: integer('points_change').notNull(),
    pointsAfter: integer('points_after').notNull(),
    expireAt: integer('expire_at'),
    remark: text('remark').notNull().default(''),
    operatorId: integer('operator_id').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_points_member').on(t.memberId, t.createdAt)],
);

/** 会员储值余额流水表（本金与赠送金双轨变动，禁止物理删除） */
export const memberBalanceLedger = sqliteTable(
  'member_balance_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id')
      .notNull()
      .references(() => member.id),
    bizType: text('biz_type').notNull(), // recharge | consume | refund | recharge_refund | adjust
    bizId: text('biz_id').notNull(),
    bizNo: text('biz_no').notNull(),
    principalChange: integer('principal_change').notNull(),
    giftChange: integer('gift_change').notNull(),
    principalAfter: integer('principal_after').notNull(),
    giftAfter: integer('gift_after').notNull(),
    terminalId: integer('terminal_id').references(() => posTerminal.id),
    operatorId: integer('operator_id').references(() => employee.id),
    remark: text('remark').notNull().default(''),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_balance_member').on(t.memberId, t.createdAt)],
);

/** 储值赠送规则表 */
export const rechargeRule = sqliteTable('recharge_rule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  minAmount: integer('min_amount').notNull(), // 充值满（分）
  giftAmount: integer('gift_amount').notNull().default(0), // 赠送（分）
  giftPoints: integer('gift_points').notNull().default(0),
  startAt: integer('start_at'),
  endAt: integer('end_at'),
  status: integer('status').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 会员充值 / 退储值单据表 */
export const memberRecharge = sqliteTable(
  'member_recharge',
  {
    id: text('id').primaryKey(),
    rechargeNo: text('recharge_no').notNull().unique(),
    memberId: integer('member_id')
      .notNull()
      .references(() => member.id),
    type: text('type').notNull().default('recharge'), // recharge | refund
    principalAmount: integer('principal_amount').notNull(),
    giftAmount: integer('gift_amount').notNull().default(0),
    payMethod: text('pay_method').notNull(),
    ruleId: integer('rule_id').references(() => rechargeRule.id),
    shiftId: text('shift_id'), // 关联班次号
    terminalId: integer('terminal_id').references(() => posTerminal.id),
    bizDate: text('biz_date').notNull(),
    authorizerId: integer('authorizer_id').references(() => employee.id),
    remark: text('remark').notNull().default(''),
    createdBy: integer('created_by').references(() => employee.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_recharge_member').on(t.memberId),
    index('idx_recharge_shift').on(t.shiftId),
  ],
);
