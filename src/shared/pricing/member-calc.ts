/**
 * 第 6 阶段纯函数引擎：
 * 1. 会员储值消费本金/赠送金双轨分账扣款与退货按原比例原路退回；
 * 2. 积分抵现金额换算与所需积分精准计算；
 * 3. 会员生日判定与生日特惠折扣取优；
 * 4. 会员累计消费/积分自动升级等级与储值充值规则最优匹配。
 */

import { assertSafeInt, divRound } from '../money';

export interface StoredValueConsumeSplit {
  principalUsedFen: number;
  giftUsedFen: number;
  principalAfterFen: number;
  giftAfterFen: number;
}

/**
 * 储值消费扣款分账：严格优先扣减本金，本金不足再扣减赠送金
 * 保证 principalUsedFen + giftUsedFen === payAmountFen 且余额不为负
 */
export function calcStoredValueConsume(params: {
  principalFen: number;
  giftFen: number;
  payAmountFen: number;
}): StoredValueConsumeSplit {
  const { principalFen, giftFen, payAmountFen } = params;
  assertSafeInt(principalFen, '储值本金');
  assertSafeInt(giftFen, '储值赠送金');
  assertSafeInt(payAmountFen, '储值支付金额');

  if (principalFen < 0 || giftFen < 0) {
    throw new Error('会员储值本金或赠送金余额异常');
  }
  if (payAmountFen < 0) {
    throw new Error('储值扣款金额不能为负数');
  }
  if (principalFen + giftFen < payAmountFen) {
    throw new Error('会员储值余额不足');
  }

  const principalUsedFen = Math.min(principalFen, payAmountFen);
  const giftUsedFen = payAmountFen - principalUsedFen;

  return {
    principalUsedFen,
    giftUsedFen,
    principalAfterFen: principalFen - principalUsedFen,
    giftAfterFen: giftFen - giftUsedFen,
  };
}

/**
 * 销售退货原路退回储值时，按原单消费本金/赠送金比例精准拆解退回
 * （优先保证累计退回本金不超过原消费本金、累计退回赠送金不超过原消费赠送金）
 */
export function calcStoredValueRefundSplit(params: {
  origPrincipalUsedFen: number;
  origGiftUsedFen: number;
  alreadyRefundedPrincipalFen?: number;
  alreadyRefundedGiftFen?: number;
  refundAmountFen: number;
}): { refundPrincipalFen: number; refundGiftFen: number } {
  const {
    origPrincipalUsedFen,
    origGiftUsedFen,
    alreadyRefundedPrincipalFen = 0,
    alreadyRefundedGiftFen = 0,
    refundAmountFen,
  } = params;

  assertSafeInt(refundAmountFen, '退回储值金额');
  if (refundAmountFen <= 0) {
    return { refundPrincipalFen: 0, refundGiftFen: 0 };
  }

  const remPrincipal = Math.max(0, origPrincipalUsedFen - alreadyRefundedPrincipalFen);
  const remGift = Math.max(0, origGiftUsedFen - alreadyRefundedGiftFen);
  const totalRem = remPrincipal + remGift;

  if (totalRem === 0) {
    // 若无法追溯原消费流水（如无原单退货或超出原储值支付额），全额退入本金
    return { refundPrincipalFen: refundAmountFen, refundGiftFen: 0 };
  }

  if (refundAmountFen >= totalRem) {
    return {
      refundPrincipalFen: remPrincipal + (refundAmountFen - totalRem),
      refundGiftFen: remGift,
    };
  }

  // 按剩余可退本金占比四舍五入，尾差归入赠送金
  const propPrincipal = Math.min(remPrincipal, divRound(refundAmountFen * remPrincipal, totalRem));
  const propGift = Math.min(remGift, refundAmountFen - propPrincipal);
  const finalPrincipal = refundAmountFen - propGift;

  return {
    refundPrincipalFen: finalPrincipal,
    refundGiftFen: propGift,
  };
}

/**
 * 计算使用指定积分可抵扣的现金金额（分）
 * @param points 要抵扣的积分数
 * @param pointsRedeemRate 多少积分抵扣 1 元（100 分），默认 100（即 100 积分抵 1 元）
 */
export function calcPointsRedeemFen(points: number, pointsRedeemRate: number): number {
  assertSafeInt(points, '抵扣积分');
  assertSafeInt(pointsRedeemRate, '积分抵现比例');
  if (points <= 0 || pointsRedeemRate <= 0) return 0;
  return Math.floor((points * 100) / pointsRedeemRate);
}

/**
 * 计算抵扣指定金额（分）需要消耗的整数积分数（向上取整，杜绝少扣积分漏洞）
 */
export function calcPointsNeededForFen(amountFen: number, pointsRedeemRate: number): number {
  assertSafeInt(amountFen, '抵现金额');
  assertSafeInt(pointsRedeemRate, '积分抵现比例');
  if (amountFen <= 0 || pointsRedeemRate <= 0) return 0;
  return Math.ceil((amountFen * pointsRedeemRate) / 100);
}

/**
 * 判断今天（营业日 YYYY-MM-DD）是否为会员生日
 */
export function isMemberBirthdayToday(
  birthdayMd: string | null | undefined,
  bizDateYmd: string,
): boolean {
  if (!birthdayMd || !/^\d{2}-\d{2}$/.test(birthdayMd)) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bizDateYmd)) return false;
  return bizDateYmd.slice(5, 10) === birthdayMd;
}

/**
 * 根据会员累计消费额与当前积分，自动判定应升级到的最高会员等级 ID（只升不降）
 */
export function resolveUpgradedMemberLevel(params: {
  currentLevelId: number;
  totalSpentFen: number;
  points: number;
  levels: ReadonlyArray<{
    id: number;
    sort: number;
    upgradeSpentFen: number | null;
    upgradePoints: number | null;
  }>;
}): number {
  const sorted = [...params.levels].sort((a, b) => a.sort - b.sort);
  const current = sorted.find((l) => l.id === params.currentLevelId);
  const currentSort = current?.sort ?? -Infinity;

  let bestId = params.currentLevelId;
  let bestSort = currentSort;

  for (const lv of sorted) {
    if (lv.sort <= bestSort) continue;
    const spentOk = lv.upgradeSpentFen !== null && params.totalSpentFen >= lv.upgradeSpentFen;
    const pointsOk = lv.upgradePoints !== null && params.points >= lv.upgradePoints;
    if (spentOk || pointsOk) {
      bestId = lv.id;
      bestSort = lv.sort;
    }
  }

  return bestId;
}

/**
 * 匹配充值金额可享受的最优储值赠送规则（满足 minAmountFen 中门槛最高的一项）
 */
export function matchBestRechargeRule(
  principalAmountFen: number,
  rules: ReadonlyArray<{
    id: number;
    name: string;
    minAmountFen: number;
    giftAmountFen: number;
    giftPoints: number;
    status: number;
  }>,
): { ruleId: number | null; giftAmountFen: number; giftPoints: number } {
  const active = rules
    .filter((r) => r.status === 1 && principalAmountFen >= r.minAmountFen)
    .sort((a, b) => b.minAmountFen - a.minAmountFen);

  const best = active[0];
  if (!best) {
    return { ruleId: null, giftAmountFen: 0, giftPoints: 0 };
  }
  return {
    ruleId: best.id,
    giftAmountFen: best.giftAmountFen,
    giftPoints: best.giftPoints,
  };
}
