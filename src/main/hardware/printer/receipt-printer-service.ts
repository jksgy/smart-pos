/**
 * 小票打印驱动调度器与非阻塞异步打印队列（见需求第 7.1 节）
 *
 * 支持通道：
 * 1. simulator: 硬件模拟输出到 print-preview 目录（同时保存 .txt 可读小票与 .bin ESC/POS 原始字节流）；
 * 2. network: TCP 9100 网口直连热敏打印机发送 ESC/POS 原始字节流；
 * 3. windows_driver / windows_raw: 无头隐藏 BrowserWindow 静默驱动打印（含 SVG CODE128 条码）；
 * 队列机制保证打印慢或缺纸断连绝不阻塞收银结账事务，所有结果记录到 print_log 表。
 */

import fs from 'fs';
import net from 'net';
import path from 'path';
import { buildBarcodeSvg } from '@shared/barcode/svg';
import type { PrinterConfig } from '@shared/types/domain';
import type { SalesReceiptDTO } from '@shared/types/pos';
import { getDbContext } from '../../db/client';
import * as schema from '../../db/schema';
import { logger } from '../../utils/logger';
import { getAppPaths } from '../../utils/paths';
import { buildSalesReceiptOutput, EscPosEncoder } from './escpos-encoder';

export interface ReceiptPrintJob {
  receipt: SalesReceiptDTO;
  printerConfig: PrinterConfig;
  openDrawer: boolean;
  operatorId: number;
}

/** 通过 TCP 9100 端口向网口小票机发送 ESC/POS 二进制流 */
function sendOverTcp(host: string, port: number, buffer: Buffer, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => fail(new Error(`连接网口打印机 ${host}:${port} 超时`)));
    socket.on('error', (err) => fail(err));

    socket.connect(port, host, () => {
      socket.write(buffer, (err) => {
        if (err) return fail(err);
        settled = true;
        socket.end();
        resolve();
      });
    });
  });
}

/** 通过 Electron 隐藏窗口调用 Windows 打印驱动静默输出 */
async function sendViaWindowsDriver(
  deviceName: string,
  previewText: string,
  orderNo: string,
  paperWidth: 58 | 80,
): Promise<void> {
  // 动态尝试加载 electron BrowserWindow，确保在纯 Node 单元测试环境下不会因无 GUI 报错
  let BrowserWindowCtor: typeof import('electron').BrowserWindow | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require('electron') as typeof import('electron');
    if (electronMod && typeof electronMod.BrowserWindow === 'function') {
      BrowserWindowCtor = electronMod.BrowserWindow;
    }
  } catch {
    BrowserWindowCtor = null;
  }

  if (!BrowserWindowCtor) {
    return;
  }

  let barcodeSvg = '';
  try {
    barcodeSvg = buildBarcodeSvg(orderNo, { barHeight: 36, moduleWidth: 1.3, showText: true });
  } catch {
    barcodeSvg = '';
  }

  const widthMm = paperWidth === 58 ? '54mm' : '74mm';
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  @page { margin: 0; size: ${paperWidth}mm auto; }
  body { margin: 0; padding: 2mm; width: ${widthMm}; font-family: "SimSun", "Consolas", monospace; font-size: 11px; line-height: 1.35; color: #000; }
  pre { margin: 0; white-space: pre-wrap; word-break: break-all; font-family: inherit; }
  .bc { text-align: center; margin-top: 4px; }
</style>
</head>
<body>
  <pre>${previewText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>
  <div class="bc">${barcodeSvg}</div>
</body>
</html>`;

  const printWin = new BrowserWindowCtor({
    show: false,
    width: 340,
    height: 600,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });

  try {
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await new Promise<void>((resolve, reject) => {
      printWin.webContents.print(
        {
          silent: true,
          printBackground: false,
          deviceName: deviceName || undefined,
          margins: { marginType: 'none' },
        },
        (success, failureReason) => {
          if (!success) {
            reject(new Error(failureReason || 'Windows 打印驱动返回失败'));
          } else {
            resolve();
          }
        },
      );
    });
  } finally {
    if (!printWin.isDestroyed()) {
      printWin.close();
    }
  }
}

class ReceiptPrintQueue {
  private queue: ReceiptPrintJob[] = [];
  private processing = false;

  /**
   * 同步预生成小票排版文本（立即返回给收银界面预览），并将物理打印任务放入后台异步队列
   */
  enqueueReceipt(job: ReceiptPrintJob): { previewText: string; queued: boolean } {
    const pulse = job.openDrawer ? job.printerConfig.drawerPulseCommand : undefined;
    const { previewText } = buildSalesReceiptOutput(job.receipt, {
      paperWidth: job.printerConfig.paperWidth,
      appendDrawerPulse: pulse,
    });

    const needPrint = job.printerConfig.autoPrint && job.printerConfig.copies > 0;
    if (!needPrint && !job.openDrawer) {
      return { previewText, queued: false };
    }

    this.queue.push(job);
    void this.drainQueue();
    return { previewText, queued: true };
  }

  /** 立即执行重打小票（或单次即时打印） */
  async printImmediately(job: ReceiptPrintJob): Promise<{ previewText: string }> {
    const out = await this.executeSingleJob(job);
    return { previewText: out.previewText };
  }

  /**
   * 通用业务单据小票落盘与异步打印输出（用于退货单、交接班单、日结汇总单）
   */
  enqueueCustomSlip(params: {
    jobType: 'refund' | 'shift' | 'settlement';
    refNo: string;
    refId: string;
    isReprint: boolean;
    rawBuffer: Buffer;
    previewText: string;
    printerConfig: PrinterConfig;
    operatorId: number;
  }): void {
    void this.runCustomSlipAsync(params);
  }

  private async runCustomSlipAsync(params: {
    jobType: 'refund' | 'shift' | 'settlement';
    refNo: string;
    refId: string;
    isReprint: boolean;
    rawBuffer: Buffer;
    previewText: string;
    printerConfig: PrinterConfig;
    operatorId: number;
  }): Promise<void> {
    const paths = getAppPaths();
    fs.mkdirSync(paths.printPreviewDir, { recursive: true });

    const baseFile = path.join(
      paths.printPreviewDir,
      `${params.jobType}-${params.refNo}${params.isReprint ? '-reprint' : ''}`,
    );
    fs.writeFileSync(`${baseFile}.txt`, params.previewText, 'utf-8');
    fs.writeFileSync(`${baseFile}.bin`, params.rawBuffer);

    let status: 'success' | 'failed' = 'success';
    let errorMsg: string | null = null;

    try {
      if (params.printerConfig.autoPrint || params.isReprint) {
        if (params.printerConfig.connectionType === 'network') {
          if (!params.printerConfig.target) {
            throw new Error('未配置网口打印机 IP 地址');
          }
          await sendOverTcp(
            params.printerConfig.target,
            params.printerConfig.port || 9100,
            params.rawBuffer,
          );
        } else if (
          params.printerConfig.connectionType === 'windows_driver' ||
          params.printerConfig.connectionType === 'windows_raw'
        ) {
          await sendViaWindowsDriver(
            params.printerConfig.target,
            params.previewText,
            params.refNo,
            params.printerConfig.paperWidth,
          );
        }
      }
    } catch (err) {
      status = 'failed';
      errorMsg = err instanceof Error ? err.message : String(err);
      logger.warn(`[PrintQueue] ${params.jobType} 小票打印失败:`, err);
    }

    try {
      const ctx = getDbContext();
      ctx.db
        .insert(schema.printLog)
        .values({
          jobType: params.jobType,
          refId: params.refId,
          isReprint: params.isReprint ? 1 : 0,
          printer: `${params.printerConfig.connectionType}:${params.printerConfig.target}`,
          status,
          error: errorMsg,
          operatorId: params.operatorId,
          createdAt: Date.now(),
        })
        .run();
    } catch {
      // 测试销毁数据库后忽略
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const nextJob = this.queue.shift()!;
        await this.executeSingleJob(nextJob).catch((err) => {
          logger.warn('[PrintQueue] 打印任务失败（订单已正常落库）:', err);
        });
      }
    } finally {
      this.processing = false;
    }
  }

  private async executeSingleJob(job: ReceiptPrintJob): Promise<{ previewText: string }> {
    const { receipt, printerConfig, openDrawer, operatorId } = job;
    const paths = getAppPaths();
    fs.mkdirSync(paths.printPreviewDir, { recursive: true });

    const copies = receipt.isReprint ? 1 : Math.max(0, printerConfig.copies);
    const pulse = openDrawer ? printerConfig.drawerPulseCommand : undefined;

    const { rawBuffer, previewText } = buildSalesReceiptOutput(receipt, {
      paperWidth: printerConfig.paperWidth,
      appendDrawerPulse: pulse,
    });

    // 始终在本地留存最近小票预览文件，方便无打印机环境核对与故障排查
    const baseFile = path.join(
      paths.printPreviewDir,
      `receipt-${receipt.orderNo}${receipt.isReprint ? '-reprint' : ''}`,
    );
    fs.writeFileSync(`${baseFile}.txt`, previewText, 'utf-8');
    fs.writeFileSync(`${baseFile}.bin`, rawBuffer);

    let status: 'success' | 'failed' = 'success';
    let errorMsg: string | null = null;

    try {
      if (copies === 0 && openDrawer) {
        // 仅弹钱箱不打印小票
        const drawerOnlyBuf = new EscPosEncoder().initialize().openCashDrawer(pulse!).build();
        if (printerConfig.connectionType === 'network' && printerConfig.target) {
          await sendOverTcp(printerConfig.target, printerConfig.port || 9100, drawerOnlyBuf);
        }
      } else {
        for (let i = 0; i < copies; i++) {
          const currentBuf =
            i === 0
              ? rawBuffer
              : buildSalesReceiptOutput(receipt, { paperWidth: printerConfig.paperWidth })
                  .rawBuffer;

          if (printerConfig.connectionType === 'network') {
            if (!printerConfig.target) {
              throw new Error('未配置网口打印机 IP 地址');
            }
            await sendOverTcp(printerConfig.target, printerConfig.port || 9100, currentBuf);
          } else if (
            printerConfig.connectionType === 'windows_driver' ||
            printerConfig.connectionType === 'windows_raw'
          ) {
            await sendViaWindowsDriver(
              printerConfig.target,
              previewText,
              receipt.orderNo,
              printerConfig.paperWidth,
            );
          }
          // simulator 模式下已写入 .txt 与 .bin 文件，直接视为成功
        }
      }
    } catch (err) {
      status = 'failed';
      errorMsg = err instanceof Error ? err.message : String(err);
    }

    try {
      const ctx = getDbContext();
      ctx.db
        .insert(schema.printLog)
        .values({
          jobType: 'receipt',
          refId: receipt.orderId,
          isReprint: receipt.isReprint ? 1 : 0,
          printer: `${printerConfig.connectionType}:${printerConfig.target}`,
          status,
          error: errorMsg,
          operatorId,
          createdAt: Date.now(),
        })
        .run();
    } catch {
      // 测试销毁数据库后异步日志忽略
    }

    if (status === 'failed' && errorMsg) {
      throw new Error(errorMsg);
    }

    return { previewText };
  }
}

export const receiptPrintQueue = new ReceiptPrintQueue();
