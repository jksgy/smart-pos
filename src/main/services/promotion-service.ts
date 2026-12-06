/**
 * 第 7 阶段：促销活动与代金券管理及收银实时促销上下文 Service
 */

import crypto from 'crypto';
import { and, asc, desc, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { fenToYuanString } from '@shared/money';
import type {
  AppliedCouponDTO,
  ConflictResolutionMode,
  CouponDTO,
  CouponStatus,
  PromotionDefDTO,
  PromotionRuleDTO,
  PromotionRuleExtra,
  PromotionScopeDTO,
  PromotionScopeType,
  PromotionStackMode,
  PromotionStatus,
  PromotionTargetType,
  PromotionType,
  TimeRangeTuple,
} from '@shared/types/promotion';
import type {
  CreateCouponsInput,
  ListCouponsInput,
  ListPromotionsInput,
  QueryMemberPromoUsageInput,
  SavePromotionInput,
  UpdatePromotionStatusInput,
  VerifyCouponCodeInput,
  VoidCouponInput,
} from '@shared/validation/promotion-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, DrizzleDb, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import * as schema from '../db/schema';

const PROMO_CONFLICT_MODE_KEY = 'promo.conflict_resolution';

/** 安全解析 JSON 数组或对象 */
function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 构造分类父子映射，将给定分类 ID 展开为包含其全部子孙分类的 ID 数组 */
function expandCategoryDescendants(
  rootIds: readonly number[],
  allCategories: ReadonlyArray<{ id: number; parentId: number | null }>,
): number[] {
  if (rootIds.length === 0) return [];
  const childrenMap = new Map<number, number[]>();
  for (const c of allCategories) {
    if (c.parentId !== null) {
      const arr = childrenMap.get(c.parentId);
      if (arr) arr.push(c.id);
      else childrenMap.set(c.parentId, [c.id]);
    }
  }
  const result = new Set<number>();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    if (result.has(cur)) continue;
    result.add(cur);
    const kids = childrenMap.get(cur);
    if (kids) {
      for (const k of kids) queue.push(k);
    }
  }
  return Array.from(result);
}

/** 从数据库读取全局互斥促销冲突决策策略（默认 best_saving） */
export function readPromoConflictModeFromDb(db: DrizzleDb): ConflictResolutionMode {
  const row = db
    .select()
    .from(schema.systemSetting)
    .where(
      and(
        eq(schema.systemSetting.key, PROMO_CONFLICT_MODE_KEY),
        eq(schema.systemSetting.scopeTerminalId, 0),
      ),
    )
    .get();
  return row?.value === 'priority' ? 'priority' : 'best_saving';
}

/**
 * 批量组装完整 PromotionDefDTO（含阶梯规则、范围名称回显、赠品条码及 3 级分类子孙展开）
 * 供后台列表与收银结账事务直接共用
 */
export function hydratePromotionsFromDb(
  db: DrizzleDb,
  promoRows: ReadonlyArray<typeof schema.promotion.$inferSelect>,
): PromotionDefDTO[] {
  if (promoRows.length === 0) return [];

  const promoIds = promoRows.map((p) => p.id);
  const ruleRows = db
    .select()
    .from(schema.promotionRule)
    .where(inArray(schema.promotionRule.promotionId, promoIds))
    .orderBy(asc(schema.promotionRule.tier), asc(schema.promotionRule.id))
    .all();

  const scopeRows = db
    .select()
    .from(schema.promotionScope)
    .where(inArray(schema.promotionScope.promotionId, promoIds))
    .orderBy(asc(schema.promotionScope.id))
    .all();

  const allCategories = db
    .select({
      id: schema.category.id,
      name: schema.category.name,
      parentId: schema.category.parentId,
    })
    .from(schema.category)
    .where(isNull(schema.category.deletedAt))
    .all();
  const catNameMap = new Map(allCategories.map((c) => [c.id, c.name]));

  const allBrands = db
    .select({ id: schema.brand.id, name: schema.brand.name })
    .from(schema.brand)
    .where(isNull(schema.brand.deletedAt))
    .all();
  const brandNameMap = new Map(allBrands.map((b) => [b.id, b.name]));

  // 收集涉及到的全部 SKU ID（赠品 + 范围指定/排除 SKU）
  const skuIdSet = new Set<number>();
  for (const r of ruleRows) {
    if (r.giftSkuId) skuIdSet.add(r.giftSkuId);
  }
  for (const s of scopeRows) {
    if ((s.scopeType === 'sku' || s.scopeType === 'exclude_sku') && s.refId) {
      skuIdSet.add(s.refId);
    }
  }

  const skuMetaMap = new Map<number, { name: string; barcode: string }>();
  if (skuIdSet.size > 0) {
    const skuIds = Array.from(skuIdSet);
    const skuRows = db
      .select({
        skuId: schema.productSku.id,
        specText: schema.productSku.specText,
        productName: schema.product.name,
      })
      .from(schema.productSku)
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(inArray(schema.productSku.id, skuIds))
      .all();

    const bcRows = db
      .select()
      .from(schema.productBarcode)
      .where(inArray(schema.productBarcode.skuId, skuIds))
      .orderBy(desc(schema.productBarcode.isPrimary))
      .all();
    const bcMap = new Map<number, string>();
    for (const b of bcRows) {
      if (!bcMap.has(b.skuId)) bcMap.set(b.skuId, b.barcode);
    }

    for (const sr of skuRows) {
      const display = sr.specText ? `${sr.productName}(${sr.specText})` : sr.productName;
      skuMetaMap.set(sr.skuId, {
        name: display,
        barcode: bcMap.get(sr.skuId) ?? '',
      });
    }
  }

  const rulesByPromo = new Map<number, PromotionRuleDTO[]>();
  for (const r of ruleRows) {
    const giftMeta = r.giftSkuId ? skuMetaMap.get(r.giftSkuId) : undefined;
    const dto: PromotionRuleDTO = {
      id: r.id,
      tier: r.tier,
      thresholdAmountFen: r.thresholdAmount,
      thresholdQtyMilli: r.thresholdQty,
      discountAmountFen: r.discountAmount,
      discountBp: r.discountBp,
      specialPriceFen: r.specialPrice,
      giftSkuId: r.giftSkuId,
      giftSkuName: giftMeta?.name,
      giftSkuBarcode: giftMeta?.barcode,
      giftQtyMilli: r.giftQty,
      repeatable: r.repeatable === 1,
      extra: safeParseJson<PromotionRuleExtra | null>(r.extra, null),
    };
    const list = rulesByPromo.get(r.promotionId);
    if (list) list.push(dto);
    else rulesByPromo.set(r.promotionId, [dto]);
  }

  const scopesByPromo = new Map<number, PromotionScopeDTO[]>();
  for (const s of scopeRows) {
    let refName = '';
    if (s.scopeType === 'all') {
      refName = '全场商品';
    } else if (
      (s.scopeType === 'category' || s.scopeType === 'exclude_category') &&
      s.refId !== null
    ) {
      refName = catNameMap.get(s.refId) ?? `分类#${s.refId}`;
    } else if ((s.scopeType === 'brand' || s.scopeType === 'exclude_brand') && s.refId !== null) {
      refName = brandNameMap.get(s.refId) ?? `品牌#${s.refId}`;
    } else if ((s.scopeType === 'sku' || s.scopeType === 'exclude_sku') && s.refId !== null) {
      refName = skuMetaMap.get(s.refId)?.name ?? `SKU#${s.refId}`;
    }

    const dto: PromotionScopeDTO = {
      id: s.id,
      scopeType: s.scopeType as PromotionScopeType,
      refId: s.refId,
      refName,
      groupKey: s.groupKey,
      qtyMilli: s.qty,
    };
    const list = scopesByPromo.get(s.promotionId);
    if (list) list.push(dto);
    else scopesByPromo.set(s.promotionId, [dto]);
  }

  return promoRows.map((p) => {
    const scopes = scopesByPromo.get(p.id) ?? [];
    const includeCatRoots = scopes
      .filter((s) => s.scopeType === 'category' && s.refId !== null)
      .map((s) => s.refId!);
    const excludeCatRoots = scopes
      .filter((s) => s.scopeType === 'exclude_category' && s.refId !== null)
      .map((s) => s.refId!);

    return {
      id: p.id,
      name: p.name,
      type: p.type as PromotionType,
      status: p.status as PromotionStatus,
      priority: p.priority,
      stackMode: p.stackMode as PromotionStackMode,
      targetType: p.targetType as PromotionTargetType,
      targetLevelIds: safeParseJson<number[]>(p.targetLevels, []),
      startAt: p.startAt,
      endAt: p.endAt,
      weekdays: p.weekdays,
      timeRanges: safeParseJson<TimeRangeTuple[]>(p.timeRanges, []),
      limitPerOrderMilli: p.limitPerOrder,
      limitPerMemberMilli: p.limitPerMember,
      printName: p.printName,
      remark: p.remark,
      rules: rulesByPromo.get(p.id) ?? [],
      scopes,
      expandedIncludeCategoryIds: expandCategoryDescendants(includeCatRoots, allCategories),
      expandedExcludeCategoryIds: expandCategoryDescendants(excludeCatRoots, allCategories),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  });
}

/** 加载当前全部 active 状态的促销活动（供收银前台与结账事务调用） */
export function loadActivePromotionsFromDb(db: DrizzleDb): PromotionDefDTO[] {
  const rows = db
    .select()
    .from(schema.promotion)
    .where(eq(schema.promotion.status, 'active'))
    .orderBy(asc(schema.promotion.priority), asc(schema.promotion.id))
    .all();
  return hydratePromotionsFromDb(db, rows);
}

/**
 * 统计指定会员在配置了 limitPerMemberMilli 的促销活动中已享受的有效商品数量（千分位，已扣减退货量）
 */
export function computeMemberPromoUsedQtyMapFromDb(
  db: DrizzleDb,
  memberId: number,
  activePromos: readonly PromotionDefDTO[],
): Record<number, number> {
  const limitedPromos = activePromos.filter((p) => p.limitPerMemberMilli !== null);
  if (limitedPromos.length === 0) return {};

  const promoIds = limitedPromos.map((p) => p.id);
  const rows = db
    .select({
      promotionId: schema.salesOrderDiscount.promotionId,
      lineQty: schema.salesOrderItem.qty,
      refundedQty: schema.salesOrderItem.refundedQty,
    })
    .from(schema.salesOrderDiscount)
    .innerJoin(schema.salesOrder, eq(schema.salesOrderDiscount.orderId, schema.salesOrder.id))
    .innerJoin(
      schema.salesOrderDiscountAlloc,
      eq(schema.salesOrderDiscountAlloc.discountId, schema.salesOrderDiscount.id),
    )
    .innerJoin(
      schema.salesOrderItem,
      and(
        eq(schema.salesOrderItem.orderId, schema.salesOrder.id),
        eq(schema.salesOrderItem.lineNo, schema.salesOrderDiscountAlloc.lineNo),
      ),
    )
    .where(
      and(
        eq(schema.salesOrder.memberId, memberId),
        eq(schema.salesOrder.isPractice, 0),
        inArray(schema.salesOrderDiscount.promotionId, promoIds),
      ),
    )
    .all();

  const result: Record<number, number> = {};
  for (const r of rows) {
    if (!r.promotionId) continue;
    const netQty = Math.max(0, r.lineQty - r.refundedQty);
    result[r.promotionId] = (result[r.promotionId] ?? 0) + netQty;
  }
  return result;
}

const COUPON_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateRandomCode(prefix: string, randomLen = 8): string {
  const bytes = crypto.randomBytes(randomLen);
  let body = '';
  for (let i = 0; i < randomLen; i++) {
    body += COUPON_ALPHABET[bytes[i]! % COUPON_ALPHABET.length];
  }
  const cleanPrefix = prefix.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleanPrefix ? `${cleanPrefix}${body}` : body;
}

export class PromotionService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  // ==================== 收银前台实时促销与用券接口 ====================

  /** 收银前台拉取当前生效促销列表与互斥决策策略 */
  getPosPromoBootstrap(): {
    promotions: PromotionDefDTO[];
    conflictResolution: ConflictResolutionMode;
  } {
    sessionManager.requirePermission('pos.access');
    return {
      promotions: loadActivePromotionsFromDb(this.ctx.db),
      conflictResolution: readPromoConflictModeFromDb(this.ctx.db),
    };
  }

  /** 收银前台绑定会员后查询其限购促销历史已用数量 */
  getMemberPromoUsage(input: QueryMemberPromoUsageInput): Record<number, number> {
    sessionManager.requirePermission('pos.access');
    const activePromos = loadActivePromotionsFromDb(this.ctx.db);
    return computeMemberPromoUsedQtyMapFromDb(this.ctx.db, input.memberId, activePromos);
  }

  /** 收银前台扫码或输入预制代金券码进行核销前校验 */
  verifyCouponForPos(input: VerifyCouponCodeInput): AppliedCouponDTO {
    sessionManager.requirePermission('pos.access');
    const code = input.code.trim().toUpperCase();
    const row = this.ctx.db
      .select()
      .from(schema.coupon)
      .where(eq(schema.coupon.code, code))
      .get();

    if (!row) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: `未找到券码为「${code}」的代金券`,
        suggestion: '请核对券码是否输入正确，若为纸质不记名券可使用手工券面额录入。',
      });
    }
    if (row.status === 'used') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `代金券「${code}」已被核销使用，不可重复使用`,
      });
    }
    if (row.status === 'void') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `代金券「${code}」已作废，无法使用`,
      });
    }

    const now = Date.now();
    if (row.validFrom !== null && now < row.validFrom) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `代金券「${code}」尚未到生效时间`,
      });
    }
    if (row.validTo !== null && now > row.validTo) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `代金券「${code}」已过期失效`,
      });
    }

    if (
      input.currentSubtotalFen !== undefined &&
      row.minAmount > 0 &&
      input.currentSubtotalFen < row.minAmount
    ) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `该券需满 ${fenToYuanString(row.minAmount, true)} 可用，当前折后小计 ${fenToYuanString(input.currentSubtotalFen, true)}`,
        suggestion: '请继续添加商品达标后再核销此券。',
      });
    }

    return {
      couponId: row.id,
      code: row.code,
      name:
        row.minAmount > 0
          ? `满${fenToYuanString(row.minAmount)}减${fenToYuanString(row.faceAmount)}券(${row.code})`
          : `¥${fenToYuanString(row.faceAmount)}代金券(${row.code})`,
      faceAmountFen: row.faceAmount,
      minAmountFen: row.minAmount,
      isManual: false,
    };
  }

  // ==================== 后台促销活动管理 ====================

  getConflictMode(): { mode: ConflictResolutionMode } {
    sessionManager.requirePermission('promotion.view');
    return { mode: readPromoConflictModeFromDb(this.ctx.db) };
  }

  setConflictMode(mode: ConflictResolutionMode): { mode: ConflictResolutionMode } {
    const { session } = sessionManager.requirePermission('promotion.manage');
    const now = Date.now();
    this.ctx.db
      .insert(schema.systemSetting)
      .values({
        key: PROMO_CONFLICT_MODE_KEY,
        scopeTerminalId: 0,
        value: mode,
        updatedBy: session.employee.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
        set: {
          value: mode,
          updatedBy: session.employee.id,
          updatedAt: now,
        },
      })
      .run();

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'promotion.conflict_mode',
      module: 'promotion',
      targetType: 'system_setting',
      targetId: PROMO_CONFLICT_MODE_KEY,
      afterValue: { mode },
      reason: mode === 'best_saving' ? '切换为自动取顾客最优惠方案' : '切换为按优先级顺序执行',
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { mode };
  }

  listPromotions(input?: ListPromotionsInput): PromotionDefDTO[] {
    sessionManager.requirePermission('promotion.view');
    const conditions = [];
    if (input?.keyword) {
      conditions.push(like(schema.promotion.name, `%${input.keyword.trim()}%`));
    }
    if (input?.type) {
      conditions.push(eq(schema.promotion.type, input.type));
    }
    if (input?.status) {
      conditions.push(eq(schema.promotion.status, input.status));
    }

    const rows =
      conditions.length > 0
        ? this.ctx.db
            .select()
            .from(schema.promotion)
            .where(and(...conditions))
            .orderBy(asc(schema.promotion.priority), desc(schema.promotion.id))
            .all()
        : this.ctx.db
            .select()
            .from(schema.promotion)
            .orderBy(asc(schema.promotion.priority), desc(schema.promotion.id))
            .all();

    return hydratePromotionsFromDb(this.ctx.db, rows);
  }

  savePromotion(input: SavePromotionInput): PromotionDefDTO {
    const { session } = sessionManager.requirePermission('promotion.manage');
    if (input.startAt !== null && input.endAt !== null && input.endAt <= input.startAt) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '活动结束时间必须晚于开始时间',
      });
    }
    if (input.targetType === 'levels' && input.targetLevelIds.length === 0) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '适用对象为“指定会员等级”时，请至少勾选一个会员等级',
      });
    }

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const auditRepo = new AuditRepository(txCtx.db);
        let promoId = input.id;

        if (promoId) {
          const existing = txCtx.db
            .select()
            .from(schema.promotion)
            .where(eq(schema.promotion.id, promoId))
            .get();
          if (!existing) {
            throw new AppError({ code: 'NOT_FOUND', message: '要编辑的促销活动不存在' });
          }

          txCtx.db
            .update(schema.promotion)
            .set({
              name: input.name,
              type: input.type,
              status: input.status,
              priority: input.priority,
              stackMode: input.stackMode,
              targetType: input.targetType,
              targetLevels:
                input.targetType === 'levels' ? JSON.stringify(input.targetLevelIds) : null,
              startAt: input.startAt,
              endAt: input.endAt,
              weekdays: input.weekdays,
              timeRanges: input.timeRanges.length > 0 ? JSON.stringify(input.timeRanges) : null,
              limitPerOrder: input.limitPerOrderMilli,
              limitPerMember: input.limitPerMemberMilli,
              printName: input.printName || input.name,
              remark: input.remark,
              updatedAt: now,
            })
            .where(eq(schema.promotion.id, promoId))
            .run();

          txCtx.db
            .delete(schema.promotionRule)
            .where(eq(schema.promotionRule.promotionId, promoId))
            .run();
          txCtx.db
            .delete(schema.promotionScope)
            .where(eq(schema.promotionScope.promotionId, promoId))
            .run();
        } else {
          const inserted = txCtx.db
            .insert(schema.promotion)
            .values({
              name: input.name,
              type: input.type,
              status: input.status,
              priority: input.priority,
              stackMode: input.stackMode,
              targetType: input.targetType,
              targetLevels:
                input.targetType === 'levels' ? JSON.stringify(input.targetLevelIds) : null,
              startAt: input.startAt,
              endAt: input.endAt,
              weekdays: input.weekdays,
              timeRanges: input.timeRanges.length > 0 ? JSON.stringify(input.timeRanges) : null,
              limitPerOrder: input.limitPerOrderMilli,
              limitPerMember: input.limitPerMemberMilli,
              printName: input.printName || input.name,
              remark: input.remark,
              createdBy: session.employee.id,
              createdAt: now,
              updatedAt: now,
            })
            .returning({ id: schema.promotion.id })
            .get();
          promoId = inserted.id;
        }

        for (let idx = 0; idx < input.rules.length; idx++) {
          const r = input.rules[idx]!;
          txCtx.db
            .insert(schema.promotionRule)
            .values({
              promotionId: promoId,
              tier: r.tier ?? idx + 1,
              thresholdAmount: r.thresholdAmountFen,
              thresholdQty: r.thresholdQtyMilli,
              discountAmount: r.discountAmountFen,
              discountBp: r.discountBp,
              specialPrice: r.specialPriceFen,
              giftSkuId: r.giftSkuId,
              giftQty: r.giftQtyMilli,
              repeatable: r.repeatable ? 1 : 0,
              extra: r.extra ? JSON.stringify(r.extra) : null,
            })
            .run();
        }

        for (const s of input.scopes) {
          txCtx.db
            .insert(schema.promotionScope)
            .values({
              promotionId: promoId,
              scopeType: s.scopeType,
              refId: s.scopeType === 'all' ? null : s.refId,
              groupKey: s.groupKey,
              qty: s.qtyMilli,
            })
            .run();
        }

        auditRepo.insert({
          action: input.id ? 'promotion.update' : 'promotion.create',
          module: 'promotion',
          targetType: 'promotion',
          targetId: String(promoId),
          afterValue: { name: input.name, type: input.type, status: input.status },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        const savedRow = txCtx.db
          .select()
          .from(schema.promotion)
          .where(eq(schema.promotion.id, promoId))
          .get()!;
        return hydratePromotionsFromDb(txCtx.db, [savedRow])[0]!;
      },
      { ctx: this.ctx },
    );
  }

  updatePromotionStatus(input: UpdatePromotionStatusInput): PromotionDefDTO {
    const { session } = sessionManager.requirePermission('promotion.manage');
    const existing = this.ctx.db
      .select()
      .from(schema.promotion)
      .where(eq(schema.promotion.id, input.id))
      .get();
    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', message: '促销活动不存在' });
    }

    const now = Date.now();
    this.ctx.db
      .update(schema.promotion)
      .set({ status: input.status, updatedAt: now })
      .where(eq(schema.promotion.id, input.id))
      .run();

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'promotion.status',
      module: 'promotion',
      targetType: 'promotion',
      targetId: String(input.id),
      beforeValue: { status: existing.status },
      afterValue: { status: input.status },
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    const updated = this.ctx.db
      .select()
      .from(schema.promotion)
      .where(eq(schema.promotion.id, input.id))
      .get()!;
    return hydratePromotionsFromDb(this.ctx.db, [updated])[0]!;
  }

  duplicatePromotion(id: number): PromotionDefDTO {
    sessionManager.requirePermission('promotion.manage');
    const row = this.ctx.db.select().from(schema.promotion).where(eq(schema.promotion.id, id)).get();
    if (!row) {
      throw new AppError({ code: 'NOT_FOUND', message: '要复制的促销活动不存在' });
    }
    const hydrated = hydratePromotionsFromDb(this.ctx.db, [row])[0]!;
    return this.savePromotion({
      name: `${hydrated.name} (副本)`,
      type: hydrated.type,
      status: 'draft',
      priority: hydrated.priority,
      stackMode: hydrated.stackMode,
      targetType: hydrated.targetType,
      targetLevelIds: hydrated.targetLevelIds,
      startAt: hydrated.startAt,
      endAt: hydrated.endAt,
      weekdays: hydrated.weekdays,
      timeRanges: hydrated.timeRanges,
      limitPerOrderMilli: hydrated.limitPerOrderMilli,
      limitPerMemberMilli: hydrated.limitPerMemberMilli,
      printName: hydrated.printName,
      remark: hydrated.remark,
      rules: hydrated.rules.map((r) => ({
        tier: r.tier,
        thresholdAmountFen: r.thresholdAmountFen,
        thresholdQtyMilli: r.thresholdQtyMilli,
        discountAmountFen: r.discountAmountFen,
        discountBp: r.discountBp,
        specialPriceFen: r.specialPriceFen,
        giftSkuId: r.giftSkuId,
        giftQtyMilli: r.giftQtyMilli,
        repeatable: r.repeatable,
        extra: r.extra ?? null,
      })),
      scopes: hydrated.scopes.map((s) => ({
        scopeType: s.scopeType,
        refId: s.refId,
        groupKey: s.groupKey,
        qtyMilli: s.qtyMilli,
      })),
    });
  }

  deletePromotion(id: number): { deleted: true } {
    const { session } = sessionManager.requirePermission('promotion.manage');
    const existing = this.ctx.db
      .select()
      .from(schema.promotion)
      .where(eq(schema.promotion.id, id))
      .get();
    if (!existing) {
      throw new AppError({ code: 'NOT_FOUND', message: '促销活动不存在' });
    }

    const usedInOrder = this.ctx.db
      .select({ id: schema.salesOrderDiscount.id })
      .from(schema.salesOrderDiscount)
      .where(eq(schema.salesOrderDiscount.promotionId, id))
      .get();
    if (usedInOrder) {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '该促销活动已产生历史成交订单，为保障财务报表追溯完整性禁止物理删除',
        suggestion: '请将其状态切换为“已暂停”或“已结束”。',
      });
    }

    runInTransaction(
      (txCtx) => {
        txCtx.db.delete(schema.promotionRule).where(eq(schema.promotionRule.promotionId, id)).run();
        txCtx.db.delete(schema.promotionScope).where(eq(schema.promotionScope.promotionId, id)).run();
        txCtx.db.delete(schema.promotion).where(eq(schema.promotion.id, id)).run();

        const auditRepo = new AuditRepository(txCtx.db);
        auditRepo.insert({
          action: 'promotion.delete',
          module: 'promotion',
          targetType: 'promotion',
          targetId: String(id),
          beforeValue: { name: existing.name, type: existing.type },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx },
    );

    return { deleted: true };
  }

  // ==================== 预制代金券管理 ====================

  listCoupons(input: ListCouponsInput): { items: CouponDTO[]; total: number } {
    sessionManager.requirePermission('promotion.view');
    const conditions = [];
    if (input.keyword) {
      conditions.push(like(schema.coupon.code, `%${input.keyword.trim().toUpperCase()}%`));
    }
    if (input.status) {
      conditions.push(eq(schema.coupon.status, input.status));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const totalRow = whereClause
      ? this.ctx.db
          .select({ cnt: sql<number>`COUNT(*)` })
          .from(schema.coupon)
          .where(whereClause)
          .get()
      : this.ctx.db
          .select({ cnt: sql<number>`COUNT(*)` })
          .from(schema.coupon)
          .get();

    const offset = (input.page - 1) * input.pageSize;
    const rows = whereClause
      ? this.ctx.db
          .select({
            cp: schema.coupon,
            orderNo: schema.salesOrder.orderNo,
          })
          .from(schema.coupon)
          .leftJoin(schema.salesOrder, eq(schema.coupon.usedOrderId, schema.salesOrder.id))
          .where(whereClause)
          .orderBy(desc(schema.coupon.id))
          .limit(input.pageSize)
          .offset(offset)
          .all()
      : this.ctx.db
          .select({
            cp: schema.coupon,
            orderNo: schema.salesOrder.orderNo,
          })
          .from(schema.coupon)
          .leftJoin(schema.salesOrder, eq(schema.coupon.usedOrderId, schema.salesOrder.id))
          .orderBy(desc(schema.coupon.id))
          .limit(input.pageSize)
          .offset(offset)
          .all();

    return {
      total: Number(totalRow?.cnt ?? 0),
      items: rows.map((r) => ({
        id: r.cp.id,
        code: r.cp.code,
        faceAmountFen: r.cp.faceAmount,
        minAmountFen: r.cp.minAmount,
        validFrom: r.cp.validFrom,
        validTo: r.cp.validTo,
        status: r.cp.status as CouponStatus,
        usedOrderId: r.cp.usedOrderId,
        usedOrderNo: r.orderNo ?? null,
        usedAt: r.cp.usedAt,
        createdAt: r.cp.createdAt,
      })),
    };
  }

  createCoupons(input: CreateCouponsInput): { createdCount: number; codes: string[] } {
    const { session } = sessionManager.requirePermission('promotion.coupon.manage');
    if (input.validFrom !== null && input.validTo !== null && input.validTo <= input.validFrom) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '代金券有效期截止时间必须晚于开始时间',
      });
    }

    return runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const codes: string[] = [];

        if (input.customCode && input.customCode.trim()) {
          const code = input.customCode.trim().toUpperCase();
          const dup = txCtx.db
            .select({ id: schema.coupon.id })
            .from(schema.coupon)
            .where(eq(schema.coupon.code, code))
            .get();
          if (dup) {
            throw new AppError({
              code: 'DUPLICATE_RECORD',
              message: `代金券码「${code}」已存在，请更换券码`,
            });
          }
          txCtx.db
            .insert(schema.coupon)
            .values({
              code,
              faceAmount: input.faceAmountFen,
              minAmount: input.minAmountFen,
              validFrom: input.validFrom,
              validTo: input.validTo,
              status: 'unused',
              createdBy: session.employee.id,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          codes.push(code);
        } else {
          let attempts = 0;
          while (codes.length < input.count) {
            attempts++;
            if (attempts > input.count * 10 + 50) {
              throw new AppError({
                code: 'INTERNAL_ERROR',
                message: '生成唯一券码重试次数超限，请更换前缀重试',
              });
            }
            const candidate = generateRandomCode(input.prefix, 8);
            if (codes.includes(candidate)) continue;
            const dup = txCtx.db
              .select({ id: schema.coupon.id })
              .from(schema.coupon)
              .where(eq(schema.coupon.code, candidate))
              .get();
            if (dup) continue;

            txCtx.db
              .insert(schema.coupon)
              .values({
                code: candidate,
                faceAmount: input.faceAmountFen,
                minAmount: input.minAmountFen,
                validFrom: input.validFrom,
                validTo: input.validTo,
                status: 'unused',
                createdBy: session.employee.id,
                createdAt: now,
                updatedAt: now,
              })
              .run();
            codes.push(candidate);
          }
        }

        const auditRepo = new AuditRepository(txCtx.db);
        auditRepo.insert({
          action: 'promotion.coupon.create',
          module: 'promotion',
          targetType: 'coupon',
          targetId: codes[0] ?? '',
          afterValue: {
            count: codes.length,
            faceAmountFen: input.faceAmountFen,
            minAmountFen: input.minAmountFen,
          },
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return { createdCount: codes.length, codes };
      },
      { ctx: this.ctx },
    );
  }

  voidCoupon(input: VoidCouponInput): { voided: true } {
    const { session } = sessionManager.requirePermission('promotion.coupon.manage');
    const row = this.ctx.db
      .select()
      .from(schema.coupon)
      .where(eq(schema.coupon.id, input.id))
      .get();
    if (!row) {
      throw new AppError({ code: 'NOT_FOUND', message: '代金券不存在' });
    }
    if (row.status === 'used') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '已核销使用的代金券不能作废',
      });
    }

    const now = Date.now();
    this.ctx.db
      .update(schema.coupon)
      .set({ status: 'void', updatedAt: now })
      .where(eq(schema.coupon.id, input.id))
      .run();

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'promotion.coupon.void',
      module: 'promotion',
      targetType: 'coupon',
      targetId: row.code,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return { voided: true };
  }
}
