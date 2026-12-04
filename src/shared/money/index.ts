/**
 * 金额、数量、折扣率纯整数运算与格式化模块
 *
 * 全局铁律（见需求第 3 节）：
 * 1. 所有金额以整数“分”存储和计算，严禁使用浮点数乘除做金额加减；
 * 2. 所有商品数量以整数“千分位”存储（1 件 = 1000，1.235kg = 1235）；
 * 3. 所有折扣率以整数“万分比”存储（10000 = 不打折，9500 = 9.5 折，8000 = 8 折）；
 * 4. 优惠分摊保证各行分摊之和严格等于整单优惠总额，尾差归入金额最大行。
 */

/** 抹零模式：不抹零 | 抹分 | 抹角 | 四舍五入到角 */
export type RoundingMode = 'none' | 'drop_fen' | 'drop_jiao' | 'round_jiao';

/** 校验是否为安全整数 */
export function assertSafeInt(value: number, label = '数值'): void {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label}必须是安全整数，当前值: ${String(value)}`);
  }
}

/**
 * 将整数“分”格式化为“元”字符串（始终保留 2 位小数，不使用浮点除法）
 * @param fen 金额（分）
 * @param withSymbol 是否带 ¥ 前缀
 */
export function fenToYuanString(fen: number, withSymbol = false): string {
  assertSafeInt(fen, '金额(分)');
  const negative = fen < 0;
  const abs = Math.abs(fen);
  const yuan = Math.trunc(abs / 100);
  const remainFen = abs % 100;
  const formatted = `${yuan}.${String(remainFen).padStart(2, '0')}`;
  const prefix = withSymbol ? '¥' : '';
  return negative ? `-${prefix}${formatted}` : `${prefix}${formatted}`;
}

/**
 * 将用户输入的“元”字符串或数字安全转换为整数“分”
 * 采用字符串逐位解析，彻底杜绝 parseFloat('19.90') * 100 = 1989.9999999999998 问题
 */
export function yuanToFen(input: string | number): number {
  const raw = typeof input === 'number' ? String(input) : input.trim();
  if (!raw) {
    throw new Error('金额不能为空');
  }
  const normalized = raw.replace(/^¥/, '').trim();
  const match = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) {
    throw new Error(`金额格式不正确（最多保留 2 位小数）：${raw}`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const yuanPart = Number(match[2]);
  const decStr = (match[3] ?? '').padEnd(2, '0');
  const fenPart = Number(decStr);
  const result = sign * (yuanPart * 100 + fenPart);
  assertSafeInt(result, '转换后金额(分)');
  return result;
}

/**
 * 将整数“千分位”数量格式化为展示字符串
 * - 普通商品：3000 -> "3"（若出现非整千则去尾零显示）
 * - 称重商品：1235 -> "1.235"，1500 -> "1.500"（保留 3 位小数便于核对称重签）
 */
export function milliToQtyString(milli: number, isWeighted = false): string {
  assertSafeInt(milli, '数量(千分位)');
  const negative = milli < 0;
  const abs = Math.abs(milli);
  const intPart = Math.trunc(abs / 1000);
  const decPart = abs % 1000;
  let body: string;
  if (isWeighted) {
    body = `${intPart}.${String(decPart).padStart(3, '0')}`;
  } else if (decPart === 0) {
    body = String(intPart);
  } else {
    body = `${intPart}.${String(decPart).padStart(3, '0').replace(/0+$/, '')}`;
  }
  return negative ? `-${body}` : body;
}

/**
 * 将用户输入的数量转换为整数“千分位”
 * @param input 输入值
 * @param isWeighted 是否为称重商品（普通商品不允许输入小数）
 */
export function qtyToMilli(input: string | number, isWeighted = false): number {
  const raw = typeof input === 'number' ? String(input) : input.trim();
  if (!raw) {
    throw new Error('数量不能为空');
  }
  if (!isWeighted) {
    if (!/^[+-]?\d+$/.test(raw)) {
      throw new Error(`普通商品数量必须为整数：${raw}`);
    }
    const result = Number(raw) * 1000;
    assertSafeInt(result, '转换后数量(千分位)');
    return result;
  }
  const match = /^([+-])?(\d+)(?:\.(\d{1,3}))?$/.exec(raw);
  if (!match) {
    throw new Error(`称重商品数量格式不正确（最多 3 位小数）：${raw}`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const intPart = Number(match[2]);
  const decPart = Number((match[3] ?? '').padEnd(3, '0'));
  const result = sign * (intPart * 1000 + decPart);
  assertSafeInt(result, '转换后数量(千分位)');
  return result;
}

/**
 * 万分比转中文折扣显示，如 9500 -> "9.5折"，8000 -> "8折"，10000 -> "不打折"，0 -> "免单(0折)"
 */
export function bpToFoldString(bp: number): string {
  assertSafeInt(bp, '折扣万分比');
  if (bp < 0 || bp > 10000) {
    throw new Error(`折扣万分比超出范围 [0, 10000]：${bp}`);
  }
  if (bp === 10000) return '不打折';
  if (bp === 0) return '免单(0折)';
  const foldInt = Math.trunc(bp / 1000);
  const remain = bp % 1000;
  if (remain === 0) {
    return `${foldInt}折`;
  }
  const dec = String(remain).padStart(3, '0').replace(/0+$/, '');
  return `${foldInt}.${dec}折`;
}

/**
 * 将几折（如 9.5 表示 9.5 折，8 表示 8 折，10 表示不打折）转换为万分比
 */
export function foldToBp(fold: string | number): number {
  const raw = typeof fold === 'number' ? String(fold) : fold.trim().replace(/折$/, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) {
    throw new Error(`折扣格式不正确（示例：9.5 表示 9.5 折）：${String(fold)}`);
  }
  const intPart = Number(match[1]);
  const decPart = Number((match[2] ?? '').padEnd(2, '0'));
  const bp = intPart * 1000 + decPart * 10;
  if (bp < 0 || bp > 10000) {
    throw new Error('折扣必须在 0 ~ 10 折之间');
  }
  return bp;
}

/**
 * 正整数四舍五入除法：round(numerator / denominator)，纯 BigInt 实现，无浮点误差
 * 遵循商业习惯“四舍五入”（half away from zero）
 */
export function divRound(numerator: number, denominator: number): number {
  assertSafeInt(numerator, '分子');
  assertSafeInt(denominator, '分母');
  if (denominator === 0) {
    throw new Error('除数不能为 0');
  }
  const numBig = BigInt(numerator);
  const denBig = BigInt(denominator);
  const sign = (numBig < 0n) !== (denBig < 0n) ? -1n : 1n;
  const absNum = numBig < 0n ? -numBig : numBig;
  const absDen = denBig < 0n ? -denBig : denBig;
  const quotient = (absNum * 2n + absDen) / (absDen * 2n);
  const res = Number(sign * quotient);
  assertSafeInt(res, '四舍五入结果');
  return res;
}

/**
 * 计算商品行金额（分）：round(单价(分) × 数量(千分位) / 1000)
 */
export function calcLineAmount(unitPriceFen: number, qtyMilli: number): number {
  assertSafeInt(unitPriceFen, '单价(分)');
  assertSafeInt(qtyMilli, '数量(千分位)');
  if (unitPriceFen < 0) {
    throw new Error('单价不能为负数');
  }
  return divRound(unitPriceFen * qtyMilli, 1000);
}

/**
 * 按万分比计算折后金额（分）：round(原金额 × 万分比 / 10000)
 */
export function applyDiscountBp(amountFen: number, discountBp: number): number {
  assertSafeInt(amountFen, '金额(分)');
  assertSafeInt(discountBp, '折扣万分比');
  if (discountBp < 0 || discountBp > 10000) {
    throw new Error(`折扣万分比超出范围：${discountBp}`);
  }
  return divRound(amountFen * discountBp, 10000);
}

/**
 * 计算整单抹零结果
 * 抹零金额 = 原应付 - 抹零后应付（四舍五入到角时，抹零金额可能为负，即“四舍”为正优惠、“五入”为负抹零）
 */
export function applyRounding(
  amountFen: number,
  mode: RoundingMode,
): { payableFen: number; roundingFen: number } {
  assertSafeInt(amountFen, '应收金额(分)');
  if (amountFen <= 0 || mode === 'none') {
    return { payableFen: amountFen, roundingFen: 0 };
  }

  let payableFen = amountFen;
  switch (mode) {
    case 'drop_fen':
      // 抹分：12.38 -> 12.30
      payableFen = Math.trunc(amountFen / 10) * 10;
      break;
    case 'drop_jiao':
      // 抹角：12.88 -> 12.00
      payableFen = Math.trunc(amountFen / 100) * 100;
      break;
    case 'round_jiao':
      // 四舍五入到角：12.34 -> 12.30, 12.35 -> 12.40
      payableFen = divRound(amountFen, 10) * 10;
      break;
  }

  return {
    payableFen,
    roundingFen: amountFen - payableFen,
  };
}

/**
 * 按各行可分摊基数比例分摊整单优惠
 *
 * 规则（见需求第 3.3 节）：
 * - 各行初步分摊 = round(总优惠 × 行金额 / 合计金额)
 * - 尾差放到“金额最大的一行”（若多行并列最大，放到索引靠前的一行）
 * - 严格保证：Σ 分摊结果 === 实际可分摊总优惠，且每行分摊结果 ∈ [0, lineAmounts[i]]
 */
export function allocateDiscount(
  lineAmounts: readonly number[],
  totalDiscountFen: number,
): number[] {
  assertSafeInt(totalDiscountFen, '总优惠(分)');
  if (lineAmounts.length === 0) {
    return [];
  }
  for (const amt of lineAmounts) {
    assertSafeInt(amt, '行金额(分)');
    if (amt < 0) {
      throw new Error('参与优惠分摊的行金额不能为负数');
    }
  }
  if (totalDiscountFen <= 0) {
    return lineAmounts.map(() => 0);
  }

  const totalBase = lineAmounts.reduce((sum, v) => sum + v, 0);
  if (totalBase <= 0) {
    return lineAmounts.map(() => 0);
  }

  // 若优惠超过全部可分摊基数，上限即为每行全额减免
  if (totalDiscountFen >= totalBase) {
    return [...lineAmounts];
  }

  const allocated = lineAmounts.map((amt) =>
    amt === 0 ? 0 : Math.min(amt, divRound(totalDiscountFen * amt, totalBase)),
  );

  let currentSum = allocated.reduce((s, v) => s + v, 0);
  let diff = totalDiscountFen - currentSum;

  if (diff === 0) {
    return allocated;
  }

  // 找到金额最大的一行优先承接尾差；若单行承接后越界，则按金额从大到小依次调整
  const sortedIndices = lineAmounts
    .map((amt, idx) => ({ amt, idx }))
    .sort((a, b) => (b.amt !== a.amt ? b.amt - a.amt : a.idx - b.idx))
    .map((item) => item.idx);

  for (const idx of sortedIndices) {
    if (diff === 0) break;
    const current = allocated[idx]!;
    const maxAllowed = lineAmounts[idx]!;
    if (diff > 0) {
      const canAdd = maxAllowed - current;
      const delta = Math.min(diff, canAdd);
      allocated[idx] = current + delta;
      diff -= delta;
    } else {
      // diff < 0，需要从已分摊中扣减
      const canSub = current;
      const delta = Math.min(-diff, canSub);
      allocated[idx] = current - delta;
      diff += delta;
    }
  }

  currentSum = allocated.reduce((s, v) => s + v, 0);
  if (currentSum !== totalDiscountFen) {
    throw new Error(`优惠分摊异常：期望 ${totalDiscountFen}，实际 ${currentSum}`);
  }
  return allocated;
}
