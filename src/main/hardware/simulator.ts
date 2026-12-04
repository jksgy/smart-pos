/**
 * 硬件设备统一抽象接口（见需求第 7 节）
 *
 * 所有小票打印机、钱箱、电子秤、客显、标签打印机均面向接口编程，
 * 开发与无外设环境下默认启用 Simulator 实现，输出小票文本预览并落盘保存。
 */

import fs from 'fs';
import path from 'path';
import type { PrinterConfig, StoreInfo } from '@shared/types/domain';
import { formatDateTime } from '@shared/utils/biz-date';

export interface ReceiptTestPayload {
  store: StoreInfo;
  terminalCode: string;
  terminalName: string;
  operatorName: string;
  printerConfig: PrinterConfig;
}

export interface PrintOutputResult {
  previewText: string;
  filePath: string;
}

export interface IPrinter {
  readonly name: string;
  printTestReceipt(payload: ReceiptTestPayload): Promise<PrintOutputResult>;
}

export interface ICashDrawer {
  openDrawer(pulseCommand: number[]): Promise<{ openedAt: number; previewText: string }>;
}

/** 计算中英文混排字符串在小票热敏纸上的半角字符显示宽度（ASCII 占 1，中文/全角占 2） */
export function getDisplayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0xff ? 2 : 1;
  }
  return width;
}

/** 在小票指定行宽（58mm=32, 80mm=48）内居中排版 */
export function centerReceiptLine(text: string, lineWidth: number): string {
  const w = getDisplayWidth(text);
  if (w >= lineWidth) return text;
  const leftPad = Math.floor((lineWidth - w) / 2);
  return `${' '.repeat(leftPad)}${text}`;
}

/** 左右两端对齐排版（如：左侧项目名，右侧金额） */
export function lrReceiptLine(left: string, right: string, lineWidth: number): string {
  const lw = getDisplayWidth(left);
  const rw = getDisplayWidth(right);
  const spaces = Math.max(1, lineWidth - lw - rw);
  return `${left}${' '.repeat(spaces)}${right}`;
}

/** 硬件模拟器：将小票与钱箱指令输出为可视化文本文件并返给界面预览 */
export class SimulatorHardware implements IPrinter, ICashDrawer {
  public readonly name = '硬件模拟器';

  constructor(private readonly outputDir: string) {}

  async printTestReceipt(payload: ReceiptTestPayload): Promise<PrintOutputResult> {
    const lineWidth = payload.printerConfig.paperWidth === 58 ? 32 : 48;
    const divider = '-'.repeat(lineWidth);
    const doubleDivider = '='.repeat(lineWidth);
    const now = Date.now();

    const lines: string[] = [
      centerReceiptLine(payload.store.name, lineWidth),
      centerReceiptLine('【打印机联机测试小票】', lineWidth),
      doubleDivider,
      lrReceiptLine('收银机:', `${payload.terminalCode} (${payload.terminalName})`, lineWidth),
      lrReceiptLine('操作员:', payload.operatorName, lineWidth),
      lrReceiptLine('纸张规格:', `${payload.printerConfig.paperWidth}mm (${lineWidth}字符)`, lineWidth),
      lrReceiptLine('连接模式:', payload.printerConfig.connectionType, lineWidth),
      lrReceiptLine('测试时间:', formatDateTime(now), lineWidth),
      divider,
      lrReceiptLine('品名', '数量    小计', lineWidth),
      divider,
      '可口可乐 汽水 500ml',
      lrReceiptLine('  6901939621257', 'x2     ¥7.00', lineWidth),
      '红富士苹果（称重）',
      lrReceiptLine('  10001', '1.250kg ¥14.95', lineWidth),
      divider,
      lrReceiptLine('合计件数: 3', '应收: ¥21.95', lineWidth),
      doubleDivider,
      centerReceiptLine(payload.store.receiptFooter || '谢谢惠顾，欢迎下次光临！', lineWidth),
      centerReceiptLine('[模拟切纸指令 GS V 1]', lineWidth),
    ];

    const previewText = lines.join('\n');
    fs.mkdirSync(this.outputDir, { recursive: true });
    const filePath = path.join(this.outputDir, `test-receipt-${now}.txt`);
    fs.writeFileSync(filePath, previewText, 'utf-8');

    return { previewText, filePath };
  }

  async openDrawer(pulseCommand: number[]): Promise<{ openedAt: number; previewText: string }> {
    const openedAt = Date.now();
    const hexStr = pulseCommand.map((b) => `0x${b.toString(16).padStart(2, '0').toUpperCase()}`).join(' ');
    const previewText = `[${formatDateTime(openedAt)}] 已发送钱箱脉冲指令 (${hexStr}) -> 钱箱已弹开`;
    fs.mkdirSync(this.outputDir, { recursive: true });
    const logFile = path.join(this.outputDir, 'cash-drawer-events.log');
    fs.appendFileSync(logFile, `${previewText}\n`, 'utf-8');
    return { openedAt, previewText };
  }
}
