import { describe, expect, it } from 'vitest';
import {
  calcPointsNeededForFen,
  calcPointsRedeemFen,
  calcStoredValueConsume,
  calcStoredValueRefundSplit,
  isMemberBirthdayToday,
  matchBestRechargeRule,
  resolveUpgradedMemberLevel,
} from '@shared/pricing/member-calc';
import {
  memberPointsAdjustSchema,
  memberRechargeRefundSchema,
  memberRechargeSchema,
  repayCreditAccountSchema,
  saveCreditAccountSchema,
  saveMemberSchema,
} from '@shared/validation/member-schemas';

describe('第 6 阶段纯函数单元测试：储值本金/赠送金双轨分账、积分抵现、生日折扣、等级升级与充值规则匹配', () => {
  it('储值消费严格本金优先扣减，余额不足拦截', () => {
    // 本金 5000 分，赠送金 1000 分，消费 4000 分 -> 全扣本金
    expect(
      calcStoredValueConsume({ principalFen: 5000, giftFen: 1000, payAmountFen: 4000 }),
    ).toEqual({
      principalUsedFen: 4000,
      giftUsedFen: 0,
      principalAfterFen: 1000,
      giftAfterFen: 1000,
    });

    // 本金 5000 分，赠送金 1000 分，消费 5600 分 -> 本金扣 5000 + 赠送金扣 600
    expect(
      calcStoredValueConsume({ principalFen: 5000, giftFen: 1000, payAmountFen: 5600 }),
    ).toEqual({
      principalUsedFen: 5000,
      giftUsedFen: 600,
      principalAfterFen: 0,
      giftAfterFen: 400,
    });

    expect(() =>
      calcStoredValueConsume({ principalFen: 1000, giftFen: 500, payAmountFen: 1600 }),
    ).toThrow('余额不足');
  });

  it('销售退货原路退回储值时按原消费本金/赠送金比例双轨退回且累计不越界', () => {
    // 原单消费本金 5000 + 赠送金 1000 = 6000 分；先退 3000 分，再退剩余 3000 分
    const r1 = calcStoredValueRefundSplit({
      origPrincipalUsedFen: 5000,
      origGiftUsedFen: 1000,
      refundAmountFen: 3000,
    });
    expect(r1).toEqual({ refundPrincipalFen: 2500, refundGiftFen: 500 });

    const r2 = calcStoredValueRefundSplit({
      origPrincipalUsedFen: 5000,
      origGiftUsedFen: 1000,
      alreadyRefundedPrincipalFen: r1.refundPrincipalFen,
      alreadyRefundedGiftFen: r1.refundGiftFen,
      refundAmountFen: 3000,
    });
    expect(r2).toEqual({ refundPrincipalFen: 2500, refundGiftFen: 500 });
    expect(r1.refundPrincipalFen + r2.refundPrincipalFen).toBe(5000);
    expect(r1.refundGiftFen + r2.refundGiftFen).toBe(1000);

    // 无法追溯原消费流水时退入本金
    expect(
      calcStoredValueRefundSplit({
        origPrincipalUsedFen: 0,
        origGiftUsedFen: 0,
        refundAmountFen: 800,
      }),
    ).toEqual({ refundPrincipalFen: 800, refundGiftFen: 0 });
  });

  it('积分抵现换算与所需积分向上取整防漏洞', () => {
    expect(calcPointsRedeemFen(350, 100)).toBe(350); // 100 积分抵 1 元 -> 350 积分抵 3.50 元
    expect(calcPointsRedeemFen(50, 200)).toBe(25); // 200 积分抵 1 元 -> 50 积分抵 0.25 元
    expect(calcPointsNeededForFen(350, 100)).toBe(350);
    expect(calcPointsNeededForFen(1, 150)).toBe(2); // 1 分需 1.5 积分 -> 向上取整 2 积分
  });

  it('会员生日判定、等级自动升级与充值规则最优匹配准确', () => {
    expect(isMemberBirthdayToday('12-06', '2026-12-06')).toBe(true);
    expect(isMemberBirthdayToday('12-05', '2026-12-06')).toBe(false);
    expect(isMemberBirthdayToday(null, '2026-12-06')).toBe(false);

    const levels = [
      { id: 1, sort: 10, upgradeSpentFen: null, upgradePoints: null },
      { id: 2, sort: 20, upgradeSpentFen: 50000, upgradePoints: 500 },
      { id: 3, sort: 30, upgradeSpentFen: 200000, upgradePoints: 2000 },
    ];
    expect(
      resolveUpgradedMemberLevel({ currentLevelId: 1, totalSpentFen: 60000, points: 100, levels }),
    ).toBe(2);
    expect(
      resolveUpgradedMemberLevel({ currentLevelId: 2, totalSpentFen: 10000, points: 2500, levels }),
    ).toBe(3);
    // 已是高等级绝不降级
    expect(
      resolveUpgradedMemberLevel({ currentLevelId: 3, totalSpentFen: 0, points: 0, levels }),
    ).toBe(3);

    const rules = [
      { id: 1, name: '充200送20', minAmountFen: 20000, giftAmountFen: 2000, giftPoints: 0, status: 1 },
      { id: 2, name: '充500送60', minAmountFen: 50000, giftAmountFen: 6000, giftPoints: 100, status: 1 },
      { id: 3, name: '停用规则', minAmountFen: 50000, giftAmountFen: 9999, giftPoints: 999, status: 0 },
    ];
    expect(matchBestRechargeRule(50000, rules)).toEqual({
      ruleId: 2,
      giftAmountFen: 6000,
      giftPoints: 100,
    });
    expect(matchBestRechargeRule(10000, rules)).toEqual({
      ruleId: null,
      giftAmountFen: 0,
      giftPoints: 0,
    });
  });

  it('第 6 阶段 Zod Schema 校验正常', () => {
    expect(saveMemberSchema.parse({ phone: '13911112222', name: '王五' }).gender).toBe(0);
    expect(memberRechargeSchema.parse({ memberId: 1, principalAmountFen: 10000 }).payMethod).toBe(
      'cash',
    );
    expect(
      memberRechargeRefundSchema.parse({
        memberId: 1,
        refundPrincipalFen: 5000,
        reason: '退卡',
      }).clearRemainingGift,
    ).toBe(true);
    expect(
      memberPointsAdjustSchema.parse({
        memberId: 1,
        mode: 'exchange',
        pointsDelta: 100,
        reason: '换纸巾',
      }).mode,
    ).toBe('exchange');
    expect(saveCreditAccountSchema.parse({ name: '物业老张' }).creditLimitFen).toBeNull();
    expect(repayCreditAccountSchema.parse({ creditAccountId: 1, amountFen: 5000 }).payMethod).toBe(
      'cash',
    );
  });
});
