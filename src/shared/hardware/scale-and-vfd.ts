/**
 * 第 9 阶段：商超电子秤三大主流串口协议解析器（大华 / 顶尖 / 托利多）与串口 VFD 客显指令编码器
 *
 * 严格遵循硬件接口抽象要求（见需求第 7.4 & 7.5 节）：
 * - 全程输出整数“千分位千克（weightMilli，1000 = 1.000 kg）”，零浮点累积误差；
 * - 统一抽象 IScaleProtocolParser 接口，方便后续扩展更多电子秤品牌。
 */

import { fenToYuanString } from '../money';
import type { ScaleProtocolType } from '../types/backup-hardware';

export interface ParsedScaleFrame {
  ok: boolean;
  /** 净重（千分位千克，1000 = 1.000kg） */
  weightMilli: number;
  /** 皮重（千分位千克） */
  tareMilli: number;
  /** 称重读数是否已稳定 */
  stable: boolean;
  /** 是否超载溢出 */
  overweight: boolean;
}

export interface IScaleProtocolParser {
  readonly protocol: ScaleProtocolType;
  parseFrame(rawText: string): ParsedScaleFrame;
  buildSimulatedFrame(weightMilli: number, stable: boolean): string;
}

/** 将十进制重量数字字符串和单位（kg / g）无损转换为千分位千克整数 */
function parseDecimalWeightToMilliKg(numText: string, unitRaw: string): number | null {
  const cleaned = numText.trim().replace(/\s+/g, '');
  const m = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;

  const sign = m[1] === '-' ? -1 : 1;
  const intStr = m[2]!;
  const decStr = m[3] ?? '';
  const unit = unitRaw.trim().toLowerCase();

  if (unit === 'g') {
    // 克转千分位千克：1g = 1 milli-kg
    const grams = Number(intStr) + (decStr ? Math.round(Number(`0.${decStr}`)) : 0);
    return sign * grams;
  }

  // 默认按 kg 处理：保留 3 位小数拼成千分位整数
  const dec3 = decStr.slice(0, 3).padEnd(3, '0');
  const fourthDigit = decStr.length >= 4 ? Number(decStr[3]) : 0;
  let milli = Number(intStr) * 1000 + Number(dec3);
  if (fourthDigit >= 5) milli += 1;
  return sign * milli;
}

function formatMilliToKgFixed3(weightMilli: number): string {
  const sign = weightMilli < 0 ? '-' : '+';
  const abs = Math.abs(Math.trunc(weightMilli));
  const kgInt = Math.trunc(abs / 1000);
  const dec = String(abs % 1000).padStart(3, '0');
  return `${sign}${String(kgInt).padStart(2, '0')}.${dec}`;
}

/** 剥离串口帧首尾 STX (0x02)、ETX (0x03) 控制字节与回车换行符 */
function sanitizeSerialFrame(rawText: string): string {
  let out = '';
  for (let i = 0; i < rawText.length; i++) {
    const code = rawText.charCodeAt(i);
    out += code === 0x02 || code === 0x03 || code === 0x0d || code === 0x0a ? ' ' : rawText[i];
  }
  return out.trim();
}

/**
 * 1. 大华电子秤协议解析器（Dahua Continuous / Standard）
 * 典型报文：
 * - "ST,GS,+  1.250kg\r\n" 或 "US,NT,+  0.680kg\r\n" 或 "OL,GS,+  0.000kg\r\n"
 * - "\x02+01.250kg\x03"
 */
export const dahuaScaleParser: IScaleProtocolParser = {
  protocol: 'dahua',
  parseFrame(rawText: string): ParsedScaleFrame {
    const clean = sanitizeSerialFrame(rawText);
    if (!clean) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }
    if (/\bOL\b|OVER/i.test(clean)) {
      return { ok: true, weightMilli: 0, tareMilli: 0, stable: false, overweight: true };
    }

    const isUnstable = /\bUS\b/i.test(clean);
    const match = /([+-]?\s*\d+(?:\.\d+)?)\s*(kg|g)\b/i.exec(clean);
    if (!match) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    const milli = parseDecimalWeightToMilliKg(match[1]!, match[2]!);
    if (milli === null) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    return {
      ok: true,
      weightMilli: Math.max(0, milli),
      tareMilli: 0,
      stable: !isUnstable,
      overweight: false,
    };
  },
  buildSimulatedFrame(weightMilli: number, stable: boolean): string {
    const prefix = stable ? 'ST,NT,' : 'US,NT,';
    return `${prefix}${formatMilliToKgFixed3(weightMilli)}kg\r\n`;
  },
};

/**
 * 2. 顶尖电子秤协议解析器（Aclas Standard）
 * 典型报文：
 * - "S +01.250 kg\r\n"（稳定） / "U +00.520 kg\r\n"（不稳定） / "F +00.000 kg\r\n"（超重）
 * - "W:+01250g\r\n"
 */
export const aclasScaleParser: IScaleProtocolParser = {
  protocol: 'aclas',
  parseFrame(rawText: string): ParsedScaleFrame {
    const clean = sanitizeSerialFrame(rawText);
    if (!clean) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }
    if (/^F\b/i.test(clean)) {
      return { ok: true, weightMilli: 0, tareMilli: 0, stable: false, overweight: true };
    }

    const isUnstable = /^U\b/i.test(clean);
    const match = /([+-]?\s*\d+(?:\.\d+)?)\s*(kg|g)\b/i.exec(clean);
    if (!match) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    const milli = parseDecimalWeightToMilliKg(match[1]!, match[2]!);
    if (milli === null) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    return {
      ok: true,
      weightMilli: Math.max(0, milli),
      tareMilli: 0,
      stable: !isUnstable,
      overweight: false,
    };
  },
  buildSimulatedFrame(weightMilli: number, stable: boolean): string {
    return `${stable ? 'S' : 'U'} ${formatMilliToKgFixed3(weightMilli)} kg\r\n`;
  },
};

/**
 * 3. 梅特勒-托利多 MT-SICS 协议解析器（Mettler Toledo）
 * 典型报文：
 * - "S S     1.250 kg\r\n"（稳定）
 * - "S D     0.935 kg\r\n"（动态波动）
 * - "S +              \r\n"（超载）
 */
export const toledoScaleParser: IScaleProtocolParser = {
  protocol: 'toledo',
  parseFrame(rawText: string): ParsedScaleFrame {
    const clean = sanitizeSerialFrame(rawText);
    if (!clean) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }
    if (/^S\s+\+$/.test(clean) || /^S\s+\+\s/i.test(clean)) {
      return { ok: true, weightMilli: 0, tareMilli: 0, stable: false, overweight: true };
    }

    const isDynamic = /^S\s+D\b/i.test(clean);
    const match = /([+-]?\s*\d+(?:\.\d+)?)\s*(kg|g)\b/i.exec(clean);
    if (!match) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    const milli = parseDecimalWeightToMilliKg(match[1]!, match[2]!);
    if (milli === null) {
      return { ok: false, weightMilli: 0, tareMilli: 0, stable: false, overweight: false };
    }

    return {
      ok: true,
      weightMilli: Math.max(0, milli),
      tareMilli: 0,
      stable: !isDynamic,
      overweight: false,
    };
  },
  buildSimulatedFrame(weightMilli: number, stable: boolean): string {
    const abs = Math.max(0, Math.trunc(weightMilli));
    const kgStr = `${Math.trunc(abs / 1000)}.${String(abs % 1000).padStart(3, '0')}`;
    return `S ${stable ? 'S' : 'D'} ${kgStr.padStart(9, ' ')} kg\r\n`;
  },
};

const PARSERS: Record<ScaleProtocolType, IScaleProtocolParser> = {
  dahua: dahuaScaleParser,
  aclas: aclasScaleParser,
  toledo: toledoScaleParser,
};

export function getScaleProtocolParser(protocol: ScaleProtocolType): IScaleProtocolParser {
  return PARSERS[protocol];
}

// ==================== 串口 VFD / LED 8 位顾显标准指令编码器 ====================

export type VfdLedIndicator = 'clear' | 'price' | 'total' | 'collect' | 'change';

const VFD_LED_CODE: Record<VfdLedIndicator, number> = {
  clear: 0x30, // '0' 全灭
  price: 0x31, // '1' 单价灯亮
  total: 0x32, // '2' 合计灯亮
  collect: 0x33, // '3' 收款灯亮
  change: 0x34, // '4' 找零灯亮
};

/**
 * 生成标准 ESC/POS 8 位数码管串口客显指令字节流（兼容拍档/中崎/顶尖/顾显通用协议）
 * - 清屏 (0x0C) -> 点亮对应状态灯 (ESC s n) -> 输出金额数字 (ESC Q A ... CR)
 */
export function encodeVfdCustomerDisplay(
  mode: VfdLedIndicator,
  amountFen: number,
): {
  rawBytes: Uint8Array;
  digitsText: string;
} {
  if (mode === 'clear') {
    return {
      rawBytes: Uint8Array.from([0x0c, 0x1b, 0x73, 0x30]),
      digitsText: '0.00',
    };
  }

  // 限制最多 8 位可见数码字符（不含小数点或含小数点最多 8 位）
  const yuanText = fenToYuanString(Math.max(0, amountFen));
  const clipped = yuanText.length > 8 ? yuanText.slice(-8) : yuanText;
  const asciiBytes = Array.from(clipped).map((ch) => ch.charCodeAt(0));

  const bytes = [
    0x0c, // CLR 清屏
    0x1b,
    0x73,
    VFD_LED_CODE[mode], // ESC s n 状态指示灯
    0x1b,
    0x51,
    0x41, // ESC Q A 送显数据头
    ...asciiBytes,
    0x0d, // CR 结束符
  ];

  return {
    rawBytes: Uint8Array.from(bytes),
    digitsText: clipped,
  };
}
