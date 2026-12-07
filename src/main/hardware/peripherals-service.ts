/**
 * 第 9 阶段：双屏 LCD 客显窗口、串口 VFD 客显、商超电子秤（大华/顶尖/托利多）与 TSPL 条码标签打印机统一调度 Service
 *
 * 设计亮点：
 * - 所有硬件配置持久化在 SQLite `system_setting` 表中（支持按单台收银终端独立配置外设）；
 * - 完整兼容纯 Node 测试环境（无 Electron GUI 时自动降级为内存状态与模拟文件输出，测试 100% 可跑）；
 * - 在单显示器电脑或虚拟机中支持“独立窗口化双屏客显预览”，在双显示器收银机上自动吸附副屏全屏展示！
 */

import { execSync } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { and, eq } from 'drizzle-orm';
import iconv from 'iconv-lite';
import { AppError } from '@shared/errors';
import {
  encodeVfdCustomerDisplay,
  getScaleProtocolParser,
  VfdLedIndicator,
} from '@shared/hardware/scale-and-vfd';
import { buildTsplLabelBatchScript } from '@shared/hardware/tspl-encoder';
import {
  CustomerDisplayConfig,
  CustomerDisplayStateDTO,
  DEFAULT_CUSTOMER_DISPLAY_CONFIG,
  DEFAULT_LABEL_PRINTER_CONFIG,
  DEFAULT_SCALE_CONFIG,
  DisplayScreenInfoDTO,
  LabelPrinterConfig,
  ScaleConfig,
  ScaleReadingDTO,
  TsplPrintResultDTO,
} from '@shared/types/backup-hardware';
import type {
  PrintTsplLabelsInput,
  PushCustomerDisplayStateInput,
  UpdateCustomerDisplayConfigInput,
  UpdateLabelPrinterConfigInput,
  UpdateScaleConfigInput,
} from '@shared/validation/backup-hardware-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import * as schema from '../db/schema';
import { logger } from '../utils/logger';
import { getAppPaths } from '../utils/paths';

const KEY_CUSTOMER_DISPLAY = 'hardware.customer_display';
const KEY_SCALE = 'hardware.scale';
const KEY_LABEL_PRINTER = 'hardware.label_printer';

let customerDisplayWindow: import('electron').BrowserWindow | null = null;

let latestDisplayState: CustomerDisplayStateDTO = {
  mode: 'idle',
  storeName: '智慧收银',
  memberName: null,
  memberPoints: null,
  lines: [],
  totalPieceCount: 0,
  originalAmountFen: 0,
  totalSavedFen: 0,
  payableAmountFen: 0,
  paidAmountFen: 0,
  changeAmountFen: 0,
  lastOrderNo: null,
  vfdLedMode: 'clear',
  vfdDigitsText: '0.00',
  updatedAt: Date.now(),
};

/** 安全获取 Electron 模块（兼容 Vitest 纯 Node 环境） */
function tryGetElectron(): typeof import('electron') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron') as typeof import('electron');
    if (mod && typeof mod.BrowserWindow === 'function') {
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

/** 通过 Windows 原生命令行配置串口参数并写入二进制指令（零 C++ 编译依赖） */
function writeWindowsSerialPort(portName: string, baudRate: number, payload: Uint8Array): void {
  const cleanPort = portName.trim().toUpperCase();
  if (!/^COM\d{1,3}$/.test(cleanPort)) {
    throw new AppError({
      code: 'HARDWARE_ERROR',
      message: `无效的串口名称：${portName}（示例：COM2）`,
    });
  }
  try {
    if (process.platform === 'win32') {
      execSync(`mode ${cleanPort}: BAUD=${baudRate} PARITY=N DATA=8 STOP=1`, {
        stdio: 'ignore',
        timeout: 1500,
      });
    }
    const devPath = process.platform === 'win32' ? `\\\\.\\${cleanPort}` : `/dev/${cleanPort}`;
    const fd = fs.openSync(devPath, 'w');
    try {
      fs.writeSync(fd, payload);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    throw new AppError({
      code: 'HARDWARE_ERROR',
      message: `向串口 ${cleanPort} 发送指令失败：${err instanceof Error ? err.message : String(err)}`,
      suggestion: '请检查串口设备是否已连接，或在硬件设置中切换为“硬件模拟模式”。',
    });
  }
}

/** 从 Windows 物理串口读取单帧电子秤报文 */
function readWindowsSerialScaleFrame(portName: string, baudRate: number): string {
  const cleanPort = portName.trim().toUpperCase();
  if (!/^COM\d{1,3}$/.test(cleanPort)) {
    throw new AppError({
      code: 'HARDWARE_ERROR',
      message: `无效的电子秤串口号：${portName}（示例：COM3）`,
    });
  }
  try {
    if (process.platform === 'win32') {
      execSync(`mode ${cleanPort}: BAUD=${baudRate} PARITY=N DATA=8 STOP=1`, {
        stdio: 'ignore',
        timeout: 1500,
      });
    }
    const devPath = process.platform === 'win32' ? `\\\\.\\${cleanPort}` : `/dev/${cleanPort}`;
    const fd = fs.openSync(devPath, 'r');
    try {
      const buf = Buffer.alloc(128);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      return buf.subarray(0, bytesRead).toString('ascii');
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    throw new AppError({
      code: 'HARDWARE_ERROR',
      message: `无法从电子秤串口 ${cleanPort} 读取重量：${err instanceof Error ? err.message : String(err)}`,
      suggestion: '请确认电子秤电源与串口线已插好，若无物理电子秤可在系统设置中切换为“模拟电子秤”。',
    });
  }
}

function sendTcpBuffer(host: string, port: number, buffer: Buffer, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = new net.Socket();
    let done = false;
    const fail = (e: Error): void => {
      if (done) return;
      done = true;
      sock.destroy();
      reject(e);
    };
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => fail(new Error(`连接标签打印机 ${host}:${port} 超时`)));
    sock.on('error', fail);
    sock.connect(port, host, () => {
      sock.write(buffer, (err) => {
        if (err) return fail(err);
        done = true;
        sock.end();
        resolve();
      });
    });
  });
}

/** 安全关闭副屏客显窗口（供应用退出时调用） */
export function closeCustomerDisplayWindow(): void {
  if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
    customerDisplayWindow.destroy();
  }
  customerDisplayWindow = null;
}

export class PeripheralsService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  private readJsonSetting<T>(key: string, fallback: T): T {
    const terminalId = sessionManager.getSession()?.terminal.id ?? 0;
    const termRow = this.ctx.db
      .select()
      .from(schema.systemSetting)
      .where(
        and(
          eq(schema.systemSetting.key, key),
          eq(schema.systemSetting.scopeTerminalId, terminalId),
        ),
      )
      .get();

    const row =
      termRow ??
      this.ctx.db
        .select()
        .from(schema.systemSetting)
        .where(
          and(eq(schema.systemSetting.key, key), eq(schema.systemSetting.scopeTerminalId, 0)),
        )
        .get();

    if (!row) return fallback;
    try {
      return { ...fallback, ...(JSON.parse(row.value) as Partial<T>) };
    } catch {
      return fallback;
    }
  }

  private writeJsonSetting<T>(key: string, value: T, operatorId: number): void {
    const terminalId = sessionManager.getSession()?.terminal.id ?? 0;
    const now = Date.now();
    this.ctx.db
      .insert(schema.systemSetting)
      .values({
        key,
        scopeTerminalId: terminalId,
        value: JSON.stringify(value),
        updatedBy: operatorId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
        set: {
          value: JSON.stringify(value),
          updatedBy: operatorId,
          updatedAt: now,
        },
      })
      .run();
  }

  // ==================== 1. 双屏 LCD 客显与串口 VFD 客显 ====================

  listDisplays(): DisplayScreenInfoDTO[] {
    const electron = tryGetElectron();
    if (!electron || !electron.screen) {
      return [
        {
          index: 0,
          id: 1,
          label: '主显示器 (1920×1080)',
          bounds: { x: 0, y: 0, width: 1920, height: 1080 },
          isPrimary: true,
        },
      ];
    }

    const primaryId = electron.screen.getPrimaryDisplay().id;
    return electron.screen.getAllDisplays().map((d, idx) => ({
      index: idx,
      id: d.id,
      label: `${d.id === primaryId ? '主屏幕' : `扩展副屏 #${idx + 1}`} (${d.bounds.width}×${d.bounds.height})`,
      bounds: d.bounds,
      isPrimary: d.id === primaryId,
    }));
  }

  getCustomerDisplayConfig(skipAuth = false): CustomerDisplayConfig {
    if (!skipAuth) {
      sessionManager.requireActiveSession();
    }
    return this.readJsonSetting(KEY_CUSTOMER_DISPLAY, DEFAULT_CUSTOMER_DISPLAY_CONFIG);
  }

  updateCustomerDisplayConfig(input: UpdateCustomerDisplayConfigInput): CustomerDisplayConfig {
    const { session } = sessionManager.requirePermission('setting.hardware.manage');
    this.writeJsonSetting(KEY_CUSTOMER_DISPLAY, input, session.employee.id);

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'setting.customer_display.update',
      module: 'setting',
      targetType: 'customer_display',
      targetId: String(session.terminal.id),
      afterValue: input,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    if (input.lcdEnabled) {
      this.openCustomerDisplayWindow();
    } else {
      closeCustomerDisplayWindow();
    }
    return input;
  }

  /** 打开或聚焦独立 LCD 客显窗口（有第二屏幕时自动在副屏全屏，单屏幕时以 960×560 独立窗口展示） */
  openCustomerDisplayWindow(): { opened: boolean; fullscreenOnSecondary: boolean } {
    const electron = tryGetElectron();
    if (!electron) {
      return { opened: false, fullscreenOnSecondary: false };
    }

    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      customerDisplayWindow.show();
      customerDisplayWindow.focus();
      customerDisplayWindow.webContents.send('event:customerDisplayUpdate', latestDisplayState);
      return {
        opened: true,
        fullscreenOnSecondary: customerDisplayWindow.isFullScreen(),
      };
    }

    const cfg = this.getCustomerDisplayConfig(true);
    const displays = electron.screen.getAllDisplays();
    const primaryId = electron.screen.getPrimaryDisplay().id;

    let targetDisplay: import('electron').Display | undefined;
    if (cfg.targetDisplayIndex >= 0 && displays[cfg.targetDisplayIndex]) {
      targetDisplay = displays[cfg.targetDisplayIndex];
    } else {
      targetDisplay = displays.find((d) => d.id !== primaryId);
    }

    const onSecondary = Boolean(targetDisplay && targetDisplay.id !== primaryId);

    const win = new electron.BrowserWindow({
      x: onSecondary && targetDisplay ? targetDisplay.bounds.x + 20 : undefined,
      y: onSecondary && targetDisplay ? targetDisplay.bounds.y + 20 : undefined,
      width: onSecondary && targetDisplay ? targetDisplay.bounds.width : 960,
      height: onSecondary && targetDisplay ? targetDisplay.bounds.height : 560,
      fullscreen: onSecondary,
      autoHideMenuBar: true,
      title: '智慧收银 · 顾客显示屏 (副屏客显)',
      backgroundColor: '#0f172a',
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        spellcheck: false,
      },
    });

    customerDisplayWindow = win;
    win.on('closed', () => {
      customerDisplayWindow = null;
    });

    const devUrl = process.env['ELECTRON_RENDERER_URL'];
    if (devUrl) {
      win
        .loadURL(`${devUrl}?window=customer-display`)
        .catch((e) => logger.error('[CustomerDisplay] 加载副屏失败:', e));
    } else {
      win
        .loadFile(path.join(__dirname, '../renderer/index.html'), {
          query: { window: 'customer-display' },
        })
        .catch((e) => logger.error('[CustomerDisplay] 加载副屏文件失败:', e));
    }

    return { opened: true, fullscreenOnSecondary: onSecondary };
  }

  /** 获取当前客显快照（供副屏窗口首次挂载时拉取） */
  getCustomerDisplayState(): {
    config: CustomerDisplayConfig;
    state: CustomerDisplayStateDTO;
  } {
    const storeRow = this.ctx.db.select().from(schema.store).where(eq(schema.store.id, 1)).get();
    if (storeRow) {
      latestDisplayState = { ...latestDisplayState, storeName: storeRow.name };
    }
    return {
      config: this.getCustomerDisplayConfig(true),
      state: latestDisplayState,
    };
  }

  /** 收银前台实时推送购物车/结账找零状态到 LCD 副屏与串口 VFD 客显 */
  pushCustomerDisplayState(input: PushCustomerDisplayStateInput): CustomerDisplayStateDTO {
    const cfg = this.getCustomerDisplayConfig(true);
    const storeRow = this.ctx.db.select().from(schema.store).where(eq(schema.store.id, 1)).get();

    let vfdMode: VfdLedIndicator = 'clear';
    let vfdFen = 0;
    if (input.mode === 'settled') {
      vfdMode = input.changeAmountFen > 0 ? 'change' : 'collect';
      vfdFen = input.changeAmountFen > 0 ? input.changeAmountFen : input.paidAmountFen;
    } else if (input.mode === 'shopping' && input.lines.length > 0) {
      vfdMode = 'total';
      vfdFen = input.payableAmountFen;
    }

    const vfdEncoded = encodeVfdCustomerDisplay(vfdMode, vfdFen);

    latestDisplayState = {
      ...input,
      storeName: storeRow?.name ?? '智慧收银',
      vfdLedMode: vfdMode,
      vfdDigitsText: vfdEncoded.digitsText,
      updatedAt: Date.now(),
    };

    // 1. 推送至独立 LCD 副屏窗口
    if (cfg.lcdEnabled && (!customerDisplayWindow || customerDisplayWindow.isDestroyed())) {
      this.openCustomerDisplayWindow();
    }
    if (customerDisplayWindow && !customerDisplayWindow.isDestroyed()) {
      customerDisplayWindow.webContents.send('event:customerDisplayUpdate', latestDisplayState);
    }

    // 2. 输出至串口 VFD 客显
    if (cfg.vfdEnabled && cfg.vfdConnection === 'serial') {
      try {
        writeWindowsSerialPort(cfg.vfdPort, cfg.vfdBaudRate, vfdEncoded.rawBytes);
      } catch (vfdErr) {
        logger.warn('[VFD] 串口客显输出跳过:', vfdErr);
      }
    }

    return latestDisplayState;
  }

  // ==================== 2. 电子秤读重 ====================

  getScaleConfig(): ScaleConfig {
    sessionManager.requireActiveSession();
    return this.readJsonSetting(KEY_SCALE, DEFAULT_SCALE_CONFIG);
  }

  updateScaleConfig(input: UpdateScaleConfigInput): ScaleConfig {
    const { session } = sessionManager.requirePermission('setting.hardware.manage');
    this.writeJsonSetting(KEY_SCALE, input, session.employee.id);

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'setting.scale.update',
      module: 'setting',
      targetType: 'scale',
      targetId: String(session.terminal.id),
      afterValue: input,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });
    return input;
  }

  /** 读取当前电子秤重量（支持模拟器与大华/顶尖/托利多真实串口协议解析） */
  readScaleWeight(): ScaleReadingDTO {
    sessionManager.requireActiveSession();
    const cfg = this.readJsonSetting(KEY_SCALE, DEFAULT_SCALE_CONFIG);
    if (!cfg.enabled) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '当前终端尚未启用电子秤功能，请先在「系统设置 → 外设与客显」中开启',
      });
    }

    const parser = getScaleProtocolParser(cfg.protocol);
    const rawFrame =
      cfg.connectionType === 'simulator'
        ? parser.buildSimulatedFrame(cfg.simulatedWeightMilli, cfg.simulatedStable)
        : readWindowsSerialScaleFrame(cfg.port, cfg.baudRate);

    const parsed = parser.parseFrame(rawFrame);
    if (!parsed.ok) {
      throw new AppError({
        code: 'HARDWARE_ERROR',
        message: `电子秤报文解析失败（协议：${cfg.protocol}，原始帧：${rawFrame.trim()}）`,
        suggestion: '请检查电子秤协议型号是否与系统设置匹配。',
      });
    }
    if (parsed.overweight) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '电子秤提示超载（Overweight），请减轻称盘商品重量后重试',
      });
    }

    return {
      ok: true,
      protocol: cfg.protocol,
      connectionType: cfg.connectionType,
      weightMilli: parsed.weightMilli,
      tareMilli: parsed.tareMilli,
      stable: parsed.stable,
      overweight: parsed.overweight,
      rawFramePreview: rawFrame.replace(/\r/g, '\\r').replace(/\n/g, '\\n'),
      readAt: Date.now(),
    };
  }

  // ==================== 3. TSPL 条码标签打印机 ====================

  getLabelPrinterConfig(): LabelPrinterConfig {
    sessionManager.requireActiveSession();
    return this.readJsonSetting(KEY_LABEL_PRINTER, DEFAULT_LABEL_PRINTER_CONFIG);
  }

  updateLabelPrinterConfig(input: UpdateLabelPrinterConfigInput): LabelPrinterConfig {
    const { session } = sessionManager.requirePermission('setting.hardware.manage');
    this.writeJsonSetting(KEY_LABEL_PRINTER, input, session.employee.id);

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'setting.label_printer.update',
      module: 'setting',
      targetType: 'label_printer',
      targetId: String(session.terminal.id),
      afterValue: input,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });
    return input;
  }

  /** 生成并输出 TSPL 商品价签指令集 */
  async printTsplLabels(input: PrintTsplLabelsInput): Promise<TsplPrintResultDTO> {
    const { session } = sessionManager.requirePermission('product.print_label');
    const cfg = this.readJsonSetting(KEY_LABEL_PRINTER, DEFAULT_LABEL_PRINTER_CONFIG);

    const { tsplText, totalLabelsCount } = buildTsplLabelBatchScript(input, {
      density: cfg.density,
      speed: cfg.speed,
      gapMm: cfg.gapMm,
    });

    const gbBuf = iconv.encode(tsplText, 'gb18030');
    const appPaths = getAppPaths();
    const now = Date.now();
    const previewFile = path.join(appPaths.printPreviewDir, `label_tspl_${now}.tspl.txt`);
    fs.writeFileSync(previewFile, tsplText, 'utf-8');
    fs.writeFileSync(path.join(appPaths.printPreviewDir, `label_tspl_${now}.bin`), gbBuf);

    let status: 'success' | 'failed' = 'success';
    let errMsg: string | null = null;

    try {
      if (cfg.connectionType === 'network') {
        await sendTcpBuffer(cfg.target, cfg.port, gbBuf);
      }
    } catch (err) {
      status = 'failed';
      errMsg = err instanceof Error ? err.message : String(err);
      throw new AppError({
        code: 'HARDWARE_ERROR',
        message: `TSPL 标签打印机输出失败：${errMsg}`,
        suggestion: '请检查标签机网络连接或切换为模拟/Windows驱动模式。',
      });
    } finally {
      this.ctx.db
        .insert(schema.printLog)
        .values({
          jobType: 'label',
          refId: `TSPL_${totalLabelsCount}`,
          isReprint: 0,
          printer: `${cfg.connectionType}:${cfg.target}`,
          status,
          error: errMsg,
          operatorId: session.employee.id,
          createdAt: now,
        })
        .run();
    }

    return {
      printedLabelsCount: totalLabelsCount,
      connectionType: cfg.connectionType,
      previewTsplText: tsplText,
      savedPreviewFilePath: previewFile,
    };
  }

  // ==================== 4. Windows 开机自启动管理 ====================

  getAutoLaunch(): { openAtLogin: boolean } {
    sessionManager.requirePermission('admin.access');
    const electron = tryGetElectron();
    if (!electron || !electron.app) {
      return { openAtLogin: false };
    }
    const settings = electron.app.getLoginItemSettings();
    return { openAtLogin: Boolean(settings.openAtLogin) };
  }

  setAutoLaunch(openAtLogin: boolean): { openAtLogin: boolean } {
    const { session } = sessionManager.requirePermission('setting.business.manage');
    const electron = tryGetElectron();
    if (electron && electron.app && electron.app.isPackaged) {
      electron.app.setLoginItemSettings({ openAtLogin });
    }

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'system.auto_launch.update',
      module: 'system',
      targetType: 'auto_launch',
      targetId: 'win32',
      afterValue: { openAtLogin },
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { openAtLogin };
  }
}
