/**
 * 收银购物车纯函数计价、优惠分摊、抹零与组合支付找零引擎（前后端 100% 共用）
 *
 * 核心铁律：
 * 1. 全程整数“分”与“千分位”运算，零浮点数；
 * 2. 会员价与会员等级折扣自动取对顾客最优惠的一项；
 * 3. 整单折扣 / 整单议价使用 allocateDiscount 按比例分摊到行，尾差归入金额最大行，保证 Σ行成交额 = 抹零前总额；
 * 4. 组合支付校验保证 Σ各支付净入账额 = 订单最终应收额（现金净入账 = 现金实收 - 找零）。
 */

import { AppError } from '../errors';
import {
  allocateDiscount,
  applyDiscountBp,
  applyRounding,
  bpToFoldString,
  calcLineAmount,
  fenToYuanString,
} from '../money';
import type {
  CalculateCartOptions,
  CartCalculatedLine,
  CartCalculationResult,
  CartDiscountItem,
  CartLineInput,
  CartMemberSnapshot,
  OrderLevelManualAdjustment,
  PayMethodDTO,
  PaymentLineInput,
  ValidatedPaymentPlan,
} from '../types/pos';

/**
 * 计算购物车全部行金额、优惠明细、行分摊与抹零结果（纯函数，无副作用）
 */
export function calculateCart(
  lines: readonly CartLineInput[],
  member: CartMemberSnapshot | null,
  orderAdjustment: OrderLevelManualAdjustment,
  options: CalculateCartOptions,
): CartCalculationResult {
  if (lines.length === 0) {
    return {
      lines: [],
      lineCount: 0,
      totalQtyMilli: 0,
      displayPieceCount: 0,
      originalAmountFen: 0,
      memberDiscountFen: 0,
      manualDiscountFen: 0,
      beforeRoundingFen: 0,
      roundingAmountFen: 0,
      payableAmountFen: 0,
      totalSavedFen: 0,
      discounts: [],
    };
  }

  let totalMemberSavedFen = 0;
  let totalItemManualSavedFen = 0;

  // 第一阶段：计算每一行的原价小计与行级优惠后小计
  const tempLines = lines.map((line, idx) => {
    const useFixedWeightAmt =
      line.itemType === 'weighted' &&
      line.fixedWeightedAmountFen !== null &&
      line.manualUnitPriceFen === null;

    let originalAmountFen = useFixedWeightAmt
      ? line.fixedWeightedAmountFen!
      : calcLineAmount(line.retailPriceFen, line.qtyMilli);

    let effectiveUnitPriceFen = line.retailPriceFen;
    let subtotalAfterLine = originalAmountFen;
    let lineDiscountLabel = '';
    let isMemberDiscountLine = false;

    if (line.isGift) {
      // 1. 赠品：金额归零，全额记入行手工优惠
      effectiveUnitPriceFen = 0;
      subtotalAfterLine = 0;
      lineDiscountLabel = '赠品';
      totalItemManualSavedFen += originalAmountFen;
    } else if (line.manualUnitPriceFen !== null) {
      // 2. 手工单品改价
      effectiveUnitPriceFen = line.manualUnitPriceFen;
      subtotalAfterLine = calcLineAmount(line.manualUnitPriceFen, line.qtyMilli);
      // 若手工将单价改得高于原零售价，则把原价基准同步抬升，避免产生负优惠
      if (subtotalAfterLine > originalAmountFen) {
        originalAmountFen = subtotalAfterLine;
      }
      if (line.manualDiscountBp !== null && line.manualDiscountBp < 10000) {
        effectiveUnitPriceFen = applyDiscountBp(effectiveUnitPriceFen, line.manualDiscountBp);
        subtotalAfterLine = applyDiscountBp(subtotalAfterLine, line.manualDiscountBp);
        lineDiscountLabel = `改价+${bpToFoldString(line.manualDiscountBp)}`;
      } else {
        lineDiscountLabel = '单品改价';
      }
      totalItemManualSavedFen += originalAmountFen - subtotalAfterLine;
    } else if (line.manualDiscountBp !== null && line.manualDiscountBp < 10000) {
      // 3. 手工单品折扣
      effectiveUnitPriceFen = applyDiscountBp(line.retailPriceFen, line.manualDiscountBp);
      subtotalAfterLine = applyDiscountBp(originalAmountFen, line.manualDiscountBp);
      lineDiscountLabel = bpToFoldString(line.manualDiscountBp);
      totalItemManualSavedFen += originalAmountFen - subtotalAfterLine;
    } else if (member) {
      // 4. 会员价 vs 会员等级折扣：自动取对顾客最优惠方案
      let bestPrice = subtotalAfterLine;
      let bestUnit = effectiveUnitPriceFen;
      let bestLabel = '';

      if (
        member.useMemberPrice &&
        line.memberPriceFen !== null &&
        line.memberPriceFen < line.retailPriceFen
      ) {
        const mpAmt = calcLineAmount(line.memberPriceFen, line.qtyMilli);
        if (mpAmt < bestPrice) {
          bestPrice = mpAmt;
          bestUnit = line.memberPriceFen;
          bestLabel = '会员价';
        }
      }

      if (line.allowDiscount && member.discountBp < 10000) {
        const discAmt = applyDiscountBp(originalAmountFen, member.discountBp);
        if (discAmt < bestPrice) {
          bestPrice = discAmt;
          bestUnit = applyDiscountBp(line.retailPriceFen, member.discountBp);
          bestLabel = `${member.levelName}${bpToFoldString(member.discountBp)}`;
        }
      }

      if (bestPrice < subtotalAfterLine) {
        totalMemberSavedFen += subtotalAfterLine - bestPrice;
        subtotalAfterLine = bestPrice;
        effectiveUnitPriceFen = bestUnit;
        lineDiscountLabel = bestLabel;
        isMemberDiscountLine = true;
      }
    }

    const lineDiscountFen = originalAmountFen - subtotalAfterLine;

    return {
      input: line,
      lineNo: idx + 1,
      effectiveUnitPriceFen,
      originalAmountFen,
      lineDiscountFen,
      lineDiscountLabel,
      isMemberDiscountLine,
      subtotalAfterLineDiscountFen: subtotalAfterLine,
    };
  });

  // 第二阶段：计算整单手工折扣或整单议价，并按金额比例分摊到行
  let orderManualDiscountFen = 0;
  let orderManualDiscountName = '';

  const eligibleBases = tempLines.map((tl) => {
    if (tl.input.isGift || tl.subtotalAfterLineDiscountFen <= 0) return 0;
    if (orderAdjustment.mode === 'discount_bp' && !tl.input.allowDiscount) return 0;
    return tl.subtotalAfterLineDiscountFen;
  });

  const eligibleSum = eligibleBases.reduce((s, v) => s + v, 0);
  const allSubtotalSum = tempLines.reduce((s, tl) => s + tl.subtotalAfterLineDiscountFen, 0);

  if (
    orderAdjustment.mode === 'discount_bp' &&
    orderAdjustment.discountBp !== undefined &&
    orderAdjustment.discountBp < 10000 &&
    eligibleSum > 0
  ) {
    const afterDisc = applyDiscountBp(eligibleSum, orderAdjustment.discountBp);
    orderManualDiscountFen = Math.max(0, eligibleSum - afterDisc);
    orderManualDiscountName = `整单${bpToFoldString(orderAdjustment.discountBp)}`;
  } else if (
    orderAdjustment.mode === 'bargain_amount' &&
    orderAdjustment.bargainAmountFen !== undefined &&
    eligibleSum > 0
  ) {
    const target = Math.max(0, orderAdjustment.bargainAmountFen);
    if (target < allSubtotalSum) {
      orderManualDiscountFen = Math.min(eligibleSum, allSubtotalSum - target);
      orderManualDiscountName = '整单议价减免';
    }
  }

  const allocatedArr =
    orderManualDiscountFen > 0
      ? allocateDiscount(eligibleBases, orderManualDiscountFen)
      : tempLines.map(() => 0);

  const calculatedLines: CartCalculatedLine[] = tempLines.map((tl, idx) => {
    const allocDiscountFen = allocatedArr[idx] ?? 0;
    const finalAmountFen = tl.subtotalAfterLineDiscountFen - allocDiscountFen;
    return {
      ...tl.input,
      lineNo: tl.lineNo,
      effectiveUnitPriceFen: tl.effectiveUnitPriceFen,
      originalAmountFen: tl.originalAmountFen,
      lineDiscountFen: tl.lineDiscountFen,
      lineDiscountLabel: tl.lineDiscountLabel,
      subtotalAfterLineDiscountFen: tl.subtotalAfterLineDiscountFen,
      allocDiscountFen,
      finalAmountFen,
    };
  });

  // 第三阶段：汇总与整单抹零
  const originalAmountFen = calculatedLines.reduce((s, l) => s + l.originalAmountFen, 0);
  const beforeRoundingFen = calculatedLines.reduce((s, l) => s + l.finalAmountFen, 0);
  const { payableFen, roundingFen } = applyRounding(beforeRoundingFen, options.roundingMode);

  const totalQtyMilli = calculatedLines.reduce((s, l) => s + l.qtyMilli, 0);
  const displayPieceCount = calculatedLines.reduce(
    (s, l) => s + (l.itemType === 'weighted' ? 1 : Math.max(1, Math.round(l.qtyMilli / 1000))),
    0,
  );

  const discounts: CartDiscountItem[] = [];
  if (totalMemberSavedFen > 0) {
    discounts.push({
      sourceType: 'member',
      name: member ? `会员优惠(${member.levelName})` : '会员优惠',
      amountFen: totalMemberSavedFen,
    });
  }
  if (totalItemManualSavedFen > 0) {
    discounts.push({
      sourceType: 'manual_item',
      name: '单品改价/折扣/赠品',
      amountFen: totalItemManualSavedFen,
    });
  }
  if (orderManualDiscountFen > 0) {
    discounts.push({
      sourceType: 'manual_order',
      name: orderManualDiscountName,
      amountFen: orderManualDiscountFen,
    });
  }
  if (roundingFen > 0) {
    discounts.push({
      sourceType: 'rounding',
      name: '抹零优惠',
      amountFen: roundingFen,
    });
  }

  const manualDiscountFen = totalItemManualSavedFen + orderManualDiscountFen;
  const totalSavedFen =
    totalMemberSavedFen + manualDiscountFen + (roundingFen > 0 ? roundingFen : 0);

  return {
    lines: calculatedLines,
    lineCount: calculatedLines.length,
    totalQtyMilli,
    displayPieceCount,
    originalAmountFen,
    memberDiscountFen: totalMemberSavedFen,
    manualDiscountFen,
    beforeRoundingFen,
    roundingAmountFen: roundingFen,
    payableAmountFen: payableFen,
    totalSavedFen,
    discounts,
  };
}

/**
 * 校验单品或组合支付明细并精确计算找零与各渠道净入账额
 */
export function validatePaymentsAndCalcChange(
  payableAmountFen: number,
  payments: readonly PaymentLineInput[],
  methodDefs: readonly PayMethodDTO[],
): ValidatedPaymentPlan {
  // 全赠品 0 元订单特殊处理
  if (payableAmountFen === 0) {
    return {
      items: [
        {
          payMethod: payments[0]?.payMethod ?? 'cash',
          amountFen: 0,
          tenderedAmountFen: 0,
          refNo: '',
        },
      ],
      paidTotalTenderedFen: 0,
      changeAmountFen: 0,
      hasCash: false,
    };
  }

  const validPayments = payments.filter((p) => p.tenderedAmountFen > 0);
  if (validPayments.length === 0) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: '请录入收款金额',
      suggestion: '实收金额不能为 0。',
    });
  }

  const methodMap = new Map(methodDefs.map((m) => [m.code, m]));

  let cashTenderedSum = 0;
  let nonCashSum = 0;

  for (const p of validPayments) {
    if (!Number.isSafeInteger(p.tenderedAmountFen) || p.tenderedAmountFen < 0) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '支付金额格式不合法',
      });
    }
    const def = methodMap.get(p.payMethod);
    if (!def) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: `不支持的支付方式：${p.payMethod}`,
      });
    }
    if (def.allowChange || def.kind === 'cash') {
      cashTenderedSum += p.tenderedAmountFen;
    } else {
      nonCashSum += p.tenderedAmountFen;
    }
  }

  if (nonCashSum > payableAmountFen) {
    throw new AppError({
      code: 'BUSINESS_RULE_VIOLATION',
      message: '微信/支付宝/银行卡等非现金收款金额不能大于应收总额',
      suggestion: '非现金方式不支持找零，请核对各渠道收款金额。',
    });
  }

  const paidTotalTenderedFen = nonCashSum + cashTenderedSum;
  if (paidTotalTenderedFen < payableAmountFen) {
    const shortFen = payableAmountFen - paidTotalTenderedFen;
    throw new AppError({
      code: 'BUSINESS_RULE_VIOLATION',
      message: `实收金额不足，还差 ${fenToYuanString(shortFen, true)}`,
      suggestion: '请补齐差额或添加第二种组合支付方式。',
    });
  }

  const changeAmountFen = paidTotalTenderedFen - payableAmountFen;
  if (changeAmountFen > 0 && cashTenderedSum < changeAmountFen) {
    throw new AppError({
      code: 'BUSINESS_RULE_VIOLATION',
      message: '找零金额超出现金实收部分',
    });
  }

  // 将找零从现金支付行扣除，确保 Σ amountFen === payableAmountFen
  let remainingChangeToDeduct = changeAmountFen;
  const normalizedItems = validPayments.map((p) => {
    const def = methodMap.get(p.payMethod)!;
    const isCash = def.allowChange || def.kind === 'cash';
    let netAmount = p.tenderedAmountFen;
    if (isCash && remainingChangeToDeduct > 0) {
      const deduct = Math.min(netAmount, remainingChangeToDeduct);
      netAmount -= deduct;
      remainingChangeToDeduct -= deduct;
    }
    return {
      payMethod: p.payMethod,
      amountFen: netAmount,
      tenderedAmountFen: p.tenderedAmountFen,
      refNo: p.refNo?.trim() ?? '',
    };
  });

  return {
    items: normalizedItems,
    paidTotalTenderedFen,
    changeAmountFen,
    hasCash: cashTenderedSum > 0,
  };
}
