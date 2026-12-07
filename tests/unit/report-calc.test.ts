import { describe, expect, it } from 'vitest';
import {
  bpToPercentString,
  calcAvgTicketFen,
  calcGrossMarginBp,
  calcGrowthBp,
  calcShareBpList,
  computeComparisonPeriods,
  computeJxcClosingAndCheck,
  diffYmdDaysInclusive,
  divRoundSigned,
  enumerateDateRange,
  shiftYmdDate,
} from '@shared/pricing/report-calc';
import { exportReportExcelSchema, queryDashboardSchema } from '@shared/validation/report-schemas';

describe('第 8 阶段报表纯函数计算模块单元测试', () => {
  it('客单价、毛利率万分比与正负四舍五入除法精确无浮点误差', () => {
    expect(divRoundSigned(-100, 3)).toBe(-33);
    expect(divRoundSigned(0, 5)).toBe(0);
    expect(() => divRoundSigned(10, 0)).toThrow();

    expect(calcAvgTicketFen(0, 0)).toBe(0);
    expect(calcAvgTicketFen(10000, 3)).toBe(3333);

    expect(calcGrossMarginBp(0, 500)).toBe(0);
    expect(calcGrossMarginBp(10000, 7500)).toBe(2500); // 25.00%
    expect(calcGrossMarginBp(10000, 12000)).toBe(-2000); // 负毛利 -20.00%
  });

  it('同比/环比涨跌幅与万分比百分比字符串格式化', () => {
    expect(calcGrowthBp(15000, 0)).toBeNull();
    expect(calcGrowthBp(15000, 10000)).toBe(5000); // +50.00%
    expect(calcGrowthBp(8000, 10000)).toBe(-2000); // -20.00%

    expect(bpToPercentString(null)).toBe('—');
    expect(bpToPercentString(2536)).toBe('25.36%');
    expect(bpToPercentString(2536, true)).toBe('+25.36%');
    expect(bpToPercentString(-805, true)).toBe('-8.05%');
  });

  it('占比万分比分配确保非零数组总和严格等于 10000 (100.00%)', () => {
    expect(calcShareBpList([])).toEqual([]);
    expect(calcShareBpList([0, 0, 0])).toEqual([0, 0, 0]);

    const shares = calcShareBpList([100, 100, 100]);
    expect(shares.reduce((s, v) => s + v, 0)).toBe(10000);
    expect(shares).toEqual([3334, 3333, 3333]);
  });

  it('日历偏移、日期序列枚举、同比/环比对比窗口与进销存恒等式校验', () => {
    expect(shiftYmdDate('2026-12-01', -1)).toBe('2026-11-30');
    expect(diffYmdDaysInclusive('2026-12-01', '2026-12-07')).toBe(7);
    expect(diffYmdDaysInclusive('2026-12-07', '2026-12-01')).toBe(0);
    expect(enumerateDateRange('2026-12-05', '2026-12-07')).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ]);

    const singleCmp = computeComparisonPeriods('2026-12-07', '2026-12-07');
    expect(singleCmp.momStart).toBe('2026-12-06');
    expect(singleCmp.yoyStart).toBe('2026-11-30');

    const monthCmp = computeComparisonPeriods('2026-11-01', '2026-11-30');
    expect(monthCmp.daysCount).toBe(30);
    expect(monthCmp.yoyStart).toBe('2025-11-01');

    const jxc = computeJxcClosingAndCheck({
      openingQtyMilli: 10000,
      openingCostFen: 5000,
      inQtyMilli: 4000,
      inCostFen: 2200,
      outQtyMilli: 3000,
      outCostFen: 1550,
      expectedClosingQtyMilli: 11000,
      expectedClosingCostFen: 5650,
    });
    expect(jxc.balanced).toBe(true);
    expect(jxc.closingQtyMilli).toBe(11000);
    expect(jxc.closingCostFen).toBe(5650);

    expect(
      queryDashboardSchema.parse({ startDate: '2026-12-01', endDate: '2026-12-07' }).trendDays,
    ).toBe('7');
    expect(
      exportReportExcelSchema.parse({
        startDate: '2026-12-01',
        endDate: '2026-12-07',
        reportKind: 'dashboard',
      }).topN,
    ).toBe(50);
  });
});
