/**
 * 第 7 阶段：纯函数促销规则计价与最优解决策引擎（前后端 100% 共用，零数据库/IO 副作用）
 *
 * 核心能力：
 * 1. 时间维度过滤：status='active'、起止时间戳、Asia/Shanghai 星期位掩码（周一=1..周日=64）、每日多时段区间（支持跨零点如 22:00~02:00）；
 * 2. 适用对象过滤：所有人(all) / 仅会员(member) / 指定会员等级列表(levels)；
 * 3. 适用商品范围过滤：排除优先（exclude_sku / exclude_brand / exclude_category 含子孙分类），再判包含（all / sku / brand / category 含子孙分类）；
 * 4. 限购配额控制：同时支持每单限购(limitPerOrderMilli)与每会员活动期内累计限购(limitPerMemberMilli)，超限部分自动按正常价结算；
 * 5. 第 1 层（商品/组合级促销）：special_price / item_discount / member_price / nth_discount / buy_gift(同款&指定赠品) / n_for_price / bundle_price；
 *    - 互斥(exclusive)促销与商品档案会员价/等级折扣协同择优（best_saving 自动取顾客最省钱组合，或 priority 按优先级）；
 *    - 可叠加(stackable)促销按 priority 升序折上叠加；
 * 6. 第 2 层（范围/整单满额满件促销）：full_reduce（阶梯满减 & 每满减封顶）与 full_discount（满额/满件阶梯打折），
 *    同样支持 exclusive 择优与 stackable 叠加，并通过 allocateDiscount 按行金额比例精确分摊（尾差归最大行，0 元下限保护）；
 * 7. 实时生成收银台凑单与买赠领赠品提醒（PromoHintDTO）。
 */

import {
  allocateDiscount,
  applyDiscountBp,
  bpToFoldString,
  calcLineAmount,
  divRound,
  fenToYuanString,
} from '../money';
import type { CartDiscountItem, CartLineInput, CartMemberSnapshot } from '../types/pos';
import type {
  ConflictResolutionMode,
  PromoHintDTO,
  PromotionDefDTO,
  PromotionRuleDTO,
  TimeRangeTuple,
} from '../types/promotion';
import { getShanghaiParts } from '../utils/biz-date';

/** 解析 "HH:mm" 为自 00:00 起的分钟数 [0, 1439] */
export function parseHhMmMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 判断当前分钟数是否落在任一每日时段区间内（支持跨午夜时段如 ["22:00", "02:00"]） */
export function isWithinTimeRanges(currentMinutes: number, ranges: readonly TimeRangeTuple[]): boolean {
  if (ranges.length === 0) return true;
  for (const [startStr, endStr] of ranges) {
    const s = parseHhMmMinutes(startStr);
    const e = parseHhMmMinutes(endStr);
    if (s === null || e === null) continue;
    if (s <= e) {
      if (currentMinutes >= s && currentMinutes <= e) return true;
    } else {
      // 跨零点时段（例如 22:00 ~ 次日 02:00）
      if (currentMinutes >= s || currentMinutes <= e) return true;
    }
  }
  return false;
}

/** 计算指定时间戳在 Asia/Shanghai 时区下的星期位掩码（周一=1, 周二=2, ..., 周六=32, 周日=64）与当日分钟数 */
export function getShanghaiWeekdayBitAndMinutes(timestampMs: number): {
  weekdayBit: number;
  minutesOfDay: number;
} {
  const p = getShanghaiParts(timestampMs);
  const utcDay = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(); // 0=周日, 1=周一..6=周六
  const dayIdx = utcDay === 0 ? 6 : utcDay - 1;
  return {
    weekdayBit: 1 << dayIdx,
    minutesOfDay: p.hour * 60 + p.minute,
  };
}

/** 判断促销活动在当前时间与当前顾客身份下是否具备生效资格 */
export function isPromotionEligibleContext(
  promo: PromotionDefDTO,
  member: CartMemberSnapshot | null,
  nowMs?: number,
): boolean {
  if (promo.status !== 'active') return false;
  if (promo.rules.length === 0 || promo.scopes.length === 0) return false;

  // 1. 时间窗口校验（当显式传入正整数时间戳时执行严格时间/星期/时段校验）
  if (nowMs !== undefined && nowMs > 0) {
    if (promo.startAt !== null && nowMs < promo.startAt) return false;
    if (promo.endAt !== null && nowMs > promo.endAt) return false;

    const { weekdayBit, minutesOfDay } = getShanghaiWeekdayBitAndMinutes(nowMs);
    if ((promo.weekdays & weekdayBit) === 0) return false;
    if (promo.timeRanges.length > 0 && !isWithinTimeRanges(minutesOfDay, promo.timeRanges)) {
      return false;
    }
  }

  // 2. 会员对象资格校验
  if (promo.targetType === 'member') {
    if (!member) return false;
  } else if (promo.targetType === 'levels') {
    if (!member) return false;
    if (!promo.targetLevelIds.includes(member.levelId)) return false;
  }

  return true;
}

/** 判断购物车某商品行是否命中促销活动的适用商品范围（手工锁价/赠品行自动隔离） */
export function isLineInPromotionScope(line: CartLineInput, promo: PromotionDefDTO): boolean {
  if (line.isGift || line.manualUnitPriceFen !== null || line.manualDiscountBp !== null) {
    return false;
  }
  // 临时无码商品与服务费除非范围是全场(all)，否则无法命中分类/品牌/SKU 范围
  const hasExplicitSku =
    line.skuId !== null && promo.scopes.some((s) => s.scopeType === 'sku' && s.refId === line.skuId);

  // 折扣类活动（单品折/满折）若非直接指定该 SKU，则尊重商品的 allowDiscount 开关
  if (
    !line.allowDiscount &&
    !hasExplicitSku &&
    (promo.type === 'item_discount' || promo.type === 'full_discount')
  ) {
    return false;
  }

  // 1. 排除规则优先（命中任一排除项直接出局）
  const exCatSet = promo.expandedExcludeCategoryIds
    ? new Set(promo.expandedExcludeCategoryIds)
    : null;

  for (const s of promo.scopes) {
    if (s.scopeType === 'exclude_sku' && line.skuId !== null && s.refId === line.skuId) {
      return false;
    }
    if (s.scopeType === 'exclude_brand' && line.brandId !== null && s.refId === line.brandId) {
      return false;
    }
    if (s.scopeType === 'exclude_category' && line.categoryId !== null) {
      if (s.refId === line.categoryId || (exCatSet && exCatSet.has(line.categoryId))) {
        return false;
      }
    }
  }

  // 2. 包含规则判定
  const inCatSet = promo.expandedIncludeCategoryIds
    ? new Set(promo.expandedIncludeCategoryIds)
    : null;

  for (const s of promo.scopes) {
    if (s.scopeType === 'all') return true;
    if (s.scopeType === 'sku' && line.skuId !== null && s.refId === line.skuId) return true;
    if (s.scopeType === 'brand' && line.brandId !== null && s.refId === line.brandId) return true;
    if (s.scopeType === 'category' && line.categoryId !== null) {
      if (s.refId === line.categoryId || (inCatSet && inCatSet.has(line.categoryId))) {
        return true;
      }
    }
  }

  return false;
}

/** 计算当前订单对该促销剩余可享受的数量配额（千分位，null 代表无限制） */
function computeRemainingPromoQuotaMilli(
  promo: PromotionDefDTO,
  member: CartMemberSnapshot | null,
  memberPromoUsedQtyMap?: Readonly<Record<number, number>>,
): number | null {
  let quota: number | null = promo.limitPerOrderMilli ?? null;

  if (promo.limitPerMemberMilli !== null) {
    if (!member) {
      // 设置了每会员限购但未绑定会员时：降级按每会员单次上限限制本单数量
      quota = quota === null ? promo.limitPerMemberMilli : Math.min(quota, promo.limitPerMemberMilli);
    } else {
      const used = memberPromoUsedQtyMap?.[promo.id] ?? 0;
      const remMember = Math.max(0, promo.limitPerMemberMilli - used);
      quota = quota === null ? remMember : Math.min(quota, remMember);
    }
  }

  return quota;
}

const ITEM_LEVEL_TYPES = new Set<PromotionDefDTO['type']>([
  'special_price',
  'item_discount',
  'member_price',
  'nth_discount',
  'buy_gift',
  'bundle_price',
  'n_for_price',
]);

const ORDER_POOL_TYPES = new Set<PromotionDefDTO['type']>(['full_reduce', 'full_discount']);

/** 单条候选促销在当前基准上的评估结果 */
interface EvaluatedPromoPlan {
  promo: PromotionDefDTO;
  /** 各行减免金额（数组长度 === lines.length） */
  lineDiscountsFen: number[];
  /** 涉及/占用的商品行下标（用于互斥冲突检测） */
  touchedLineIndices: number[];
  totalSavedFen: number;
  label: string;
  hints: PromoHintDTO[];
}

/** 内部行基准状态 */
export interface LineBaseState {
  input: CartLineInput;
  lineNo: number;
  originalAmountFen: number;
  /** 若未被手工锁价且绑定了会员，单纯使用档案会员价/等级折扣可省多少钱 */
  archiveMemberSaveFen: number;
  archiveMemberUnitFen: number;
  archiveMemberLabel: string;
}

/** 计算单行基础原价与档案自带会员优惠基准 */
export function buildLineBaseStates(
  lines: readonly CartLineInput[],
  member: CartMemberSnapshot | null,
): LineBaseState[] {
  return lines.map((line, idx) => {
    const useFixedWeightAmt =
      line.itemType === 'weighted' &&
      line.fixedWeightedAmountFen !== null &&
      line.manualUnitPriceFen === null;

    let originalAmountFen = useFixedWeightAmt
      ? line.fixedWeightedAmountFen!
      : calcLineAmount(line.retailPriceFen, line.qtyMilli);

    if (!line.isGift && line.manualUnitPriceFen !== null) {
      const manualSub = calcLineAmount(line.manualUnitPriceFen, line.qtyMilli);
      if (manualSub > originalAmountFen) {
        originalAmountFen = manualSub;
      }
    }

    let archiveMemberSaveFen = 0;
    let archiveMemberUnitFen = line.retailPriceFen;
    let archiveMemberLabel = '';

    const isManuallyLocked =
      line.isGift || line.manualUnitPriceFen !== null || line.manualDiscountBp !== null;

    if (!isManuallyLocked && member) {
      let bestAmt = originalAmountFen;
      let bestUnit = line.retailPriceFen;
      let bestLbl = '';

      if (
        member.useMemberPrice &&
        line.memberPriceFen !== null &&
        line.memberPriceFen < line.retailPriceFen
      ) {
        const mpAmt = calcLineAmount(line.memberPriceFen, line.qtyMilli);
        if (mpAmt < bestAmt) {
          bestAmt = mpAmt;
          bestUnit = line.memberPriceFen;
          bestLbl = '会员价';
        }
      }

      if (line.allowDiscount && member.discountBp < 10000) {
        const discAmt = applyDiscountBp(originalAmountFen, member.discountBp);
        if (discAmt < bestAmt) {
          bestAmt = discAmt;
          bestUnit = applyDiscountBp(line.retailPriceFen, member.discountBp);
          bestLbl = `${member.levelName}${bpToFoldString(member.discountBp)}`;
        }
      }

      if (bestAmt < originalAmountFen) {
        archiveMemberSaveFen = originalAmountFen - bestAmt;
        archiveMemberUnitFen = bestUnit;
        archiveMemberLabel = bestLbl;
      }
    }

    return {
      input: line,
      lineNo: idx + 1,
      originalAmountFen,
      archiveMemberSaveFen,
      archiveMemberUnitFen,
      archiveMemberLabel,
    };
  });
}

/** 评估单个第 1 层（商品/组合级）促销在给定行当前小计上的减免方案 */
function evaluateItemLevelPromo(
  promo: PromotionDefDTO,
  baseStates: readonly LineBaseState[],
  currentLineAmountsFen: readonly number[],
  quotaMilli: number | null,
): EvaluatedPromoPlan {
  const n = baseStates.length;
  const lineDiscountsFen = new Array<number>(n).fill(0);
  const hints: PromoHintDTO[] = [];
  const label = promo.printName.trim() || promo.name;

  if (quotaMilli !== null && quotaMilli <= 0) {
    return {
      promo,
      lineDiscountsFen,
      touchedLineIndices: [],
      totalSavedFen: 0,
      label,
      hints,
    };
  }

  const rule: PromotionRuleDTO | undefined = promo.rules[0];
  if (!rule) {
    return { promo, lineDiscountsFen, touchedLineIndices: [], totalSavedFen: 0, label, hints };
  }

  // 获取某行当前等效单件价格（整数分）
  const getEffectiveUnitPrice = (idx: number): number => {
    const st = baseStates[idx]!;
    const curAmt = currentLineAmountsFen[idx]!;
    if (st.input.qtyMilli <= 0) return 0;
    return divRound(curAmt * 1000, st.input.qtyMilli);
  };

  if (
    promo.type === 'special_price' ||
    promo.type === 'item_discount' ||
    promo.type === 'member_price'
  ) {
    let remQuota = quotaMilli;
    for (let i = 0; i < n; i++) {
      const st = baseStates[i]!;
      const curAmt = currentLineAmountsFen[i]!;
      if (curAmt <= 0 || !isLineInPromotionScope(st.input, promo)) continue;
      if (remQuota !== null && remQuota <= 0) break;

      const usableMilli = remQuota === null ? st.input.qtyMilli : Math.min(st.input.qtyMilli, remQuota);
      if (usableMilli <= 0) continue;

      const unitBase = getEffectiveUnitPrice(i);
      const portionBaseAmt =
        usableMilli === st.input.qtyMilli ? curAmt : Math.min(curAmt, calcLineAmount(unitBase, usableMilli));

      let saved = 0;
      if (rule.specialPriceFen !== null && rule.specialPriceFen >= 0) {
        const promoSub = calcLineAmount(rule.specialPriceFen, usableMilli);
        if (promoSub < portionBaseAmt) {
          saved = portionBaseAmt - promoSub;
        }
      }
      if (rule.discountBp !== null && rule.discountBp < 10000) {
        const discSub = applyDiscountBp(portionBaseAmt, rule.discountBp);
        const candSave = Math.max(0, portionBaseAmt - discSub);
        if (candSave > saved) {
          saved = candSave;
        }
      }

      if (saved > 0) {
        lineDiscountsFen[i] = Math.min(curAmt, saved);
        if (remQuota !== null) {
          remQuota -= usableMilli;
        }
      }
    }
  } else if (promo.type === 'nth_discount') {
    // 展开池内计件商品为虚拟单件（1000 千分位 = 1 件）
    interface UnitSlot {
      lineIdx: number;
      unitPriceFen: number;
    }
    const slots: UnitSlot[] = [];
    let remQuota = quotaMilli;

    for (let i = 0; i < n; i++) {
      const st = baseStates[i]!;
      const curAmt = currentLineAmountsFen[i]!;
      if (curAmt <= 0 || st.input.itemType === 'weighted' || !isLineInPromotionScope(st.input, promo)) {
        continue;
      }
      const totalPieces = Math.floor(st.input.qtyMilli / 1000);
      const allowedPieces =
        remQuota === null ? totalPieces : Math.min(totalPieces, Math.floor(remQuota / 1000));
      if (allowedPieces <= 0) continue;

      const unitPrice = getEffectiveUnitPrice(i);
      for (let k = 0; k < allowedPieces; k++) {
        slots.push({ lineIdx: i, unitPriceFen: unitPrice });
      }
      if (remQuota !== null) {
        remQuota -= allowedPieces * 1000;
      }
    }

    const nth = Math.max(2, Math.floor((rule.thresholdQtyMilli ?? 2000) / 1000));
    if (slots.length > 0 && slots.length < nth && nth - slots.length === 1) {
      hints.push({
        promotionId: promo.id,
        promotionName: promo.name,
        kind: 'upsell',
        message: `再买 1 件活动商品即可享「${label}」`,
      });
    }

    if (slots.length >= nth) {
      // 按单价从高到低排列，每 nth 件一组，优惠作用于组内最后一件（单价较低者）
      slots.sort((a, b) => b.unitPriceFen - a.unitPriceFen);
      const rawGroups = Math.floor(slots.length / nth);
      const maxGroups = rule.repeatable
        ? rule.extra?.maxRepeats
          ? Math.min(rawGroups, rule.extra.maxRepeats)
          : rawGroups
        : Math.min(1, rawGroups);

      for (let g = 0; g < maxGroups; g++) {
        const targetSlot = slots[(g + 1) * nth - 1]!;
        let slotSave = 0;
        if (rule.specialPriceFen !== null && rule.specialPriceFen >= 0) {
          slotSave = Math.max(0, targetSlot.unitPriceFen - rule.specialPriceFen);
        } else if (rule.discountBp !== null && rule.discountBp < 10000) {
          slotSave = Math.max(
            0,
            targetSlot.unitPriceFen - applyDiscountBp(targetSlot.unitPriceFen, rule.discountBp),
          );
        }
        if (slotSave > 0) {
          lineDiscountsFen[targetSlot.lineIdx] =
            (lineDiscountsFen[targetSlot.lineIdx] ?? 0) + slotSave;
        }
      }
    }
  } else if (promo.type === 'buy_gift') {
    const buyPieces = Math.max(1, Math.floor((rule.thresholdQtyMilli ?? 1000) / 1000));
    const giftPieces = Math.max(1, Math.floor((rule.giftQtyMilli ?? 1000) / 1000));

    interface UnitSlot {
      lineIdx: number;
      unitPriceFen: number;
    }
    const slots: UnitSlot[] = [];
    let remQuota = quotaMilli;

    for (let i = 0; i < n; i++) {
      const st = baseStates[i]!;
      const curAmt = currentLineAmountsFen[i]!;
      if (curAmt <= 0 || st.input.itemType === 'weighted' || !isLineInPromotionScope(st.input, promo)) {
        continue;
      }
      const totalPieces = Math.floor(st.input.qtyMilli / 1000);
      const allowedPieces =
        remQuota === null ? totalPieces : Math.min(totalPieces, Math.floor(remQuota / 1000));
      if (allowedPieces <= 0) continue;

      const unitPrice = getEffectiveUnitPrice(i);
      for (let k = 0; k < allowedPieces; k++) {
        slots.push({ lineIdx: i, unitPriceFen: unitPrice });
      }
      if (remQuota !== null) {
        remQuota -= allowedPieces * 1000;
      }
    }

    if (rule.giftSkuId === null) {
      // 同款/同池买 N 送 M：每 (buyPieces + giftPieces) 件免其中最便宜的 giftPieces 件
      const groupSize = buyPieces + giftPieces;
      if (slots.length >= buyPieces && slots.length < groupSize) {
        const diff = groupSize - slots.length;
        hints.push({
          promotionId: promo.id,
          promotionName: promo.name,
          kind: 'gift_available',
          message: `已满买${buyPieces}送${giftPieces}条件，再拿 ${diff} 件同活动商品即享免单`,
          giftQtyMilli: diff * 1000,
        });
      }
      if (slots.length >= groupSize) {
        slots.sort((a, b) => b.unitPriceFen - a.unitPriceFen);
        const rawGroups = Math.floor(slots.length / groupSize);
        const maxGroups = rule.repeatable
          ? rule.extra?.maxRepeats
            ? Math.min(rawGroups, rule.extra.maxRepeats)
            : rawGroups
          : Math.min(1, rawGroups);

        for (let g = 0; g < maxGroups; g++) {
          const groupStart = g * groupSize;
          for (let f = buyPieces; f < groupSize; f++) {
            const freeSlot = slots[groupStart + f]!;
            lineDiscountsFen[freeSlot.lineIdx] =
              (lineDiscountsFen[freeSlot.lineIdx] ?? 0) + freeSlot.unitPriceFen;
          }
        }
      }
    } else {
      // 指定赠品 SKU 买 N 送 M
      const rawGroups = Math.floor(slots.length / buyPieces);
      const qualifiedGroups = rule.repeatable
        ? rule.extra?.maxRepeats
          ? Math.min(rawGroups, rule.extra.maxRepeats)
          : rawGroups
        : Math.min(1, rawGroups);

      if (qualifiedGroups > 0) {
        const entitledGiftPieces = qualifiedGroups * giftPieces;
        // 统计主商品消耗掉的各行件数（防止当 giftSkuId 恰好也在主商品范围内时把主商品自己免掉）
        const usedAsMainByLine = new Array<number>(n).fill(0);
        let toConsumeMain = qualifiedGroups * buyPieces;
        for (const s of slots) {
          if (toConsumeMain <= 0) break;
          usedAsMainByLine[s.lineIdx] = (usedAsMainByLine[s.lineIdx] ?? 0) + 1;
          toConsumeMain--;
        }

        let remFreePieces = entitledGiftPieces;
        for (let i = 0; i < n; i++) {
          if (remFreePieces <= 0) break;
          const st = baseStates[i]!;
          const curAmt = currentLineAmountsFen[i]!;
          if (
            curAmt <= 0 ||
            st.input.isGift ||
            st.input.manualUnitPriceFen !== null ||
            st.input.manualDiscountBp !== null ||
            st.input.skuId !== rule.giftSkuId
          ) {
            continue;
          }
          const lineTotalPieces = Math.floor(st.input.qtyMilli / 1000);
          const availForGift = Math.max(0, lineTotalPieces - (usedAsMainByLine[i] ?? 0));
          const applyPieces = Math.min(availForGift, remFreePieces);
          if (applyPieces > 0) {
            const unitPrice = getEffectiveUnitPrice(i);
            lineDiscountsFen[i] = (lineDiscountsFen[i] ?? 0) + applyPieces * unitPrice;
            remFreePieces -= applyPieces;
          }
        }

        if (remFreePieces > 0) {
          hints.push({
            promotionId: promo.id,
            promotionName: promo.name,
            kind: 'gift_available',
            message: `已满足「${label}」，可免费领取赠品 ${rule.giftSkuName || `#${rule.giftSkuId}`} × ${remFreePieces}`,
            giftSkuId: rule.giftSkuId,
            giftBarcode: rule.giftSkuBarcode ?? null,
            giftQtyMilli: remFreePieces * 1000,
          });
        }
      } else if (slots.length > 0 && buyPieces - slots.length === 1) {
        hints.push({
          promotionId: promo.id,
          promotionName: promo.name,
          kind: 'upsell',
          message: `再买 1 件即享「${label}」好礼`,
        });
      }
    }
  } else if (promo.type === 'n_for_price') {
    // N 元任选 M 件
    const pickCount = Math.max(1, Math.floor((rule.thresholdQtyMilli ?? 3000) / 1000));
    const packagePriceFen = Math.max(0, rule.specialPriceFen ?? 0);

    interface UnitSlot {
      lineIdx: number;
      unitPriceFen: number;
    }
    const slots: UnitSlot[] = [];
    let remQuota = quotaMilli;

    for (let i = 0; i < n; i++) {
      const st = baseStates[i]!;
      const curAmt = currentLineAmountsFen[i]!;
      if (curAmt <= 0 || st.input.itemType === 'weighted' || !isLineInPromotionScope(st.input, promo)) {
        continue;
      }
      const totalPieces = Math.floor(st.input.qtyMilli / 1000);
      const allowedPieces =
        remQuota === null ? totalPieces : Math.min(totalPieces, Math.floor(remQuota / 1000));
      if (allowedPieces <= 0) continue;

      const unitPrice = getEffectiveUnitPrice(i);
      for (let k = 0; k < allowedPieces; k++) {
        slots.push({ lineIdx: i, unitPriceFen: unitPrice });
      }
      if (remQuota !== null) {
        remQuota -= allowedPieces * 1000;
      }
    }

    if (slots.length > 0 && slots.length < pickCount) {
      hints.push({
        promotionId: promo.id,
        promotionName: promo.name,
        kind: 'upsell',
        message: `再选 ${pickCount - slots.length} 件即享「${fenToYuanString(packagePriceFen, true)}任选${pickCount}件」`,
      });
    }

    if (slots.length >= pickCount) {
      // 按单价降序优先把高价商品凑进任选包，最大化顾客优惠
      slots.sort((a, b) => b.unitPriceFen - a.unitPriceFen);
      const rawGroups = Math.floor(slots.length / pickCount);
      const maxGroups = rule.repeatable
        ? rule.extra?.maxRepeats
          ? Math.min(rawGroups, rule.extra.maxRepeats)
          : rawGroups
        : Math.min(1, rawGroups);

      for (let g = 0; g < maxGroups; g++) {
        const groupSlots = slots.slice(g * pickCount, (g + 1) * pickCount);
        const groupOriginalFen = groupSlots.reduce((s, u) => s + u.unitPriceFen, 0);
        if (groupOriginalFen > packagePriceFen) {
          const groupSaved = groupOriginalFen - packagePriceFen;
          const slotAllocs = allocateDiscount(
            groupSlots.map((u) => u.unitPriceFen),
            groupSaved,
          );
          for (let k = 0; k < groupSlots.length; k++) {
            const targetIdx = groupSlots[k]!.lineIdx;
            lineDiscountsFen[targetIdx] = (lineDiscountsFen[targetIdx] ?? 0) + (slotAllocs[k] ?? 0);
          }
        }
      }
    }
  } else if (promo.type === 'bundle_price') {
    // 捆绑组合一口价：A 组 + B 组（或多组）凑齐成套享一口价 specialPriceFen
    const bundlePriceFen = Math.max(0, rule.specialPriceFen ?? 0);
    const positiveScopes = promo.scopes.filter(
      (s) =>
        s.scopeType === 'sku' ||
        s.scopeType === 'category' ||
        s.scopeType === 'brand' ||
        s.scopeType === 'all',
    );

    if (positiveScopes.length > 0) {
      // 按 groupKey 聚合分组（未填 groupKey 时每条 scope 作为独立组 G0, G1...）
      const groupMap = new Map<
        string,
        { reqPieces: number; scopeDefs: typeof positiveScopes }
      >();
      positiveScopes.forEach((sc, sIdx) => {
        const key = sc.groupKey?.trim() || `__GRP_${sIdx}`;
        const reqPieces = Math.max(1, Math.floor((sc.qtyMilli ?? 1000) / 1000));
        const existing = groupMap.get(key);
        if (existing) {
          existing.scopeDefs.push(sc);
        } else {
          groupMap.set(key, { reqPieces, scopeDefs: [sc] });
        }
      });

      const groups = Array.from(groupMap.entries()).map(([key, val]) => ({
        key,
        reqPieces: val.reqPieces,
        scopeDefs: val.scopeDefs,
      }));

      // 为每个组收集购物车中匹配的可用单件（避免同一单件被两个组重复占用）
      const usedSlotCountByLine = new Array<number>(n).fill(0);
      const groupSlotsList: Array<Array<{ lineIdx: number; unitPriceFen: number }>> = [];

      const inCatSet = promo.expandedIncludeCategoryIds
        ? new Set(promo.expandedIncludeCategoryIds)
        : null;

      for (const grp of groups) {
        const gSlots: Array<{ lineIdx: number; unitPriceFen: number }> = [];
        for (let i = 0; i < n; i++) {
          const st = baseStates[i]!;
          const curAmt = currentLineAmountsFen[i]!;
          if (
            curAmt <= 0 ||
            st.input.itemType === 'weighted' ||
            st.input.isGift ||
            st.input.manualUnitPriceFen !== null ||
            st.input.manualDiscountBp !== null
          ) {
            continue;
          }
          // 检查该行是否匹配本组任意 scopeDef
          const matchGrp = grp.scopeDefs.some((sc) => {
            if (sc.scopeType === 'all') return true;
            if (sc.scopeType === 'sku') return st.input.skuId !== null && sc.refId === st.input.skuId;
            if (sc.scopeType === 'brand') {
              return st.input.brandId !== null && sc.refId === st.input.brandId;
            }
            if (sc.scopeType === 'category' && st.input.categoryId !== null) {
              return (
                sc.refId === st.input.categoryId ||
                Boolean(inCatSet && inCatSet.has(st.input.categoryId))
              );
            }
            return false;
          });
          if (!matchGrp) continue;

          const totalLinePieces = Math.floor(st.input.qtyMilli / 1000);
          const availPieces = Math.max(0, totalLinePieces - (usedSlotCountByLine[i] ?? 0));
          if (availPieces <= 0) continue;

          const unitPrice = getEffectiveUnitPrice(i);
          for (let k = 0; k < availPieces; k++) {
            gSlots.push({ lineIdx: i, unitPriceFen: unitPrice });
          }
          usedSlotCountByLine[i] = (usedSlotCountByLine[i] ?? 0) + availPieces;
        }
        gSlots.sort((a, b) => b.unitPriceFen - a.unitPriceFen);
        groupSlotsList.push(gSlots);
      }

      if (groups.length > 0 && groupSlotsList.length === groups.length) {
        let possibleSets = Infinity;
        for (let gIdx = 0; gIdx < groups.length; gIdx++) {
          const cap = Math.floor(groupSlotsList[gIdx]!.length / groups[gIdx]!.reqPieces);
          if (cap < possibleSets) possibleSets = cap;
        }
        if (quotaMilli !== null) {
          const totalPiecesPerSet = groups.reduce((s, g) => s + g.reqPieces, 0);
          if (totalPiecesPerSet > 0) {
            possibleSets = Math.min(
              possibleSets,
              Math.floor(quotaMilli / (totalPiecesPerSet * 1000)),
            );
          }
        }
        const finalSets = rule.repeatable
          ? rule.extra?.maxRepeats
            ? Math.min(possibleSets, rule.extra.maxRepeats)
            : possibleSets
          : Math.min(1, possibleSets);

        for (let sIdx = 0; sIdx < finalSets; sIdx++) {
          const chosenSlots: Array<{ lineIdx: number; unitPriceFen: number }> = [];
          for (let gIdx = 0; gIdx < groups.length; gIdx++) {
            const req = groups[gIdx]!.reqPieces;
            const slice = groupSlotsList[gIdx]!.slice(sIdx * req, (sIdx + 1) * req);
            chosenSlots.push(...slice);
          }
          const setOriginalSum = chosenSlots.reduce((acc, u) => acc + u.unitPriceFen, 0);
          if (setOriginalSum > bundlePriceFen) {
            const setSave = setOriginalSum - bundlePriceFen;
            const allocs = allocateDiscount(
              chosenSlots.map((u) => u.unitPriceFen),
              setSave,
            );
            for (let k = 0; k < chosenSlots.length; k++) {
              const targetIdx = chosenSlots[k]!.lineIdx;
              lineDiscountsFen[targetIdx] = (lineDiscountsFen[targetIdx] ?? 0) + (allocs[k] ?? 0);
            }
          }
        }
      }
    }
  }

  // 安全下限裁剪：每行减免绝不能超过该行当前小计
  const touchedLineIndices: number[] = [];
  let totalSavedFen = 0;
  for (let i = 0; i < n; i++) {
    const capped = Math.min(currentLineAmountsFen[i]!, Math.max(0, lineDiscountsFen[i]!));
    lineDiscountsFen[i] = capped;
    if (capped > 0) {
      touchedLineIndices.push(i);
      totalSavedFen += capped;
    }
  }

  return {
    promo,
    lineDiscountsFen,
    touchedLineIndices,
    totalSavedFen,
    label,
    hints,
  };
}

/** 评估单个第 2 层（范围/整单满额满件）促销在当前行小计上的减免与行分摊 */
function evaluateOrderPoolPromo(
  promo: PromotionDefDTO,
  baseStates: readonly LineBaseState[],
  currentLineAmountsFen: readonly number[],
): EvaluatedPromoPlan {
  const n = baseStates.length;
  const lineDiscountsFen = new Array<number>(n).fill(0);
  const hints: PromoHintDTO[] = [];
  const label = promo.printName.trim() || promo.name;

  const eligibleBases = baseStates.map((st, idx) => {
    const curAmt = currentLineAmountsFen[idx]!;
    if (curAmt <= 0 || !isLineInPromotionScope(st.input, promo)) return 0;
    return curAmt;
  });

  const poolAmountFen = eligibleBases.reduce((s, v) => s + v, 0);
  if (poolAmountFen <= 0) {
    return { promo, lineDiscountsFen, touchedLineIndices: [], totalSavedFen: 0, label, hints };
  }

  const poolQtyMilli = baseStates.reduce((s, st, idx) => {
    if (eligibleBases[idx]! <= 0) return s;
    return s + st.input.qtyMilli;
  }, 0);

  let bestDiscountFen = 0;
  const sortedRules = [...promo.rules].sort(
    (a, b) => (a.thresholdAmountFen ?? a.thresholdQtyMilli ?? 0) - (b.thresholdAmountFen ?? b.thresholdQtyMilli ?? 0),
  );

  if (promo.type === 'full_reduce') {
    for (const r of sortedRules) {
      const thAmt = r.thresholdAmountFen ?? 0;
      const discAmt = r.discountAmountFen ?? 0;
      if (thAmt <= 0 || discAmt <= 0) continue;

      if (poolAmountFen >= thAmt) {
        let cand = discAmt;
        if (r.repeatable) {
          const rawTimes = Math.floor(poolAmountFen / thAmt);
          const times = r.extra?.maxRepeats ? Math.min(rawTimes, r.extra.maxRepeats) : rawTimes;
          cand = times * discAmt;
        }
        if (cand > bestDiscountFen) {
          bestDiscountFen = cand;
        }
      }
    }

    // 凑单升档提醒：寻找下一个尚未达到但接近（达到 60% 以上）的满减门槛
    const nextTier = sortedRules.find((r) => (r.thresholdAmountFen ?? 0) > poolAmountFen);
    if (nextTier && nextTier.thresholdAmountFen && nextTier.discountAmountFen) {
      const diffFen = nextTier.thresholdAmountFen - poolAmountFen;
      if (poolAmountFen * 10 >= nextTier.thresholdAmountFen * 6) {
        hints.push({
          promotionId: promo.id,
          promotionName: promo.name,
          kind: 'upsell',
          message: `再买 ${fenToYuanString(diffFen, true)} 可享「满${fenToYuanString(nextTier.thresholdAmountFen)}减${fenToYuanString(nextTier.discountAmountFen)}」`,
        });
      }
    }
  } else if (promo.type === 'full_discount') {
    for (const r of sortedRules) {
      const amtOk = r.thresholdAmountFen === null || poolAmountFen >= r.thresholdAmountFen;
      const qtyOk = r.thresholdQtyMilli === null || poolQtyMilli >= r.thresholdQtyMilli;
      const hasAnyThreshold = r.thresholdAmountFen !== null || r.thresholdQtyMilli !== null;

      if (hasAnyThreshold && amtOk && qtyOk && r.discountBp !== null && r.discountBp < 10000) {
        const afterDisc = applyDiscountBp(poolAmountFen, r.discountBp);
        const cand = Math.max(0, poolAmountFen - afterDisc);
        if (cand > bestDiscountFen) {
          bestDiscountFen = cand;
        }
      }
    }

    const nextAmtTier = sortedRules.find(
      (r) => r.thresholdAmountFen !== null && r.thresholdAmountFen > poolAmountFen && r.discountBp !== null,
    );
    if (nextAmtTier && nextAmtTier.thresholdAmountFen && nextAmtTier.discountBp !== null) {
      const diffFen = nextAmtTier.thresholdAmountFen - poolAmountFen;
      if (poolAmountFen * 10 >= nextAmtTier.thresholdAmountFen * 6) {
        hints.push({
          promotionId: promo.id,
          promotionName: promo.name,
          kind: 'upsell',
          message: `再买 ${fenToYuanString(diffFen, true)} 可享「满${fenToYuanString(nextAmtTier.thresholdAmountFen)}打${bpToFoldString(nextAmtTier.discountBp)}」`,
        });
      }
    }
  }

  bestDiscountFen = Math.min(poolAmountFen, Math.max(0, bestDiscountFen));
  if (bestDiscountFen <= 0) {
    return { promo, lineDiscountsFen, touchedLineIndices: [], totalSavedFen: 0, label, hints };
  }

  const allocs = allocateDiscount(eligibleBases, bestDiscountFen);
  const touchedLineIndices: number[] = [];
  let totalSavedFen = 0;
  for (let i = 0; i < n; i++) {
    const a = allocs[i] ?? 0;
    lineDiscountsFen[i] = a;
    if (a > 0) {
      touchedLineIndices.push(i);
      totalSavedFen += a;
    }
  }

  return {
    promo,
    lineDiscountsFen,
    touchedLineIndices,
    totalSavedFen,
    label,
    hints,
  };
}

/**
 * 求解一组互斥候选方案的最优不冲突子集：
 * - best_saving：综合比较“互斥促销省钱 + 未被占用行享受兜底收益（如档案会员价）”，取顾客总省钱最大解；
 * - priority：按 priority 升序（数字越小越优先，同优先级取省钱多者）依次选取不冲突方案。
 */
function selectNonConflictingExclusivePlans(
  candidates: readonly EvaluatedPromoPlan[],
  fallbackLineGainFen: readonly number[],
  mode: ConflictResolutionMode,
): EvaluatedPromoPlan[] {
  // 过滤掉本身省钱额不如被占用行兜底会员优惠总和的互斥促销（在 best_saving 下绝不让促销反超会员价变贵）
  const viable = candidates.filter((c) => {
    if (c.totalSavedFen <= 0 || c.touchedLineIndices.length === 0) return false;
    if (mode === 'best_saving') {
      const fallbackSum = c.touchedLineIndices.reduce(
        (s, idx) => s + (fallbackLineGainFen[idx] ?? 0),
        0,
      );
      return c.totalSavedFen > fallbackSum;
    }
    return true;
  });

  if (viable.length === 0) return [];

  const sortedByPriority = [...viable].sort((a, b) => {
    if (a.promo.priority !== b.promo.priority) return a.promo.priority - b.promo.priority;
    if (b.totalSavedFen !== a.totalSavedFen) return b.totalSavedFen - a.totalSavedFen;
    return a.promo.id - b.promo.id;
  });

  if (mode === 'priority' || sortedByPriority.length > 14) {
    // 按优先级贪心（或超大冲突集快速贪心）
    const ordered =
      mode === 'priority'
        ? sortedByPriority
        : [...viable].sort((a, b) => {
            const netA =
              a.totalSavedFen -
              a.touchedLineIndices.reduce((s, idx) => s + (fallbackLineGainFen[idx] ?? 0), 0);
            const netB =
              b.totalSavedFen -
              b.touchedLineIndices.reduce((s, idx) => s + (fallbackLineGainFen[idx] ?? 0), 0);
            if (netB !== netA) return netB - netA;
            return a.promo.priority - b.promo.priority;
          });

    const usedLines = new Set<number>();
    const chosen: EvaluatedPromoPlan[] = [];
    for (const plan of ordered) {
      if (plan.touchedLineIndices.some((idx) => usedLines.has(idx))) continue;
      chosen.push(plan);
      for (const idx of plan.touchedLineIndices) usedLines.add(idx);
    }
    return chosen;
  }

  // best_saving 精确分支定界搜索（最大化相对兜底基准的净增省钱总额）
  const netGains = sortedByPriority.map(
    (p) =>
      p.totalSavedFen -
      p.touchedLineIndices.reduce((s, idx) => s + (fallbackLineGainFen[idx] ?? 0), 0),
  );
  const suffixMaxGain = new Array<number>(sortedByPriority.length + 1).fill(0);
  for (let i = sortedByPriority.length - 1; i >= 0; i--) {
    suffixMaxGain[i] = (suffixMaxGain[i + 1] ?? 0) + Math.max(0, netGains[i]!);
  }

  let bestGain = 0;
  let bestChosen: EvaluatedPromoPlan[] = [];
  const usedLineFlags = new Uint8Array(fallbackLineGainFen.length);
  const currentChosen: EvaluatedPromoPlan[] = [];

  const dfs = (idx: number, currentGain: number): void => {
    if (currentGain + (suffixMaxGain[idx] ?? 0) <= bestGain) return;
    if (idx === sortedByPriority.length) {
      if (currentGain > bestGain) {
        bestGain = currentGain;
        bestChosen = [...currentChosen];
      }
      return;
    }

    const plan = sortedByPriority[idx]!;
    let conflict = false;
    for (const lIdx of plan.touchedLineIndices) {
      if (usedLineFlags[lIdx] === 1) {
        conflict = true;
        break;
      }
    }

    // 分支 1：选中当前促销
    if (!conflict && netGains[idx]! > 0) {
      for (const lIdx of plan.touchedLineIndices) usedLineFlags[lIdx] = 1;
      currentChosen.push(plan);
      dfs(idx + 1, currentGain + netGains[idx]!);
      currentChosen.pop();
      for (const lIdx of plan.touchedLineIndices) usedLineFlags[lIdx] = 0;
    }

    // 分支 2：跳过当前促销
    dfs(idx + 1, currentGain);
  };

  dfs(0, 0);
  return bestChosen;
}

export interface PromotionEngineOutput {
  /** 每行在第 1 层结算后的单品/组合级促销减免金额（分） */
  itemPromoDiscountsByLine: number[];
  /** 每行在第 1 层生效的档案会员优惠金额（分） */
  memberDiscountsByLine: number[];
  /** 每行在第 1 层展示的标签（如 "第二件半价" / "会员价" / "晚间清货5折"） */
  itemLayerLabelsByLine: string[];
  /** 每行在第 2 层分摊到的满减/满折促销减免金额（分） */
  orderPoolPromoAllocsByLine: number[];
  /** 全部触发的促销优惠明细项（含第 1 层与第 2 层，均带精准 lineAllocs） */
  promoDiscountItems: CartDiscountItem[];
  /** 促销总优惠金额（分） */
  totalPromoDiscountFen: number;
  /** 档案会员总优惠金额（分） */
  totalMemberDiscountFen: number;
  /** 收银台实时凑单与领赠品提醒（去重后） */
  promoHints: PromoHintDTO[];
}

/**
 * 执行促销引擎全流程计算（第 1 层商品/组合级 + 档案会员比价 + 第 2 层范围满减/满折分摊）
 */
export function runPromotionEngine(params: {
  baseStates: readonly LineBaseState[];
  /** 已扣除手工单品改价/手工单品折扣/赠品减免后的各行初始金额（手工锁价行不参与自动促销） */
  initialLineAmountsFen: readonly number[];
  member: CartMemberSnapshot | null;
  promotions: readonly PromotionDefDTO[];
  nowMs?: number;
  conflictResolution?: ConflictResolutionMode;
  memberPromoUsedQtyMap?: Readonly<Record<number, number>>;
}): PromotionEngineOutput {
  const {
    baseStates,
    initialLineAmountsFen,
    member,
    promotions,
    nowMs,
    conflictResolution = 'best_saving',
    memberPromoUsedQtyMap,
  } = params;

  const n = baseStates.length;
  const itemPromoDiscountsByLine = new Array<number>(n).fill(0);
  const memberDiscountsByLine = new Array<number>(n).fill(0);
  const itemLayerLabelsByLine = new Array<string>(n).fill('');
  const orderPoolPromoAllocsByLine = new Array<number>(n).fill(0);
  const promoDiscountItems: CartDiscountItem[] = [];
  const allHints: PromoHintDTO[] = [];

  // 筛选当前时间与顾客对象合法的活动
  const eligiblePromos = promotions.filter((p) => isPromotionEligibleContext(p, member, nowMs));

  const itemExclusives = eligiblePromos.filter(
    (p) => ITEM_LEVEL_TYPES.has(p.type) && p.stackMode === 'exclusive',
  );
  const itemStackables = eligiblePromos
    .filter((p) => ITEM_LEVEL_TYPES.has(p.type) && p.stackMode === 'stackable')
    .sort((a, b) => a.priority - b.priority || a.id - b.id);

  const poolExclusives = eligiblePromos.filter(
    (p) => ORDER_POOL_TYPES.has(p.type) && p.stackMode === 'exclusive',
  );
  const poolStackables = eligiblePromos
    .filter((p) => ORDER_POOL_TYPES.has(p.type) && p.stackMode === 'stackable')
    .sort((a, b) => a.priority - b.priority || a.id - b.id);

  const runningAmounts = [...initialLineAmountsFen];
  const appendLabel = (idx: number, lbl: string): void => {
    if (!lbl) return;
    itemLayerLabelsByLine[idx] = itemLayerLabelsByLine[idx]
      ? `${itemLayerLabelsByLine[idx]}+${lbl}`
      : lbl;
  };

  // ==================== 第 1 层 A：互斥单品/组合促销 vs 档案会员价协同择优 ====================
  const evaluatedItemExclusives = itemExclusives.map((promo) => {
    const quota = computeRemainingPromoQuotaMilli(promo, member, memberPromoUsedQtyMap);
    const plan = evaluateItemLevelPromo(promo, baseStates, runningAmounts, quota);
    allHints.push(...plan.hints);
    return plan;
  });

  const fallbackMemberGain = baseStates.map((st) => st.archiveMemberSaveFen);
  const chosenItemExclusives = selectNonConflictingExclusivePlans(
    evaluatedItemExclusives,
    fallbackMemberGain,
    conflictResolution,
  );

  const occupiedByExclusivePromo = new Set<number>();
  for (const plan of chosenItemExclusives) {
    const lineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    for (const idx of plan.touchedLineIndices) {
      const save = Math.min(runningAmounts[idx]!, plan.lineDiscountsFen[idx]!);
      if (save > 0) {
        runningAmounts[idx] = runningAmounts[idx]! - save;
        itemPromoDiscountsByLine[idx] = (itemPromoDiscountsByLine[idx] ?? 0) + save;
        occupiedByExclusivePromo.add(idx);
        appendLabel(idx, plan.label);
        lineAllocs.push({ lineNo: idx + 1, amountFen: save });
      }
    }
    const sumSave = lineAllocs.reduce((s, a) => s + a.amountFen, 0);
    if (sumSave > 0) {
      promoDiscountItems.push({
        sourceType: 'promotion',
        promotionId: plan.promo.id,
        name: plan.label,
        amountFen: sumSave,
        lineAllocs,
      });
    }
  }

  // 未被互斥促销占用的商品行：应用商品档案自带会员价/会员等级折扣
  for (let i = 0; i < n; i++) {
    if (occupiedByExclusivePromo.has(i)) continue;
    const st = baseStates[i]!;
    if (st.archiveMemberSaveFen > 0 && runningAmounts[i]! > 0) {
      const save = Math.min(runningAmounts[i]!, st.archiveMemberSaveFen);
      runningAmounts[i] = runningAmounts[i]! - save;
      memberDiscountsByLine[i] = save;
      appendLabel(i, st.archiveMemberLabel);
    }
  }

  // ==================== 第 1 层 B：可叠加单品/组合促销按 priority 升序叠加 ====================
  for (const promo of itemStackables) {
    const quota = computeRemainingPromoQuotaMilli(promo, member, memberPromoUsedQtyMap);
    const plan = evaluateItemLevelPromo(promo, baseStates, runningAmounts, quota);
    allHints.push(...plan.hints);
    if (plan.totalSavedFen <= 0) continue;

    const lineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    for (const idx of plan.touchedLineIndices) {
      const save = Math.min(runningAmounts[idx]!, plan.lineDiscountsFen[idx]!);
      if (save > 0) {
        runningAmounts[idx] = runningAmounts[idx]! - save;
        itemPromoDiscountsByLine[idx] = (itemPromoDiscountsByLine[idx] ?? 0) + save;
        appendLabel(idx, plan.label);
        lineAllocs.push({ lineNo: idx + 1, amountFen: save });
      }
    }
    const sumSave = lineAllocs.reduce((s, a) => s + a.amountFen, 0);
    if (sumSave > 0) {
      promoDiscountItems.push({
        sourceType: 'promotion',
        promotionId: promo.id,
        name: plan.label,
        amountFen: sumSave,
        lineAllocs,
      });
    }
  }

  // ==================== 第 2 层 A：互斥范围/整单满减满折择优与行分摊 ====================
  const evaluatedPoolExclusives = poolExclusives.map((promo) => {
    const plan = evaluateOrderPoolPromo(promo, baseStates, runningAmounts);
    allHints.push(...plan.hints);
    return plan;
  });

  const zeroFallback = new Array<number>(n).fill(0);
  const chosenPoolExclusives = selectNonConflictingExclusivePlans(
    evaluatedPoolExclusives,
    zeroFallback,
    conflictResolution,
  );

  for (const plan of chosenPoolExclusives) {
    const lineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    for (const idx of plan.touchedLineIndices) {
      const save = Math.min(runningAmounts[idx]!, plan.lineDiscountsFen[idx]!);
      if (save > 0) {
        runningAmounts[idx] = runningAmounts[idx]! - save;
        orderPoolPromoAllocsByLine[idx] = (orderPoolPromoAllocsByLine[idx] ?? 0) + save;
        lineAllocs.push({ lineNo: idx + 1, amountFen: save });
      }
    }
    const sumSave = lineAllocs.reduce((s, a) => s + a.amountFen, 0);
    if (sumSave > 0) {
      promoDiscountItems.push({
        sourceType: 'promotion',
        promotionId: plan.promo.id,
        name: plan.label,
        amountFen: sumSave,
        lineAllocs,
      });
    }
  }

  // ==================== 第 2 层 B：可叠加范围/整单满减满折依次计算与分摊 ====================
  for (const promo of poolStackables) {
    const plan = evaluateOrderPoolPromo(promo, baseStates, runningAmounts);
    allHints.push(...plan.hints);
    if (plan.totalSavedFen <= 0) continue;

    const lineAllocs: Array<{ lineNo: number; amountFen: number }> = [];
    for (const idx of plan.touchedLineIndices) {
      const save = Math.min(runningAmounts[idx]!, plan.lineDiscountsFen[idx]!);
      if (save > 0) {
        runningAmounts[idx] = runningAmounts[idx]! - save;
        orderPoolPromoAllocsByLine[idx] = (orderPoolPromoAllocsByLine[idx] ?? 0) + save;
        lineAllocs.push({ lineNo: idx + 1, amountFen: save });
      }
    }
    const sumSave = lineAllocs.reduce((s, a) => s + a.amountFen, 0);
    if (sumSave > 0) {
      promoDiscountItems.push({
        sourceType: 'promotion',
        promotionId: promo.id,
        name: plan.label,
        amountFen: sumSave,
        lineAllocs,
      });
    }
  }

  const totalPromoDiscountFen = promoDiscountItems.reduce((s, d) => s + d.amountFen, 0);
  const totalMemberDiscountFen = memberDiscountsByLine.reduce((s, v) => s + v, 0);

  // 去重促销凑单提示（每个活动最多保留 1 条最有价值的提示，买赠领赠品优先）
  const hintMap = new Map<number, PromoHintDTO>();
  for (const h of allHints) {
    const prev = hintMap.get(h.promotionId);
    if (!prev || (prev.kind === 'upsell' && h.kind === 'gift_available')) {
      hintMap.set(h.promotionId, h);
    }
  }

  return {
    itemPromoDiscountsByLine,
    memberDiscountsByLine,
    itemLayerLabelsByLine,
    orderPoolPromoAllocsByLine,
    promoDiscountItems,
    totalPromoDiscountFen,
    totalMemberDiscountFen,
    promoHints: Array.from(hintMap.values()),
  };
}
