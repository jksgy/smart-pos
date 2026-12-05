/**
 * 第 5 阶段纯函数：移动加权平均成本计算引擎、盘点/报损成本调整与保质期临期预警计算
 *
 * 业务铁律（见需求第 3.4 & 5.3 节）：
 * 1. 全程采用整数“分”与“千分位”运算，杜绝浮点误差；
 * 2. 采购入库采用移动加权平均法：
 *    - 正常正库存：新库存总成本 = 原总成本 + 本次入库总金额，新单位成本 = round(新总成本 × 1000 / 新库存量)；
 *    - 零库存建仓：新总成本 = 本次入库总金额（自动清零历史 0 库存残余尾差）；
 *    - 负库存先卖后补录：填平负库存后若有正结余，正结余部分按本次新进价估值，确保货架实存成本真实准确；
 * 3. 任何出入库严格保证台账恒等式：costBefore + costChange === costAfter 且 qtyBefore + qtyChange === qtyAfter。
 */

import { assertSafeInt, divRound } from '../money';

export interface MovingAvgResult {
  qtyBeforeMilli: number;
  qtyChangeMilli: number;
  qtyAfterMilli: number;
  costBeforeFen: number;
  costChangeFen: number;
  costAfterFen: number;
  unitCostAfterFen: number;
}

/**
 * 计算采购入库后的移动加权平均成本与台账变动额
 */
export function calcPurchaseInMovingAverage(params: {
  currentQtyMilli: number;
  currentCostAmountFen: number;
  inQtyMilli: number;
  inUnitPriceFen: number;
  inLineAmountFen?: number;
}): MovingAvgResult {
  const { currentQtyMilli, currentCostAmountFen, inQtyMilli, inUnitPriceFen } = params;
  assertSafeInt(currentQtyMilli, '原库存数量');
  assertSafeInt(currentCostAmountFen, '原库存成本');
  assertSafeInt(inQtyMilli, '入库数量');
  assertSafeInt(inUnitPriceFen, '入库单价');

  if (inQtyMilli <= 0) {
    throw new Error('采购入库数量必须大于 0');
  }
  if (inUnitPriceFen < 0) {
    throw new Error('采购入库单价不能为负数');
  }

  const inAmountFen =
    params.inLineAmountFen !== undefined
      ? params.inLineAmountFen
      : divRound(inUnitPriceFen * inQtyMilli, 1000);

  const qtyAfterMilli = currentQtyMilli + inQtyMilli;
  let costAfterFen: number;

  if (currentQtyMilli > 0) {
    // 标准移动加权平均：原正库存总成本 + 本批入库总成本
    costAfterFen = Math.max(0, currentCostAmountFen) + inAmountFen;
  } else if (currentQtyMilli === 0) {
    // 零库存入库：直接以本批入库金额作为新总成本
    costAfterFen = inAmountFen;
  } else {
    // 原为负库存（便利店先卖后补录场景）
    if (qtyAfterMilli > 0) {
      // 冲抵负库存后剩余在架的正库存全部来自本批新货，按新进价精准估值
      costAfterFen = divRound(qtyAfterMilli * inUnitPriceFen, 1000);
    } else if (qtyAfterMilli === 0) {
      costAfterFen = 0;
    } else {
      // 补录后仍为负库存，按最新进价估算剩余负库存成本负债
      costAfterFen = -divRound(Math.abs(qtyAfterMilli) * inUnitPriceFen, 1000);
    }
  }

  const costChangeFen = costAfterFen - currentCostAmountFen;
  const unitCostAfterFen =
    qtyAfterMilli > 0 ? divRound(costAfterFen * 1000, qtyAfterMilli) : inUnitPriceFen;

  return {
    qtyBeforeMilli: currentQtyMilli,
    qtyChangeMilli: inQtyMilli,
    qtyAfterMilli,
    costBeforeFen: currentCostAmountFen,
    costChangeFen,
    costAfterFen,
    unitCostAfterFen,
  };
}

/**
 * 计算采购退货出库后的库存成本与台账变动额
 */
export function calcPurchaseReturnCost(params: {
  currentQtyMilli: number;
  currentCostAmountFen: number;
  returnQtyMilli: number;
  returnUnitPriceFen: number;
  returnLineAmountFen?: number;
}): MovingAvgResult {
  const { currentQtyMilli, currentCostAmountFen, returnQtyMilli, returnUnitPriceFen } = params;
  assertSafeInt(currentQtyMilli, '原库存数量');
  assertSafeInt(currentCostAmountFen, '原库存成本');
  assertSafeInt(returnQtyMilli, '退货数量');
  assertSafeInt(returnUnitPriceFen, '退货单价');

  if (returnQtyMilli <= 0) {
    throw new Error('采购退货数量必须大于 0');
  }
  if (returnUnitPriceFen < 0) {
    throw new Error('采购退货单价不能为负数');
  }
  if (currentQtyMilli < returnQtyMilli) {
    throw new Error('当前库存数量不足以执行采购退货');
  }

  const returnAmt =
    params.returnLineAmountFen !== undefined
      ? params.returnLineAmountFen
      : divRound(returnUnitPriceFen * returnQtyMilli, 1000);

  const qtyAfterMilli = currentQtyMilli - returnQtyMilli;
  // 若全部退空则成本归零消除尾差；若部分退货则扣减退货额且保证正库存成本不跌破 0
  const costAfterFen =
    qtyAfterMilli === 0 ? 0 : Math.max(0, currentCostAmountFen - returnAmt);
  const costChangeFen = costAfterFen - currentCostAmountFen;
  const unitCostAfterFen =
    qtyAfterMilli > 0 ? divRound(costAfterFen * 1000, qtyAfterMilli) : returnUnitPriceFen;

  return {
    qtyBeforeMilli: currentQtyMilli,
    qtyChangeMilli: -returnQtyMilli,
    qtyAfterMilli,
    costBeforeFen: currentCostAmountFen,
    costChangeFen,
    costAfterFen,
    unitCostAfterFen,
  };
}

/**
 * 计算库存盘点审核或报损/报溢调整时的库存与成本变动
 * @param targetQtyMilli 调整后的目标实存数量（千分位）
 */
export function calcStockTargetAdjustment(params: {
  currentQtyMilli: number;
  currentCostAmountFen: number;
  targetQtyMilli: number;
  fallbackUnitCostFen: number;
}): MovingAvgResult & { resolvedUnitCostFen: number } {
  const { currentQtyMilli, currentCostAmountFen, targetQtyMilli, fallbackUnitCostFen } = params;
  assertSafeInt(currentQtyMilli, '当前库存数量');
  assertSafeInt(currentCostAmountFen, '当前库存成本');
  assertSafeInt(targetQtyMilli, '目标库存数量');
  assertSafeInt(fallbackUnitCostFen, '参考单位成本');

  const resolvedUnitCostFen =
    currentQtyMilli > 0 && currentCostAmountFen > 0
      ? divRound(currentCostAmountFen * 1000, currentQtyMilli)
      : Math.max(0, fallbackUnitCostFen);

  const qtyChangeMilli = targetQtyMilli - currentQtyMilli;
  let costAfterFen: number;

  if (targetQtyMilli === 0) {
    costAfterFen = 0;
  } else if (targetQtyMilli < 0) {
    costAfterFen = -divRound(Math.abs(targetQtyMilli) * resolvedUnitCostFen, 1000);
  } else if (currentQtyMilli <= 0) {
    // 从 0 或负库存盘盈至正库存
    costAfterFen = divRound(targetQtyMilli * resolvedUnitCostFen, 1000);
  } else if (qtyChangeMilli === 0) {
    costAfterFen = currentCostAmountFen;
  } else if (qtyChangeMilli > 0) {
    // 正库存盘盈 / 报溢
    costAfterFen = currentCostAmountFen + divRound(qtyChangeMilli * resolvedUnitCostFen, 1000);
  } else {
    // 正库存盘亏 / 报损
    const deduct = divRound(Math.abs(qtyChangeMilli) * resolvedUnitCostFen, 1000);
    costAfterFen = Math.max(0, currentCostAmountFen - deduct);
  }

  const costChangeFen = costAfterFen - currentCostAmountFen;
  const unitCostAfterFen =
    targetQtyMilli > 0 ? divRound(costAfterFen * 1000, targetQtyMilli) : resolvedUnitCostFen;

  return {
    qtyBeforeMilli: currentQtyMilli,
    qtyChangeMilli,
    qtyAfterMilli: targetQtyMilli,
    costBeforeFen: currentCostAmountFen,
    costChangeFen,
    costAfterFen,
    unitCostAfterFen,
    resolvedUnitCostFen,
  };
}

/** 在单据明细备注中编码/解析生产日期标签 [PROD:YYYY-MM-DD] */
const PROD_DATE_TAG_RE = /^\[PROD:(\d{4}-\d{2}-\d{2})\]\s*/;

export function encodeBatchRemark(productionDate: string | null | undefined, remark: string): string {
  const cleanRemark = remark.replace(PROD_DATE_TAG_RE, '').trim();
  const prod = (productionDate ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(prod)) {
    return cleanRemark ? `[PROD:${prod}] ${cleanRemark}` : `[PROD:${prod}]`;
  }
  return cleanRemark;
}

export function decodeBatchRemark(storedRemark: string): {
  productionDate: string | null;
  remark: string;
} {
  const match = PROD_DATE_TAG_RE.exec(storedRemark);
  if (!match) {
    return { productionDate: null, remark: storedRemark };
  }
  return {
    productionDate: match[1] ?? null,
    remark: storedRemark.slice(match[0].length),
  };
}

/**
 * 计算商品保质期剩余天数与临期/过期预警级别
 * 预警阈值：保质期 20% 天数（最少提前 3 天，最多提前 30 天）
 */
export function evaluateShelfLifeAlert(params: {
  qtyMilli: number;
  shelfLifeDays: number | null;
  productionDateYmd: string | null;
  fallbackInAtMs: number | null;
  currentBizDateYmd: string;
}): {
  expiryAlert: 'none' | 'near_expiry' | 'expired';
  daysToExpiry: number | null;
} {
  if (params.qtyMilli <= 0 || !params.shelfLifeDays || params.shelfLifeDays <= 0) {
    return { expiryAlert: 'none', daysToExpiry: null };
  }

  let baseStartMs: number | null = null;
  if (params.productionDateYmd && /^\d{4}-\d{2}-\d{2}$/.test(params.productionDateYmd)) {
    const parsed = Date.parse(`${params.productionDateYmd}T00:00:00Z`);
    if (!Number.isNaN(parsed)) baseStartMs = parsed;
  } else if (params.fallbackInAtMs) {
    const d = new Date(params.fallbackInAtMs);
    baseStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  if (baseStartMs === null) {
    return { expiryAlert: 'none', daysToExpiry: null };
  }

  const nowMs = Date.parse(`${params.currentBizDateYmd}T00:00:00Z`);
  if (Number.isNaN(nowMs)) {
    return { expiryAlert: 'none', daysToExpiry: null };
  }

  const expiryMs = baseStartMs + params.shelfLifeDays * 86_400_000;
  const daysToExpiry = Math.round((expiryMs - nowMs) / 86_400_000);
  const warnThresholdDays = Math.max(3, Math.min(30, Math.ceil(params.shelfLifeDays * 0.2)));

  if (daysToExpiry <= 0) {
    return { expiryAlert: 'expired', daysToExpiry };
  }
  if (daysToExpiry <= warnThresholdDays) {
    return { expiryAlert: 'near_expiry', daysToExpiry };
  }
  return { expiryAlert: 'none', daysToExpiry };
}
