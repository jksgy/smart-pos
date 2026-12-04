/**
 * 第 4 阶段扩展小票排版与 ESC/POS 编码器：
 * 1. 销售退货凭证小票 (RefundReceipt)
 * 2. 收银交接班对账小票 (ShiftReceipt)
 * 3. 营业日结汇总单 (DailySettlementReceipt)
 */

import { fenToYuanString, milliToQtyString } from '@shared/money';
import type {
  DailySettlementPreviewDTO,
  RefundReceiptDTO,
  RefundStockMode,
  ShiftOverviewDTO,
} from '@shared/types/refund-shift';
import { formatDateTime } from '@shared/utils/biz-date';
import {
  EscPosEncoder,
  formatCenterLine,
  formatLeftRightLines,
  wrapTextByWidth,
} from './escpos-encoder';

const STOCK_MODE_LABELS: Record<RefundStockMode, string> = {
  restock: '良品回补库存',
  damage: '残次转入报损',
  no_restock: '仅退款不回库',
};

/** 1. 生成退货小票输出 */
export function buildRefundReceiptOutput(
  receipt: RefundReceiptDTO,
  options: { paperWidth: 58 | 80; appendDrawerPulse?: number[] },
): { rawBuffer: Buffer; previewText: string } {
  const lineWidth = options.paperWidth === 58 ? 32 : 48;
  const dash = '-'.repeat(lineWidth);
  const eqLine = '='.repeat(lineWidth);

  const enc = new EscPosEncoder().initialize();
  const preview: string[] = [];

  const pushBanner = (txt: string, big = false): void => {
    enc
      .align(1)
      .bold(true)
      .size(big ? 2 : 1, big ? 2 : 1)
      .line(txt)
      .size(1, 1)
      .bold(false)
      .align(0);
    preview.push(formatCenterLine(txt, lineWidth));
  };

  const pushLine = (txt: string): void => {
    enc.line(txt);
    preview.push(txt);
  };

  if (receipt.isPractice) {
    pushBanner('*** 练习模式（非正式退货凭证） ***');
  }
  if (receipt.isReprint) {
    pushBanner('【重 打 退 货 单】');
  }
  pushBanner(receipt.storeName);
  pushBanner('【退 货 退 款 凭 证】', true);
  pushLine(eqLine);

  for (const l of formatLeftRightLines('退货单号:', receipt.refundNo, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines(
    '退货类型:',
    receipt.originOrderNo ? `按原单(${receipt.originOrderNo})` : '无原单退货',
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    `机号:${receipt.terminalCode}`,
    `操作员:${receipt.cashierName}`,
    lineWidth,
  )) {
    pushLine(l);
  }
  if (receipt.authorizerName) {
    for (const l of formatLeftRightLines('店长授权:', receipt.authorizerName, lineWidth)) {
      pushLine(l);
    }
  }
  for (const l of formatLeftRightLines(
    '库存处理:',
    STOCK_MODE_LABELS[receipt.stockMode],
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines('时间:', formatDateTime(receipt.createdAt), lineWidth)) {
    pushLine(l);
  }
  pushLine(dash);

  for (const l of formatLeftRightLines('退货商品', '退量     退额', lineWidth)) pushLine(l);
  pushLine(dash);

  for (const item of receipt.lines) {
    for (const nl of wrapTextByWidth(`${item.lineNo}.${item.name}`, lineWidth)) {
      pushLine(nl);
    }
    const qtyStr = item.isWeighted
      ? `-${milliToQtyString(item.qtyMilli, true)}kg`
      : `-${milliToQtyString(item.qtyMilli, false)}`;
    const amtStr = `-¥${fenToYuanString(item.amountFen)}`;
    for (const bl of formatLeftRightLines(`  ${item.barcode || '-'}`, `${qtyStr}  ${amtStr}`, lineWidth)) {
      pushLine(bl);
    }
  }

  pushLine(dash);

  enc.bold(true).size(1, 2);
  for (const l of formatLeftRightLines(
    '实退合计:',
    `¥${fenToYuanString(receipt.totalRefundAmountFen)}`,
    lineWidth,
  )) {
    enc.line(l);
    preview.push(l);
  }
  enc.size(1, 1).bold(false);

  for (const p of receipt.payments) {
    for (const l of formatLeftRightLines(`退款-${p.methodName}:`, `¥${fenToYuanString(p.amountFen)}`, lineWidth)) {
      pushLine(l);
    }
  }

  if (receipt.pointsDeducted > 0) {
    for (const l of formatLeftRightLines('扣回会员积分:', `-${receipt.pointsDeducted}`, lineWidth)) {
      pushLine(l);
    }
  }
  if (receipt.reason) {
    for (const rl of wrapTextByWidth(`原因: ${receipt.reason}`, lineWidth)) {
      pushLine(rl);
    }
  }

  pushLine(eqLine);
  pushLine('顾客签字: _______________');
  enc.align(1).barcodeCode128(receipt.refundNo, 48).align(0);
  preview.push(formatCenterLine(`|| ${receipt.refundNo} ||`, lineWidth));

  if (options.appendDrawerPulse && options.appendDrawerPulse.length >= 2) {
    enc.openCashDrawer(options.appendDrawerPulse);
    preview.push(formatCenterLine('[已弹开钱箱退付现金]', lineWidth));
  }

  enc.feedAndCut(4);
  return { rawBuffer: enc.build(), previewText: preview.join('\n') };
}

/** 2. 生成交接班对账小票输出 */
export function buildShiftReceiptOutput(
  overview: ShiftOverviewDTO,
  storeName: string,
  options: { paperWidth: 58 | 80; isReprint?: boolean; remark?: string },
): { rawBuffer: Buffer; previewText: string } {
  const lineWidth = options.paperWidth === 58 ? 32 : 48;
  const dash = '-'.repeat(lineWidth);
  const eqLine = '='.repeat(lineWidth);

  const enc = new EscPosEncoder().initialize();
  const preview: string[] = [];

  const pushBanner = (txt: string, big = false): void => {
    enc
      .align(1)
      .bold(true)
      .size(big ? 2 : 1, big ? 2 : 1)
      .line(txt)
      .size(1, 1)
      .bold(false)
      .align(0);
    preview.push(formatCenterLine(txt, lineWidth));
  };
  const pushLine = (txt: string): void => {
    enc.line(txt);
    preview.push(txt);
  };

  if (options.isReprint) {
    pushBanner('【重 打 交 班 单】');
  }
  pushBanner(storeName);
  pushBanner('【收 银 交 接 班 单】', true);
  pushLine(eqLine);

  for (const l of formatLeftRightLines('班次单号:', overview.shiftNo, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('营业日期:', overview.bizDate, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines(
    `机号:${overview.terminalCode}`,
    `收银员:${overview.cashierName}(${overview.cashierCode})`,
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines('上班时间:', formatDateTime(overview.startAt), lineWidth)) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    '交班时间:',
    formatDateTime(overview.endAt ?? Date.now()),
    lineWidth,
  )) {
    pushLine(l);
  }

  pushLine(dash);
  for (const l of formatLeftRightLines(
    `销售笔数: ${overview.orderCount}`,
    `销售额: ¥${fenToYuanString(overview.salesAmountFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    `退货笔数: ${overview.refundCount}`,
    `退货额: ¥${fenToYuanString(overview.refundAmountFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    '本班实收净额:',
    `¥${fenToYuanString(overview.netSalesAmountFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }

  pushLine(dash);
  pushLine('【各支付渠道收支明细】');
  for (const pm of overview.paymentSummaries) {
    const right = `收${fenToYuanString(pm.salesAmountFen)} 退${fenToYuanString(pm.refundAmountFen)} 净¥${fenToYuanString(pm.netAmountFen)}`;
    for (const l of formatLeftRightLines(pm.methodName, right, lineWidth)) {
      pushLine(l);
    }
  }

  pushLine(dash);
  pushLine('【钱箱现金清点核对】');
  for (const l of formatLeftRightLines(
    '开班备用金:',
    `¥${fenToYuanString(overview.openingCashFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    '+ 现金销售净入:',
    `¥${fenToYuanString(overview.cashSalesFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }
  for (const l of formatLeftRightLines(
    '- 现金退货支出:',
    `¥${fenToYuanString(overview.cashRefundFen)}`,
    lineWidth,
  )) {
    pushLine(l);
  }

  enc.bold(true);
  for (const l of formatLeftRightLines(
    '= 应有现金:',
    `¥${fenToYuanString(overview.expectedCashFen)}`,
    lineWidth,
  )) {
    enc.line(l);
    preview.push(l);
  }
  const counted = overview.countedCashFen ?? overview.expectedCashFen;
  const diff = overview.cashDiffFen ?? 0;
  for (const l of formatLeftRightLines('实点清点现金:', `¥${fenToYuanString(counted)}`, lineWidth)) {
    enc.line(l);
    preview.push(l);
  }
  const diffLabel = diff === 0 ? '平账(¥0.00)' : diff > 0 ? `长款(+¥${fenToYuanString(diff)})` : `短款(${fenToYuanString(diff, true)})`;
  for (const l of formatLeftRightLines('长短款结果:', diffLabel, lineWidth)) {
    enc.line(l);
    preview.push(l);
  }
  enc.bold(false);

  if (options.remark) {
    for (const rl of wrapTextByWidth(`备注: ${options.remark}`, lineWidth)) pushLine(rl);
  }

  pushLine(eqLine);
  pushLine('交班收银员签字: _______________');
  pushLine('接班/店长核对:  _______________');

  enc.feedAndCut(4);
  return { rawBuffer: enc.build(), previewText: preview.join('\n') };
}

/** 3. 生成营业日结汇总单输出 */
export function buildDailySettlementReceiptOutput(
  data: DailySettlementPreviewDTO,
  storeName: string,
  operatorName: string,
  paperWidth: 58 | 80,
): { rawBuffer: Buffer; previewText: string } {
  const lineWidth = paperWidth === 58 ? 32 : 48;
  const dash = '-'.repeat(lineWidth);
  const eqLine = '='.repeat(lineWidth);

  const enc = new EscPosEncoder().initialize();
  const preview: string[] = [];

  const pushBanner = (txt: string, big = false): void => {
    enc
      .align(1)
      .bold(true)
      .size(big ? 2 : 1, big ? 2 : 1)
      .line(txt)
      .size(1, 1)
      .bold(false)
      .align(0);
    preview.push(formatCenterLine(txt, lineWidth));
  };
  const pushLine = (txt: string): void => {
    enc.line(txt);
    preview.push(txt);
  };

  pushBanner(storeName);
  pushBanner('【营 业 日 结 汇 总 单】', true);
  pushLine(eqLine);

  for (const l of formatLeftRightLines('营业日期:', `${data.bizDate} (已锁单)`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('汇总班次数:', `${data.closedShiftCount} 班`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('日结操作人:', operatorName, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('日结时间:', formatDateTime(Date.now()), lineWidth)) pushLine(l);
  pushLine(dash);

  for (const l of formatLeftRightLines('全天销售单数:', `${data.orderCount} 单`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('销售收款总额:', `¥${fenToYuanString(data.salesAmountFen)}`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('退货退款总额:', `-¥${fenToYuanString(data.refundAmountFen)}`, lineWidth)) pushLine(l);
  enc.bold(true);
  for (const l of formatLeftRightLines('全天营业净额:', `¥${fenToYuanString(data.netAmountFen)}`, lineWidth)) {
    enc.line(l);
    preview.push(l);
  }
  enc.bold(false);
  for (const l of formatLeftRightLines('全天优惠减免:', `¥${fenToYuanString(data.discountAmountFen)}`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('抹零合计:', `¥${fenToYuanString(data.roundingAmountFen)}`, lineWidth)) pushLine(l);
  for (const l of formatLeftRightLines('全天现金长短款:', fenToYuanString(data.cashDiffFen, true), lineWidth)) pushLine(l);

  pushLine(dash);
  pushLine('【全天支付渠道净额汇总】');
  for (const pm of data.paymentSummaries) {
    for (const l of formatLeftRightLines(pm.methodName, `¥${fenToYuanString(pm.netAmountFen)}`, lineWidth)) {
      pushLine(l);
    }
  }

  pushLine(eqLine);
  pushLine('店长/店主签字: _______________');

  enc.feedAndCut(4);
  return { rawBuffer: enc.build(), previewText: preview.join('\n') };
}
