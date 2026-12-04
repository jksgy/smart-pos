/**
 * 应用运行时数据目录规划（数据与安装程序分离，软件升级不丢数据）
 */

import fs from 'fs';
import path from 'path';

export interface AppPaths {
  userDataDir: string;
  dataDir: string;
  dbPath: string;
  logsDir: string;
  backupDir: string;
  printPreviewDir: string;
}

let cachedPaths: AppPaths | null = null;

/** 初始化运行时目录（支持测试环境自定义根目录） */
export function initAppPaths(baseUserDataDir: string): AppPaths {
  const dataDir = path.join(baseUserDataDir, 'data');
  const logsDir = path.join(baseUserDataDir, 'logs');
  const backupDir = path.join(baseUserDataDir, 'backups');
  const printPreviewDir = path.join(baseUserDataDir, 'print-preview');

  for (const dir of [dataDir, logsDir, backupDir, printPreviewDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  cachedPaths = {
    userDataDir: baseUserDataDir,
    dataDir,
    dbPath: path.join(dataDir, 'pos.db'),
    logsDir,
    backupDir,
    printPreviewDir,
  };
  return cachedPaths;
}

export function getAppPaths(): AppPaths {
  if (!cachedPaths) {
    // 非 Electron 环境（如单元测试）回退到临时目录
    const fallback = path.resolve(process.cwd(), '.tmp-userdata');
    return initAppPaths(fallback);
  }
  return cachedPaths;
}
