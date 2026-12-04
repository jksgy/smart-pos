/**
 * 条码工具模块：EAN-13 校验位计算、店内码生成、电子秤称重条码解析
 */

/** 计算 EAN-13 前 12 位数字对应的第 13 位校验码 */
export function calcEan13CheckDigit(digits12: string): string {
  if (!/^\d{12}$/.test(digits12)) {
    throw new Error(`EAN-13 前缀必须是 12 位数字，当前值: ${digits12}`);
  }
  let oddSum = 0; // 第 1,3,5,7,9,11 位（索引 0,2,4,6,8,10）权重 1
  let evenSum = 0; // 第 2,4,6,8,10,12 位（索引 1,3,5,7,9,11）权重 3
  for (let i = 0; i < 12; i++) {
    const num = Number(digits12[i]);
    if (i % 2 === 0) {
      oddSum += num;
    } else {
      evenSum += num;
    }
  }
  const total = oddSum + evenSum * 3;
  const check = (10 - (total % 10)) % 10;
  return String(check);
}

/** 校验 13 位条码是否为合法 EAN-13 */
export function isValidEan13(barcode: string): boolean {
  if (!/^\d{13}$/.test(barcode)) {
    return false;
  }
  const expected = calcEan13CheckDigit(barcode.slice(0, 12));
  return barcode[12] === expected;
}

/**
 * 生成 13 位店内自编条码（默认以 "20" 开头，不含称重含义）
 * @param seq 序号（1 ~ 9999999999）
 * @param prefix 2 位前缀，默认 "20"
 */
export function generateInternalBarcode(seq: number, prefix = '20'): string {
  if (!/^\d{2}$/.test(prefix)) {
    throw new Error(`店内码前缀必须是 2 位数字：${prefix}`);
  }
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999999999) {
    throw new Error(`店内码序号超出范围：${seq}`);
  }
  const body12 = `${prefix}${String(seq).padStart(10, '0')}`;
  return `${body12}${calcEan13CheckDigit(body12)}`;
}

/** 电子秤称重条码规则配置 */
export interface WeightedBarcodeRule {
  /** 匹配前缀列表，常见如 ["22", "27", "28"] */
  prefixes: string[];
  /** 条码总长度：13 位或 18 位 */
  totalLength: 13 | 18;
  /** 商品生鲜码位数（通常 5 位） */
  pluLength: number;
  /** 值类型：amount_fen（分）| amount_jiao（角）| weight_g（克） */
  valueType: 'amount_fen' | 'amount_jiao' | 'weight_g';
  /** 值字段长度（13 位码通常为 5 位，18 位码通常为 5 位金额 + 5 位重量） */
  valueLength: number;
}

export interface ParsedWeightedBarcode {
  prefix: string;
  /** 商品生鲜码（PLU / 店内编码） */
  pluCode: string;
  /** 解析出的重量（千分位 kg，即克），若条码仅含金额则为 null（后续由售价反算重量） */
  weightMilli: number | null;
  /** 解析出的金额（分），若条码仅含重量则为 null */
  amountFen: number | null;
}

export const DEFAULT_WEIGHTED_BARCODE_RULE: WeightedBarcodeRule = {
  prefixes: ['22', '27', '28'],
  totalLength: 13,
  pluLength: 5,
  valueType: 'amount_fen',
  valueLength: 5,
};

/**
 * 解析电子秤打印的 13 位或 18 位称重条码
 * - 13 位典型结构：前缀(2) + PLU商品码(5) + 金额或重量(5) + 校验位(1)
 * - 18 位典型结构：前缀(2) + PLU商品码(5) + 金额分(5) + 重量克(5) + 校验位(1)
 * 不匹配时返回 null（当作普通商品条码处理）
 */
export function parseWeightedBarcode(
  barcode: string,
  rule: WeightedBarcodeRule = DEFAULT_WEIGHTED_BARCODE_RULE,
): ParsedWeightedBarcode | null {
  const trimmed = barcode.trim();
  if (trimmed.length !== rule.totalLength || !/^\d+$/.test(trimmed)) {
    return null;
  }
  const matchedPrefix = rule.prefixes.find((p) => trimmed.startsWith(p));
  if (!matchedPrefix) {
    return null;
  }
  // 13 位标准 EAN 校验位验证
  if (rule.totalLength === 13 && !isValidEan13(trimmed)) {
    return null;
  }

  const pLen = matchedPrefix.length;
  const pluCode = trimmed.slice(pLen, pLen + rule.pluLength);

  if (rule.totalLength === 18) {
    // 18 位码同时包含 5 位金额(分) + 5 位重量(克)
    const amountRaw = Number(trimmed.slice(pLen + rule.pluLength, pLen + rule.pluLength + 5));
    const weightRaw = Number(
      trimmed.slice(pLen + rule.pluLength + 5, pLen + rule.pluLength + 10),
    );
    return {
      prefix: matchedPrefix,
      pluCode,
      amountFen: amountRaw,
      weightMilli: weightRaw,
    };
  }

  const rawVal = Number(
    trimmed.slice(pLen + rule.pluLength, pLen + rule.pluLength + rule.valueLength),
  );
  if (rule.valueType === 'weight_g') {
    return {
      prefix: matchedPrefix,
      pluCode,
      weightMilli: rawVal,
      amountFen: null,
    };
  }
  if (rule.valueType === 'amount_jiao') {
    return {
      prefix: matchedPrefix,
      pluCode,
      weightMilli: null,
      amountFen: rawVal * 10,
    };
  }
  return {
    prefix: matchedPrefix,
    pluCode,
    weightMilli: null,
    amountFen: rawVal,
  };
}
