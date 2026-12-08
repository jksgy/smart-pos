/**
 * Electron 主进程入口
 *
 * 包含：
 * - 单实例锁（禁止同时运行多个实例，见需求第 9 节）；
 * - 按天滚动日志与全局未捕获异常保护；
 * - SQLite 数据库连接、WAL 模式、版本化自动迁移与防删触发器；
 * - 安全渲染窗口（关闭 nodeIntegration，开启 contextIsolation + sandbox）；
 * - 渲染进程异常崩溃自动重载恢复。
 */

import path from 'path';
import { app, BrowserWindow, shell } from 'electron';
import { is } from '@electron-toolkit/utils';
import { closeDatabase, getDbContext, initDatabase } from './db/client';
import { closeCustomerDisplayWindow } from './hardware/peripherals-service';
import { registerAllIpcHandlers } from './ipc/register-handlers';
import { lanClusterManager } from './lan/lan-cluster-service';
import {
  BackupService,
  startAutoBackupScheduler,
  stopAutoBackupScheduler,
} from './services/backup-service';
import { logger, setupLogger } from './utils/logger';
import { initAppPaths } from './utils/paths';

let mainWindow: BrowserWindow | null = null;

// 1. 单实例运行锁（见需求第 9 节）
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// 2. 主进程全局未捕获异常写入日志，防止静默崩溃
process.on('uncaughtException', (err) => {
  logger.error('[Main] 未捕获异常 uncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('[Main] 未处理的 Promise 拒绝 unhandledRejection:', reason);
});

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 720,
    title: '智慧收银',
    backgroundColor: '#0f172a',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
    },
  });

  const revealWindow = (): void => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
      win.focus();
    }
  };

  win.once('ready-to-show', revealWindow);
  win.webContents.once('did-finish-load', revealWindow);
  // 兜底保护：即使极端情况下首帧事件延迟，1.2 秒内也确保显示窗口
  setTimeout(revealWindow, 1200);

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logger.error(`[Renderer] 页面加载失败 (${code}): ${desc} | URL: ${url}`);
    revealWindow();
  });

  // 禁止在软件内意外打开外部网页链接
  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url).catch(() => undefined);
    return { action: 'deny' };
  });

  // 渲染进程崩溃自动恢复（见需求第 9 节）
  win.webContents.on('render-process-gone', (_event, details) => {
    logger.error(`[Renderer] 渲染进程异常退出 (${details.reason})，正在自动重载界面...`);
    if (!win.isDestroyed()) {
      setTimeout(() => {
        if (!win.isDestroyed()) {
          win.reload();
        }
      }, 600);
    }
  });

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL']).catch((e) => logger.error(e));
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html')).catch((e) => logger.error(e));
  }

  return win;
}

if (gotTheLock) {
  app.whenReady().then(() => {
    const paths = initAppPaths(app.getPath('userData'));
    const logFilePath = setupLogger(paths.logsDir);
    logger.info('================================================');
    logger.info(`智慧收银启动 v${app.getVersion()} | 数据目录: ${paths.userDataDir}`);

    initDatabase({
      dbPath: paths.dbPath,
      backupDir: paths.backupDir,
    });
    logger.info(`SQLite 数据库已就绪 (WAL): ${paths.dbPath}`);

    registerAllIpcHandlers(logFilePath);
    startAutoBackupScheduler();
    void lanClusterManager
      .bootByCurrentMode()
      .catch((e) => logger.warn('[LAN] 启动局域网多机服务提示:', e));
    mainWindow = createMainWindow();
    mainWindow.on('closed', () => {
      mainWindow = null;
      // 主收银窗口关闭时联动关闭副屏客显窗口，避免后台残留
      closeCustomerDisplayWindow();
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  let shutdownBackupCompleted = false;

  app.on('before-quit', (event) => {
    stopAutoBackupScheduler();
    void lanClusterManager.shutdown();
    closeCustomerDisplayWindow();

    if (!shutdownBackupCompleted) {
      try {
        const ctx = getDbContext();
        const backupSvc = new BackupService(ctx);
        const policy = backupSvc.getPolicy(true);
        if (policy.backupOnShutdown && ctx.dbPath !== ':memory:') {
          event.preventDefault();
          shutdownBackupCompleted = true;
          logger.info('[Backup] 正在执行软件关闭前自动安全热备份...');
          backupSvc
            .createBackup({ trigger: 'shutdown', skipAuth: true })
            .catch((e) => logger.warn('[Backup] 关闭前自动备份跳过:', e))
            .finally(() => {
              closeDatabase();
              app.quit();
            });
          return;
        }
      } catch {
        // 数据库尚未初始化或已关闭时直接继续退出
      }
    }

    logger.info('正在安全关闭数据库连接...');
    closeDatabase();
  });
}
