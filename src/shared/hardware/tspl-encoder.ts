/**
 * 第 9 阶段：TSPL / TSPL2 热敏不干胶条码标签打印机指令集纯函数编码器（见需求第 5.2 & 7.6 节）
 *
 * 兼容佳博 (Gprinter)、得力 (Deli)、芯烨 (Xprinter)、斑马 (Zebra TSPL 模式)、汉印等主流 203 DPI (1mm = 8 dots) 标签打印机。
 * 内置中文点阵字体指令 "TSS24.BF2" 与标准 CODE128 一维条码指令 BARCODE。
 */

import { fenToYuanString } from '../money';
import type { LabelPrinterConfig } from '../types/backup-hardware';
import type { PrintTsplLabelsInput } from '../validation/backup-hardware-schemas';

const SIZE_MM_MAP: Record<PrintTsplLabelsInput['size'], { widthMm: number; heightMm: number }> = {
  '40x30': { widthMm: 40, heightMm: 30 },
  '50x30': { widthMm: 50, heightMm: 30 },
  '60x40': { widthMm: 60, heightMm: 40 },
};

/** 转义 TSPL 双引号字符串中的引号与控制字符 */
function escapeTsplText(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim();
}

/**
 * 构建整批商品的完整 TSPL2 打印脚本（UTF-8 可读源码，主进程发送物理设备前使用 GB18030 编码）
 */
export function buildTsplLabelBatchScript(
  input: PrintTsplLabelsInput,
  printerCfg: Pick<LabelPrinterConfig, 'density' | 'speed' | 'gapMm'>,
): {
  tsplText: string;
  totalLabelsCount: number;
} {
  const { widthMm, heightMm } = SIZE_MM_MAP[input.size];
  const lines: string[] = [];
  let totalLabelsCount = 0;

  // 全局标签纸规格与感应间隙初始化头
  lines.push(`SIZE ${widthMm} mm,${heightMm} mm`);
  lines.push(`GAP ${printerCfg.gapMm} mm,0 mm`);
  lines.push(`SPEED ${printerCfg.speed}`);
  lines.push(`DENSITY ${printerCfg.density}`);
  lines.push('DIRECTION 1');
  lines.push('REFERENCE 0,0');

  const isLarge = input.size === '60x40';
  const maxNameChars = input.size === '40x30' ? 12 : input.size === '50x30' ? 15 : 18;

  for (const item of input.items) {
    const copies = Math.max(1, Math.trunc(item.copies));
    totalLabelsCount += copies;

    lines.push('CLS');
    let curY = 14;

    if (input.showStoreName && input.storeName.trim()) {
      lines.push(
        `TEXT 16,${curY},"TSS24.BF2",0,1,1,"${escapeTsplText(input.storeName.trim())} · 零售价签"`,
      );
      curY += 28;
      lines.push(`BAR 16,${curY - 4},${widthMm * 8 - 32},2`);
    }

    // 商品名称（超长截断防出界）
    const safeName = escapeTsplText(item.name).slice(0, maxNameChars);
    lines.push(`TEXT 16,${curY},"TSS24.BF2",0,1,${isLarge ? 2 : 1},"${safeName}"`);
    curY += isLarge ? 52 : 30;

    // 规格 / 单位 / 产地信息行
    const metaParts: string[] = [];
    if (input.showSpec && item.specText.trim()) metaParts.push(`规格:${item.specText.trim()}`);
    if (input.showUnit && item.unitName.trim()) metaParts.push(`单位:${item.unitName.trim()}`);
    if (input.showOrigin && item.origin.trim()) metaParts.push(`产地:${item.origin.trim()}`);

    if (metaParts.length > 0) {
      lines.push(`TEXT 16,${curY},"TSS24.BF2",0,1,1,"${escapeTsplText(metaParts.join(' '))}"`);
      curY += 28;
    }

    // 零售价（倍高倍宽醒目打印）与会员价
    const retailText = `售价 RMB ${fenToYuanString(item.retailPriceFen)}`;
    lines.push(`TEXT 16,${curY},"TSS24.BF2",0,1,2,"${retailText}"`);

    if (input.showMemberPrice && item.memberPriceFen !== null) {
      const xMember = input.size === '40x30' ? 185 : 220;
      lines.push(
        `TEXT ${xMember},${curY + 18},"TSS24.BF2",0,1,1,"会员:${fenToYuanString(item.memberPriceFen)}"`,
      );
    }
    curY += 54;

    // 一维条码（CODE128）
    const bc = escapeTsplText(item.barcode);
    if (input.showBarcode && bc && /^[\x20-\x7E]+$/.test(bc)) {
      const bcHeight = isLarge ? 56 : 40;
      const maxBottomY = heightMm * 8 - bcHeight - 24;
      const barY = Math.min(curY, Math.max(curY - 12, maxBottomY));
      lines.push(`BARCODE 16,${barY},"128",${bcHeight},1,0,2,2,"${bc}"`);
    }

    lines.push(`PRINT 1,${copies}`);
  }

  return {
    tsplText: `${lines.join('\r\n')}\r\n`,
    totalLabelsCount,
  };
}
