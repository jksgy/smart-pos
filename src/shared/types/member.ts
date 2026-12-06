/**
 * 第 6 阶段：会员档案、会员等级、积分体系、储值卡（本金/赠送金分账）、充值规则与赊账挂账共享 DTO
 */

/** 1. 会员等级 DTO */
export interface MemberLevelDTO {
  id: number;
  name: string;
  sort: number;
  upgradeSpentFen: number | null;
  upgradePoints: number | null;
  discountBp: number;
  useMemberPrice: boolean;
  birthdayDiscountBp: number | null;
  memberCount: number;
}

/** 2. 会员列表项 DTO */
export interface MemberListItemDTO {
  id: number;
  cardNo: string;
  phone: string;
  name: string;
  gender: 0 | 1 | 2;
  birthday: string | null;
  isBirthdayToday: boolean;
  levelId: number;
  levelName: string;
  discountBp: number;
  points: number;
  balancePrincipalFen: number;
  balanceGiftFen: number;
  totalBalanceFen: number;
  totalSpentFen: number;
  totalOrders: number;
  hasPayPassword: boolean;
  lastVisitAt: number | null;
  status: number;
  remark: string;
  createdAt: number;
}

/** 3. 会员积分流水项 DTO */
export interface MemberPointsLedgerDTO {
  id: number;
  memberId: number;
  bizType: 'earn' | 'redeem' | 'exchange' | 'refund_deduct' | 'refund_return' | 'adjust' | 'expire';
  bizTypeLabel: string;
  bizNo: string | null;
  pointsChange: number;
  pointsAfter: number;
  remark: string;
  operatorName: string | null;
  createdAt: number;
}

/** 4. 会员储值余额流水项 DTO（本金与赠送金双轨分账） */
export interface MemberBalanceLedgerDTO {
  id: number;
  memberId: number;
  bizType: 'recharge' | 'consume' | 'refund' | 'recharge_refund' | 'adjust';
  bizTypeLabel: string;
  bizNo: string;
  principalChangeFen: number;
  giftChangeFen: number;
  totalChangeFen: number;
  principalAfterFen: number;
  giftAfterFen: number;
  totalAfterFen: number;
  remark: string;
  operatorName: string | null;
  createdAt: number;
}

/** 5. 会员充值 / 退储值单 DTO */
export interface MemberRechargeDTO {
  id: string;
  rechargeNo: string;
  memberId: number;
  memberName: string;
  memberCardNo: string;
  type: 'recharge' | 'refund';
  principalAmountFen: number;
  giftAmountFen: number;
  payMethod: string;
  payMethodName: string;
  bizDate: string;
  remark: string;
  operatorName: string | null;
  authorizerName: string | null;
  createdAt: number;
}

/** 6. 会员全景详情 DTO */
export interface MemberDetailDTO extends MemberListItemDTO {
  recentOrders: Array<{
    orderId: string;
    orderNo: string;
    payableAmountFen: number;
    pointsEarned: number;
    status: string;
    createdAt: number;
  }>;
  pointsLedgers: MemberPointsLedgerDTO[];
  balanceLedgers: MemberBalanceLedgerDTO[];
  recharges: MemberRechargeDTO[];
}

/** 7. 储值充值赠送规则 DTO */
export interface RechargeRuleDTO {
  id: number;
  name: string;
  minAmountFen: number;
  giftAmountFen: number;
  giftPoints: number;
  status: number;
}

/** 8. 赊账 / 挂账客户 DTO */
export interface CreditAccountDTO {
  id: number;
  name: string;
  phone: string;
  memberId: number | null;
  memberCardNo: string | null;
  creditLimitFen: number | null;
  /** 当前欠款总额（分） */
  balanceFen: number;
  status: number;
  remark: string;
  createdAt: number;
}

/** 9. 赊账往来流水 DTO */
export interface CreditLedgerDTO {
  id: number;
  creditAccountId: number;
  accountName: string;
  bizType: 'sale' | 'refund' | 'repay' | 'adjust';
  bizTypeLabel: string;
  bizNo: string;
  amountChangeFen: number;
  balanceAfterFen: number;
  payMethod: string | null;
  remark: string;
  operatorName: string | null;
  createdAt: number;
}

/** 10. 会员 Excel 导入结果 DTO */
export interface MemberImportResultDTO {
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  errors: Array<{ rowNo: number; phone: string; reason: string }>;
}

export const POINTS_BIZ_LABELS: Record<MemberPointsLedgerDTO['bizType'], string> = {
  earn: '消费赠积分',
  redeem: '积分抵现消费',
  exchange: '积分兑换礼品',
  refund_deduct: '退货扣回积分',
  refund_return: '退货退还抵扣积分',
  adjust: '手工调整积分',
  expire: '积分到期清零',
};

export const BALANCE_BIZ_LABELS: Record<MemberBalanceLedgerDTO['bizType'], string> = {
  recharge: '会员储值充值',
  consume: '储值消费扣款',
  refund: '销售退货退回储值',
  recharge_refund: '会员退卡/退储值',
  adjust: '储值手工调账',
};

export const CREDIT_BIZ_LABELS: Record<CreditLedgerDTO['bizType'], string> = {
  sale: '前台赊账消费',
  refund: '退货冲减欠款',
  repay: '客户还款核销',
  adjust: '赊账手工调账',
};
