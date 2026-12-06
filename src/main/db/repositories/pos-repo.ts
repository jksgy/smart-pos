/**
 * 收银前台核心 Repository（支付方式、快捷面板、实时购物车、挂单取单、当班状态、会员速查、小票数据组装）
 */

import { and, asc, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type {
  ActiveShiftDTO,
  CartMemberSnapshot,
  CartSnapshot,
  PayMethodDTO,
  QuickPanelGroupDTO,
  SalesReceiptDTO,
  SuspendedOrderDTO,
} from '@shared/types/pos';
import { isMemberBirthdayToday } from '@shared/pricing/member-calc';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';
import { CatalogRepository } from './catalog-repo';

export class PosRepository {
  constructor(private readonly db: DrizzleDb) {}

  /** 获取当前启用的支付方式（第 6 阶段开放现金、记账、储值、积分抵现与挂账；代金券将在第 7 阶段开放） */
  listEnabledPayMethods(includeAccountKinds = false): PayMethodDTO[] {
    const rows = this.db
      .select()
      .from(schema.payMethod)
      .where(eq(schema.payMethod.enabled, 1))
      .orderBy(asc(schema.payMethod.sort))
      .all();

    return rows
      .filter((r) => {
        if (!includeAccountKinds) return r.kind === 'cash' || r.kind === 'record';
        return r.kind !== 'coupon';
      })
      .map((r) => ({
        code: r.code,
        name: r.name,
        kind: r.kind as PayMethodDTO['kind'],
        openDrawer: r.openDrawer === 1,
        allowChange: r.allowChange === 1,
        sort: r.sort,
      }));
  }

  /** 读取收银台无码快捷商品面板分组与商品按钮 */
  listQuickPanelGroups(): QuickPanelGroupDTO[] {
    const groups = this.db
      .select()
      .from(schema.quickPanelGroup)
      .orderBy(asc(schema.quickPanelGroup.sort), asc(schema.quickPanelGroup.id))
      .all();

    if (groups.length === 0) return [];

    const items = this.db
      .select({
        item: schema.quickPanelItem,
        retailPrice: schema.productSku.retailPrice,
        skuStatus: schema.productSku.status,
        skuDeleted: schema.productSku.deletedAt,
      })
      .from(schema.quickPanelItem)
      .leftJoin(schema.productSku, eq(schema.quickPanelItem.skuId, schema.productSku.id))
      .orderBy(asc(schema.quickPanelItem.sort), asc(schema.quickPanelItem.id))
      .all();

    const skuIds = items
      .map((i) => i.item.skuId)
      .filter((id): id is number => id !== null && id !== undefined);
    const barcodeMap = new Map<number, string>();
    if (skuIds.length > 0) {
      const bcRows = this.db
        .select()
        .from(schema.productBarcode)
        .where(inArray(schema.productBarcode.skuId, skuIds))
        .orderBy(desc(schema.productBarcode.isPrimary))
        .all();
      for (const b of bcRows) {
        if (!barcodeMap.has(b.skuId)) {
          barcodeMap.set(b.skuId, b.barcode);
        }
      }
    }

    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      color: g.color,
      sort: g.sort,
      items: items
        .filter(
          (i) =>
            i.item.groupId === g.id &&
            (i.item.itemType === 'temp' || (i.skuStatus === 1 && i.skuDeleted === null)),
        )
        .map((i) => ({
          id: i.item.id,
          groupId: i.item.groupId,
          itemType: i.item.itemType as 'sku' | 'temp',
          skuId: i.item.skuId,
          label: i.item.label,
          retailPriceFen: i.retailPrice ?? null,
          barcode: i.item.skuId ? (barcodeMap.get(i.item.skuId) ?? null) : null,
          color: i.item.color,
          sort: i.item.sort,
        })),
    }));
  }

  // ==================== 实时防崩溃购物车持久化 ====================

  getCurrentCart(terminalId: number): CartSnapshot | null {
    const row = this.db
      .select()
      .from(schema.currentCart)
      .where(eq(schema.currentCart.terminalId, terminalId))
      .get();
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.cartJson) as CartSnapshot;
      if (!parsed.lines || parsed.lines.length === 0) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  saveCurrentCart(terminalId: number, cashierId: number, cart: CartSnapshot): void {
    const now = Date.now();
    if (cart.lines.length === 0) {
      this.clearCurrentCart(terminalId);
      return;
    }
    const jsonStr = JSON.stringify(cart);
    this.db
      .insert(schema.currentCart)
      .values({
        terminalId,
        cashierId,
        cartJson: jsonStr,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: schema.currentCart.terminalId,
        set: {
          cashierId,
          cartJson: jsonStr,
          updatedAt: now,
        },
      })
      .run();
  }

  clearCurrentCart(terminalId: number): void {
    this.db
      .delete(schema.currentCart)
      .where(eq(schema.currentCart.terminalId, terminalId))
      .run();
  }

  // ==================== 挂单与取单 (F4 / F5) ====================

  countSuspendedOrders(terminalId: number): number {
    const row = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.suspendedOrder)
      .where(
        and(
          eq(schema.suspendedOrder.terminalId, terminalId),
          eq(schema.suspendedOrder.status, 'suspended'),
        ),
      )
      .get();
    return Number(row?.cnt ?? 0);
  }

  createSuspendedOrder(params: {
    terminalId: number;
    cashierId: number;
    totalQty: number;
    amountFen: number;
    remark: string;
    cart: CartSnapshot;
  }): SuspendedOrderDTO {
    const id = generateUuidV7();
    const now = Date.now();
    this.db
      .insert(schema.suspendedOrder)
      .values({
        id,
        terminalId: params.terminalId,
        cashierId: params.cashierId,
        memberId: params.cart.member?.id ?? null,
        totalQty: params.totalQty,
        amount: params.amountFen,
        remark: params.remark,
        cartJson: JSON.stringify(params.cart),
        status: 'suspended',
        createdAt: now,
        updatedAt: now,
      })
      .run();

    this.clearCurrentCart(params.terminalId);
    return this.listSuspendedOrders(params.terminalId).find((o) => o.id === id)!;
  }

  listSuspendedOrders(terminalId: number): SuspendedOrderDTO[] {
    const rows = this.db
      .select({
        so: schema.suspendedOrder,
        cashierName: schema.employee.name,
        memberName: schema.member.name,
      })
      .from(schema.suspendedOrder)
      .innerJoin(schema.employee, eq(schema.suspendedOrder.cashierId, schema.employee.id))
      .leftJoin(schema.member, eq(schema.suspendedOrder.memberId, schema.member.id))
      .where(
        and(
          eq(schema.suspendedOrder.terminalId, terminalId),
          eq(schema.suspendedOrder.status, 'suspended'),
        ),
      )
      .orderBy(desc(schema.suspendedOrder.createdAt))
      .all();

    return rows.map((r) => {
      const cart = JSON.parse(r.so.cartJson) as CartSnapshot;
      return {
        id: r.so.id,
        terminalId: r.so.terminalId,
        cashierId: r.so.cashierId,
        cashierName: r.cashierName,
        memberId: r.so.memberId,
        memberName: r.memberName ?? null,
        totalQty: r.so.totalQty,
        amountFen: r.so.amount,
        lineCount: cart.lines.length,
        remark: r.so.remark,
        cart,
        createdAt: r.so.createdAt,
      };
    });
  }

  resumeSuspendedOrder(id: string, terminalId: number): CartSnapshot | null {
    const row = this.db
      .select()
      .from(schema.suspendedOrder)
      .where(
        and(
          eq(schema.suspendedOrder.id, id),
          eq(schema.suspendedOrder.terminalId, terminalId),
          eq(schema.suspendedOrder.status, 'suspended'),
        ),
      )
      .get();
    if (!row) return null;

    const now = Date.now();
    this.db
      .update(schema.suspendedOrder)
      .set({ status: 'resumed', resumedAt: now, updatedAt: now })
      .where(eq(schema.suspendedOrder.id, id))
      .run();

    return JSON.parse(row.cartJson) as CartSnapshot;
  }

  cancelSuspendedOrder(id: string, terminalId: number): boolean {
    const now = Date.now();
    const res = this.db
      .update(schema.suspendedOrder)
      .set({ status: 'cancelled', updatedAt: now })
      .where(
        and(
          eq(schema.suspendedOrder.id, id),
          eq(schema.suspendedOrder.terminalId, terminalId),
          eq(schema.suspendedOrder.status, 'suspended'),
        ),
      )
      .run();
    return res.changes > 0;
  }

  // ==================== 当班班次保障 ====================

  getActiveShift(terminalId: number): ActiveShiftDTO | null {
    const row = this.db
      .select({
        s: schema.shift,
        cashierName: schema.employee.name,
      })
      .from(schema.shift)
      .innerJoin(schema.employee, eq(schema.shift.cashierId, schema.employee.id))
      .where(and(eq(schema.shift.terminalId, terminalId), eq(schema.shift.status, 'open')))
      .orderBy(desc(schema.shift.startAt))
      .get();

    if (!row) return null;
    return {
      id: row.s.id,
      shiftNo: row.s.shiftNo,
      cashierId: row.s.cashierId,
      cashierName: row.cashierName,
      bizDate: row.s.bizDate,
      startAt: row.s.startAt,
      openingCashFen: row.s.openingCash,
      orderCount: row.s.orderCount,
      salesAmountFen: row.s.salesAmount,
    };
  }

  ensureOrOpenShift(params: {
    terminalId: number;
    cashierId: number;
    bizDate: string;
    openingCashFen?: number;
  }): ActiveShiftDTO {
    const existing = this.getActiveShift(params.terminalId);
    if (existing) {
      if (params.openingCashFen !== undefined && existing.orderCount === 0) {
        this.db
          .update(schema.shift)
          .set({ openingCash: params.openingCashFen, updatedAt: Date.now() })
          .where(eq(schema.shift.id, existing.id))
          .run();
        return this.getActiveShift(params.terminalId)!;
      }
      return existing;
    }

    const catRepo = new CatalogRepository(this.db);
    const seq = catRepo.nextSequence(`BC:${params.bizDate}`, 1);
    const shiftNo = formatBizDocNo('BC', params.bizDate, seq);
    const id = generateUuidV7();
    const now = Date.now();

    this.db
      .insert(schema.shift)
      .values({
        id,
        shiftNo,
        terminalId: params.terminalId,
        cashierId: params.cashierId,
        bizDate: params.bizDate,
        startAt: now,
        status: 'open',
        openingCash: params.openingCashFen ?? 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    return this.getActiveShift(params.terminalId)!;
  }

  // ==================== 收银台会员快速搜索与新增 (F2) ====================

  searchMembersForPos(keyword: string): CartMemberSnapshot[] {
    const q = keyword.trim();
    if (!q) return [];

    const is4Digits = /^\d{4}$/.test(q);
    const whereCond = and(
      isNull(schema.member.deletedAt),
      eq(schema.member.status, 1),
      is4Digits
        ? or(
            eq(schema.member.phoneLast4, q),
            like(schema.member.cardNo, `%${q}%`),
            like(schema.member.phone, `%${q}%`),
          )
        : or(
            eq(schema.member.phone, q),
            eq(schema.member.cardNo, q),
            like(schema.member.phone, `%${q}%`),
            like(schema.member.cardNo, `%${q}%`),
            like(schema.member.name, `%${q}%`),
          ),
    );

    const rows = this.db
      .select({
        m: schema.member,
        lv: schema.memberLevel,
      })
      .from(schema.member)
      .innerJoin(schema.memberLevel, eq(schema.member.levelId, schema.memberLevel.id))
      .where(whereCond)
      .limit(20)
      .all();

    const bizDate = computeBizDate(Date.now(), '00:00');
    return rows.map((r) => {
      const isBday = isMemberBirthdayToday(r.m.birthdayMd, bizDate);
      const effectiveDiscountBp =
        isBday && r.lv.birthdayDiscountBp !== null
          ? Math.min(r.lv.discountBp, r.lv.birthdayDiscountBp)
          : r.lv.discountBp;
      return {
        id: r.m.id,
        cardNo: r.m.cardNo,
        phone: r.m.phone,
        name: r.m.name || '会员顾客',
        levelId: r.lv.id,
        levelName: r.lv.name,
        discountBp: effectiveDiscountBp,
        useMemberPrice: r.lv.useMemberPrice === 1,
        points: r.m.points,
        totalBalanceFen: r.m.balancePrincipal + r.m.balanceGift,
        balancePrincipalFen: r.m.balancePrincipal,
        balanceGiftFen: r.m.balanceGift,
        hasPayPassword: Boolean(r.m.payPasswordHash),
        isBirthdayToday: isBday,
      };
    });
  }

  quickCreateMember(phone: string, name: string, operatorId: number): CartMemberSnapshot {
    const catRepo = new CatalogRepository(this.db);
    const levels = this.db
      .select()
      .from(schema.memberLevel)
      .orderBy(asc(schema.memberLevel.sort))
      .all();
    const baseLevel = levels[0]!;

    const seq = catRepo.nextSequence('SEQ_MEMBER_CARD', 90001);
    const cardNo = `VIP${seq}`;
    const now = Date.now();

    const inserted = this.db
      .insert(schema.member)
      .values({
        cardNo,
        phone,
        phoneLast4: phone.slice(-4),
        name: name || `尾号${phone.slice(-4)}会员`,
        gender: 0,
        levelId: baseLevel.id,
        points: 0,
        balancePrincipal: 0,
        balanceGift: 0,
        totalSpent: 0,
        totalOrders: 0,
        status: 1,
        createdBy: operatorId,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: schema.member.id })
      .get();

    return this.searchMembersForPos(phone).find((m) => m.id === inserted.id)!;
  }

  // ==================== 组装订单小票数据包 ====================

  buildSalesReceiptByOrder(
    criteria: { orderId?: string; orderNo?: string; latestOnTerminalId?: number },
    isReprint = false,
  ): SalesReceiptDTO | null {
    let orderRow: typeof schema.salesOrder.$inferSelect | undefined;

    if (criteria.orderId) {
      orderRow = this.db
        .select()
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.id, criteria.orderId))
        .get();
    } else if (criteria.orderNo) {
      orderRow = this.db
        .select()
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.orderNo, criteria.orderNo))
        .get();
    } else if (criteria.latestOnTerminalId) {
      orderRow = this.db
        .select()
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.terminalId, criteria.latestOnTerminalId))
        .orderBy(desc(schema.salesOrder.createdAt))
        .get();
    }

    if (!orderRow) return null;

    const storeRow = this.db.select().from(schema.store).where(eq(schema.store.id, 1)).get()!;
    const termRow = this.db
      .select()
      .from(schema.posTerminal)
      .where(eq(schema.posTerminal.id, orderRow.terminalId))
      .get()!;
    const cashierRow = this.db
      .select()
      .from(schema.employee)
      .where(eq(schema.employee.id, orderRow.cashierId))
      .get()!;

    const itemRows = this.db
      .select()
      .from(schema.salesOrderItem)
      .where(eq(schema.salesOrderItem.orderId, orderRow.id))
      .orderBy(asc(schema.salesOrderItem.lineNo))
      .all();

    const payRows = this.db
      .select({
        sp: schema.salesPayment,
        methodName: schema.payMethod.name,
      })
      .from(schema.salesPayment)
      .leftJoin(schema.payMethod, eq(schema.salesPayment.payMethod, schema.payMethod.code))
      .where(eq(schema.salesPayment.orderId, orderRow.id))
      .all();

    const discRows = this.db
      .select()
      .from(schema.salesOrderDiscount)
      .where(eq(schema.salesOrderDiscount.orderId, orderRow.id))
      .all();

    let memberInfo: SalesReceiptDTO['memberInfo'] = null;
    if (orderRow.memberId) {
      const mRow = this.db
        .select()
        .from(schema.member)
        .where(eq(schema.member.id, orderRow.memberId))
        .get();
      if (mRow) {
        memberInfo = {
          name: mRow.name || '会员',
          cardNo: mRow.cardNo,
          pointsEarned: orderRow.pointsEarned,
          pointsAfter: mRow.points,
        };
      }
    }

    const displayPieceCount = itemRows.reduce(
      (s, i) => s + (i.itemType === 'weighted' ? 1 : Math.max(1, Math.round(i.qty / 1000))),
      0,
    );

    const totalSavedFen =
      orderRow.promoDiscount +
      orderRow.memberDiscount +
      orderRow.manualDiscount +
      orderRow.couponDiscount +
      (orderRow.roundingAmount > 0 ? orderRow.roundingAmount : 0);

    return {
      orderId: orderRow.id,
      orderNo: orderRow.orderNo,
      storeName: storeRow.name,
      storeAddress: storeRow.address,
      storePhone: storeRow.phone,
      receiptFooter: storeRow.receiptFooter,
      terminalCode: termRow.code,
      cashierCode: cashierRow.code,
      cashierName: cashierRow.name,
      createdAt: orderRow.createdAt,
      isReprint,
      isPractice: orderRow.isPractice === 1,
      lines: itemRows.map((it) => ({
        lineNo: it.lineNo,
        name: it.productName,
        barcode: it.barcode || '-',
        specText: it.specText,
        isWeighted: it.itemType === 'weighted',
        isGift: it.isGift === 1,
        qtyMilli: it.qty,
        unitPriceFen: it.salePrice,
        originalPriceFen: it.retailPrice,
        amountFen: it.amount,
      })),
      displayPieceCount,
      originalAmountFen: orderRow.originalAmount,
      totalSavedFen,
      roundingAmountFen: orderRow.roundingAmount,
      payableAmountFen: orderRow.payableAmount,
      paidAmountFen: orderRow.paidAmount,
      changeAmountFen: orderRow.changeAmount,
      discounts: discRows.map((d) => ({ name: d.name, amountFen: d.amount })),
      payments: payRows.map((p) => ({
        methodName: p.methodName ?? p.sp.payMethod,
        amountFen: p.sp.amount,
        tenderedAmountFen: p.sp.tenderedAmount,
      })),
      memberInfo,
    };
  }
}
