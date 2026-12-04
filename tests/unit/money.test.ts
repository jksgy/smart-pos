import { describe, expect, it } from 'vitest';
import {
  allocateDiscount,
  applyDiscountBp,
  applyRounding,
  assertSafeInt,
  bpToFoldString,
  calcLineAmount,
  divRound,
  fenToYuanString,
  foldToBp,
  milliToQtyString,
  qtyToMilli,
  yuanToFen,
} from '@shared/money';

describe('shared/money 金额、数量、折扣与分摊纯整数算法', () => {
  it('fenToYuanString 与 yuanToFen 精确互转，彻底避开 JS 浮点误差', () => {
    // 经典浮点陷阱：19.90 * 100 在浮点中为 1989.9999999999998
    expect(yuanToFen('19.90')).toBe(1990);
    expect(yuanToFen('19.9')).toBe(1990);
    expect(yuanToFen('¥0.01')).toBe(1);
    expect(yuanToFen('-12.05')).toBe(-1205);
    expect(yuanToFen(100)).toBe(10000);

    expect(fenToYuanString(1990)).toBe('19.90');
    expect(fenToYuanString(5, true)).toBe('¥0.05');
    expect(fenToYuanString(-305, true)).toBe('-¥3.05');
    expect(fenToYuanString(0)).toBe('0.00');

    expect(() => yuanToFen('')).toThrow();
    expect(() => yuanToFen('12.345')).toThrow();
    expect(() => assertSafeInt(1.5)).toThrow();
  });

  it('milliToQtyString 与 qtyToMilli 正确处理普通商品与称重商品', () => {
    expect(qtyToMilli('3', false)).toBe(3000);
    expect(() => qtyToMilli('1.5', false)).toThrow('普通商品数量必须为整数');
    expect(qtyToMilli('1.235', true)).toBe(1235);
    expect(qtyToMilli('0.5', true)).toBe(500);
    expect(() => qtyToMilli('1.2345', true)).toThrow();
    expect(() => qtyToMilli('', true)).toThrow();

    expect(milliToQtyString(3000, false)).toBe('3');
    expect(milliToQtyString(1500, false)).toBe('1.5');
    expect(milliToQtyString(1235, true)).toBe('1.235');
    expect(milliToQtyString(-500, true)).toBe('-0.500');
  });

  it('万分比折扣转换与折后计算准确', () => {
    expect(bpToFoldString(10000)).toBe('不打折');
    expect(bpToFoldString(0)).toBe('免单(0折)');
    expect(bpToFoldString(9500)).toBe('9.5折');
    expect(bpToFoldString(8800)).toBe('8.8折');
    expect(bpToFoldString(8000)).toBe('8折');
    expect(() => bpToFoldString(12000)).toThrow();

    expect(foldToBp('9.5')).toBe(9500);
    expect(foldToBp('8.8折')).toBe(8800);
    expect(foldToBp(10)).toBe(10000);
    expect(() => foldToBp('11')).toThrow();
    expect(() => foldToBp('abc')).toThrow();

    expect(applyDiscountBp(1000, 9500)).toBe(950);
    expect(applyDiscountBp(333, 9500)).toBe(316); // 333 * 0.95 = 316.35 -> 316
  });

  it('divRound 与 calcLineAmount 遵循商业四舍五入', () => {
    expect(divRound(5, 2)).toBe(3);
    expect(divRound(-5, 2)).toBe(-3);
    expect(() => divRound(10, 0)).toThrow();

    // 称重商品：¥11.96/kg (1196 分) * 1.255 kg (1255) = 1500.98 分 -> 1501 分
    expect(calcLineAmount(1196, 1255)).toBe(1501);
    expect(() => calcLineAmount(-100, 1000)).toThrow();
  });

  it('applyRounding 支持全部 4 种抹零模式', () => {
    expect(applyRounding(1238, 'none')).toEqual({ payableFen: 1238, roundingFen: 0 });
    expect(applyRounding(1238, 'drop_fen')).toEqual({ payableFen: 1230, roundingFen: 8 });
    expect(applyRounding(1288, 'drop_jiao')).toEqual({ payableFen: 1200, roundingFen: 88 });
    expect(applyRounding(1234, 'round_jiao')).toEqual({ payableFen: 1230, roundingFen: 4 });
    expect(applyRounding(1235, 'round_jiao')).toEqual({ payableFen: 1240, roundingFen: -5 });
    expect(applyRounding(0, 'drop_jiao')).toEqual({ payableFen: 0, roundingFen: 0 });
  });

  it('allocateDiscount 按比例分摊优惠，尾差严格落到金额最大的一行', () => {
    // 三行各 100 分（共 300 分），优惠 100 分：初步各 33，尾差 +1 落入并列最大首行 [34, 33, 33]
    expect(allocateDiscount([100, 100, 100], 100)).toEqual([34, 33, 33]);

    // 三行 [100, 300, 100]（共 500 分），优惠 3 分：初步 round(300/500)=1, round(900/500)=2, round(300/500)=1 -> 合计 4 多 1 分
    // 从金额最大行 (索引 1, 300分) 扣回 1 分 -> [1, 1, 1]，总和严格等于 3！
    const res = allocateDiscount([100, 300, 100], 3);
    expect(res.reduce((a, b) => a + b, 0)).toBe(3);
    expect(res).toEqual([1, 1, 1]);

    // 优惠超过行合计上限时封顶为各行原金额
    expect(allocateDiscount([200, 300], 999)).toEqual([200, 300]);
    expect(allocateDiscount([], 100)).toEqual([]);
    expect(allocateDiscount([100, 200], 0)).toEqual([0, 0]);
    expect(allocateDiscount([0, 0], 50)).toEqual([0, 0]);
    expect(() => allocateDiscount([-10, 100], 10)).toThrow();
  });
});
