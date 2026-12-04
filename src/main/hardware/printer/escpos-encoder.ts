/**
 * 自研 ESC/POS 热敏小票指令编码器与 58mm/80mm 中英文混排排版引擎
 *
 * 严格实现需求第 7.1 & 7.2 节：
 * - 中文 GB18030/GBK 编码；
 * - 支持初始化、左中右对齐、加粗、倍高倍宽、CODE128 订单条码、走纸切纸、钱箱脉冲；
 * - 58mm 每行 32 半角字符、80mm 每行 48 半角字符，中文占 2 半角字符，商品名超长自动折行对齐；
 * - 同时产出真实二进制 Buffer（用于 9100 网口/串口/RAW 直打）和可视化纯文本（用于预览与 HTML 兜底打印）。
 */

import iconv from 'iconv-lite';
import { fenToYuanString, milliToQtyString } from '@shared/money';
import type { SalesReceiptDTO } from '@shared/types/pos';
import { formatDateTime } from '@shared/utils/biz-date';

/** 计算单字符在热敏纸上的半角宽度：ASCII 占 1，汉字与全角符号占 2 */
export function charWidth(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  return cp > 0xff ? 2 : 1;
}

/** 计算字符串在热敏纸上的总半角宽度 */
export function strDisplayWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += charWidth(ch);
  }
  return w;
}

/** 按最大半角宽度自动折行（不截断半个汉字） */
export function wrapTextByWidth(text: string, maxWidth: number): string[] {
  if (!text) return [''];
  const lines: string[] = [];
  let cur = '';
  let curWidth = 0;

  for (const ch of text) {
    const cw = charWidth(ch);
    if (curWidth + cw > maxWidth && cur.length > 0) {
      lines.push(cur);
      cur = ch;
      curWidth = cw;
    } else {
      cur += ch;
      curWidth += cw;
    }
  }
  if (cur.length > 0) {
    lines.push(cur);
  }
  return lines;
}

/** 左右两端对齐单行（若左侧过长则自动先折行，末行与右侧对齐） */
export function formatLeftRightLines(left: string, right: string, lineWidth: number): string[] {
  const rw = strDisplayWidth(right);
  const maxFirstLineLeft = Math.max(8, lineWidth - rw - 2);
  const wrappedLeft = wrapTextByWidth(left, lineWidth);

  if (wrappedLeft.length === 1 && strDisplayWidth(wrappedLeft[0]!) <= maxFirstLineLeft) {
    const lw = strDisplayWidth(wrappedLeft[0]!);
    return [`${wrappedLeft[0]}${' '.repeat(lineWidth - lw - rw)}${right}`];
  }

  const last = wrappedLeft[wrappedLeft.length - 1]!;
  const lastWidth = strDisplayWidth(last);
  if (lastWidth + 1 + rw <= lineWidth) {
    wrappedLeft[wrappedLeft.length - 1] = `${last}${' '.repeat(lineWidth - lastWidth - rw)}${right}`;
    return wrappedLeft;
  }

  return [...wrappedLeft, `${' '.repeat(Math.max(0, lineWidth - rw))}${right}`];
}

/** 居中单行排版 */
export function formatCenterLine(text: string, lineWidth: number): string {
  const w = strDisplayWidth(text);
  if (w >= lineWidth) return text;
  const pad = Math.floor((lineWidth - w) / 2);
  return `${' '.repeat(pad)}${text}`;
}

/** 底层 ESC/POS 字节流构建器 */
export class EscPosEncoder {
  private chunks: Buffer[] = [];

  /** 初始化打印机并开启汉字模式 */
  initialize(): this {
    // ESC @ (初始化) + FS & (进入汉字模式)
    this.chunks.push(Buffer.from([0x1b, 0x40, 0x1c, 0x26]));
    return this;
  }

  /** 对齐方式：0 左对齐，1 居中，2 右对齐 */
  align(mode: 0 | 1 | 2): this {
    this.chunks.push(Buffer.from([0x1b, 0x61, mode]));
    return this;
  }

  /** 加粗开关 */
  bold(enabled: boolean): this {
    this.chunks.push(Buffer.from([0x1b, 0x45, enabled ? 1 : 0]));
    return this;
  }

  /** 字符宽高倍率：1 为正常，2 为倍宽或倍高 */
  size(widthMul: 1 | 2, heightMul: 1 | 2): this {
    const n = ((widthMul - 1) << 4) | (heightMul - 1);
    this.chunks.push(Buffer.from([0x1d, 0x21, n]));
    return this;
  }

  /** 写入一行 GB18030 中文文本并换行 */
  line(text = ''): this {
    if (text) {
      this.chunks.push(iconv.encode(text, 'gb18030'));
    }
    this.chunks.push(Buffer.from([0x0a]));
    return this;
  }

  /** 打印订单号 CODE128-B 条码（供退货或查单直接扫描） */
  barcodeCode128(code: string, heightDots = 64): this {
    const clean = code.replace(/[^\x20-\x7e]/g, '');
    if (!clean) return this;
    // 设置条码高度 GS h n、宽度 GS w 2、HRI 字符打印在下方 GS H 2
    this.chunks.push(Buffer.from([0x1d, 0x68, heightDots, 0x1d, 0x77, 0x02, 0x1d, 0x48, 0x02]));
    // GS k 73 len "{B" + 内容 (CODE128 子集 B)
    const payload = Buffer.from(`{B${clean}`, 'ascii');
    this.chunks.push(Buffer.from([0x1d, 0x6b, 73, payload.length]));
    this.chunks.push(payload);
    this.chunks.push(Buffer.from([0x0a]));
    return this;
  }

  /** 走纸并半切纸 (GS V 66 n) */
  feedAndCut(feedLines = 3): this {
    this.chunks.push(Buffer.from([0x1d, 0x56, 0x42, feedLines]));
    return this;
  }

  /** 追加钱箱脉冲指令（默认 ESC p 0 25 250） */
  openCashDrawer(pulseBytes: readonly number[]): this {
    this.chunks.push(Buffer.from(pulseBytes));
    return this;
  }

  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

/**
 * 将销售小票 DTO 渲染为热敏打印机 ESC/POS 二进制流与等宽预览文本
 */
export function buildSalesReceiptOutput(
  receipt: SalesReceiptDTO,
  options: {
    paperWidth: 58 | 80;
    appendDrawerPulse?: number[];
  },
): { rawBuffer: Buffer; previewText: string } {
  const lineWidth = options.paperWidth === 58 ? 32 : 48;
  const dash = '-'.repeat(lineWidth);
  const eqLine = '='.repeat(lineWidth);

  const enc = new EscPosEncoder().initialize();
  const previewLines: string[] = [];

  const pushCenteredBanner = (txt: string, doubleSize = false): void => {
    enc.align(1).bold(true).size(doubleSize ? 2 : 1, doubleSize ? 2 : 1).line(txt).size(1, 1).bold(false).align(0);
    previewLines.push(formatCenterLine(txt, lineWidth));
  };

  const pushPlain = (txt: string): void => {
    enc.line(txt);
    previewLines.push(txt);
  };

  // 1. 练习模式水印 / 重打小票标识 / 店铺抬头
  if (receipt.isPractice) {
    pushCenteredBanner('*** 练习/培训模式（非正式凭证） ***');
  }
  if (receipt.isReprint) {
    pushCenteredBanner('【重 打 小 票】');
  }
  pushCenteredBanner(receipt.storeName, true);
  pushPlain(eqLine);

  // 2. 单号、机号、收银员、时间
  for (const l of formatLeftRightLines('单号:', receipt.orderNo, lineWidth)) pushPlain(l);
  for (const l of formatLeftRightLines(
    `机号:${receipt.terminalCode}`,
    `收银员:${receipt.cashierName}(${receipt.cashierCode})`,
    lineWidth,
  )) {
    pushPlain(l);
  }
  for (const l of formatLeftRightLines('时间:', formatDateTime(receipt.createdAt), lineWidth)) {
    pushPlain(l);
  }
  pushPlain(dash);

  // 3. 商品明细表头与逐行折行排版
  for (const l of formatLeftRightLines('商品名称', '单价   数量    小计', lineWidth)) {
    pushPlain(l);
  }
  pushPlain(dash);

  for (const item of receipt.lines) {
    const titlePrefix = item.isGift ? '[赠]' : '';
    const specSuffix = item.specText ? `(${item.specText})` : '';
    const fullName = `${item.lineNo}.${titlePrefix}${item.name}${specSuffix}`;

    for (const nl of wrapTextByWidth(fullName, lineWidth)) {
      pushPlain(nl);
    }

    const qtyStr = item.isWeighted
      ? `${milliToQtyString(item.qtyMilli, true)}kg`
      : `x${milliToQtyString(item.qtyMilli, false)}`;
    const priceStr = fenToYuanString(item.unitPriceFen);
    const subStr = fenToYuanString(item.amountFen);
    const rightCols = `${priceStr}  ${qtyStr}  ${subStr}`;

    for (const bl of formatLeftRightLines(`  ${item.barcode}`, rightCols, lineWidth)) {
      pushPlain(bl);
    }
  }

  pushPlain(dash);

  // 4. 件数、原价合计、优惠明细、抹零与应付大字
  for (const l of formatLeftRightLines(
    `件数合计: ${receipt.displayPieceCount}`,
    `原价: ¥${fenToYuanString(receipt.originalAmountFen)}`,
    lineWidth,
  )) {
    pushPlain(l);
  }

  for (const disc of receipt.discounts) {
    for (const l of formatLeftRightLines(
      `优惠-${disc.name}:`,
      `-¥${fenToYuanString(disc.amountFen)}`,
      lineWidth,
    )) {
      pushPlain(l);
    }
  }

  enc.bold(true).size(1, 2);
  for (const l of formatLeftRightLines(
    '应收合计:',
    `¥${fenToYuanString(receipt.payableAmountFen)}`,
    lineWidth,
  )) {
    enc.line(l);
    previewLines.push(l);
  }
  enc.size(1, 1).bold(false);

  // 5. 支付明细与找零
  for (const pay of receipt.payments) {
    const label =
      pay.tenderedAmountFen && pay.tenderedAmountFen > pay.amountFen
        ? `${pay.methodName}(实收¥${fenToYuanString(pay.tenderedAmountFen)})`
        : pay.methodName;
    for (const l of formatLeftRightLines(label, `¥${fenToYuanString(pay.amountFen)}`, lineWidth)) {
      pushPlain(l);
    }
  }

  if (receipt.changeAmountFen > 0) {
    enc.bold(true);
    for (const l of formatLeftRightLines(
      '现金找零:',
      `¥${fenToYuanString(receipt.changeAmountFen)}`,
      lineWidth,
    )) {
      enc.line(l);
      previewLines.push(l);
    }
    enc.bold(false);
  }

  // 6. 会员积分信息
  if (receipt.memberInfo) {
    pushPlain(dash);
    for (const l of formatLeftRightLines(
      `会员: ${receipt.memberInfo.name}`,
      receipt.memberInfo.cardNo,
      lineWidth,
    )) {
      pushPlain(l);
    }
    for (const l of formatLeftRightLines(
      `本单积分: +${receipt.memberInfo.pointsEarned}`,
      `可用积分: ${receipt.memberInfo.pointsAfter}`,
      lineWidth,
    )) {
      pushPlain(l);
    }
  }

  // 7. 订单条码与门店页脚
  pushPlain(eqLine);
  enc.align(1).barcodeCode128(receipt.orderNo, 56).align(0);
  previewLines.push(formatCenterLine(`|| ${receipt.orderNo} ||`, lineWidth));

  if (receipt.storePhone) {
    pushPlain(formatCenterLine(`电话: ${receipt.storePhone}`, lineWidth));
  }
  if (receipt.storeAddress) {
    for (const al of wrapTextByWidth(`地址: ${receipt.storeAddress}`, lineWidth)) {
      pushPlain(formatCenterLine(al, lineWidth));
    }
  }
  if (receipt.receiptFooter) {
    for (const fl of wrapTextByWidth(receipt.receiptFooter, lineWidth)) {
      pushPlain(formatCenterLine(fl, lineWidth));
    }
  }

  if (options.appendDrawerPulse && options.appendDrawerPulse.length >= 2) {
    enc.openCashDrawer(options.appendDrawerPulse);
    previewLines.push(formatCenterLine('[已触发钱箱脉冲指令]', lineWidth));
  }

  enc.feedAndCut(4);
  return {
    rawBuffer: enc.build(),
    previewText: previewLines.join('\n'),
  };
}
