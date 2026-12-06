/**
 * 收银前台购物车 Zustand Store（带 150ms 防抖实时持久化到 SQLite current_cart 表，断电/崩溃自动恢复）
 */

import { create } from 'zustand';
import type {
  ActiveShiftDTO,
  CartLineInput,
  CartMemberSnapshot,
  CartSnapshot,
  OrderLevelManualAdjustment,
  PayMethodDTO,
  QuickPanelGroupDTO,
} from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import type {
  AppliedCouponDTO,
  ConflictResolutionMode,
  PromotionDefDTO,
} from '@shared/types/promotion';
import { generateUuidV7 } from '@shared/utils/uuid';
import { invokeIpc } from '../api/ipc-client';

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(snapshot: CartSnapshot): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    if (snapshot.lines.length === 0) {
      void invokeIpc('pos:clearCurrentCart');
    } else {
      void invokeIpc('pos:saveCurrentCart', snapshot);
    }
  }, 150);
}

interface PosCartState {
  cartId: string;
  lines: CartLineInput[];
  selectedLineId: string | null;
  member: CartMemberSnapshot | null;
  orderAdjustment: OrderLevelManualAdjustment;
  appliedCoupons: AppliedCouponDTO[];
  isPractice: boolean;
  remark: string;

  payMethods: PayMethodDTO[];
  quickGroups: QuickPanelGroupDTO[];
  activeShift: ActiveShiftDTO | null;
  suspendedCount: number;
  restoredBanner: boolean;

  /** 第 7 阶段：实时生效的促销活动列表、冲突决策策略与会员限购已用配额 */
  activePromotions: PromotionDefDTO[];
  conflictResolution: ConflictResolutionMode;
  memberPromoUsedQtyMap: Record<number, number>;

  initPosData: () => Promise<void>;
  refreshPromotions: () => Promise<void>;
  dismissRestoredBanner: () => void;
  setActiveShift: (shift: ActiveShiftDTO | null) => void;
  setSuspendedCount: (cnt: number) => void;

  getSnapshot: () => CartSnapshot;

  selectLine: (lineId: string) => void;
  moveSelection: (delta: -1 | 1) => void;

  addProductHit: (hit: PosSkuHitDTO, mergeDuplicate: boolean) => { negativeStockWarn: boolean };
  addTempProduct: (params: { name: string; priceFen: number; qtyMilli: number }) => void;

  updateLineQty: (lineId: string, qtyMilli: number) => void;
  stepSelectedQty: (deltaPieces: -1 | 1) => void;
  applyLineManualPrice: (
    lineId: string,
    patch: {
      manualUnitPriceFen: number | null;
      manualDiscountBp: number | null;
      priceChangedBy: number | null;
    },
  ) => void;
  toggleLineGift: (lineId: string, operatorOrAuthorizerId: number | null) => void;
  removeLine: (lineId: string) => void;

  setMember: (member: CartMemberSnapshot | null) => void;
  setOrderAdjustment: (adj: OrderLevelManualAdjustment) => void;
  addAppliedCoupon: (coupon: AppliedCouponDTO) => void;
  removeAppliedCoupon: (code: string) => void;
  setPracticeMode: (flag: boolean) => void;

  loadSnapshot: (snapshot: CartSnapshot) => void;
  clearCartAndNewId: (syncBackend?: boolean) => void;
}

export const usePosCartStore = create<PosCartState>((set, get) => {
  const persistCurrent = (): void => {
    const s = get();
    schedulePersist({
      cartId: s.cartId,
      lines: s.lines,
      member: s.member,
      orderAdjustment: s.orderAdjustment,
      appliedCoupons: s.appliedCoupons,
      isPractice: s.isPractice,
      remark: s.remark,
      updatedAt: Date.now(),
    });
  };

  const fetchMemberUsage = (memberId: number | null): void => {
    if (!memberId) {
      set({ memberPromoUsedQtyMap: {} });
      return;
    }
    void invokeIpc('promotion:memberUsage', { memberId }).then((res) => {
      if (res.ok && get().member?.id === memberId) {
        set({ memberPromoUsedQtyMap: res.data });
      }
    });
  };

  return {
    cartId: generateUuidV7(),
    lines: [],
    selectedLineId: null,
    member: null,
    orderAdjustment: { mode: 'none' },
    appliedCoupons: [],
    isPractice: false,
    remark: '',

    payMethods: [],
    quickGroups: [],
    activeShift: null,
    suspendedCount: 0,
    restoredBanner: false,

    activePromotions: [],
    conflictResolution: 'best_saving',
    memberPromoUsedQtyMap: {},

    initPosData: async () => {
      const res = await invokeIpc('pos:getInitData');
      if (!res.ok) return;
      const {
        payMethods,
        quickGroups,
        activeShift,
        restoredCart,
        suspendedCount,
        activePromotions,
        conflictResolution,
      } = res.data;

      if (restoredCart && restoredCart.lines.length > 0 && get().lines.length === 0) {
        set({
          payMethods,
          quickGroups,
          activeShift,
          suspendedCount,
          activePromotions,
          conflictResolution,
          cartId: restoredCart.cartId,
          lines: restoredCart.lines,
          selectedLineId: restoredCart.lines[restoredCart.lines.length - 1]?.lineId ?? null,
          member: restoredCart.member,
          orderAdjustment: restoredCart.orderAdjustment,
          appliedCoupons: restoredCart.appliedCoupons ?? [],
          isPractice: restoredCart.isPractice,
          remark: restoredCart.remark,
          restoredBanner: true,
        });
        fetchMemberUsage(restoredCart.member?.id ?? null);
      } else {
        set({
          payMethods,
          quickGroups,
          activeShift,
          suspendedCount,
          activePromotions,
          conflictResolution,
        });
        fetchMemberUsage(get().member?.id ?? null);
      }
    },

    refreshPromotions: async () => {
      const res = await invokeIpc('promotion:getPosBootstrap');
      if (res.ok) {
        set({
          activePromotions: res.data.promotions,
          conflictResolution: res.data.conflictResolution,
        });
      }
    },

    dismissRestoredBanner: () => set({ restoredBanner: false }),
    setActiveShift: (activeShift) => set({ activeShift }),
    setSuspendedCount: (suspendedCount) => set({ suspendedCount }),

    getSnapshot: () => {
      const s = get();
      return {
        cartId: s.cartId,
        lines: s.lines,
        member: s.member,
        orderAdjustment: s.orderAdjustment,
        appliedCoupons: s.appliedCoupons,
        isPractice: s.isPractice,
        remark: s.remark,
        updatedAt: Date.now(),
      };
    },

    selectLine: (lineId) => set({ selectedLineId: lineId }),

    moveSelection: (delta) => {
      const { lines, selectedLineId } = get();
      if (lines.length === 0) return;
      const curIdx = lines.findIndex((l) => l.lineId === selectedLineId);
      const nextIdx = Math.min(lines.length - 1, Math.max(0, (curIdx < 0 ? 0 : curIdx) + delta));
      set({ selectedLineId: lines[nextIdx]!.lineId });
    },

    addProductHit: (hit, mergeDuplicate) => {
      const isWeighted = hit.productType === 'weighted';
      const addQty = hit.weightedParsed ? hit.weightedParsed.weightMilli : 1000;
      const fixedWeightedAmt = hit.weightedParsed?.amountFen ?? null;

      let totalAfterAdd = addQty;
      const { lines } = get();

      // 仅普通非称重、未手工改价、非赠品行才自动合并数量 +1
      if (!isWeighted && mergeDuplicate) {
        const idx = lines.findIndex(
          (l) =>
            l.skuId === hit.skuId &&
            !l.isGift &&
            l.manualUnitPriceFen === null &&
            l.manualDiscountBp === null,
        );
        if (idx >= 0) {
          const target = lines[idx]!;
          const nextQty = target.qtyMilli + addQty;
          totalAfterAdd = nextQty;
          const nextLines = [...lines];
          nextLines[idx] = { ...target, qtyMilli: nextQty };
          set({ lines: nextLines, selectedLineId: target.lineId });
          persistCurrent();
          const warn =
            hit.productType === 'normal' && hit.currentStockQty < totalAfterAdd;
          return { negativeStockWarn: warn };
        }
      }

      const lineId = generateUuidV7();
      const newLine: CartLineInput = {
        lineId,
        skuId: hit.skuId,
        productId: hit.productId,
        categoryId: hit.categoryId,
        brandId: hit.brandId,
        barcode: hit.matchedBarcode || hit.primaryBarcode,
        productName: hit.name,
        shortName: hit.shortName || hit.name,
        specText: hit.specText,
        unitName: hit.unitName,
        itemType: hit.productType,
        retailPriceFen: hit.retailPrice,
        memberPriceFen: hit.memberPrice,
        qtyMilli: addQty,
        allowDiscount: hit.allowDiscount,
        earnPoints: hit.earnPoints,
        isGift: false,
        manualUnitPriceFen: null,
        manualDiscountBp: null,
        fixedWeightedAmountFen: fixedWeightedAmt,
        priceChangedBy: null,
      };

      set({
        lines: [...lines, newLine],
        selectedLineId: lineId,
      });
      persistCurrent();

      const negativeStockWarn =
        (hit.productType === 'normal' || hit.productType === 'weighted') &&
        hit.currentStockQty < totalAfterAdd;
      return { negativeStockWarn };
    },

    addTempProduct: ({ name, priceFen, qtyMilli }) => {
      const lineId = generateUuidV7();
      const newLine: CartLineInput = {
        lineId,
        skuId: null,
        productId: null,
        categoryId: null,
        brandId: null,
        barcode: 'TEMP',
        productName: name.trim() || '临时商品',
        shortName: name.trim() || '临时商品',
        specText: '无码临时',
        unitName: '件',
        itemType: 'temp',
        retailPriceFen: priceFen,
        memberPriceFen: null,
        qtyMilli,
        allowDiscount: true,
        earnPoints: true,
        isGift: false,
        manualUnitPriceFen: null,
        manualDiscountBp: null,
        fixedWeightedAmountFen: null,
        priceChangedBy: null,
      };
      set((s) => ({
        lines: [...s.lines, newLine],
        selectedLineId: lineId,
      }));
      persistCurrent();
    },

    updateLineQty: (lineId, qtyMilli) => {
      set((s) => ({
        lines: s.lines.map((l) =>
          l.lineId === lineId
            ? { ...l, qtyMilli, fixedWeightedAmountFen: null }
            : l,
        ),
      }));
      persistCurrent();
    },

    stepSelectedQty: (deltaPieces) => {
      const { lines, selectedLineId } = get();
      if (!selectedLineId) return;
      const target = lines.find((l) => l.lineId === selectedLineId);
      if (!target || target.itemType === 'weighted') return;
      const nextQty = target.qtyMilli + deltaPieces * 1000;
      if (nextQty < 1000) return;
      set({
        lines: lines.map((l) =>
          l.lineId === selectedLineId ? { ...l, qtyMilli: nextQty } : l,
        ),
      });
      persistCurrent();
    },

    applyLineManualPrice: (lineId, patch) => {
      set((s) => ({
        lines: s.lines.map((l) =>
          l.lineId === lineId
            ? {
                ...l,
                isGift: false,
                manualUnitPriceFen: patch.manualUnitPriceFen,
                manualDiscountBp: patch.manualDiscountBp,
                fixedWeightedAmountFen: null,
                priceChangedBy: patch.priceChangedBy,
              }
            : l,
        ),
      }));
      persistCurrent();
    },

    toggleLineGift: (lineId, operatorOrAuthorizerId) => {
      set((s) => ({
        lines: s.lines.map((l) =>
          l.lineId === lineId
            ? {
                ...l,
                isGift: !l.isGift,
                priceChangedBy: operatorOrAuthorizerId,
              }
            : l,
        ),
      }));
      persistCurrent();
    },

    removeLine: (lineId) => {
      set((s) => {
        const idx = s.lines.findIndex((l) => l.lineId === lineId);
        const nextLines = s.lines.filter((l) => l.lineId !== lineId);
        const nextSelected =
          nextLines.length === 0
            ? null
            : nextLines[Math.min(idx, nextLines.length - 1)]!.lineId;
        return { lines: nextLines, selectedLineId: nextSelected };
      });
      persistCurrent();
    },

    setMember: (member) => {
      set({ member });
      fetchMemberUsage(member?.id ?? null);
      persistCurrent();
    },

    setOrderAdjustment: (orderAdjustment) => {
      set({ orderAdjustment });
      persistCurrent();
    },

    addAppliedCoupon: (coupon) => {
      set((s) => {
        const key = coupon.code.trim().toUpperCase();
        const filtered = s.appliedCoupons.filter((c) => c.code.trim().toUpperCase() !== key);
        return { appliedCoupons: [...filtered, coupon] };
      });
      persistCurrent();
    },

    removeAppliedCoupon: (code) => {
      const key = code.trim().toUpperCase();
      set((s) => ({
        appliedCoupons: s.appliedCoupons.filter((c) => c.code.trim().toUpperCase() !== key),
      }));
      persistCurrent();
    },

    setPracticeMode: (isPractice) => {
      set({ isPractice });
      persistCurrent();
    },

    loadSnapshot: (snapshot) => {
      set({
        cartId: snapshot.cartId,
        lines: snapshot.lines,
        selectedLineId: snapshot.lines[snapshot.lines.length - 1]?.lineId ?? null,
        member: snapshot.member,
        orderAdjustment: snapshot.orderAdjustment,
        appliedCoupons: snapshot.appliedCoupons ?? [],
        isPractice: snapshot.isPractice,
        remark: snapshot.remark,
      });
      fetchMemberUsage(snapshot.member?.id ?? null);
      persistCurrent();
    },

    clearCartAndNewId: (syncBackend = true) => {
      if (persistTimer) clearTimeout(persistTimer);
      set({
        cartId: generateUuidV7(),
        lines: [],
        selectedLineId: null,
        member: null,
        orderAdjustment: { mode: 'none' },
        appliedCoupons: [],
        memberPromoUsedQtyMap: {},
        remark: '',
        restoredBanner: false,
      });
      if (syncBackend) {
        void invokeIpc('pos:clearCurrentCart');
      }
    },
  };
});
