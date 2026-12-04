/**
 * 第 4 阶段纯函数：原单部分/多次退货金额分摊计算、整单抹零封顶保护、人民币面额点钞清点与长短款核算
 *
 * 业务铁律：
 * 1. 按原单退货时，若某商品行本次退完剩余全部可退数量，退货金额 = 原行成交额 - 已退金额（消除多次部分退货尾差）；
 * 2. 部分退货按 round(原行成交额 × 本次退货量 / 原购买量) 计算；
 * 3. 整单存在正抹零时，累计退货总额自动封顶不超过顾客原单实际支付净额；
 * 4. 面额点钞清点全程纯整数“分”累加。
 */

import { divRound } from '../money';
import { DenominationCountMap, RMB_DENOMINATIONS } from '../types/refund-shift';

export interface OriginLineRefundCalcInput {
  originItemId: number;
  originQtyMilli: number;
  refundedQtyMilli: number;
  originAmountFen: number;
  refundedAmountFen: number;
  requestQtyMilli: number;
}

export interface OriginOrderRefundCalcResult {
  lineAmounts: Array<{
    originItemId: number;
    requestQtyMilli: number;
    lineRefundAmountFen: number;
  }>;
  rawSumFen: number;
  /** 经原单实付净额封顶保护后的最终应退总额（分） */
  finalRefundTotalFen: number;
}

/**
 * 计算单行按原单退货的应退金额（分）
 */
export function calcSingleLineRefundFen(input: OriginLineRefundCalcInput): number {
  const {
    originQtyMilli,
    refundedQtyMilli,
    originAmountFen,
    refundedAmountFen,
    requestQtyMilli,
  } = input;

  if (!Number.isSafeInteger(requestQtyMilli) || requestQtyMilli <= 0) {
    throw new Error('退货数量必须大于 0');
  }
  const remainingQty = originQtyMilli - refundedQtyMilli;
  if (requestQtyMilli > remainingQty) {
    throw new Error('退货数量超过原订单剩余可退数量');
  }

  const remainingAmt = Math.max(0, originAmountFen - refundedAmountFen);
  if (remainingAmt === 0) {
    return 0;
  }

  // 末次退清该行全部剩余数量：直接取剩余未退金额，保证 Σ历次退款 === originAmountFen
  if (requestQtyMilli === remainingQty) {
    return remainingAmt;
  }

  const proportional = divRound(originAmountFen * requestQtyMilli, originQtyMilli);
  return Math.min(remainingAmt, Math.max(0, proportional));
}

/**
 * 计算按原单退货的整单各行退款额与总退款额（含整单抹零封顶修正）
 * @param lines 本次勾选要退的商品行
 * @param orderPayableFen 原单顾客实际应付实收金额
 * @param orderAlreadyRefundedFen 原单历史累计已退金额
 */
export function calcOriginOrderRefundPlan(
  lines: readonly OriginLineRefundCalcInput[],
  orderPayableFen: number,
  orderAlreadyRefundedFen: number,
): OriginOrderRefundCalcResult {
  if (lines.length === 0) {
    return { lineAmounts: [], rawSumFen: 0, finalRefundTotalFen: 0 };
  }

  const maxOrderRemainingFen = Math.max(0, orderPayableFen - orderAlreadyRefundedFen);
  const lineAmounts = lines.map((l) => ({
    originItemId: l.originItemId,
    requestQtyMilli: l.requestQtyMilli,
    lineRefundAmountFen: calcSingleLineRefundFen(l),
  }));

  const rawSumFen = lineAmounts.reduce((s, l) => s + l.lineRefundAmountFen, 0);

  // 若原单有过抹分/抹角（例如行合计 1238 分，抹分实收 1230 分），最后退清时总退款不得超过剩余实收 1230 分
  if (rawSumFen <= maxOrderRemainingFen) {
    return {
      lineAmounts,
      rawSumFen,
      finalRefundTotalFen: rawSumFen,
    };
  }

  let excess = rawSumFen - maxOrderRemainingFen;
  // 从金额最大的退货行扣减抹零差额，确保 Σ行退款 === finalRefundTotalFen
  const sortedIndices = lineAmounts
    .map((item, idx) => ({ amt: item.lineRefundAmountFen, idx }))
    .sort((a, b) => b.amt - a.amt)
    .map((x) => x.idx);

  for (const idx of sortedIndices) {
    if (excess <= 0) break;
    const cur = lineAmounts[idx]!.lineRefundAmountFen;
    const deduct = Math.min(cur, excess);
    lineAmounts[idx]!.lineRefundAmountFen = cur - deduct;
    excess -= deduct;
  }

  const finalRefundTotalFen = lineAmounts.reduce((s, l) => s + l.lineRefundAmountFen, 0);
  return {
    lineAmounts,
    rawSumFen,
    finalRefundTotalFen,
  };
}

/**
 * 按人民币各面额清点张数/枚数合计实点现金总额（分）
 */
export function calcDenominationTotalFen(counts: DenominationCountMap): number {
  let sumFen = 0;
  for (const denom of RMB_DENOMINATIONS) {
    const rawCount = counts[denom.key] ?? 0;
    if (!Number.isInteger(rawCount) || rawCount < 0) {
      throw new Error(`面额 ${denom.label} 的张数必须是非负整数`);
    }
    sumFen += rawCount * denom.valueFen;
  }
  return sumFen;
}

/**
 * 计算交接班应有钱箱现金与长短款
 * 公式：应有现金 = 备用金 + 现金销售净入账 + 现金储值充值 - 现金退货退款
 * 长短款 = 实点现金 - 应有现金（>0 长款，<0 短款，=0 平账）
 */
export function calcShiftCashReconciliation(params: {
  openingCashFen: number;
  cashSalesFen: number;
  cashRechargeFen?: number;
  cashRefundFen: number;
  countedCashFen: number;
}): {
  expectedCashFen: number;
  countedCashFen: number;
  cashDiffFen: number;
} {
  const expectedCashFen =
    params.openingCashFen +
    params.cashSalesFen +
    (params.cashRechargeFen ?? 0) -
    params.cashRefundFen;

  return {
    expectedCashFen,
    countedCashFen: params.countedCashFen,
    cashDiffFen: params.countedCashFen - expectedCashFen,
  };
}
