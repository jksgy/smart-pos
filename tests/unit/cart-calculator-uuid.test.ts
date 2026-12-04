import { describe, expect, it } from 'vitest';
import {
  calculateCart,
  validatePaymentsAndCalcChange,
} from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartMemberSnapshot, PayMethodDTO } from '@shared/types/pos';
import { generateUuidV7 } from '@shared/utils/uuid';
import {
  posQuickCreateMemberSchema,
  posQuickCreateProductSchema,
  submitCheckoutSchema,
  suspendCartSchema,
} from '@shared/validation/pos-schemas';

const MOCK_METHODS: readonly PayMethodDTO[] = [
  { code: 'cash', name: '现金', kind: 'cash', openDrawer: true, allowChange: true, sort: 1 },
  { code: 'wechat', name: '微信', kind: 'record', openDrawer: false, allowChange: false, sort: 2 },
  { code: 'alipay', name: '支付宝', kind: 'record', openDrawer: false, allowChange: false, sort: 3 },
];

function makeLine(overrides: Partial<CartLineInput>): CartLineInput {
  return {
    lineId: generateUuidV7(),
    skuId: 1,
    productId: 1,
    categoryId: 1,
    brandId: null,
    barcode: '690001',
    productName: '测试商品',
    shortName: '测试商品',
    specText: '500ml',
    unitName: '瓶',
    itemType: 'normal',
    retailPriceFen: 1000,
    memberPriceFen: null,
    qtyMilli: 1000,
    allowDiscount: true,
    earnPoints: true,
    isGift: false,
    manualUnitPriceFen: null,
    manualDiscountBp: null,
    fixedWeightedAmountFen: null,
    priceChangedBy: null,
    ...overrides,
  };
}

describe('shared/utils/uuid UUIDv7 生成器', () => {
  it('生成符合 RFC 9562 格式的时间有序唯一 UUIDv7', () => {
    const id1 = generateUuidV7(1700000000000);
    const id2 = generateUuidV7(1700000005000);
    expect(id1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id1 < id2).toBe(true);
  });
});

describe('shared/pricing/cart-calculator 购物车计价、会员最优价、分摊与找零纯函数', () => {
  it('空购物车返回全 0 结构', () => {
    const empty = calculateCart([], null, { mode: 'none' }, { roundingMode: 'none' });
    expect(empty.payableAmountFen).toBe(0);
    expect(empty.lines).toHaveLength(0);
  });

  it('会员特惠价与会员等级折扣自动选择对顾客更优惠的一项', () => {
    const goldMember: CartMemberSnapshot = {
      id: 1,
      cardNo: 'VIP80001',
      phone: '13900000001',
      name: '张会员',
      levelId: 3,
      levelName: '金卡',
      discountBp: 9000, // 9 折
      useMemberPrice: true,
      points: 100,
      totalBalanceFen: 0,
    };

    // 商品 A：原价 1000，会员价 850，金卡9折=900 -> 应选会员价 850！
    // 商品 B：原价 1000，会员价 950，金卡9折=900 -> 应选金卡9折 900！
    const res = calculateCart(
      [
        makeLine({ skuId: 1, retailPriceFen: 1000, memberPriceFen: 850 }),
        makeLine({ skuId: 2, retailPriceFen: 1000, memberPriceFen: 950 }),
      ],
      goldMember,
      { mode: 'none' },
      { roundingMode: 'none' },
    );

    expect(res.lines[0]!.finalAmountFen).toBe(850);
    expect(res.lines[1]!.finalAmountFen).toBe(900);
    expect(res.memberDiscountFen).toBe(250);
    expect(res.payableAmountFen).toBe(1750);
  });

  it('单品改价（含上调价格）、单品折扣、赠品、整单折扣/议价分摊与抹零完整协同', () => {
    const lines = [
      // 行 1：赠品（原价 500 -> 0）
      makeLine({ skuId: 1, retailPriceFen: 500, isGift: true }),
      // 行 2：手工上调价格（原价 300 -> 改价 400）+ 再打 9 折 -> 360
      makeLine({
        skuId: 2,
        retailPriceFen: 300,
        manualUnitPriceFen: 400,
        manualDiscountBp: 9000,
      }),
      // 行 3：不允许参与整单折扣的烟草商品（1000 分）
      makeLine({ skuId: 3, retailPriceFen: 1000, allowDiscount: false }),
      // 行 4：普通商品（640 分）
      makeLine({ skuId: 4, retailPriceFen: 640 }),
    ];

    // 整单打 9 折：仅行 2 (360) 与行 4 (640) 参与（合计 1000 分，9 折优惠 100 分，分摊为 36 + 64 = 100）
    const res = calculateCart(
      lines,
      null,
      { mode: 'discount_bp', discountBp: 9000 },
      { roundingMode: 'drop_jiao' },
    );

    expect(res.lines[0]!.finalAmountFen).toBe(0);
    expect(res.lines[1]!.allocDiscountFen).toBe(36);
    expect(res.lines[2]!.allocDiscountFen).toBe(0); // allowDiscount=false 未被误打折
    expect(res.lines[3]!.allocDiscountFen).toBe(64);
    expect(res.beforeRoundingFen).toBe(0 + 324 + 1000 + 576); // 1900
    expect(res.payableAmountFen).toBe(1900);

    // 测试整单议价一口价 1538 分 + 抹分 (drop_fen -> 1530, 抹零 8 分)
    const bargainRes = calculateCart(
      [
        makeLine({ skuId: 10, retailPriceFen: 1000 }),
        makeLine({ skuId: 11, retailPriceFen: 1000 }),
      ],
      null,
      { mode: 'bargain_amount', bargainAmountFen: 1538 },
      { roundingMode: 'drop_fen' },
    );
    expect(bargainRes.beforeRoundingFen).toBe(1538);
    expect(bargainRes.roundingAmountFen).toBe(8);
    expect(bargainRes.payableAmountFen).toBe(1530);
  });

  it('validatePaymentsAndCalcChange 精确校验单一支付、组合支付与异常拦截', () => {
    // 0 元免单
    expect(validatePaymentsAndCalcChange(0, [], MOCK_METHODS).changeAmountFen).toBe(0);

    // 组合支付：应收 3550 (¥35.50)，微信付 2000 (¥20) + 现金实收 5000 (¥50) -> 找零 3450 (¥34.50)，现金净入账 1550
    const plan = validatePaymentsAndCalcChange(
      3550,
      [
        { payMethod: 'wechat', tenderedAmountFen: 2000 },
        { payMethod: 'cash', tenderedAmountFen: 5000 },
      ],
      MOCK_METHODS,
    );
    expect(plan.changeAmountFen).toBe(3450);
    expect(plan.hasCash).toBe(true);
    const netSum = plan.items.reduce((s, i) => s + i.amountFen, 0);
    expect(netSum).toBe(3550);

    // 非现金超付必须拒绝
    expect(() =>
      validatePaymentsAndCalcChange(
        2000,
        [{ payMethod: 'wechat', tenderedAmountFen: 2500 }],
        MOCK_METHODS,
      ),
    ).toThrow(/不能大于应收/);

    // 实收不足必须拒绝
    expect(() =>
      validatePaymentsAndCalcChange(
        2000,
        [{ payMethod: 'cash', tenderedAmountFen: 1500 }],
        MOCK_METHODS,
      ),
    ).toThrow(/实收金额不足/);
  });

  it('pos-schemas 入参校验通过与拦截符合预期', () => {
    const snap = {
      cartId: generateUuidV7(),
      lines: [makeLine({})],
      member: null,
      orderAdjustment: { mode: 'none' as const },
      isPractice: false,
      remark: '',
      updatedAt: Date.now(),
    };
    expect(suspendCartSchema.safeParse({ cart: snap, remark: '挂单1' }).success).toBe(true);
    expect(
      submitCheckoutSchema.safeParse({
        cart: snap,
        expectedPayableFen: 1000,
        payments: [{ payMethod: 'cash', tenderedAmountFen: 1000 }],
      }).success,
    ).toBe(true);
    expect(
      posQuickCreateProductSchema.safeParse({
        barcode: '69999990001',
        name: '临时矿泉水',
        retailPriceFen: 200,
      }).success,
    ).toBe(true);
    expect(
      posQuickCreateMemberSchema.safeParse({ phone: '13812345678', name: '李四' }).success,
    ).toBe(true);
  });
});
