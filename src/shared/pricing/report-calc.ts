/**
 * 第 8 阶段：报表中心核心财务指标、毛利率、同比/环比、100%闭合占比分配与日期窗口纯函数模块
 *
 * 严格遵循全局精度铁律：
 * - 零浮点数乘除，全程使用整数“分”、“千分位”与“万分比（10000 = 100.00%）”运算；
 * - 饼图/分类占比分配保证非空总和严格等于 10000（100.00%），消除四舍五入缺口。
 */

import { assertSafeInt, divRound } from '../money';

/** 支持正负数的整数四舍五入除法 round(numerator / denominator) */
export function divRoundSigned(numerator: number, denominator: number): number {
  assertSafeInt(numerator, '被除数');
  assertSafeInt(denominator, '除数');
  if (denominator <= 0) {
    throw new Error(`除数必须为正整数: ${denominator}`);
  }
  if (numerator === 0) return 0;
  const sign = numerator < 0 ? -1 : 1;
  return sign * divRound(Math.abs(numerator), denominator);
}

/** 计算客单价（分）：orderCount <= 0 时返回 0 */
export function calcAvgTicketFen(salesAmountFen: number, orderCount: number): number {
  assertSafeInt(salesAmountFen, '销售额');
  assertSafeInt(orderCount, '订单数');
  if (orderCount <= 0 || salesAmountFen <= 0) return 0;
  return divRound(salesAmountFen, orderCount);
}

/**
 * 计算毛利率万分比：round((netSales - netCost) * 10000 / netSales)
 * - 当 netSales <= 0 时返回 0（避免负销售或 0 销售除零失真）
 */
export function calcGrossMarginBp(netSalesFen: number, netCostFen: number): number {
  assertSafeInt(netSalesFen, '净销售额');
  assertSafeInt(netCostFen, '净销售成本');
  if (netSalesFen <= 0) return 0;
  const profit = netSalesFen - netCostFen;
  return divRoundSigned(profit * 10000, netSalesFen);
}

/**
 * 计算同比/环比增长率万分比：round((current - base) * 10000 / base)
 * - 当基期 base <= 0 时返回 null（界面展示为“—”或“新增”）
 */
export function calcGrowthBp(currentFen: number, baseFen: number): number | null {
  assertSafeInt(currentFen, '当期金额');
  assertSafeInt(baseFen, '基期金额');
  if (baseFen <= 0) return null;
  return divRoundSigned((currentFen - baseFen) * 10000, baseFen);
}

/**
 * 将万分比（如 2536 或 -850）格式化为百分比字符串（如 "25.36%" 或 "+25.36%" / "-8.50%"）
 * 纯整数取模拼接，不使用 .toFixed()
 */
export function bpToPercentString(bp: number | null, withPlusSign = false): string {
  if (bp === null) return '—';
  assertSafeInt(bp, '万分比');
  const negative = bp < 0;
  const abs = Math.abs(bp);
  const intPart = Math.trunc(abs / 100);
  const decPart = abs % 100;
  const body = `${intPart}.${String(decPart).padStart(2, '0')}%`;
  if (negative) return `-${body}`;
  if (withPlusSign && bp > 0) return `+${body}`;
  return body;
}

/**
 * 计算一组非负整数的占比万分比数组：
 * - 若所有值均为 0，返回全 0 数组；
 * - 否则按比例四舍五入后将尾差归入数值最大的一项，确保 Σ shareBp === 10000（100.00%）
 */
export function calcShareBpList(values: readonly number[]): number[] {
  if (values.length === 0) return [];
  const clean = values.map((v) => Math.max(0, Math.trunc(v)));
  const total = clean.reduce((s, v) => s + v, 0);
  if (total <= 0) {
    return clean.map(() => 0);
  }

  const shares = clean.map((v) => divRound(v * 10000, total));
  const sumShares = shares.reduce((s, v) => s + v, 0);
  const diff = 10000 - sumShares;
  if (diff !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < clean.length; i++) {
      if (clean[i]! > clean[maxIdx]!) {
        maxIdx = i;
      }
    }
    shares[maxIdx] = Math.max(0, (shares[maxIdx] ?? 0) + diff);
  }
  return shares;
}

/** 解析 YYYY-MM-DD 为 UTC 纯日历时间戳 */
function parseYmdUtc(ymd: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) {
    throw new Error(`无效的日期格式（应为 YYYY-MM-DD）：${ymd}`);
  }
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatUtcYmd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 对 YYYY-MM-DD 做纯日历加减天数偏移 */
export function shiftYmdDate(ymd: string, deltaDays: number): string {
  const dt = parseYmdUtc(ymd);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatUtcYmd(dt);
}

/** 计算两个 YYYY-MM-DD 之间的包含首尾总天数（end >= start 时 >= 1） */
export function diffYmdDaysInclusive(startYmd: string, endYmd: string): number {
  const s = parseYmdUtc(startYmd).getTime();
  const e = parseYmdUtc(endYmd).getTime();
  if (e < s) return 0;
  return Math.round((e - s) / 86_400_000) + 1;
}

/** 枚举 [startYmd, endYmd] 闭区间内的每一個 YYYY-MM-DD 日期（最多限制 366 天防止误传超大跨度爆内存） */
export function enumerateDateRange(startYmd: string, endYmd: string, maxDays = 366): string[] {
  const days = diffYmdDaysInclusive(startYmd, endYmd);
  if (days <= 0) return [];
  const count = Math.min(days, maxDays);
  const result: string[] = [];
  const cursor = parseYmdUtc(startYmd);
  for (let i = 0; i < count; i++) {
    result.push(formatUtcYmd(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return result;
}

/**
 * 根据当前查询区间 [startDate, endDate] 计算：
 * 1. 环比基期（MoM）：紧邻的前一个等长周期；
 * 2. 同比基期（YoY）：若区间 ≤ 7 天则对比前移 7 天的上周同星期周期（零售门店最看重周同比）；否则对比去年同期（前移 365 天）。
 */
export function computeComparisonPeriods(
  startDate: string,
  endDate: string,
): {
  daysCount: number;
  momStart: string;
  momEnd: string;
  yoyStart: string;
  yoyEnd: string;
} {
  const daysCount = Math.max(1, diffYmdDaysInclusive(startDate, endDate));
  const momStart = shiftYmdDate(startDate, -daysCount);
  const momEnd = shiftYmdDate(endDate, -daysCount);

  const yoyOffset = daysCount <= 7 ? -7 : -365;
  const yoyStart = shiftYmdDate(startDate, yoyOffset);
  const yoyEnd = shiftYmdDate(endDate, yoyOffset);

  return { daysCount, momStart, momEnd, yoyStart, yoyEnd };
}

/** 进销存期初 + 入库 - 出库 = 期末 纯函数核验 */
export function computeJxcClosingAndCheck(params: {
  openingQtyMilli: number;
  openingCostFen: number;
  inQtyMilli: number;
  inCostFen: number;
  outQtyMilli: number;
  outCostFen: number;
  expectedClosingQtyMilli?: number;
  expectedClosingCostFen?: number;
}): {
  closingQtyMilli: number;
  closingCostFen: number;
  balanced: boolean;
} {
  const closingQtyMilli = params.openingQtyMilli + params.inQtyMilli - params.outQtyMilli;
  const closingCostFen = params.openingCostFen + params.inCostFen - params.outCostFen;
  const qtyOk =
    params.expectedClosingQtyMilli === undefined ||
    closingQtyMilli === params.expectedClosingQtyMilli;
  const costOk =
    params.expectedClosingCostFen === undefined ||
    closingCostFen === params.expectedClosingCostFen;

  return {
    closingQtyMilli,
    closingCostFen,
    balanced: qtyOk && costOk,
  };
}
