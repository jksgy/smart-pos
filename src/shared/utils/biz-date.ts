/**
 * 营业日（Business Date）、本地时区格式化与单据编号工具
 *
 * 规则（见需求第 3.5 & 3.10 节）：
 * - 统一使用 Asia/Shanghai 时区计算年月日时分；
 * - 营业日支持跨天配置（如 cutoffTime = "02:00"，凌晨 01:59 仍归属前一天营业日）；
 * - 订单号格式：收银机编号(2位) + 日期(yyyyMMdd) + 当日流水号(5位)，如 "012026120400023"。
 */

const SHANGHAI_TZ = 'Asia/Shanghai';

interface ShanghaiParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const dtf = new Intl.DateTimeFormat('en-CA', {
  timeZone: SHANGHAI_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** 提取指定时间戳在 Asia/Shanghai 时区下的日历字段 */
export function getShanghaiParts(timestampMs: number): ShanghaiParts {
  const parts = dtf.formatToParts(new Date(timestampMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map['year'] ?? 1970,
    month: map['month'] ?? 1,
    day: map['day'] ?? 1,
    hour: map['hour'] ?? 0,
    minute: map['minute'] ?? 0,
    second: map['second'] ?? 0,
  };
}

/** 格式化时间戳为本地展示字符串 YYYY-MM-DD HH:mm:ss */
export function formatDateTime(timestampMs: number): string {
  const p = getShanghaiParts(timestampMs);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** 解析营业日切换时间字符串 "HH:mm"，返回自 00:00 起的分钟数（允许范围 00:00 ~ 08:00） */
export function parseCutoffMinutes(cutoffTime: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(cutoffTime.trim());
  if (!match) {
    throw new Error(`营业日切换时间格式无效（应为 HH:mm）：${cutoffTime}`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

/**
 * 计算指定时间戳所属的营业日（返回 YYYY-MM-DD）
 * @param timestampMs Unix 毫秒时间戳
 * @param cutoffTime 营业日切换时间，默认 "00:00"；若设为 "02:00"，则 [00:00, 02:00) 归入上一自然日
 */
export function computeBizDate(timestampMs: number, cutoffTime = '00:00'): string {
  const cutoffMinutes = parseCutoffMinutes(cutoffTime);
  const p = getShanghaiParts(timestampMs);
  const currentMinutes = p.hour * 60 + p.minute;

  // 利用 UTC 纯日历日期做减一天运算，避免夏令时或本地环境时区干扰
  const utcDate = new Date(Date.UTC(p.year, p.month - 1, p.day));
  if (cutoffMinutes > 0 && currentMinutes < cutoffMinutes) {
    utcDate.setUTCDate(utcDate.getUTCDate() - 1);
  }

  const y = utcDate.getUTCFullYear();
  const m = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utcDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 将 YYYY-MM-DD 转为紧凑型 yyyyMMdd */
export function compactDate(bizDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bizDate)) {
    throw new Error(`营业日格式不正确（应为 YYYY-MM-DD）：${bizDate}`);
  }
  return bizDate.replace(/-/g, '');
}

/**
 * 生成标准销售订单号：收银机编号(2位) + yyyyMMdd + 当日流水号(5位)
 * 示例：012026120400023
 */
export function formatSalesOrderNo(terminalCode: string, bizDate: string, seq: number): string {
  if (!/^\d{2}$/.test(terminalCode) && !/^[A-Za-z0-9]{2}$/.test(terminalCode)) {
    throw new Error(`收银机编号必须为 2 位字符：${terminalCode}`);
  }
  if (!Number.isInteger(seq) || seq < 1 || seq > 99999) {
    throw new Error(`当日订单流水号超出范围 [1, 99999]：${seq}`);
  }
  return `${terminalCode.toUpperCase()}${compactDate(bizDate)}${String(seq).padStart(5, '0')}`;
}

/**
 * 生成后台业务单据号：前缀(如 CG/CT/PD/BS/TH/BC) + yyyyMMdd + 流水号(4位)
 */
export function formatBizDocNo(prefix: string, bizDate: string, seq: number): string {
  return `${prefix.toUpperCase()}${compactDate(bizDate)}${String(seq).padStart(4, '0')}`;
}
