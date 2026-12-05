/**
 * 第 5 阶段：库存盘点（全盘/分类盘/抽盘、多人分区扫码累加、冻结销售、盈亏调账）与报损/报溢 Service
 */

import { and, asc, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound, milliToQtyString } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import { calcStockTargetAdjustment } from '@shared/pricing/inventory-cost';
import type { PaginatedResult } from '@shared/types/domain';
import {
  InventoryDocStatus,
  STOCK_ADJUST_REASONS,
  StockAdjustDTO,
  StockAdjustReasonCode,
  StockAdjustType,
  StocktakeDTO,
  StocktakeScopeType,
  StocktakeStatus,
} from '@shared/types/inventory';
import { computeBizDate, formatBizDocNo } from '@shared/utils/biz-date';
import { generateUuidV7 } from '@shared/utils/uuid';
import type {
  ApproveStocktakeInput,
  CreateStocktakeInput,
  QueryStockAdjustsInput,
  QueryStocktakesInput,
  RecordStocktakeScanInput,
  SaveStockAdjustInput,
  SetStocktakeItemCountInput,
} from '@shared/validation/inventory-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, DrizzleDb, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { productIndexCache } from './product-index-cache';

const REASON_LABEL_MAP = new Map(STOCK_ADJUST_REASONS.map((r) => [r.code, r.label]));

export class StocktakeAndAdjustService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  // ==================== 1. 库存盘点单管理 ====================

  queryStocktakes(input: QueryStocktakesInput): PaginatedResult<StocktakeDTO> {
    const canCost = this.requireStockReadAndCheckCost();
    const whereClause =
      input.status !== 'all' ? eq(schema.stocktake.status, input.status) : undefined;

    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.stocktake)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select()
      .from(schema.stocktake)
      .where(whereClause)
      .orderBy(desc(schema.stocktake.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const empMap = this.loadEmployeeNameMap(rows.flatMap((r) => [r.createdBy, r.approvedBy]));

    return {
      items: rows.map((st) => this.mapStocktakeHeader(this.ctx.db, st, empMap, canCost)),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  getStocktakeDetail(id: string): StocktakeDTO {
    const canCost = this.requireStockReadAndCheckCost();
    const dto = this.buildStocktakeDetail(this.ctx.db, id, canCost);
    if (!dto) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到指定盘点单' });
    }
    return dto;
  }

  /** 创建库存盘点单（生成账面库存快照，可选开启盘点冻结销售） */
  createStocktake(input: CreateStocktakeInput): StocktakeDTO {
    const { session } = sessionManager.requirePermission('stock.stocktake.create');

    const createdId = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        let scopeValue: string | null = null;
        let targetSkuRows: Array<{
          skuId: number;
          skuCode: string;
          specText: string;
          refPurchasePrice: number | null;
          productName: string;
        }> = [];

        if (input.scopeType === 'full') {
          targetSkuRows = txCtx.db
            .select({
              skuId: schema.productSku.id,
              skuCode: schema.productSku.skuCode,
              specText: schema.productSku.specText,
              refPurchasePrice: schema.productSku.refPurchasePrice,
              productName: schema.product.name,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(
              and(
                isNull(schema.productSku.deletedAt),
                isNull(schema.product.deletedAt),
                isNull(schema.productSku.stockBaseSkuId),
                inArray(schema.product.productType, ['normal', 'weighted']),
              ),
            )
            .orderBy(asc(schema.product.code), asc(schema.productSku.id))
            .all();
        } else if (input.scopeType === 'category') {
          if (!input.categoryId) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              message: '按分类盘点时必须选择商品分类',
            });
          }
          const catRow = txCtx.db
            .select()
            .from(schema.category)
            .where(eq(schema.category.id, input.categoryId))
            .get();
          if (!catRow) {
            throw new AppError({ code: 'NOT_FOUND', message: '所选分类不存在' });
          }
          scopeValue = `${catRow.id}:${catRow.name}`;

          const subCats = txCtx.db
            .select({ id: schema.category.id })
            .from(schema.category)
            .where(
              or(
                eq(schema.category.id, catRow.id),
                like(schema.category.path, `${catRow.path}%`),
              ),
            )
            .all();
          const catIds = subCats.map((c) => c.id);

          targetSkuRows = txCtx.db
            .select({
              skuId: schema.productSku.id,
              skuCode: schema.productSku.skuCode,
              specText: schema.productSku.specText,
              refPurchasePrice: schema.productSku.refPurchasePrice,
              productName: schema.product.name,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(
              and(
                inArray(schema.product.categoryId, catIds),
                isNull(schema.productSku.deletedAt),
                isNull(schema.product.deletedAt),
                isNull(schema.productSku.stockBaseSkuId),
                inArray(schema.product.productType, ['normal', 'weighted']),
              ),
            )
            .orderBy(asc(schema.product.code))
            .all();
        } else {
          if (!input.sampleSkuIds || input.sampleSkuIds.length === 0) {
            throw new AppError({
              code: 'VALIDATION_ERROR',
              message: '抽盘模式下请至少选择或扫描一件要盘点的商品',
            });
          }
          // 若抽盘选中了整箱拆零 SKU，自动归一到其基础单品 SKU
          const rawSkus = txCtx.db
            .select()
            .from(schema.productSku)
            .where(inArray(schema.productSku.id, input.sampleSkuIds))
            .all();
          const baseIds = Array.from(
            new Set(rawSkus.map((s) => s.stockBaseSkuId ?? s.id)),
          );
          scopeValue = `抽盘 ${baseIds.length} 项`;

          targetSkuRows = txCtx.db
            .select({
              skuId: schema.productSku.id,
              skuCode: schema.productSku.skuCode,
              specText: schema.productSku.specText,
              refPurchasePrice: schema.productSku.refPurchasePrice,
              productName: schema.product.name,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(
              and(
                inArray(schema.productSku.id, baseIds),
                isNull(schema.productSku.deletedAt),
                inArray(schema.product.productType, ['normal', 'weighted']),
              ),
            )
            .all();
        }

        if (targetSkuRows.length === 0) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '所选盘点范围内没有可盘点的实物商品',
          });
        }

        const skuIds = targetSkuRows.map((s) => s.skuId);
        const invRows = txCtx.db
          .select()
          .from(schema.inventory)
          .where(inArray(schema.inventory.skuId, skuIds))
          .all();
        const invMap = new Map(invRows.map((i) => [i.skuId, i]));

        // 检查是否已有商品处于另一张盘点单冻结中
        const alreadyFrozen = targetSkuRows.find((s) => invMap.get(s.skuId)?.frozen === 1);
        if (alreadyFrozen) {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `商品「${alreadyFrozen.productName}」已被另一张进行中的冻结盘点单锁定`,
            suggestion: '请先审核完成或作废原有的冻结盘点单。',
          });
        }

        const bcRows = txCtx.db
          .select()
          .from(schema.productBarcode)
          .where(inArray(schema.productBarcode.skuId, skuIds))
          .orderBy(desc(schema.productBarcode.isPrimary))
          .all();
        const bcMap = new Map<number, string>();
        for (const b of bcRows) {
          if (!bcMap.has(b.skuId)) bcMap.set(b.skuId, b.barcode);
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const seq = catRepo.nextSequence(`PD:${bizDate}`, 1);
        const stocktakeNo = formatBizDocNo('PD', bizDate, seq);
        const stId = generateUuidV7();

        txCtx.db
          .insert(schema.stocktake)
          .values({
            id: stId,
            stocktakeNo,
            scopeType: input.scopeType,
            scopeValue,
            freezeSales: input.freezeSales ? 1 : 0,
            status: 'counting',
            snapshotAt: now,
            remark: input.remark,
            createdBy: session.employee.id,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        for (const s of targetSkuRows) {
          const inv = invMap.get(s.skuId);
          const bookQty = inv?.qty ?? 0;
          const unitCost =
            inv && inv.qty > 0 && inv.costAmount > 0
              ? divRound(inv.costAmount * 1000, inv.qty)
              : (s.refPurchasePrice ?? 0);

          txCtx.db
            .insert(schema.stocktakeItem)
            .values({
              stocktakeId: stId,
              skuId: s.skuId,
              barcode: bcMap.get(s.skuId) ?? s.skuCode,
              productName: s.productName,
              specText: s.specText,
              bookQty,
              countedQty: null,
              diffQty: null,
              unitCost,
              diffAmount: null,
            })
            .run();

          if (input.freezeSales) {
            txCtx.db
              .insert(schema.inventory)
              .values({
                skuId: s.skuId,
                qty: bookQty,
                costAmount: inv?.costAmount ?? 0,
                frozen: 1,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.inventory.skuId,
                set: { frozen: 1, updatedAt: now },
              })
              .run();
          }
        }

        auditRepo.insert({
          action: 'stock.stocktake.create',
          module: 'stock',
          targetType: 'stocktake',
          targetId: stocktakeNo,
          afterValue: {
            stocktakeNo,
            scopeType: input.scopeType,
            itemCount: targetSkuRows.length,
            freezeSales: input.freezeSales,
          },
          reason: input.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return stId;
      },
      { ctx: this.ctx },
    );

    return this.getStocktakeDetail(createdId);
  }

  /** 多人分区扫码累加盘点数量（支持整箱条码自动按换算比累加到基础单品） */
  recordStocktakeScan(input: RecordStocktakeScanInput): StocktakeDTO {
    const { session } = sessionManager.requirePermission('stock.stocktake.create');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const stRow = txCtx.db
          .select()
          .from(schema.stocktake)
          .where(eq(schema.stocktake.id, input.stocktakeId))
          .get();
        if (!stRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '盘点单不存在' });
        }
        if (stRow.status !== 'counting') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '该盘点单已结束盘点，无法继续扫码录入',
          });
        }

        const scannedMeta = txCtx.db
          .select({
            sku: schema.productSku,
            prod: schema.product,
          })
          .from(schema.productSku)
          .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
          .where(eq(schema.productSku.id, input.skuId))
          .get();
        if (!scannedMeta) {
          throw new AppError({ code: 'NOT_FOUND', message: '所扫商品不存在' });
        }
        if (scannedMeta.prod.productType === 'combo' || scannedMeta.prod.productType === 'service') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '组合套餐或服务商品无需盘点实物库存',
          });
        }

        // 若扫了整箱码，自动折算为基础单品数量
        const targetSkuId = scannedMeta.sku.stockBaseSkuId ?? scannedMeta.sku.id;
        const ratio = scannedMeta.sku.stockBaseSkuId ? Math.max(1, scannedMeta.sku.stockRatio) : 1;
        const addQtyMilli = input.qtyMilli * ratio;

        txCtx.db
          .insert(schema.stocktakeCountRecord)
          .values({
            stocktakeId: stRow.id,
            skuId: targetSkuId,
            zone: input.zone || '默认盘点区',
            qty: addQtyMilli,
            countedBy: session.employee.id,
            createdAt: now,
          })
          .run();

        const existingItem = txCtx.db
          .select()
          .from(schema.stocktakeItem)
          .where(
            and(
              eq(schema.stocktakeItem.stocktakeId, stRow.id),
              eq(schema.stocktakeItem.skuId, targetSkuId),
            ),
          )
          .get();

        if (existingItem) {
          const nextCounted = (existingItem.countedQty ?? 0) + addQtyMilli;
          const diffQty = nextCounted - existingItem.bookQty;
          const unitCost = existingItem.unitCost ?? 0;
          const diffAmount = divRound(diffQty * unitCost, 1000);

          txCtx.db
            .update(schema.stocktakeItem)
            .set({
              countedQty: nextCounted,
              diffQty,
              diffAmount,
            })
            .where(eq(schema.stocktakeItem.id, existingItem.id))
            .run();
        } else {
          // 盘点过程中扫到原抽盘外的新实物商品，自动追加进盘点明细
          const baseMeta = txCtx.db
            .select({
              sku: schema.productSku,
              prodName: schema.product.name,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(eq(schema.productSku.id, targetSkuId))
            .get()!;
          const inv = txCtx.db
            .select()
            .from(schema.inventory)
            .where(eq(schema.inventory.skuId, targetSkuId))
            .get();
          const bc = txCtx.db
            .select()
            .from(schema.productBarcode)
            .where(eq(schema.productBarcode.skuId, targetSkuId))
            .orderBy(desc(schema.productBarcode.isPrimary))
            .get();

          const bookQty = inv?.qty ?? 0;
          const unitCost =
            inv && inv.qty > 0 && inv.costAmount > 0
              ? divRound(inv.costAmount * 1000, inv.qty)
              : (baseMeta.sku.refPurchasePrice ?? 0);
          const diffQty = addQtyMilli - bookQty;
          const diffAmount = divRound(diffQty * unitCost, 1000);

          txCtx.db
            .insert(schema.stocktakeItem)
            .values({
              stocktakeId: stRow.id,
              skuId: targetSkuId,
              barcode: bc?.barcode ?? baseMeta.sku.skuCode,
              productName: baseMeta.prodName,
              specText: baseMeta.sku.specText,
              bookQty,
              countedQty: addQtyMilli,
              diffQty,
              unitCost,
              diffAmount,
            })
            .run();

          if (stRow.freezeSales === 1) {
            txCtx.db
              .insert(schema.inventory)
              .values({
                skuId: targetSkuId,
                qty: bookQty,
                costAmount: inv?.costAmount ?? 0,
                frozen: 1,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.inventory.skuId,
                set: { frozen: 1, updatedAt: now },
              })
              .run();
          }
        }

        this.refreshStocktakeSummaryTotals(txCtx.db, stRow.id, now);
      },
      { ctx: this.ctx },
    );

    return this.getStocktakeDetail(input.stocktakeId);
  }

  /** 在盘点明细表格直接修改/核定某商品的最终实盘数量 */
  setStocktakeItemCount(input: SetStocktakeItemCountInput): StocktakeDTO {
    const { session } = sessionManager.requirePermission('stock.stocktake.create');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const stRow = txCtx.db
          .select()
          .from(schema.stocktake)
          .where(eq(schema.stocktake.id, input.stocktakeId))
          .get();
        if (!stRow || stRow.status !== 'counting') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '仅盘点中的单据可修改实盘数量',
          });
        }

        const item = txCtx.db
          .select()
          .from(schema.stocktakeItem)
          .where(
            and(
              eq(schema.stocktakeItem.stocktakeId, stRow.id),
              eq(schema.stocktakeItem.skuId, input.skuId),
            ),
          )
          .get();
        if (!item) {
          throw new AppError({ code: 'NOT_FOUND', message: '盘点明细中未找到该商品' });
        }

        const prev = item.countedQty ?? 0;
        const delta = input.countedQtyMilli - prev;
        if (delta !== 0 || item.countedQty === null) {
          txCtx.db
            .insert(schema.stocktakeCountRecord)
            .values({
              stocktakeId: stRow.id,
              skuId: input.skuId,
              zone: input.zone || '人工核定',
              qty: delta,
              countedBy: session.employee.id,
              createdAt: now,
            })
            .run();
        }

        const diffQty = input.countedQtyMilli - item.bookQty;
        const diffAmount = divRound(diffQty * (item.unitCost ?? 0), 1000);

        txCtx.db
          .update(schema.stocktakeItem)
          .set({
            countedQty: input.countedQtyMilli,
            diffQty,
            diffAmount,
          })
          .where(eq(schema.stocktakeItem.id, item.id))
          .run();

        this.refreshStocktakeSummaryTotals(txCtx.db, stRow.id, now);
      },
      { ctx: this.ctx },
    );

    return this.getStocktakeDetail(input.stocktakeId);
  }

  /** 审核库存盘点单：自动计算盘盈盘亏、写入库存台账、调整实时库存并解除冻结 */
  approveStocktake(input: ApproveStocktakeInput): StocktakeDTO {
    const { session } = sessionManager.requirePermission('stock.stocktake.approve');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const stRow = txCtx.db
          .select()
          .from(schema.stocktake)
          .where(eq(schema.stocktake.id, input.stocktakeId))
          .get();
        if (!stRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '盘点单不存在' });
        }
        if (stRow.status !== 'counting') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `盘点单「${stRow.stocktakeNo}」已处于 ${stRow.status} 状态，不可重复审核`,
          });
        }

        const items = txCtx.db
          .select()
          .from(schema.stocktakeItem)
          .where(eq(schema.stocktakeItem.stocktakeId, stRow.id))
          .all();

        const uncounted = items.filter((it) => it.countedQty === null);
        if (uncounted.length > 0 && !input.fillUncountedWithBook) {
          throw new AppError({
            code: 'VALIDATION_ERROR',
            message: `尚有 ${uncounted.length} 个商品未录入实盘数量`,
            suggestion: '请录入全部商品实盘数，或勾选“未盘商品按账面数处理”后再审核。',
          });
        }

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        let profitQty = 0;
        let profitAmount = 0;
        let lossQty = 0;
        let lossAmount = 0;

        for (const it of items) {
          const invRow = txCtx.db
            .select()
            .from(schema.inventory)
            .where(eq(schema.inventory.skuId, it.skuId))
            .get();
          const curQty = invRow?.qty ?? 0;
          const curCost = invRow?.costAmount ?? 0;

          const finalCounted = it.countedQty !== null ? it.countedQty : curQty;
          const adj = calcStockTargetAdjustment({
            currentQtyMilli: curQty,
            currentCostAmountFen: curCost,
            targetQtyMilli: finalCounted,
            fallbackUnitCostFen: it.unitCost ?? 0,
          });

          if (adj.qtyChangeMilli > 0) {
            profitQty += adj.qtyChangeMilli;
            profitAmount += Math.max(0, adj.costChangeFen);
          } else if (adj.qtyChangeMilli < 0) {
            lossQty += Math.abs(adj.qtyChangeMilli);
            lossAmount += Math.abs(adj.costChangeFen);
          }

          txCtx.db
            .update(schema.stocktakeItem)
            .set({
              bookQty: curQty,
              countedQty: finalCounted,
              diffQty: adj.qtyChangeMilli,
              unitCost: adj.resolvedUnitCostFen,
              diffAmount: adj.costChangeFen,
            })
            .where(eq(schema.stocktakeItem.id, it.id))
            .run();

          txCtx.db
            .insert(schema.inventory)
            .values({
              skuId: it.skuId,
              qty: adj.qtyAfterMilli,
              costAmount: adj.costAfterFen,
              frozen: 0,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: schema.inventory.skuId,
              set: {
                qty: adj.qtyAfterMilli,
                costAmount: adj.costAfterFen,
                frozen: 0,
                updatedAt: now,
              },
            })
            .run();

          if (adj.qtyChangeMilli !== 0 || adj.costChangeFen !== 0) {
            txCtx.db
              .insert(schema.inventoryLedger)
              .values({
                skuId: it.skuId,
                bizType: 'stocktake',
                bizId: stRow.id,
                bizNo: stRow.stocktakeNo,
                bizLineId: it.id,
                qtyChange: adj.qtyChangeMilli,
                qtyAfter: adj.qtyAfterMilli,
                costChange: adj.costChangeFen,
                costAmountAfter: adj.costAfterFen,
                bizDate,
                terminalId: session.terminal.id,
                operatorId: session.employee.id,
                remark:
                  adj.qtyChangeMilli >= 0
                    ? `库存盘点盘盈调账（${stRow.stocktakeNo}）`
                    : `库存盘点盘亏调账（${stRow.stocktakeNo}）`,
                createdAt: now,
              })
              .run();
          }
        }

        txCtx.db
          .update(schema.stocktake)
          .set({
            status: 'approved',
            profitQty,
            profitAmount,
            lossQty,
            lossAmount,
            approvedBy: session.employee.id,
            approvedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.stocktake.id, stRow.id))
          .run();

        auditRepo.insert({
          action: 'stock.stocktake.approve',
          module: 'stock',
          targetType: 'stocktake',
          targetId: stRow.stocktakeNo,
          afterValue: {
            stocktakeNo: stRow.stocktakeNo,
            profitQty,
            profitAmountFen: profitAmount,
            lossQty,
            lossAmountFen: lossAmount,
          },
          reason: stRow.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);
    return this.getStocktakeDetail(input.stocktakeId);
  }

  /** 作废盘点中的盘点单并解除商品销售冻结 */
  voidStocktake(id: string): { voided: true } {
    const { session } = sessionManager.requirePermission('stock.stocktake.create');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const stRow = txCtx.db
          .select()
          .from(schema.stocktake)
          .where(eq(schema.stocktake.id, id))
          .get();
        if (!stRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '盘点单不存在' });
        }
        if (stRow.status !== 'counting') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: '仅盘点进行中的单据可作废',
          });
        }

        if (stRow.freezeSales === 1) {
          const items = txCtx.db
            .select({ skuId: schema.stocktakeItem.skuId })
            .from(schema.stocktakeItem)
            .where(eq(schema.stocktakeItem.stocktakeId, id))
            .all();
          const skuIds = items.map((i) => i.skuId);
          if (skuIds.length > 0) {
            txCtx.db
              .update(schema.inventory)
              .set({ frozen: 0, updatedAt: now })
              .where(inArray(schema.inventory.skuId, skuIds))
              .run();
          }
        }

        txCtx.db
          .update(schema.stocktake)
          .set({ status: 'void', updatedAt: now })
          .where(eq(schema.stocktake.id, id))
          .run();

        new AuditRepository(txCtx.db).insert({
          action: 'stock.stocktake.void',
          module: 'stock',
          targetType: 'stocktake',
          targetId: stRow.stocktakeNo,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx },
    );

    return { voided: true };
  }

  // ==================== 2. 报损 / 报溢单管理 ====================

  queryStockAdjusts(input: QueryStockAdjustsInput): PaginatedResult<StockAdjustDTO> {
    const canCost = this.requireStockReadAndCheckCost();
    const conds = [];
    if (input.type !== 'all') conds.push(eq(schema.stockAdjust.type, input.type));
    if (input.status !== 'all') conds.push(eq(schema.stockAdjust.status, input.status));

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.stockAdjust)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select()
      .from(schema.stockAdjust)
      .where(whereClause)
      .orderBy(desc(schema.stockAdjust.createdAt))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const empMap = this.loadEmployeeNameMap(rows.flatMap((r) => [r.createdBy, r.approvedBy]));

    return {
      items: rows.map((r) => ({
        id: r.id,
        adjustNo: r.adjustNo,
        type: r.type as StockAdjustType,
        reasonCode: r.reasonCode as StockAdjustReasonCode,
        reasonLabel: REASON_LABEL_MAP.get(r.reasonCode as StockAdjustReasonCode) ?? r.reasonCode,
        status: r.status as InventoryDocStatus,
        totalQtyMilli: r.totalQty,
        totalCostAmountFen: canCost ? r.totalCostAmount : null,
        bizDate: r.bizDate,
        remark: r.remark,
        createdByName: r.createdBy ? (empMap.get(r.createdBy) ?? null) : null,
        approvedByName: r.approvedBy ? (empMap.get(r.approvedBy) ?? null) : null,
        approvedAt: r.approvedAt,
        createdAt: r.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  getStockAdjustDetail(id: string): StockAdjustDTO {
    const canCost = this.requireStockReadAndCheckCost();
    const row = this.ctx.db
      .select()
      .from(schema.stockAdjust)
      .where(eq(schema.stockAdjust.id, id))
      .get();
    if (!row) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到报损/报溢单' });
    }

    const items = this.ctx.db
      .select({
        sai: schema.stockAdjustItem,
        prodType: schema.product.productType,
      })
      .from(schema.stockAdjustItem)
      .leftJoin(schema.productSku, eq(schema.stockAdjustItem.skuId, schema.productSku.id))
      .leftJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(eq(schema.stockAdjustItem.stockAdjustId, id))
      .all();

    const empMap = this.loadEmployeeNameMap([row.createdBy, row.approvedBy]);

    return {
      id: row.id,
      adjustNo: row.adjustNo,
      type: row.type as StockAdjustType,
      reasonCode: row.reasonCode as StockAdjustReasonCode,
      reasonLabel: REASON_LABEL_MAP.get(row.reasonCode as StockAdjustReasonCode) ?? row.reasonCode,
      status: row.status as InventoryDocStatus,
      totalQtyMilli: row.totalQty,
      totalCostAmountFen: canCost ? row.totalCostAmount : null,
      bizDate: row.bizDate,
      remark: row.remark,
      createdByName: row.createdBy ? (empMap.get(row.createdBy) ?? null) : null,
      approvedByName: row.approvedBy ? (empMap.get(row.approvedBy) ?? null) : null,
      approvedAt: row.approvedAt,
      createdAt: row.createdAt,
      items: items.map((it) => ({
        id: it.sai.id,
        skuId: it.sai.skuId,
        barcode: it.sai.barcode,
        productName: it.sai.productName,
        specText: it.sai.specText,
        isWeighted: it.prodType === 'weighted',
        qtyMilli: it.sai.qty,
        unitCostFen: canCost ? it.sai.unitCost : null,
        costAmountFen: canCost ? it.sai.costAmount : null,
        remark: it.sai.remark,
      })),
    };
  }

  /** 新建或修改报损/报溢草稿单（支持一步保存并审核） */
  saveStockAdjust(input: SaveStockAdjustInput): StockAdjustDTO {
    const { session } = sessionManager.requirePermission('stock.adjust.create');

    const savedId = runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const catRepo = new CatalogRepository(txCtx.db);

        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);

        const resolvedLines = input.items.map((it) => {
          const skuMeta = txCtx.db
            .select({
              sku: schema.productSku,
              prod: schema.product,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(eq(schema.productSku.id, it.skuId))
            .get();
          if (!skuMeta) {
            throw new AppError({ code: 'NOT_FOUND', message: '报损/报溢商品不存在' });
          }
          if (skuMeta.prod.productType === 'combo' || skuMeta.prod.productType === 'service') {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${skuMeta.prod.name}」为组合套餐或服务项，请对其实物子商品做报损/报溢`,
            });
          }

          const targetSkuId = skuMeta.sku.stockBaseSkuId ?? skuMeta.sku.id;
          const ratio = skuMeta.sku.stockBaseSkuId ? Math.max(1, skuMeta.sku.stockRatio) : 1;
          const baseQty = it.qtyMilli * ratio;

          const baseSkuMeta =
            targetSkuId === skuMeta.sku.id
              ? {
                  skuCode: skuMeta.sku.skuCode,
                  specText: skuMeta.sku.specText,
                  refPurchasePrice: skuMeta.sku.refPurchasePrice,
                  prodName: skuMeta.prod.name,
                }
              : txCtx.db
                  .select({
                    skuCode: schema.productSku.skuCode,
                    specText: schema.productSku.specText,
                    refPurchasePrice: schema.productSku.refPurchasePrice,
                    prodName: schema.product.name,
                  })
                  .from(schema.productSku)
                  .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
                  .where(eq(schema.productSku.id, targetSkuId))
                  .get()!;

          const inv = txCtx.db
            .select()
            .from(schema.inventory)
            .where(eq(schema.inventory.skuId, targetSkuId))
            .get();
          const bc = txCtx.db
            .select()
            .from(schema.productBarcode)
            .where(eq(schema.productBarcode.skuId, targetSkuId))
            .orderBy(desc(schema.productBarcode.isPrimary))
            .get();

          const unitCost =
            inv && inv.qty > 0 && inv.costAmount > 0
              ? divRound(inv.costAmount * 1000, inv.qty)
              : (baseSkuMeta.refPurchasePrice ?? 0);
          const costAmt = divRound(unitCost * baseQty, 1000);

          return {
            skuId: targetSkuId,
            barcode: bc?.barcode ?? baseSkuMeta.skuCode,
            productName: baseSkuMeta.prodName,
            specText: baseSkuMeta.specText,
            qtyMilli: baseQty,
            unitCost,
            costAmount: costAmt,
            remark: it.remark ?? '',
          };
        });

        const totalQty = resolvedLines.reduce((s, l) => s + l.qtyMilli, 0);
        const totalCost = resolvedLines.reduce((s, l) => s + l.costAmount, 0);

        let adjId = input.id;
        if (adjId) {
          const existing = txCtx.db
            .select()
            .from(schema.stockAdjust)
            .where(eq(schema.stockAdjust.id, adjId))
            .get();
          if (!existing || existing.status !== 'draft') {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '仅草稿状态的报损/报溢单可修改',
            });
          }

          txCtx.db
            .update(schema.stockAdjust)
            .set({
              type: input.type,
              reasonCode: input.reasonCode,
              totalQty,
              totalCostAmount: totalCost,
              remark: input.remark,
              updatedAt: now,
            })
            .where(eq(schema.stockAdjust.id, adjId))
            .run();

          txCtx.db
            .delete(schema.stockAdjustItem)
            .where(eq(schema.stockAdjustItem.stockAdjustId, adjId))
            .run();
        } else {
          adjId = generateUuidV7();
          const prefix = input.type === 'damage' ? 'BS' : 'BY';
          const seq = catRepo.nextSequence(`${prefix}:${bizDate}`, 1);
          const adjustNo = formatBizDocNo(prefix, bizDate, seq);

          txCtx.db
            .insert(schema.stockAdjust)
            .values({
              id: adjId,
              adjustNo,
              type: input.type,
              reasonCode: input.reasonCode,
              status: 'draft',
              totalQty,
              totalCostAmount: totalCost,
              bizDate,
              remark: input.remark,
              createdBy: session.employee.id,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }

        for (const rl of resolvedLines) {
          txCtx.db
            .insert(schema.stockAdjustItem)
            .values({
              stockAdjustId: adjId,
              skuId: rl.skuId,
              barcode: rl.barcode,
              productName: rl.productName,
              specText: rl.specText,
              qty: rl.qtyMilli,
              unitCost: rl.unitCost,
              costAmount: rl.costAmount,
              remark: rl.remark,
            })
            .run();
        }

        return adjId;
      },
      { ctx: this.ctx },
    );

    if (input.autoApprove) {
      return this.approveStockAdjust(savedId);
    }
    return this.getStockAdjustDetail(savedId);
  }

  /** 审核报损 / 报溢单并原子调整库存与台账 */
  approveStockAdjust(id: string): StockAdjustDTO {
    const { session } = sessionManager.requirePermission('stock.adjust.approve');

    runInTransaction(
      (txCtx) => {
        const now = Date.now();
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const bizSettings = settingRepo.getBusinessSettings();

        const adjRow = txCtx.db
          .select()
          .from(schema.stockAdjust)
          .where(eq(schema.stockAdjust.id, id))
          .get();
        if (!adjRow) {
          throw new AppError({ code: 'NOT_FOUND', message: '报损/报溢单不存在' });
        }
        if (adjRow.status !== 'draft') {
          throw new AppError({
            code: 'BUSINESS_RULE_VIOLATION',
            message: `单据「${adjRow.adjustNo}」已处于 ${adjRow.status} 状态，不可重复审核`,
          });
        }

        const lines = txCtx.db
          .select()
          .from(schema.stockAdjustItem)
          .where(eq(schema.stockAdjustItem.stockAdjustId, id))
          .all();

        let actualTotalCost = 0;

        for (const line of lines) {
          const skuMeta = txCtx.db
            .select({
              refPurchasePrice: schema.productSku.refPurchasePrice,
              prodType: schema.product.productType,
            })
            .from(schema.productSku)
            .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
            .where(eq(schema.productSku.id, line.skuId))
            .get();

          const inv = txCtx.db
            .select()
            .from(schema.inventory)
            .where(eq(schema.inventory.skuId, line.skuId))
            .get();

          if (inv?.frozen === 1) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${line.productName}」正在盘点冻结中，暂时无法审核报损/报溢`,
            });
          }

          const curQty = inv?.qty ?? 0;
          const curCost = inv?.costAmount ?? 0;
          const isWeighted = skuMeta?.prodType === 'weighted';

          if (adjRow.type === 'damage' && !bizSettings.allowNegativeStock && curQty < line.qty) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: `商品「${line.productName}」当前库存（${milliToQtyString(curQty, isWeighted)}）不足以报损 ${milliToQtyString(line.qty, isWeighted)}`,
            });
          }

          const targetQty = adjRow.type === 'damage' ? curQty - line.qty : curQty + line.qty;
          const mv = calcStockTargetAdjustment({
            currentQtyMilli: curQty,
            currentCostAmountFen: curCost,
            targetQtyMilli: targetQty,
            fallbackUnitCostFen: skuMeta?.refPurchasePrice ?? line.unitCost,
          });

          const absLineCost = Math.abs(mv.costChangeFen);
          actualTotalCost += absLineCost;

          txCtx.db
            .update(schema.stockAdjustItem)
            .set({
              unitCost: mv.resolvedUnitCostFen,
              costAmount: absLineCost,
            })
            .where(eq(schema.stockAdjustItem.id, line.id))
            .run();

          txCtx.db
            .insert(schema.inventory)
            .values({
              skuId: line.skuId,
              qty: mv.qtyAfterMilli,
              costAmount: mv.costAfterFen,
              frozen: 0,
              lastInAt: adjRow.type === 'overflow' ? now : (inv?.lastInAt ?? null),
              lastOutAt: adjRow.type === 'damage' ? now : (inv?.lastOutAt ?? null),
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: schema.inventory.skuId,
              set: {
                qty: mv.qtyAfterMilli,
                costAmount: mv.costAfterFen,
                lastInAt: adjRow.type === 'overflow' ? now : (inv?.lastInAt ?? null),
                lastOutAt: adjRow.type === 'damage' ? now : (inv?.lastOutAt ?? null),
                updatedAt: now,
              },
            })
            .run();

          const reasonText =
            REASON_LABEL_MAP.get(adjRow.reasonCode as StockAdjustReasonCode) ?? adjRow.reasonCode;
          txCtx.db
            .insert(schema.inventoryLedger)
            .values({
              skuId: line.skuId,
              bizType: adjRow.type,
              bizId: adjRow.id,
              bizNo: adjRow.adjustNo,
              bizLineId: line.id,
              qtyChange: mv.qtyChangeMilli,
              qtyAfter: mv.qtyAfterMilli,
              costChange: mv.costChangeFen,
              costAmountAfter: mv.costAfterFen,
              bizDate: adjRow.bizDate,
              terminalId: session.terminal.id,
              operatorId: session.employee.id,
              remark: `${adjRow.type === 'damage' ? '商品报损' : '商品报溢'}：${reasonText}`,
              createdAt: now,
            })
            .run();
        }

        txCtx.db
          .update(schema.stockAdjust)
          .set({
            status: 'approved',
            totalCostAmount: actualTotalCost,
            approvedBy: session.employee.id,
            approvedAt: now,
            updatedAt: now,
          })
          .where(eq(schema.stockAdjust.id, id))
          .run();

        auditRepo.insert({
          action: 'stock.adjust.approve',
          module: 'stock',
          targetType: 'stock_adjust',
          targetId: adjRow.adjustNo,
          afterValue: {
            adjustNo: adjRow.adjustNo,
            type: adjRow.type,
            reasonCode: adjRow.reasonCode,
            totalQty: adjRow.totalQty,
            totalCostAmountFen: actualTotalCost,
          },
          reason: adjRow.remark,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);
    return this.getStockAdjustDetail(id);
  }

  voidStockAdjust(id: string): { voided: true } {
    const { session } = sessionManager.requirePermission('stock.adjust.create');
    const row = this.ctx.db
      .select()
      .from(schema.stockAdjust)
      .where(eq(schema.stockAdjust.id, id))
      .get();
    if (!row || row.status !== 'draft') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '仅草稿状态的报损/报溢单可作废',
      });
    }

    const now = Date.now();
    this.ctx.db
      .update(schema.stockAdjust)
      .set({ status: 'void', updatedAt: now })
      .where(eq(schema.stockAdjust.id, id))
      .run();

    new AuditRepository(this.ctx.db).insert({
      action: 'stock.adjust.void',
      module: 'stock',
      targetType: 'stock_adjust',
      targetId: row.adjustNo,
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });
    return { voided: true };
  }

  // ==================== 内部盘点汇总计算辅助 ====================

  private refreshStocktakeSummaryTotals(db: DrizzleDb, stocktakeId: string, now: number): void {
    const items = db
      .select()
      .from(schema.stocktakeItem)
      .where(eq(schema.stocktakeItem.stocktakeId, stocktakeId))
      .all();

    let profitQty = 0;
    let profitAmount = 0;
    let lossQty = 0;
    let lossAmount = 0;

    for (const it of items) {
      if (it.diffQty === null) continue;
      if (it.diffQty > 0) {
        profitQty += it.diffQty;
        profitAmount += Math.max(0, it.diffAmount ?? 0);
      } else if (it.diffQty < 0) {
        lossQty += Math.abs(it.diffQty);
        lossAmount += Math.abs(it.diffAmount ?? 0);
      }
    }

    db.update(schema.stocktake)
      .set({
        profitQty,
        profitAmount,
        lossQty,
        lossAmount,
        updatedAt: now,
      })
      .where(eq(schema.stocktake.id, stocktakeId))
      .run();
  }

  private mapStocktakeHeader(
    db: DrizzleDb,
    st: typeof schema.stocktake.$inferSelect,
    empMap: Map<number, string>,
    canCost: boolean,
  ): StocktakeDTO {
    const stat = db
      .select({
        total: sql<number>`count(*)`,
        counted: sql<number>`coalesce(sum(case when ${schema.stocktakeItem.countedQty} is not null then 1 else 0 end), 0)`,
      })
      .from(schema.stocktakeItem)
      .where(eq(schema.stocktakeItem.stocktakeId, st.id))
      .get();

    const scopeLabel =
      st.scopeType === 'full'
        ? '全店实物商品全盘'
        : st.scopeType === 'category'
          ? `分类盘点 (${st.scopeValue?.split(':')[1] ?? st.scopeValue ?? ''})`
          : st.scopeValue || '指定商品抽盘';

    return {
      id: st.id,
      stocktakeNo: st.stocktakeNo,
      scopeType: st.scopeType as StocktakeScopeType,
      scopeValue: st.scopeValue,
      scopeLabel,
      freezeSales: st.freezeSales === 1,
      status: st.status as StocktakeStatus,
      snapshotAt: st.snapshotAt,
      itemCount: Number(stat?.total ?? 0),
      countedItemCount: Number(stat?.counted ?? 0),
      profitQtyMilli: st.profitQty,
      profitAmountFen: canCost ? st.profitAmount : null,
      lossQtyMilli: st.lossQty,
      lossAmountFen: canCost ? st.lossAmount : null,
      remark: st.remark,
      createdByName: st.createdBy ? (empMap.get(st.createdBy) ?? null) : null,
      approvedByName: st.approvedBy ? (empMap.get(st.approvedBy) ?? null) : null,
      approvedAt: st.approvedAt,
      createdAt: st.createdAt,
    };
  }

  private buildStocktakeDetail(
    db: DrizzleDb,
    id: string,
    canCost: boolean,
  ): StocktakeDTO | null {
    const st = db.select().from(schema.stocktake).where(eq(schema.stocktake.id, id)).get();
    if (!st) return null;

    const items = db
      .select({
        sti: schema.stocktakeItem,
        prodType: schema.product.productType,
      })
      .from(schema.stocktakeItem)
      .leftJoin(schema.productSku, eq(schema.stocktakeItem.skuId, schema.productSku.id))
      .leftJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(eq(schema.stocktakeItem.stocktakeId, id))
      .orderBy(asc(schema.stocktakeItem.id))
      .all();

    const records = db
      .select({
        rec: schema.stocktakeCountRecord,
        prodName: schema.product.name,
        skuCode: schema.productSku.skuCode,
      })
      .from(schema.stocktakeCountRecord)
      .innerJoin(schema.productSku, eq(schema.stocktakeCountRecord.skuId, schema.productSku.id))
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(eq(schema.stocktakeCountRecord.stocktakeId, id))
      .orderBy(desc(schema.stocktakeCountRecord.id))
      .limit(50)
      .all();

    const empMap = this.loadEmployeeNameMap(
      [st.createdBy, st.approvedBy, ...records.map((r) => r.rec.countedBy)],
      db,
    );

    const header = this.mapStocktakeHeader(db, st, empMap, canCost);
    return {
      ...header,
      items: items.map((it) => ({
        id: it.sti.id,
        skuId: it.sti.skuId,
        barcode: it.sti.barcode,
        productName: it.sti.productName,
        specText: it.sti.specText,
        isWeighted: it.prodType === 'weighted',
        bookQtyMilli: it.sti.bookQty,
        countedQtyMilli: it.sti.countedQty,
        diffQtyMilli: it.sti.diffQty,
        unitCostFen: canCost ? it.sti.unitCost : null,
        diffAmountFen: canCost ? it.sti.diffAmount : null,
      })),
      recentScanRecords: records.map((r) => ({
        id: r.rec.id,
        skuId: r.rec.skuId,
        barcode: r.skuCode,
        productName: r.prodName,
        zone: r.rec.zone,
        qtyMilli: r.rec.qty,
        countedByName: r.rec.countedBy ? (empMap.get(r.rec.countedBy) ?? null) : null,
        createdAt: r.rec.createdAt,
      })),
    };
  }

  private loadEmployeeNameMap(
    ids: Array<number | null | undefined>,
    db: DrizzleDb = this.ctx.db,
  ): Map<number, string> {
    const clean = Array.from(new Set(ids.filter((x): x is number => typeof x === 'number')));
    if (clean.length === 0) return new Map();
    const rows = db
      .select({ id: schema.employee.id, name: schema.employee.name })
      .from(schema.employee)
      .where(inArray(schema.employee.id, clean))
      .all();
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private requireStockReadAndCheckCost(): boolean {
    const session = sessionManager.requireActiveSession();
    const ok =
      hasPermission(session.permissions, 'stock.view', session.isOwner) ||
      hasPermission(session.permissions, 'stock.stocktake.create', session.isOwner) ||
      hasPermission(session.permissions, 'stock.adjust.create', session.isOwner);
    if (!ok) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查看盘点与报损数据' });
    }
    return (
      hasPermission(session.permissions, 'product.cost_view', session.isOwner) ||
      hasPermission(session.permissions, 'report.profit.view', session.isOwner)
    );
  }
}
