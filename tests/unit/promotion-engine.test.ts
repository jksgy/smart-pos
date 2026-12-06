/**
 * 第 7 阶段核心单元测试：促销引擎与购物车五层计价模型（共 36 组完整促销与组合边界测试场景 TC-P01 ~ TC-P36）
 */

import { describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import {
  getShanghaiWeekdayBitAndMinutes,
  isWithinTimeRanges,
  parseHhMmMinutes,
} from '@shared/pricing/promotion-engine';
import { calcOriginOrderRefundPlan } from '@shared/pricing/refund-shift-calc';
import type { CartLineInput, CartMemberSnapshot } from '@shared/types/pos';
import type { AppliedCouponDTO, PromotionDefDTO } from '@shared/types/promotion';
import { PROMOTION_STATUS_LABELS, PROMOTION_TYPE_LABELS } from '@shared/types/promotion';
import { createCouponsSchema, savePromotionSchema } from '@shared/validation/promotion-schemas';

function makeLine(overrides: Partial<CartLineInput> & { skuId: number; retailPriceFen: number }): CartLineInput {
  return {
    lineId: `L-${overrides.skuId}-${overrides.qtyMilli ?? 1000}`,
    skuId: overrides.skuId,
    productId: overrides.productId ?? overrides.skuId,
    categoryId: overrides.categoryId ?? 10,
    brandId: overrides.brandId ?? 1,
    barcode: overrides.barcode ?? `6900000000${String(overrides.skuId).padStart(3, '0')}`,
    productName: overrides.productName ?? `测试商品#${overrides.skuId}`,
    shortName: overrides.shortName ?? `商品#${overrides.skuId}`,
    specText: overrides.specText ?? '标准装',
    unitName: overrides.unitName ?? '件',
    itemType: overrides.itemType ?? 'normal',
    retailPriceFen: overrides.retailPriceFen,
    memberPriceFen: overrides.memberPriceFen ?? null,
    qtyMilli: overrides.qtyMilli ?? 1000,
    allowDiscount: overrides.allowDiscount ?? true,
    earnPoints: overrides.earnPoints ?? true,
    isGift: overrides.isGift ?? false,
    manualUnitPriceFen: overrides.manualUnitPriceFen ?? null,
    manualDiscountBp: overrides.manualDiscountBp ?? null,
    fixedWeightedAmountFen: overrides.fixedWeightedAmountFen ?? null,
    priceChangedBy: overrides.priceChangedBy ?? null,
  };
}

function makeMember(overrides?: Partial<CartMemberSnapshot>): CartMemberSnapshot {
  return {
    id: 1,
    cardNo: 'M0001',
    phone: '13800000001',
    name: '测试会员',
    levelId: 2,
    levelName: '银卡会员',
    discountBp: 9500, // 9.5 折
    useMemberPrice: true,
    points: 500,
    totalBalanceFen: 10000,
    ...overrides,
  };
}

function makePromo(overrides: Partial<PromotionDefDTO> & Pick<PromotionDefDTO, 'id' | 'name' | 'type' | 'rules'>): PromotionDefDTO {
  return {
    id: overrides.id,
    name: overrides.name,
    type: overrides.type,
    status: overrides.status ?? 'active',
    priority: overrides.priority ?? 100,
    stackMode: overrides.stackMode ?? 'exclusive',
    targetType: overrides.targetType ?? 'all',
    targetLevelIds: overrides.targetLevelIds ?? [],
    startAt: overrides.startAt ?? null,
    endAt: overrides.endAt ?? null,
    weekdays: overrides.weekdays ?? 127,
    timeRanges: overrides.timeRanges ?? [],
    limitPerOrderMilli: overrides.limitPerOrderMilli ?? null,
    limitPerMemberMilli: overrides.limitPerMemberMilli ?? null,
    printName: overrides.printName ?? overrides.name,
    remark: overrides.remark ?? '',
    rules: overrides.rules,
    scopes: overrides.scopes ?? [{ scopeType: 'all', refId: null, groupKey: null, qtyMilli: null }],
    expandedIncludeCategoryIds: overrides.expandedIncludeCategoryIds,
    expandedExcludeCategoryIds: overrides.expandedExcludeCategoryIds,
  };
}

describe('第 7 阶段促销引擎专项单元测试（36 组场景全覆盖）', () => {
  // TC-P01: 单品特价基础生效
  it('TC-P01: 单品特价 - 指定商品以特价结算并准确计算节省额', () => {
    const line = makeLine({ skuId: 101, retailPriceFen: 1500, qtyMilli: 2000 }); // 原价 15 元 × 2 = 30 元
    const promo = makePromo({
      id: 1,
      name: '牛奶特价9.9元',
      type: 'special_price',
      scopes: [{ scopeType: 'sku', refId: 101, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 990,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.payableAmountFen).toBe(1980);
    expect(res.promoDiscountFen).toBe(1020);
    expect(res.lines[0]?.effectiveUnitPriceFen).toBe(990);
  });

  // TC-P02: 单品特价高于原价时防倒挂保护
  it('TC-P02: 单品特价高于商品原零售价时自动不触发，绝不产生负优惠涨价', () => {
    const line = makeLine({ skuId: 101, retailPriceFen: 800, qtyMilli: 1000 });
    const promo = makePromo({
      id: 2,
      name: '误配高特价12元',
      type: 'special_price',
      scopes: [{ scopeType: 'sku', refId: 101, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 1200,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.payableAmountFen).toBe(800);
    expect(res.promoDiscountFen).toBe(0);
  });

  // TC-P03: 单品特价每单限购配额（超出部分按原价结算）
  it('TC-P03: 单品特价设置每单限购 2 件，购买 5 件时仅 2 件享特价、其余 3 件按原价', () => {
    const line = makeLine({ skuId: 101, retailPriceFen: 1000, qtyMilli: 5000 }); // 5 件 × 10 元 = 50 元
    const promo = makePromo({
      id: 3,
      name: '鸡蛋限购2件特价6元',
      type: 'special_price',
      limitPerOrderMilli: 2000,
      scopes: [{ scopeType: 'sku', refId: 101, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 600,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    // 2件×6元 + 3件×10元 = 42元 (4200分)，立省 800分
    expect(res.promoDiscountFen).toBe(800);
    expect(res.payableAmountFen).toBe(4200);
  });

  // TC-P04: 每会员活动期累计限购配额扣减
  it('TC-P04: 每会员限购 3 件且历史已购 2 件时，本单买 3 件仅剩 1 件可享特价', () => {
    const line = makeLine({ skuId: 101, retailPriceFen: 2000, qtyMilli: 3000 });
    const member = makeMember({ discountBp: 10000, useMemberPrice: false });
    const promo = makePromo({
      id: 4,
      name: '会员限购3件半价特惠',
      type: 'special_price',
      targetType: 'member',
      limitPerMemberMilli: 3000,
      scopes: [{ scopeType: 'sku', refId: 101, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 1000,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], member, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
      memberPromoUsedQtyMap: { 4: 2000 }, // 已买过 2 件
    });
    expect(res.promoDiscountFen).toBe(1000); // 仅剩 1 件优惠 10 元
    expect(res.payableAmountFen).toBe(5000);
  });

  // TC-P05: 分类折扣（含 3 级子孙分类展开 + 排除指定单品）
  it('TC-P05: 分类折扣 - 父级分类 8 折自动覆盖二级/三级子分类商品，且排除指定单品不参与', () => {
    const milk = makeLine({ skuId: 201, categoryId: 12, retailPriceFen: 1000 }); // 乳品子分类 12
    const moutai = makeLine({ skuId: 202, categoryId: 12, retailPriceFen: 20000 }); // 被排除单品
    const promo = makePromo({
      id: 5,
      name: '饮品大类8折(茅台除外)',
      type: 'item_discount',
      scopes: [
        { scopeType: 'category', refId: 10, groupKey: null, qtyMilli: null },
        { scopeType: 'exclude_sku', refId: 202, groupKey: null, qtyMilli: null },
      ],
      expandedIncludeCategoryIds: [10, 11, 12],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 8000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([milk, moutai], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.promoDiscountFen).toBe(200); // 仅牛奶省 2 元
    expect(res.payableAmountFen).toBe(20800);
  });

  // TC-P06: 商品档案禁止打折开关保护（allowDiscount = false）
  it('TC-P06: 全场折扣自动跳过 allowDiscount=false 的特供商品，除非单品直指该 SKU', () => {
    const normalItem = makeLine({ skuId: 301, retailPriceFen: 1000, allowDiscount: true });
    const noDiscItem = makeLine({ skuId: 302, retailPriceFen: 5000, allowDiscount: false });
    const promo = makePromo({
      id: 6,
      name: '全场9折',
      type: 'item_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 9000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([normalItem, noDiscItem], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(res.promoDiscountFen).toBe(100);
    expect(res.payableAmountFen).toBe(5900);
  });

  // TC-P07: 称重商品限时清货折扣（晚间 20:00 后 5 折）
  it('TC-P07: 限时时段促销 - 生鲜称重商品在 20:30 命中晚间 5 折，白天 14:00 不命中', () => {
    const apple = makeLine({
      skuId: 401,
      itemType: 'weighted',
      retailPriceFen: 1200,
      qtyMilli: 1500, // 1.5kg × 12元 = 18.00元
    });
    const promo = makePromo({
      id: 7,
      name: '晚间20点生鲜5折清货',
      type: 'item_discount',
      timeRanges: [['20:00', '23:59']],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });

    const dayTimeMs = new Date('2026-12-06T14:00:00+08:00').getTime();
    const nightTimeMs = new Date('2026-12-06T20:30:00+08:00').getTime();

    const dayRes = calculateCart([apple], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
      nowMs: dayTimeMs,
    });
    expect(dayRes.payableAmountFen).toBe(1800);

    const nightRes = calculateCart([apple], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
      nowMs: nightTimeMs,
    });
    expect(nightRes.promoDiscountFen).toBe(900);
    expect(nightRes.payableAmountFen).toBe(900);
  });

  // TC-P08: 跨午夜时段区间（22:00 ~ 次日 02:00）与星期位掩码判定
  it('TC-P08: 跨零点夜班时段 (22:00~02:00) 与指定星期几（周三会员日）精准判定', () => {
    expect(parseHhMmMinutes('22:30')).toBe(1350);
    expect(parseHhMmMinutes('25:00')).toBeNull();
    expect(isWithinTimeRanges(90, [['22:00', '02:00']])).toBe(true); // 凌晨 01:30 命中
    expect(isWithinTimeRanges(600, [['22:00', '02:00']])).toBe(false); // 上午 10:00 不命中

    // 2026-12-09 是周三（位掩码 1 << 2 = 4）
    const wedMs = new Date('2026-12-09T10:00:00+08:00').getTime();
    const sunMs = new Date('2026-12-06T10:00:00+08:00').getTime();
    expect(getShanghaiWeekdayBitAndMinutes(wedMs).weekdayBit).toBe(4);
    expect(getShanghaiWeekdayBitAndMinutes(sunMs).weekdayBit).toBe(64);

    const line = makeLine({ skuId: 402, retailPriceFen: 1000 });
    const wedPromo = makePromo({
      id: 8,
      name: '周三8折日',
      type: 'item_discount',
      weekdays: 4, // 仅周三
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 8000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });

    expect(
      calculateCart([line], null, { mode: 'none' }, {
        roundingMode: 'none',
        promotions: [wedPromo],
        nowMs: wedMs,
      }).payableAmountFen,
    ).toBe(800);
    expect(
      calculateCart([line], null, { mode: 'none' }, {
        roundingMode: 'none',
        promotions: [wedPromo],
        nowMs: sunMs,
      }).payableAmountFen,
    ).toBe(1000);
  });

  // TC-P09: 指定会员等级专属促销（金卡专享，散客与银卡不生效）
  it('TC-P09: 会员等级限定促销 - 仅指定金卡等级生效，散客与普通/银卡会员不触发', () => {
    const line = makeLine({ skuId: 501, retailPriceFen: 2000 });
    const promo = makePromo({
      id: 9,
      name: '金卡专享7折',
      type: 'member_price',
      targetType: 'levels',
      targetLevelIds: [3], // 仅等级 3 金卡
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 7000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const silver = makeMember({ levelId: 2, discountBp: 10000, useMemberPrice: false });
    const gold = makeMember({ levelId: 3, levelName: '金卡会员', discountBp: 9500 });

    expect(
      calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] })
        .payableAmountFen,
    ).toBe(2000);
    expect(
      calculateCart([line], silver, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] })
        .payableAmountFen,
    ).toBe(2000);
    expect(
      calculateCart([line], gold, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] })
        .payableAmountFen,
    ).toBe(1400);
  });

  // TC-P10: 第二件半价（单组不循环 vs 多组循环）
  it('TC-P10: 第二件半价 - 买 4 件在不循环时仅优惠 1 件，开启循环时优惠 2 件', () => {
    const line = makeLine({ skuId: 601, retailPriceFen: 1000, qtyMilli: 4000 }); // 4 × 10元 = 40元
    const oncePromo = makePromo({
      id: 10,
      name: '第二件半价(单次)',
      type: 'nth_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const repeatPromo = makePromo({
      ...oncePromo,
      id: 11,
      rules: [{ ...oncePromo.rules[0]!, repeatable: true }],
    });

    expect(
      calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [oncePromo] })
        .payableAmountFen,
    ).toBe(3500); // 省 5 元
    expect(
      calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [repeatPromo] })
        .payableAmountFen,
    ).toBe(3000); // 省 10 元
  });

  // TC-P11: 跨品池第二件半价（高价配低价分组，优惠落在低价件）
  it('TC-P11: 同活动池跨品第二件半价 - 买 ¥20 与 ¥10 各一件，半价准确作用于 ¥10 商品省 ¥5', () => {
    const itemA = makeLine({ skuId: 602, retailPriceFen: 2000, qtyMilli: 1000 });
    const itemB = makeLine({ skuId: 603, retailPriceFen: 1000, qtyMilli: 1000 });
    const promo = makePromo({
      id: 12,
      name: '饮品跨品第二件半价',
      type: 'nth_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: true,
        },
      ],
    });
    const res = calculateCart([itemA, itemB], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(res.promoDiscountFen).toBe(500);
    expect(res.lines[0]?.finalAmountFen).toBe(2000);
    expect(res.lines[1]?.finalAmountFen).toBe(500);
  });

  // TC-P12: 第 3 件 1 元特价 + 仅买 2 件时生成凑单提示
  it('TC-P12: 第 3 件 1 元特价 - 买 2 件触发凑单提醒，买 3 件第 3 件按 ¥1.00 结算', () => {
    const promo = makePromo({
      id: 13,
      name: '零食第3件1元',
      type: 'nth_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 3000,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 100,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const twoRes = calculateCart(
      [makeLine({ skuId: 605, retailPriceFen: 800, qtyMilli: 2000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(twoRes.promoDiscountFen).toBe(0);
    expect(twoRes.promoHints.length).toBe(1);

    const threeRes = calculateCart(
      [makeLine({ skuId: 605, retailPriceFen: 800, qtyMilli: 3000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(threeRes.promoDiscountFen).toBe(700); // 800 - 100 = 700
    expect(threeRes.payableAmountFen).toBe(1700); // 8 + 8 + 1 = 17 元
  });

  // TC-P13: 同款买 2 送 1（扫 3 件免 1 件，扫 2 件提示再拿 1 件免单）
  it('TC-P13: 同款买 2 送 1 - 扫 2 件提示领赠品，扫 3 件自动免除 1 件金额', () => {
    const promo = makePromo({
      id: 14,
      name: '酸奶买2送1',
      type: 'buy_gift',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: 1000,
          repeatable: true,
        },
      ],
    });
    const r2 = calculateCart(
      [makeLine({ skuId: 701, retailPriceFen: 600, qtyMilli: 2000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(r2.payableAmountFen).toBe(1200);
    expect(r2.promoHints[0]?.kind).toBe('gift_available');

    const r3 = calculateCart(
      [makeLine({ skuId: 701, retailPriceFen: 600, qtyMilli: 3000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(r3.promoDiscountFen).toBe(600);
    expect(r3.payableAmountFen).toBe(1200);
  });

  // TC-P14: 指定异品赠品买赠（买洗发水送护发素小样）
  it('TC-P14: 指定赠品买 1 送 1 - 未扫赠品时提示可领赠品条码，扫入赠品后自动减免赠品金额', () => {
    const shampoo = makeLine({ skuId: 710, retailPriceFen: 3900, qtyMilli: 1000 });
    const conditioner = makeLine({ skuId: 711, retailPriceFen: 990, qtyMilli: 1000 });
    const promo = makePromo({
      id: 15,
      name: '买洗发水送护发素',
      type: 'buy_gift',
      scopes: [{ scopeType: 'sku', refId: 710, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 1000,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: 711,
          giftSkuName: '护发素旅行装',
          giftSkuBarcode: '6900000000711',
          giftQtyMilli: 1000,
          repeatable: false,
        },
      ],
    });

    const withoutGift = calculateCart([shampoo], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(withoutGift.payableAmountFen).toBe(3900);
    expect(withoutGift.promoHints[0]?.giftBarcode).toBe('6900000000711');

    const withGift = calculateCart([shampoo, conditioner], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(withGift.promoDiscountFen).toBe(990);
    expect(withGift.payableAmountFen).toBe(3900);
    expect(withGift.lines[1]?.finalAmountFen).toBe(0);
  });

  // TC-P15: 指定赠品恰为主商品自身时的防自免漏洞保护
  it('TC-P15: 指定赠品配置为同 SKU (买2送1指定自身) 时，买 2 件绝不自免，买 3 件才免第 3 件', () => {
    const promo = makePromo({
      id: 16,
      name: '同SKU指定赠品买2送1',
      type: 'buy_gift',
      scopes: [{ scopeType: 'sku', refId: 720, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: 720,
          giftQtyMilli: 1000,
          repeatable: false,
        },
      ],
    });
    const buy2 = calculateCart(
      [makeLine({ skuId: 720, retailPriceFen: 500, qtyMilli: 2000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(buy2.promoDiscountFen).toBe(0);

    const buy3 = calculateCart(
      [makeLine({ skuId: 720, retailPriceFen: 500, qtyMilli: 3000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(buy3.promoDiscountFen).toBe(500);
    expect(buy3.payableAmountFen).toBe(1000);
  });

  // TC-P16: N 元任选 M 件（10 元任选 3 件 + 散件按原价 + 行分摊尾差精确）
  it('TC-P16: N元任选M件 - ¥10.00 任选 3 件，买 4 件时高价 3 件凑包 ¥10 + 第 4 件原价，分摊无尾差', () => {
    const a = makeLine({ skuId: 801, retailPriceFen: 450, qtyMilli: 2000 }); // 2件×4.5 = 9.0
    const b = makeLine({ skuId: 802, retailPriceFen: 400, qtyMilli: 2000 }); // 2件×4.0 = 8.0，总原价 17.00
    const promo = makePromo({
      id: 17,
      name: '10元任选3件小零食',
      type: 'n_for_price',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 3000,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 1000,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: true,
        },
      ],
    });
    const res = calculateCart([a, b], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    // 高价 3 件为 450 + 450 + 400 = 1300 -> 1000，省 300；剩 1 件 400 原价 -> 应付 1400
    expect(res.promoDiscountFen).toBe(300);
    expect(res.payableAmountFen).toBe(1400);
    expect(res.lines[0]!.finalAmountFen + res.lines[1]!.finalAmountFen).toBe(1400);
  });

  // TC-P17: 捆绑组合一口价（A 组三明治 + B 组豆浆 = 早餐一口价 ¥9.90）
  it('TC-P17: 捆绑组合一口价 - A组三明治(¥8) + B组鲜奶(¥5) 成套一口价 ¥9.90，多买不成套部分按原价', () => {
    const sandwich = makeLine({ skuId: 810, retailPriceFen: 800, qtyMilli: 2000 }); // 2 个三明治
    const milk = makeLine({ skuId: 811, retailPriceFen: 500, qtyMilli: 1000 }); // 1 盒鲜奶 -> 只能配成 1 套
    const promo = makePromo({
      id: 18,
      name: '营养早餐组合9.9元',
      type: 'bundle_price',
      scopes: [
        { scopeType: 'sku', refId: 810, groupKey: 'A', qtyMilli: 1000 },
        { scopeType: 'sku', refId: 811, groupKey: 'B', qtyMilli: 1000 },
      ],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 990,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: true,
        },
      ],
    });
    const res = calculateCart([sandwich, milk], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    // 1 套原价 1300 -> 990 (省 310)，另 1 个三明治 800 -> 合计 1790
    expect(res.promoDiscountFen).toBe(310);
    expect(res.payableAmountFen).toBe(1790);
    expect(res.lines[0]!.finalAmountFen + res.lines[1]!.finalAmountFen).toBe(1790);
  });

  // TC-P18: 多阶梯满减（满 100 减 10、满 200 减 30、满 300 减 50 自动命中最高阶梯）
  it('TC-P18: 阶梯满减 - 满100减10 / 满200减30 / 满300减50，购满 ¥220 自动取减 ¥30 并提示再买 ¥80 减 ¥50', () => {
    const line = makeLine({ skuId: 901, retailPriceFen: 11000, qtyMilli: 2000 }); // ¥220.00
    const promo = makePromo({
      id: 19,
      name: '周年庆阶梯满减',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 1000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
        {
          tier: 2,
          thresholdAmountFen: 20000,
          thresholdQtyMilli: null,
          discountAmountFen: 3000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
        {
          tier: 3,
          thresholdAmountFen: 30000,
          thresholdQtyMilli: null,
          discountAmountFen: 5000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.promoDiscountFen).toBe(3000);
    expect(res.payableAmountFen).toBe(19000);
    expect(res.promoHints[0]?.message).toContain('80.00');
  });

  // TC-P19: 每满减 + 最高重复封顶次数控制
  it('TC-P19: 每满100减15（封顶3次）- 消费 ¥450 时最多减 3×15 = ¥45，而非 ¥60', () => {
    const line = makeLine({ skuId: 902, retailPriceFen: 45000, qtyMilli: 1000 });
    const promo = makePromo({
      id: 20,
      name: '每满100减15(封顶45)',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 1500,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: true,
          extra: { maxRepeats: 3 },
        },
      ],
    });
    const res = calculateCart([line], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.promoDiscountFen).toBe(4500);
    expect(res.payableAmountFen).toBe(40500);
  });

  // TC-P20: 满件阶梯打折（满 2 件 8.8 折、满 3 件 7.5 折）
  it('TC-P20: 满件打折 - 服装分类满 2 件 8.8 折、满 3 件 7.5 折自动升档', () => {
    const shirt = makeLine({ skuId: 910, categoryId: 50, retailPriceFen: 10000, qtyMilli: 3000 }); // 300元
    const promo = makePromo({
      id: 21,
      name: '夏装满2件8.8折满3件7.5折',
      type: 'full_discount',
      scopes: [{ scopeType: 'category', refId: 50, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 8800,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
        {
          tier: 2,
          thresholdAmountFen: null,
          thresholdQtyMilli: 3000,
          discountAmountFen: null,
          discountBp: 7500,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([shirt], null, { mode: 'none' }, { roundingMode: 'none', promotions: [promo] });
    expect(res.promoDiscountFen).toBe(7500);
    expect(res.payableAmountFen).toBe(22500);
  });

  // TC-P21: 满额且满件双门槛打折（必须同时满足金额与件数）
  it('TC-P21: 满额且满件复合门槛打折 - 仅满额不满件时不触发，双达标时触发', () => {
    const promo = makePromo({
      id: 22,
      name: '满200元且满2件享8折',
      type: 'full_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 20000,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 8000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const oneExpensive = calculateCart(
      [makeLine({ skuId: 911, retailPriceFen: 25000, qtyMilli: 1000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(oneExpensive.promoDiscountFen).toBe(0);

    const twoEnough = calculateCart(
      [makeLine({ skuId: 911, retailPriceFen: 12000, qtyMilli: 2000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', promotions: [promo] },
    );
    expect(twoEnough.promoDiscountFen).toBe(4800);
  });

  // TC-P22: 同商品命中多个互斥促销 - best_saving 自动取顾客最省钱 vs priority 按优先级执行
  it('TC-P22: 互斥促销冲突决策 - best_saving 自动选省钱最多的方案，priority 严格选优先级数字小的方案', () => {
    const line = makeLine({ skuId: 1001, retailPriceFen: 2000, qtyMilli: 2000 }); // 2件×20元 = 40元
    // 促销 A：优先级 10（更高），9 折 -> 省 4 元
    const promo9Fold = makePromo({
      id: 23,
      name: '高优9折',
      type: 'item_discount',
      priority: 10,
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 9000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    // 促销 B：优先级 50（较低），第二件半价 -> 省 10 元
    const promoHalf = makePromo({
      id: 24,
      name: '第二件半价',
      type: 'nth_discount',
      priority: 50,
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });

    const bestRes = calculateCart([line], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo9Fold, promoHalf],
      conflictResolution: 'best_saving',
    });
    expect(bestRes.promoDiscountFen).toBe(1000); // 自动选中第二件半价省 10 元

    const prioRes = calculateCart([line], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo9Fold, promoHalf],
      conflictResolution: 'priority',
    });
    expect(prioRes.promoDiscountFen).toBe(400); // 按优先级选中 9 折省 4 元
  });

  // TC-P23: 互斥促销与商品档案会员价智能比价（绝不让会员因弱促销反而买贵）
  it('TC-P23: 档案会员价 vs 弱互斥促销 - 当会员价 ¥8.00 比全场互斥 9 折(¥9.00) 更便宜时，自动采用会员价', () => {
    const line = makeLine({ skuId: 1002, retailPriceFen: 1000, memberPriceFen: 800, qtyMilli: 1000 });
    const member = makeMember({ discountBp: 9800, useMemberPrice: true });
    const weakPromo = makePromo({
      id: 25,
      name: '全场9折',
      type: 'item_discount',
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 9000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], member, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [weakPromo],
      conflictResolution: 'best_saving',
    });
    expect(res.payableAmountFen).toBe(800);
    expect(res.memberDiscountFen).toBe(200);
    expect(res.promoDiscountFen).toBe(0);
  });

  // TC-P24: 强互斥促销优于档案会员价时自动采用促销价
  it('TC-P24: 强互斥促销 vs 档案会员价 - 当单品特价 ¥6.50 优于会员价 ¥8.00 时，自动采用特价', () => {
    const line = makeLine({ skuId: 1002, retailPriceFen: 1000, memberPriceFen: 800, qtyMilli: 1000 });
    const member = makeMember({ discountBp: 9500, useMemberPrice: true });
    const strongPromo = makePromo({
      id: 26,
      name: '限时秒杀6.5元',
      type: 'special_price',
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: null,
          specialPriceFen: 650,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([line], member, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [strongPromo],
    });
    expect(res.payableAmountFen).toBe(650);
    expect(res.promoDiscountFen).toBe(350);
    expect(res.memberDiscountFen).toBe(0);
  });

  // TC-P25: 第 1 层单品促销 + 第 2 层整单满减跨层叠加与按比例分摊
  it('TC-P25: 单品第二件半价后继续命中整单满 100 减 15，优惠按折后行金额精准分摊无尾差', () => {
    // 商品 A: 2 件 × 40 元 = 80 元 -> 第二件半价后 60 元
    // 商品 B: 1 件 × 50 元 = 50 元 -> 无单品促销仍为 50 元
    // 第 1 层后合计 110 元 -> 触发整单满 100 减 15 -> 最终应付 95 元！
    const itemA = makeLine({ skuId: 1101, retailPriceFen: 4000, qtyMilli: 2000 });
    const itemB = makeLine({ skuId: 1102, retailPriceFen: 5000, qtyMilli: 1000 });
    const halfPromo = makePromo({
      id: 27,
      name: 'A品第二件半价',
      type: 'nth_discount',
      scopes: [{ scopeType: 'sku', refId: 1101, groupKey: null, qtyMilli: null }],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: 2000,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const fullReduce = makePromo({
      id: 28,
      name: '全场满100减15',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 1500,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });

    const res = calculateCart([itemA, itemB], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [halfPromo, fullReduce],
    });
    expect(res.promoDiscountFen).toBe(3500); // 2000 + 1500
    expect(res.payableAmountFen).toBe(9500);
    expect(res.lines[0]!.finalAmountFen + res.lines[1]!.finalAmountFen).toBe(9500);
  });

  // TC-P26: 同层可叠加（stackable）单品促销折上折
  it('TC-P26: 可叠加(stackable)单品促销 - 会员价 ¥80 基础上叠加临期清仓 stackable 5 折 = ¥40', () => {
    const item = makeLine({ skuId: 1105, retailPriceFen: 10000, memberPriceFen: 8000, qtyMilli: 1000 });
    const member = makeMember();
    const stackClearance = makePromo({
      id: 29,
      name: '临期折上5折',
      type: 'item_discount',
      stackMode: 'stackable',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([item], member, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [stackClearance],
    });
    expect(res.memberDiscountFen).toBe(2000);
    expect(res.promoDiscountFen).toBe(4000);
    expect(res.payableAmountFen).toBe(4000);
  });

  // TC-P27: 同层两个满减活动（exclusive 择优 vs stackable 叠加）
  it('TC-P27: 整单满减互斥择优 vs 叠加 - exclusive 只取最大满减，stackable 依次叠加两项满减', () => {
    const item = makeLine({ skuId: 1106, retailPriceFen: 15000, qtyMilli: 1000 }); // ¥150
    const fr1 = makePromo({
      id: 30,
      name: '品牌满100减20',
      type: 'full_reduce',
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 2000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const fr2 = makePromo({
      id: 31,
      name: '店庆满120减25',
      type: 'full_reduce',
      stackMode: 'exclusive',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 12000,
          thresholdQtyMilli: null,
          discountAmountFen: 2500,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });

    const exRes = calculateCart([item], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [fr1, fr2],
    });
    expect(exRes.promoDiscountFen).toBe(2500);

    const stRes = calculateCart([item], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [
        { ...fr1, stackMode: 'stackable' },
        { ...fr2, stackMode: 'stackable' },
      ],
    });
    // 先减 20 剩 130，130 仍 >= 120 再减 25 -> 共减 45 元！
    expect(stRes.promoDiscountFen).toBe(4500);
    expect(stRes.payableAmountFen).toBe(10500);
  });

  // TC-P28: 收银员手工改价/手工赠品行与自动促销隔离保护
  it('TC-P28: 收银员手工改价或标记赠品的商品行自动锁定，不再重复参与自动促销打折', () => {
    const manualLine = makeLine({
      skuId: 1201,
      retailPriceFen: 5000,
      manualUnitPriceFen: 3500, // 手工改价为 35 元
    });
    const giftLine = makeLine({
      skuId: 1202,
      retailPriceFen: 2000,
      isGift: true,
    });
    const normalLine = makeLine({
      skuId: 1203,
      retailPriceFen: 4000,
    });
    const promo = makePromo({
      id: 32,
      name: '全场5折',
      type: 'item_discount',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([manualLine, giftLine, normalLine], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(res.lines[0]?.finalAmountFen).toBe(3500); // 手工改价行保持 35 元不变
    expect(res.lines[1]?.finalAmountFen).toBe(0); // 赠品 0 元
    expect(res.lines[2]?.finalAmountFen).toBe(2000); // 普通行享 5 折
  });

  // TC-P29: 3 行不可整除金额的满减分摊尾差校验（尾差归入最大金额行，总和 100% 严丝合缝）
  it('TC-P29: 满减分摊尾差校验 - 3 件 ¥33.33 + ¥33.33 + ¥33.34 满 100 减 10，分摊和严格等于 1000 分', () => {
    const l1 = makeLine({ skuId: 1301, retailPriceFen: 3333 });
    const l2 = makeLine({ skuId: 1302, retailPriceFen: 3333 });
    const l3 = makeLine({ skuId: 1303, retailPriceFen: 3334 });
    const promo = makePromo({
      id: 33,
      name: '满100减10',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 1000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([l1, l2, l3], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    const allocSum = res.lines.reduce((s, l) => s + l.allocDiscountFen, 0);
    const finalSum = res.lines.reduce((s, l) => s + l.finalAmountFen, 0);
    expect(allocSum).toBe(1000);
    expect(finalSum).toBe(9000);
    // 尾差落在最大行 l3 (3334)：333 + 333 + 334 = 1000
    expect(res.lines[2]?.allocDiscountFen).toBe(334);
  });

  // TC-P30: 代金券最低消费门槛校验（促销折后未达标自动挂起，加购达标自动抵扣）
  it('TC-P30: 代金券门槛校验 - 满100减20券在促销折后仅 ¥90 时不抵扣，加购至 ¥110 后自动抵扣 ¥20', () => {
    const coupon: AppliedCouponDTO = {
      couponId: 1,
      code: 'CP100-20',
      name: '满100减20券',
      faceAmountFen: 2000,
      minAmountFen: 10000,
      isManual: false,
    };
    const r90 = calculateCart(
      [makeLine({ skuId: 1401, retailPriceFen: 9000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', appliedCoupons: [coupon] },
    );
    expect(r90.couponDiscountFen).toBe(0);
    expect(r90.payableAmountFen).toBe(9000);

    const r110 = calculateCart(
      [makeLine({ skuId: 1401, retailPriceFen: 11000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', appliedCoupons: [coupon] },
    );
    expect(r110.couponDiscountFen).toBe(2000);
    expect(r110.payableAmountFen).toBe(9000);
  });

  // TC-P31: 大面额无门槛代金券大于订单金额时的 0 元封顶保护（严禁出现负数应收）
  it('TC-P31: 负数防护与 0 元订单边界 - ¥50 无门槛券买 ¥32 商品时，最多抵扣 ¥32，应付 ¥0.00 绝不为负', () => {
    const coupon: AppliedCouponDTO = {
      couponId: 2,
      code: 'VIP50',
      name: '50元无门槛礼券',
      faceAmountFen: 5000,
      minAmountFen: 0,
      isManual: false,
    };
    const res = calculateCart(
      [makeLine({ skuId: 1402, retailPriceFen: 2000 }), makeLine({ skuId: 1403, retailPriceFen: 1200 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', appliedCoupons: [coupon] },
    );
    expect(res.couponDiscountFen).toBe(3200);
    expect(res.payableAmountFen).toBe(0);
    expect(res.lines.every((l) => l.finalAmountFen === 0)).toBe(true);
  });

  // TC-P32: 重复券码防重保护（同一张券码传入两次仅核销一次）
  it('TC-P32: 同一券码重复传入时自动去重，绝不双倍抵扣', () => {
    const cp: AppliedCouponDTO = {
      couponId: 3,
      code: 'cp888',
      name: '8元券',
      faceAmountFen: 800,
      minAmountFen: 0,
      isManual: false,
    };
    const res = calculateCart(
      [makeLine({ skuId: 1405, retailPriceFen: 3000 })],
      null,
      { mode: 'none' },
      { roundingMode: 'none', appliedCoupons: [cp, { ...cp, code: 'CP888' }] },
    );
    expect(res.couponDiscountFen).toBe(800);
    expect(res.payableAmountFen).toBe(2200);
  });

  // TC-P33: 五层全满贯复合叠加（会员价 + 满减促销 + 整单手工9折 + 代金券 + 抹分）
  it('TC-P33: 五层复合计价闭环 - 档案会员价 -> 整单满减 -> 收银员整单9折 -> 代金券 -> 抹分，每行分摊和 100% 闭合', () => {
    // 行1: 原价 80 -> 会员价 70
    // 行2: 原价 60 -> 会员价 50 -> 会员后合计 120 元
    // 满 100 减 20 -> 剩 100 元
    // 收银员整单 9 折 -> 减 10 元，剩 90 元
    // 核销 ¥7.77 手工券 -> 剩 82.23 元 (8223 分)
    // 抹分 (drop_fen) -> 抹去 3 分，最终应付 82.20 元 (8220 分)！
    const l1 = makeLine({ skuId: 1501, retailPriceFen: 8000, memberPriceFen: 7000 });
    const l2 = makeLine({ skuId: 1502, retailPriceFen: 6000, memberPriceFen: 5000 });
    const member = makeMember({ discountBp: 9800, useMemberPrice: true });
    const fullReduce = makePromo({
      id: 34,
      name: '满100减20',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 10000,
          thresholdQtyMilli: null,
          discountAmountFen: 2000,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const cp: AppliedCouponDTO = {
      couponId: null,
      code: 'M777',
      name: '手工券',
      faceAmountFen: 777,
      minAmountFen: 0,
      isManual: true,
    };

    const res = calculateCart(
      [l1, l2],
      member,
      { mode: 'discount_bp', discountBp: 9000 },
      {
        roundingMode: 'drop_fen',
        promotions: [fullReduce],
        appliedCoupons: [cp],
      },
    );

    expect(res.originalAmountFen).toBe(14000);
    expect(res.memberDiscountFen).toBe(2000);
    expect(res.promoDiscountFen).toBe(2000);
    expect(res.manualDiscountFen).toBe(1000);
    expect(res.couponDiscountFen).toBe(777);
    expect(res.beforeRoundingFen).toBe(8223);
    expect(res.roundingAmountFen).toBe(3);
    expect(res.payableAmountFen).toBe(8220);
    expect(res.lines[0]!.finalAmountFen + res.lines[1]!.finalAmountFen).toBe(res.beforeRoundingFen);
  });

  // TC-P34: 促销分摊订单发生多次部分退货时的退款金额精确性验证
  it('TC-P34: 满减+优惠券分摊后的订单分两次退完，两次退款之和严格等于原单实付金额（零尾差漏洞）', () => {
    const l1 = makeLine({ skuId: 1601, retailPriceFen: 7000, qtyMilli: 3000 }); // 3件×70 = 210元
    const l2 = makeLine({ skuId: 1602, retailPriceFen: 9000, qtyMilli: 1000 }); // 1件×90 = 90元 -> 合计 300元
    const promo = makePromo({
      id: 35,
      name: '满300减47',
      type: 'full_reduce',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: 30000,
          thresholdQtyMilli: null,
          discountAmountFen: 4700,
          discountBp: null,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const cartRes = calculateCart([l1, l2], null, { mode: 'none' }, {
      roundingMode: 'drop_fen',
      promotions: [promo],
    });
    const line1Final = cartRes.lines[0]!.finalAmountFen;
    const line2Final = cartRes.lines[1]!.finalAmountFen;

    // 第一次退 l1 中的 1 件
    const r1 = calcOriginOrderRefundPlan(
      [
        {
          originItemId: 1,
          originQtyMilli: 3000,
          refundedQtyMilli: 0,
          originAmountFen: line1Final,
          refundedAmountFen: 0,
          requestQtyMilli: 1000,
        },
      ],
      cartRes.payableAmountFen,
      0,
    );

    // 第二次把剩余 2 件 l1 和 1 件 l2 全部退完
    const r2 = calcOriginOrderRefundPlan(
      [
        {
          originItemId: 1,
          originQtyMilli: 3000,
          refundedQtyMilli: 1000,
          originAmountFen: line1Final,
          refundedAmountFen: r1.finalRefundTotalFen,
          requestQtyMilli: 2000,
        },
        {
          originItemId: 2,
          originQtyMilli: 1000,
          refundedQtyMilli: 0,
          originAmountFen: line2Final,
          refundedAmountFen: 0,
          requestQtyMilli: 1000,
        },
      ],
      cartRes.payableAmountFen,
      r1.finalRefundTotalFen,
    );

    expect(r1.finalRefundTotalFen + r2.finalRefundTotalFen).toBe(cartRes.payableAmountFen);
  });

  // TC-P35: 非生效状态（draft / paused / ended）与过期时间窗口过滤
  it('TC-P35: 草稿/暂停/已结束及未开始或已过期的促销活动一律不触发', () => {
    const line = makeLine({ skuId: 1701, retailPriceFen: 1000 });
    const now = new Date('2026-12-06T12:00:00+08:00').getTime();
    const pausedPromo = makePromo({
      id: 36,
      name: '暂停5折',
      type: 'item_discount',
      status: 'paused',
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 5000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const expiredPromo = makePromo({
      ...pausedPromo,
      id: 37,
      status: 'active',
      endAt: now - 1000,
    });
    const futurePromo = makePromo({
      ...pausedPromo,
      id: 38,
      status: 'active',
      startAt: now + 60000,
    });

    const res = calculateCart([line], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [pausedPromo, expiredPromo, futurePromo],
      nowMs: now,
    });
    expect(res.promoDiscountFen).toBe(0);
    expect(res.payableAmountFen).toBe(1000);
  });

  // TC-P36: 品牌范围包含与排除分类组合过滤
  it('TC-P36: 指定品牌 8 折但排除某子分类时，同品牌非排除分类商品打折、排除子分类商品维持原价', () => {
    const cola = makeLine({ skuId: 1801, brandId: 9, categoryId: 21, retailPriceFen: 1000 });
    const limitedGiftBox = makeLine({ skuId: 1802, brandId: 9, categoryId: 22, retailPriceFen: 5000 });
    const promo = makePromo({
      id: 39,
      name: '9号品牌8折(礼盒分类除外)',
      type: 'item_discount',
      scopes: [
        { scopeType: 'brand', refId: 9, groupKey: null, qtyMilli: null },
        { scopeType: 'exclude_category', refId: 20, groupKey: null, qtyMilli: null },
      ],
      expandedExcludeCategoryIds: [20, 22],
      rules: [
        {
          tier: 1,
          thresholdAmountFen: null,
          thresholdQtyMilli: null,
          discountAmountFen: null,
          discountBp: 8000,
          specialPriceFen: null,
          giftSkuId: null,
          giftQtyMilli: null,
          repeatable: false,
        },
      ],
    });
    const res = calculateCart([cola, limitedGiftBox], null, { mode: 'none' }, {
      roundingMode: 'none',
      promotions: [promo],
    });
    expect(res.promoDiscountFen).toBe(200);
    expect(res.payableAmountFen).toBe(5800);
  });

  // TC-P37: 促销与代金券 Zod Schema 参数边界与标签完整性校验
  it('TC-P37: 促销与代金券 Zod Schema 校验合法输入并拦截非法时段格式', () => {
    expect(Object.keys(PROMOTION_TYPE_LABELS)).toHaveLength(9);
    expect(Object.keys(PROMOTION_STATUS_LABELS)).toHaveLength(4);
    const parsed = savePromotionSchema.parse({
      name: 'Schema测试活动',
      type: 'full_reduce',
      rules: [{ thresholdAmountFen: 10000, discountAmountFen: 1000 }],
      scopes: [{ scopeType: 'all' }],
      timeRanges: [['20:00', '23:59']],
    });
    expect(parsed.weekdays).toBe(127);
    expect(() =>
      savePromotionSchema.parse({
        name: '非法时间',
        type: 'full_reduce',
        rules: [{ thresholdAmountFen: 10000, discountAmountFen: 1000 }],
        scopes: [{ scopeType: 'all' }],
        timeRanges: [['26:99', '23:59']],
      }),
    ).toThrow();
    expect(createCouponsSchema.parse({ faceAmountFen: 1000 }).count).toBe(10);
  });
});
