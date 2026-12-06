/**
 * 收银购物车纯函数计价、促销引擎调度、优惠分摊、优惠券核销、抹零与组合支付找零引擎（前后端 100% 共用）
 *
 * 核心铁律：
 * 1. 全程整数“分”与“千分位”运算，零浮点数；
 * 2. 五层清晰计价顺序：
 *    ① 行手工锁价（赠品 / 手工改单价 / 手工单品折）
 *    ② 商品/组合级促销 & 档案会员价/等级折协同择优 + 可叠加单品促销
 *    ③ 范围/整单满减与满折促销（按比例分摊到命中行）
 *    ④ 收银员整单手工折扣 / 整单议价（按比例分摊到可折行）
 *    ⑤ 代金券/优惠券抵扣（门槛校验 + 按比例分摊到剩余金额行） + 整单抹零；
 * 3. 所有跨行优惠均使用 allocateDiscount 按金额比例分摊，尾差归入金额最大行，保证 Σ行成交额 === 抹零前总额，且任意行成交额 ≥ 0；
 * 4. 组合支付校验保证 Σ各支付净入账额 === 订单最终应收额（现金净入账 = 现金实收 - 找零）。
 */

import { AppError } from '../errors';
import {
  allocateDiscount,
  applyDiscountBp,
  applyRounding,
  bpToFoldString,
  calcLineAmount,
  divRound,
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
import { buildLineBaseStates, runPromotionEngine } from './promotion-engine';

/**
 * 计算购物车全部行金额、促销与会员优惠、优惠券抵扣、行分摊与抹零结果（纯函数，无副作用）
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
      promoDiscountFen: 0,
      memberDiscountFen: 0,
      manualDiscountFen: 0,
      couponDiscountFen: 0,
      beforeRoundingFen: 0,
      roundingAmountFen: 0,
      payableAmountFen: 0,
      totalSavedFen: 0,
      discounts: [],
      promoHints: [],
    };
  }

  const baseStates = buildLineBaseStates(lines, member);
  const n = lines.length;

  let totalItemManualSavedFen = 0;
  const itemManualLineAllocs: Array<{ lineNo: number; amountFen: number }> = [];

  // 第一阶段：计算行手工锁价（赠品 / 单品改价 / 单品手工折扣）后的初始行金额
  const manualStage = baseStates.map((st, idx) => {
    const line = st.input;
    const originalAmountFen = st.originalAmountFen;
    let unitAfterManual = line.retailPriceFen;
    let amtAfterManual = originalAmountFen;
    let manualLabel = '';
    let isManuallyLocked = false;

    if (line.isGift) {
      isManuallyLocked = true;
      unitAfterManual = 0;
      amtAfterManual = 0;
      manualLabel = '赠品';
    } else if (line.manualUnitPriceFen !== null) {
      isManuallyLocked = true;
      unitAfterManual = line.manualUnitPriceFen;
      amtAfterManual = calcLineAmount(line.manualUnitPriceFen, line.qtyMilli);
      if (line.manualDiscountBp !== null && line.manualDiscountBp < 10000) {
        unitAfterManual = applyDiscountBp(unitAfterManual, line.manualDiscountBp);
        amtAfterManual = applyDiscountBp(amtAfterManual, line.manualDiscountBp);
        manualLabel = `改价+${bpToFoldString(line.manualDiscountBp)}`;
      } else {
        manualLabel = '单品改价';
      }
    } else if (line.manualDiscountBp !== null && line.manualDiscountBp < 10000) {
      isManuallyLocked = true;
      unitAfterManual = applyDiscountBp(line.retailPriceFen, line.manualDiscountBp);
      amtAfterManual = applyDiscountBp(originalAmountFen, line.manualDiscountBp);
      manualLabel = bpToFoldString(line.manualDiscountBp);
    }

    const manualSaved = Math.max(0, originalAmountFen - amtAfterManual);
    if (manualSaved > 0) {
      totalItemManualSavedFen += manualSaved;
      itemManualLineAllocs.push({ lineNo: idx + 1, amountFen: manualSaved });
    }

    return {
      isManuallyLocked,
      unitAfterManual,
      amtAfterManual,
      manualSaved,
      manualLabel,
    };
  });

  // 第二阶段：运行促销引擎（第 1 层商品/组合促销 + 档案会员优惠比价 + 第 2 层范围满减/满折分摊）
  const promoOut = runPromotionEngine({
    baseStates,
    initialLineAmountsFen: manualStage.map((m) => m.amtAfterManual),
    member,
    promotions: options.promotions ?? [],
    nowMs: options.nowMs,
    conflictResolution: options.conflictResolution,
    memberPromoUsedQtyMap: options.memberPromoUsedQtyMap,
  });

  // 汇总第一、二阶段后的行级直接小计与已分摊的满减/满折金额
  const tempLines = baseStates.map((st, idx) => {
    const ms = manualStage[idx]!;
    const itemPromoSave = promoOut.itemPromoDiscountsByLine[idx] ?? 0;
    const memberSave = promoOut.memberDiscountsByLine[idx] ?? 0;
    const poolPromoAlloc = promoOut.orderPoolPromoAllocsByLine[idx] ?? 0;

    // 行级直接优惠 = 手工行减免 + 档案会员优惠 + 第 1 层单品/组合促销减免
    const lineDiscountFen = ms.manualSaved + memberSave + itemPromoSave;
    const subtotalAfterLineDiscountFen = Math.max(0, st.originalAmountFen - lineDiscountFen);

    let effectiveUnitPriceFen = st.input.retailPriceFen;
    if (ms.isManuallyLocked) {
      effectiveUnitPriceFen = ms.unitAfterManual;
    } else if (itemPromoSave > 0) {
      effectiveUnitPriceFen =
        st.input.qtyMilli > 0
          ? divRound(subtotalAfterLineDiscountFen * 1000, st.input.qtyMilli)
          : 0;
    } else if (memberSave > 0) {
      effectiveUnitPriceFen = st.archiveMemberUnitFen;
    }

    const lineDiscountLabel = ms.isManuallyLocked
      ? ms.manualLabel
      : (promoOut.itemLayerLabelsByLine[idx] ?? '');

    // 扣除第 2 层范围满减/满折分摊后的行剩余金额
    const runningAfterPoolPromoFen = Math.max(0, subtotalAfterLineDiscountFen - poolPromoAlloc);

    return {
      input: st.input,
      lineNo: st.lineNo,
      effectiveUnitPriceFen,
      originalAmountFen: st.originalAmountFen,
      lineDiscountFen,
      lineDiscountLabel,
      subtotalAfterLineDiscountFen,
      poolPromoAllocFen: poolPromoAlloc,
      runningFen: runningAfterPoolPromoFen,
    };
  });

  // 第三阶段：计算收银员整单手工折扣或整单议价，并按当前剩余金额比例分摊到行
  let orderManualDiscountFen = 0;
  let orderManualDiscountName = '';

  const eligibleManualBases = tempLines.map((tl) => {
    if (tl.input.isGift || tl.runningFen <= 0) return 0;
    if (orderAdjustment.mode === 'discount_bp' && !tl.input.allowDiscount) return 0;
    return tl.runningFen;
  });

  const eligibleManualSum = eligibleManualBases.reduce((s, v) => s + v, 0);
  const allRunningSumBeforeManual = tempLines.reduce((s, tl) => s + tl.runningFen, 0);

  if (
    orderAdjustment.mode === 'discount_bp' &&
    orderAdjustment.discountBp !== undefined &&
    orderAdjustment.discountBp < 10000 &&
    eligibleManualSum > 0
  ) {
    const afterDisc = applyDiscountBp(eligibleManualSum, orderAdjustment.discountBp);
    orderManualDiscountFen = Math.max(0, eligibleManualSum - afterDisc);
    orderManualDiscountName = `整单${bpToFoldString(orderAdjustment.discountBp)}`;
  } else if (
    orderAdjustment.mode === 'bargain_amount' &&
    orderAdjustment.bargainAmountFen !== undefined &&
    eligibleManualSum > 0
  ) {
    const target = Math.max(0, orderAdjustment.bargainAmountFen);
    if (target < allRunningSumBeforeManual) {
      orderManualDiscountFen = Math.min(eligibleManualSum, allRunningSumBeforeManual - target);
      orderManualDiscountName = '整单议价减免';
    }
  }

  const manualOrderAllocArr =
    orderManualDiscountFen > 0
      ? allocateDiscount(eligibleManualBases, orderManualDiscountFen)
      : new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const alloc = Math.min(tempLines[i]!.runningFen, manualOrderAllocArr[i] ?? 0);
    manualOrderAllocArr[i] = alloc;
    tempLines[i]!.runningFen -= alloc;
  }

  // 第四阶段：代金券 / 优惠券门槛校验与按剩余行金额比例分摊
  const couponAllocArr = new Array<number>(n).fill(0);
  const couponDiscountItems: CartDiscountItem[] = [];
  let totalCouponDiscountFen = 0;

  const appliedCoupons = options.appliedCoupons ?? [];
  // 用券门槛以用券前整单剩余小计为准（亦允许满原价或满折后价，此处采用促销折后实付基数，防薅羊毛倒贴）
  const subtotalBeforeCouponsFen = tempLines.reduce((s, tl) => s + tl.runningFen, 0);

  const seenCouponCodes = new Set<string>();
  for (const cp of appliedCoupons) {
    const codeKey = cp.code.trim().toUpperCase();
    if (!codeKey || seenCouponCodes.has(codeKey)) continue;
    seenCouponCodes.add(codeKey);

    if (subtotalBeforeCouponsFen < cp.minAmountFen) {
      // 未达最低消费门槛时自动不生效（不报错中断扫码，一旦顾客继续加购达标即自动恢复抵扣）
      continue;
    }

    const currentRemainSum = tempLines.reduce((s, tl) => s + tl.runningFen, 0);
    if (currentRemainSum <= 0) break;

    const deductFen = Math.min(currentRemainSum, Math.max(0, cp.faceAmountFen));
    if (deductFen <= 0) continue;

    const cpBases = tempLines.map((tl) => (tl.runningFen > 0 ? tl.runningFen : 0));
    const cpAllocs = allocateDiscount(cpBases, deductFen);
    const lineAllocs: Array<{ lineNo: number; amountFen: number }> = [];

    for (let i = 0; i < n; i++) {
      const a = Math.min(tempLines[i]!.runningFen, cpAllocs[i] ?? 0);
      if (a > 0) {
        tempLines[i]!.runningFen -= a;
        couponAllocArr[i] = (couponAllocArr[i] ?? 0) + a;
        lineAllocs.push({ lineNo: i + 1, amountFen: a });
      }
    }

    const actualDeduct = lineAllocs.reduce((s, l) => s + l.amountFen, 0);
    if (actualDeduct > 0) {
      totalCouponDiscountFen += actualDeduct;
      couponDiscountItems.push({
        sourceType: 'coupon',
        couponId: cp.couponId,
        couponCode: cp.code,
        name: cp.name || `代金券(${cp.code})`,
        amountFen: actualDeduct,
        lineAllocs,
      });
    }
  }

  // 第五阶段：组装最终各行成交明细与整单抹零
  const calculatedLines: CartCalculatedLine[] = tempLines.map((tl, idx) => {
    const allocDiscountFen =
      tl.poolPromoAllocFen + (manualOrderAllocArr[idx] ?? 0) + (couponAllocArr[idx] ?? 0);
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

  const originalAmountFen = calculatedLines.reduce((s, l) => s + l.originalAmountFen, 0);
  const beforeRoundingFen = calculatedLines.reduce((s, l) => s + l.finalAmountFen, 0);
  const { payableFen, roundingFen } = applyRounding(beforeRoundingFen, options.roundingMode);

  const totalQtyMilli = calculatedLines.reduce((s, l) => s + l.qtyMilli, 0);
  const displayPieceCount = calculatedLines.reduce(
    (s, l) => s + (l.itemType === 'weighted' ? 1 : Math.max(1, Math.round(l.qtyMilli / 1000))),
    0,
  );

  const discounts: CartDiscountItem[] = [];

  // 1. 促销活动优惠明细
  for (const pd of promoOut.promoDiscountItems) {
    discounts.push(pd);
  }

  // 2. 会员价与会员等级优惠
  if (promoOut.totalMemberDiscountFen > 0) {
    const memberLineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    promoOut.memberDiscountsByLine.forEach((amt, idx) => {
      if (amt > 0) memberLineAllocs.push({ lineNo: idx + 1, amountFen: amt });
    });
    discounts.push({
      sourceType: 'member',
      name: member ? `会员优惠(${member.levelName})` : '会员优惠',
      amountFen: promoOut.totalMemberDiscountFen,
      lineAllocs: memberLineAllocs,
    });
  }

  // 3. 单品手工改价/折扣/赠品
  if (totalItemManualSavedFen > 0) {
    discounts.push({
      sourceType: 'manual_item',
      name: '单品改价/折扣/赠品',
      amountFen: totalItemManualSavedFen,
      lineAllocs: itemManualLineAllocs,
    });
  }

  // 4. 整单手工折扣/议价
  const actualOrderManualFen = manualOrderAllocArr.reduce((s, v) => s + v, 0);
  if (actualOrderManualFen > 0) {
    const manualOrderLineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    manualOrderAllocArr.forEach((amt, idx) => {
      if (amt > 0) manualOrderLineAllocs.push({ lineNo: idx + 1, amountFen: amt });
    });
    discounts.push({
      sourceType: 'manual_order',
      name: orderManualDiscountName,
      amountFen: actualOrderManualFen,
      lineAllocs: manualOrderLineAllocs,
    });
  }

  // 5. 代金券/优惠券抵扣
  for (const cd of couponDiscountItems) {
    discounts.push(cd);
  }

  // 6. 抹零优惠
  if (roundingFen > 0) {
    discounts.push({
      sourceType: 'rounding',
      name: '抹零优惠',
      amountFen: roundingFen,
    });
  }

  const manualDiscountFen = totalItemManualSavedFen + actualOrderManualFen;
  const totalSavedFen =
    promoOut.totalPromoDiscountFen +
    promoOut.totalMemberDiscountFen +
    manualDiscountFen +
    totalCouponDiscountFen +
    (roundingFen > 0 ? roundingFen : 0);

  return {
    lines: calculatedLines,
    lineCount: calculatedLines.length,
    totalQtyMilli,
    displayPieceCount,
    originalAmountFen,
    promoDiscountFen: promoOut.totalPromoDiscountFen,
    memberDiscountFen: promoOut.totalMemberDiscountFen,
    manualDiscountFen,
    couponDiscountFen: totalCouponDiscountFen,
    beforeRoundingFen,
    roundingAmountFen: roundingFen,
    payableAmountFen: payableFen,
    totalSavedFen,
    discounts,
    promoHints: promoOut.promoHints,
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
  // 全赠品或全额优惠券抵扣后的 0 元订单特殊处理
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
