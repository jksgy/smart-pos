import { describe, expect, it } from 'vitest';
import {
  calcDenominationTotalFen,
  calcOriginOrderRefundPlan,
  calcShiftCashReconciliation,
  calcSingleLineRefundFen,
} from '@shared/pricing/refund-shift-calc';
import {
  dailySettlementSchema,
  lookupRefundableOrderSchema,
  queryBizDocsSchema,
  submitManualRefundSchema,
  submitOrderRefundSchema,
  submitShiftHandoverSchema,
} from '@shared/validation/refund-shift-schemas';

describe('第 4 阶段纯函数与校验器单元测试：退货分摊消除尾差、抹零封顶、点钞清点与长短款', () => {
  it('单行多次部分退货时，末次退清严格等于剩余未退金额，彻底消除四舍五入尾差', () => {
    // 购买 3 件共实付 10.00 元（1000 分），分 3 次每次退 1 件（1000 千分位）
    const r1 = calcSingleLineRefundFen({
      originItemId: 1,
      originQtyMilli: 3000,
      refundedQtyMilli: 0,
      originAmountFen: 1000,
      refundedAmountFen: 0,
      requestQtyMilli: 1000,
    });
    expect(r1).toBe(333);

    const r2 = calcSingleLineRefundFen({
      originItemId: 1,
      originQtyMilli: 3000,
      refundedQtyMilli: 1000,
      originAmountFen: 1000,
      refundedAmountFen: r1,
      requestQtyMilli: 1000,
    });
    expect(r2).toBe(333);

    // 第 3 次退完最后 1 件：直接取 1000 - 666 = 334 分
    const r3 = calcSingleLineRefundFen({
      originItemId: 1,
      originQtyMilli: 3000,
      refundedQtyMilli: 2000,
      originAmountFen: 1000,
      refundedAmountFen: r1 + r2,
      requestQtyMilli: 1000,
    });
    expect(r3).toBe(334);
    expect(r1 + r2 + r3).toBe(1000);
  });

  it('赠品行与非法退货数量的边界保护', () => {
    expect(
      calcSingleLineRefundFen({
        originItemId: 2,
        originQtyMilli: 1000,
        refundedQtyMilli: 0,
        originAmountFen: 0,
        refundedAmountFen: 0,
        requestQtyMilli: 1000,
      }),
    ).toBe(0);

    expect(() =>
      calcSingleLineRefundFen({
        originItemId: 2,
        originQtyMilli: 1000,
        refundedQtyMilli: 0,
        originAmountFen: 500,
        refundedAmountFen: 0,
        requestQtyMilli: 0,
      }),
    ).toThrow('退货数量必须大于 0');

    expect(() =>
      calcSingleLineRefundFen({
        originItemId: 2,
        originQtyMilli: 2000,
        refundedQtyMilli: 1000,
        originAmountFen: 500,
        refundedAmountFen: 250,
        requestQtyMilli: 1500,
      }),
    ).toThrow('退货数量超过原订单剩余可退数量');
  });

  it('原单存在抹分/抹角优惠时，整单退货总额自动受原实收净额封顶保护且各行之和等于实退总额', () => {
    // 空列表
    expect(calcOriginOrderRefundPlan([], 1000, 0)).toEqual({
      lineAmounts: [],
      rawSumFen: 0,
      finalRefundTotalFen: 0,
    });

    // 原单两行净额 518 + 720 = 1238 分，结账抹分实收 1230 分（抹去 8 分）
    const plan = calcOriginOrderRefundPlan(
      [
        {
          originItemId: 10,
          originQtyMilli: 1000,
          refundedQtyMilli: 0,
          originAmountFen: 518,
          refundedAmountFen: 0,
          requestQtyMilli: 1000,
        },
        {
          originItemId: 11,
          originQtyMilli: 1000,
          refundedQtyMilli: 0,
          originAmountFen: 720,
          refundedAmountFen: 0,
          requestQtyMilli: 1000,
        },
      ],
      1230,
      0,
    );

    expect(plan.rawSumFen).toBe(1238);
    expect(plan.finalRefundTotalFen).toBe(1230);
    // 抹零差额 8 分从金额最大的第 2 行 (720) 扣减为 712
    expect(plan.lineAmounts).toEqual([
      { originItemId: 10, requestQtyMilli: 1000, lineRefundAmountFen: 518 },
      { originItemId: 11, requestQtyMilli: 1000, lineRefundAmountFen: 712 },
    ]);
  });

  it('人民币 8 种面额清点计算器与交接班长短款公式精确无浮点误差', () => {
    const countedFen = calcDenominationTotalFen({
      '10000': 3, // 300.00
      '5000': 2, // 100.00
      '2000': 4, // 80.00
      '1000': 1, // 10.00
      '500': 3, // 15.00
      '100': 6, // 6.00
      '50': 5, // 2.50
      '10': 8, // 0.80
    });
    expect(countedFen).toBe(51430); // ¥514.30

    expect(() => calcDenominationTotalFen({ '10000': -1 })).toThrow('非负整数');

    // 平账、长款、短款验证
    const even = calcShiftCashReconciliation({
      openingCashFen: 20000,
      cashSalesFen: 35000,
      cashRechargeFen: 10000,
      cashRefundFen: 5000,
      countedCashFen: 60000,
    });
    expect(even).toEqual({
      expectedCashFen: 60000,
      countedCashFen: 60000,
      cashDiffFen: 0,
    });

    const short = calcShiftCashReconciliation({
      openingCashFen: 20000,
      cashSalesFen: 12550,
      cashRefundFen: 2550,
      countedCashFen: 29800,
    });
    expect(short.expectedCashFen).toBe(30000);
    expect(short.cashDiffFen).toBe(-200); // 短款 ¥2.00
  });

  it('第 4 阶段全部 Zod 输入校验 Schema 正常工作', () => {
    expect(lookupRefundableOrderSchema.parse({ orderNo: ' 012026120400001 ' }).orderNo).toBe(
      '012026120400001',
    );

    const orderRefund = submitOrderRefundSchema.parse({
      originOrderId: 'ord-1',
      items: [{ originItemId: 1, qtyMilli: 1000 }],
      payments: [{ payMethod: 'cash', amountFen: 350 }],
    });
    expect(orderRefund.stockMode).toBe('restock');

    const manualRefund = submitManualRefundSchema.parse({
      items: [{ skuId: 1, productName: '可口可乐', qtyMilli: 1000, refundAmountFen: 350 }],
      reason: '老顾客小票丢失经店长核实退货',
      payments: [{ payMethod: 'cash', amountFen: 350 }],
    });
    expect(manualRefund.isPractice).toBe(false);

    const shiftParsed = submitShiftHandoverSchema.parse({ countedCashFen: 20000 });
    expect(shiftParsed.remark).toBe('');

    expect(dailySettlementSchema.parse({ bizDate: '2026-12-04' }).bizDate).toBe('2026-12-04');
    expect(() => dailySettlementSchema.parse({ bizDate: '2026/12/04' })).toThrow();

    const docQuery = queryBizDocsSchema.parse({});
    expect(docQuery.page).toBe(1);
    expect(docQuery.pageSize).toBe(20);
  });
});
