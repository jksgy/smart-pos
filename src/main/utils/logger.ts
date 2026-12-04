/**
 * 本地滚动日志系统（见需求第 9 节：按天滚动本地日志，区分 info/warn/error，保留 30 天）
 */

import fs from 'fs';
import path from 'path';
import log from 'electron-log/main';

const RETENTION_DAYS = 30;

function formatTodayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 初始化按天滚动文件日志并清理超过 30 天的历史日志 */
export function setupLogger(logsDir: string): string {
  fs.mkdirSync(logsDir, { recursive: true });
  const currentLogFile = path.join(logsDir, `pos-${formatTodayYmd()}.log`);

  log.transports.file.resolvePathFn = () => path.join(logsDir, `pos-${formatTodayYmd()}.log`);
  log.transports.file.level = 'info';
  log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}';
  log.transports.console.level = 'info';

  cleanupOldLogs(logsDir, RETENTION_DAYS);
  return currentLogFile;
}

/** 自动清理超过保留天数的旧日志文件 */
export function cleanupOldLogs(logsDir: string, retentionDays = 30): void {
  try {
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const files = fs.readdirSync(logsDir);
    for (const file of files) {
      if (!file.startsWith('pos-') || !file.endsWith('.log')) continue;
      const fullPath = path.join(logsDir, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // 日志清理异常不阻断主流程
  }
}

export const logger = {
  info: (...args: unknown[]): void => {
    log.info(...args);
  },
  warn: (...args: unknown[]): void => {
    log.warn(...args);
  },
  error: (...args: unknown[]): void => {
    log.error(...args);
  },
};
