/**
 * 第 5 阶段：库存快照查询、进销存台账恒等式平衡自检、库存变动流水台账与低/高库存及保质期临期预警 Service
 */

import { and, asc, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound, milliToQtyString } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import { decodeBatchRemark, evaluateShelfLifeAlert } from '@shared/pricing/inventory-cost';
import type { PaginatedResult } from '@shared/types/domain';
import {
  InventoryLedgerItemDTO,
  InventoryOverviewItemDTO,
  InventorySummaryBannerDTO,
  LEDGER_BIZ_TYPE_LABELS,
  StockAlertDigestDTO,
} from '@shared/types/inventory';
import { computeBizDate } from '@shared/utils/biz-date';
import type {
  QueryInventoryInput,
  QueryInventoryLedgerInput,
} from '@shared/validation/inventory-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext } from '../db/client';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';

export class StockQueryService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /**
   * 综合查询商品实时库存、成本/零售市值、库存上下限预警、保质期临期预警，并同步校验进销存台账平衡
   */
  queryInventory(
    input: QueryInventoryInput,
  ): PaginatedResult<InventoryOverviewItemDTO> & { summary: InventorySummaryBannerDTO } {
    const session = sessionManager.requireActiveSession();
    if (!hasPermission(session.permissions, 'stock.view', session.isOwner)) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查看库存数据' });
    }
    const canCost =
      hasPermission(session.permissions, 'product.cost_view', session.isOwner) ||
      hasPermission(session.permissions, 'report.profit.view', session.isOwner);

    const allComputed = this.computeAllPhysicalInventory(canCost);

    // 1. 统计全店全局库存汇总与进销存台账平衡指标
    const ledgerAggRows = this.ctx.db
      .select({
        skuId: schema.inventoryLedger.skuId,
        qtySum: sql<number>`coalesce(sum(${schema.inventoryLedger.qtyChange}), 0)`,
        costSum: sql<number>`coalesce(sum(${schema.inventoryLedger.costChange}), 0)`,
      })
      .from(schema.inventoryLedger)
      .groupBy(schema.inventoryLedger.skuId)
      .all();
    const ledgerMap = new Map(
      ledgerAggRows.map((r) => [
        r.skuId,
        { qty: Number(r.qtySum ?? 0), cost: Number(r.costSum ?? 0) },
      ]),
    );

    let totalRetailValueFen = 0;
    let totalCostValueFen = 0;
    let lowStockCount = 0;
    let highStockCount = 0;
    let negativeStockCount = 0;
    let nearExpiryCount = 0;
    let expiredCount = 0;
    let frozenCount = 0;
    let unbalancedSkuCount = 0;

    for (const item of allComputed) {
      if (item.qtyMilli > 0) {
        totalRetailValueFen += item.retailValueFen;
        totalCostValueFen += Math.max(0, item.rawCostAmountFen);
      }
      if (item.qtyMilli < 0) negativeStockCount++;
      if (item.stockAlert === 'low' || (item.qtyMilli < 0 && item.minStockMilli !== null)) {
        lowStockCount++;
      }
      if (item.stockAlert === 'high') highStockCount++;
      if (item.expiryAlert === 'near_expiry') nearExpiryCount++;
      if (item.expiryAlert === 'expired') expiredCount++;
      if (item.frozen) frozenCount++;

      const lg = ledgerMap.get(item.skuId) ?? { qty: 0, cost: 0 };
      if (lg.qty !== item.qtyMilli || lg.cost !== item.rawCostAmountFen) {
        unbalancedSkuCount++;
      }
    }

    const summary: InventorySummaryBannerDTO = {
      totalSkuCount: allComputed.length,
      totalRetailValueFen,
      totalCostValueFen: canCost ? totalCostValueFen : null,
      lowStockCount,
      highStockCount,
      negativeStockCount,
      nearExpiryCount,
      expiredCount,
      frozenCount,
      ledgerBalanced: unbalancedSkuCount === 0,
      unbalancedSkuCount,
    };

    // 2. 子分类筛选展开
    let allowedCatIds: Set<number> | null = null;
    if (input.categoryId) {
      const catRow = this.ctx.db
        .select()
        .from(schema.category)
        .where(eq(schema.category.id, input.categoryId))
        .get();
      if (catRow) {
        const subRows = this.ctx.db
          .select({ id: schema.category.id })
          .from(schema.category)
          .where(
            or(eq(schema.category.id, catRow.id), like(schema.category.path, `${catRow.path}%`)),
          )
          .all();
        allowedCatIds = new Set(subRows.map((c) => c.id));
      }
    }

    const kwLower = (input.keyword ?? '').trim().toLowerCase();

    const filtered = allComputed.filter((it) => {
      if (allowedCatIds && (!it.categoryId || !allowedCatIds.has(it.categoryId))) {
        return false;
      }
      if (input.supplierId && it.supplierId !== input.supplierId) {
        return false;
      }
      if (kwLower) {
        const matched =
          it.barcode.toLowerCase().includes(kwLower) ||
          it.productCode.toLowerCase().includes(kwLower) ||
          it.productName.toLowerCase().includes(kwLower) ||
          it.pinyin.toLowerCase().includes(kwLower);
        if (!matched) return false;
      }
      switch (input.alertFilter) {
        case 'low':
          return it.stockAlert === 'low' || (it.qtyMilli < 0 && it.minStockMilli !== null);
        case 'high':
          return it.stockAlert === 'high';
        case 'negative':
          return it.qtyMilli < 0;
        case 'near_expiry':
          return it.expiryAlert === 'near_expiry';
        case 'expired':
          return it.expiryAlert === 'expired';
        case 'frozen':
          return it.frozen;
        default:
          return true;
      }
    });

    const start = (input.page - 1) * input.pageSize;
    const sliced = filtered.slice(start, start + input.pageSize).map((x) => {
      const { rawCostAmountFen: _rc, pinyin: _py, ...dto } = x;
      return dto;
    });

    return {
      items: sliced,
      total: filtered.length,
      page: input.page,
      pageSize: input.pageSize,
      summary,
    };
  }

  /**
   * 收银员登录或店长/库管进入后台时的轻量库存与临期预警摘要（不含进价敏感字段）
   */
  getAlertDigest(): StockAlertDigestDTO {
    const session = sessionManager.requireActiveSession();
    const ok =
      hasPermission(session.permissions, 'pos.access', session.isOwner) ||
      hasPermission(session.permissions, 'stock.view', session.isOwner) ||
      hasPermission(session.permissions, 'admin.access', session.isOwner);
    if (!ok) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权读取库存预警摘要' });
    }

    const all = this.computeAllPhysicalInventory(false);
    let lowStockCount = 0;
    let highStockCount = 0;
    let nearExpiryCount = 0;
    let expiredCount = 0;
    const topItems: StockAlertDigestDTO['topItems'] = [];

    for (const it of all) {
      if (it.expiryAlert === 'expired') {
        expiredCount++;
        if (topItems.length < 8) {
          topItems.push({
            skuId: it.skuId,
            barcode: it.barcode,
            productName: it.productName,
            qtyMilli: it.qtyMilli,
            isWeighted: it.isWeighted,
            alertTag: 'expired',
            detailText: `已超保质期 ${Math.abs(it.daysToExpiry ?? 0)} 天`,
          });
        }
      } else if (it.expiryAlert === 'near_expiry') {
        nearExpiryCount++;
        if (topItems.length < 8) {
          topItems.push({
            skuId: it.skuId,
            barcode: it.barcode,
            productName: it.productName,
            qtyMilli: it.qtyMilli,
            isWeighted: it.isWeighted,
            alertTag: 'near_expiry',
            detailText: `距过期仅剩 ${it.daysToExpiry} 天`,
          });
        }
      }

      if (it.stockAlert === 'low' || (it.qtyMilli < 0 && it.minStockMilli !== null)) {
        lowStockCount++;
        if (topItems.length < 8) {
          topItems.push({
            skuId: it.skuId,
            barcode: it.barcode,
            productName: it.productName,
            qtyMilli: it.qtyMilli,
            isWeighted: it.isWeighted,
            alertTag: 'low',
            detailText: `库存 ${milliToQtyString(it.qtyMilli, it.isWeighted)} 低于下限 ${milliToQtyString(it.minStockMilli ?? 0, it.isWeighted)}`,
          });
        }
      } else if (it.stockAlert === 'high') {
        highStockCount++;
        if (topItems.length < 8) {
          topItems.push({
            skuId: it.skuId,
            barcode: it.barcode,
            productName: it.productName,
            qtyMilli: it.qtyMilli,
            isWeighted: it.isWeighted,
            alertTag: 'high',
            detailText: `库存 ${milliToQtyString(it.qtyMilli, it.isWeighted)} 超出上限`,
          });
        }
      }
    }

    return {
      lowStockCount,
      highStockCount,
      nearExpiryCount,
      expiredCount,
      totalAttentionCount: expiredCount + nearExpiryCount + lowStockCount,
      topItems,
    };
  }

  /**
   * 分页查询库存变动台账流水（任意商品可追溯全部出入库与成本历史）
   */
  queryInventoryLedger(
    input: QueryInventoryLedgerInput,
  ): PaginatedResult<InventoryLedgerItemDTO> {
    const session = sessionManager.requireActiveSession();
    const allowed =
      hasPermission(session.permissions, 'stock.ledger.view', session.isOwner) ||
      hasPermission(session.permissions, 'stock.view', session.isOwner);
    if (!allowed) {
      throw new AppError({ code: 'PERMISSION_DENIED', message: '无权查看库存变动流水' });
    }
    const canCost =
      hasPermission(session.permissions, 'product.cost_view', session.isOwner) ||
      hasPermission(session.permissions, 'report.profit.view', session.isOwner);

    const conds = [];
    if (input.skuId) {
      conds.push(eq(schema.inventoryLedger.skuId, input.skuId));
    }
    if (input.bizType) {
      conds.push(eq(schema.inventoryLedger.bizType, input.bizType));
    }
    if (input.bizDate) {
      conds.push(eq(schema.inventoryLedger.bizDate, input.bizDate));
    }
    if (input.keyword) {
      const kw = `%${input.keyword}%`;
      const matchedSkus = this.ctx.db
        .select({ skuId: schema.productSku.id })
        .from(schema.productSku)
        .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
        .leftJoin(schema.productBarcode, eq(schema.productBarcode.skuId, schema.productSku.id))
        .where(
          or(
            like(schema.product.name, kw),
            like(schema.product.code, kw),
            like(schema.product.pinyin, kw),
            like(schema.productBarcode.barcode, kw),
          ),
        )
        .all()
        .map((x) => x.skuId);

      if (matchedSkus.length > 0) {
        conds.push(
          or(
            like(schema.inventoryLedger.bizNo, kw),
            inArray(schema.inventoryLedger.skuId, matchedSkus),
          )!,
        );
      } else {
        conds.push(like(schema.inventoryLedger.bizNo, kw));
      }
    }

    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const cntRow = this.ctx.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.inventoryLedger)
      .where(whereClause)
      .get();
    const total = Number(cntRow?.cnt ?? 0);

    const offset = (input.page - 1) * input.pageSize;
    const rows = this.ctx.db
      .select({
        lg: schema.inventoryLedger,
        skuCode: schema.productSku.skuCode,
        specText: schema.productSku.specText,
        prodName: schema.product.name,
        prodType: schema.product.productType,
        operatorName: schema.employee.name,
      })
      .from(schema.inventoryLedger)
      .innerJoin(schema.productSku, eq(schema.inventoryLedger.skuId, schema.productSku.id))
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .leftJoin(schema.employee, eq(schema.inventoryLedger.operatorId, schema.employee.id))
      .where(whereClause)
      .orderBy(desc(schema.inventoryLedger.id))
      .limit(input.pageSize)
      .offset(offset)
      .all();

    const skuIds = Array.from(new Set(rows.map((r) => r.lg.skuId)));
    const bcMap = new Map<number, string>();
    if (skuIds.length > 0) {
      const bcs = this.ctx.db
        .select()
        .from(schema.productBarcode)
        .where(inArray(schema.productBarcode.skuId, skuIds))
        .orderBy(desc(schema.productBarcode.isPrimary))
        .all();
      for (const b of bcs) {
        if (!bcMap.has(b.skuId)) bcMap.set(b.skuId, b.barcode);
      }
    }

    return {
      items: rows.map((r) => ({
        id: r.lg.id,
        skuId: r.lg.skuId,
        barcode: bcMap.get(r.lg.skuId) ?? r.skuCode,
        productName: r.prodName,
        specText: r.specText,
        isWeighted: r.prodType === 'weighted',
        bizType: r.lg.bizType,
        bizTypeLabel: LEDGER_BIZ_TYPE_LABELS[r.lg.bizType] ?? r.lg.bizType,
        bizId: r.lg.bizId,
        bizNo: r.lg.bizNo,
        bizDate: r.lg.bizDate,
        qtyChangeMilli: r.lg.qtyChange,
        qtyAfterMilli: r.lg.qtyAfter,
        costChangeFen: canCost ? r.lg.costChange : null,
        costAmountAfterFen: canCost ? r.lg.costAmountAfter : null,
        operatorName: r.operatorName ?? null,
        remark: r.lg.remark,
        createdAt: r.lg.createdAt,
      })),
      total,
      page: input.page,
      pageSize: input.pageSize,
    };
  }

  // ==================== 内部全量实物库存组装 ====================

  private computeAllPhysicalInventory(
    canCost: boolean,
  ): Array<InventoryOverviewItemDTO & { rawCostAmountFen: number; pinyin: string }> {
    const settingRepo = new SettingRepository(this.ctx.db);
    const bizDate = computeBizDate(Date.now(), settingRepo.getBusinessSettings().bizDayCutoff);

    const rows = this.ctx.db
      .select({
        sku: schema.productSku,
        prod: schema.product,
        inv: schema.inventory,
        catName: schema.category.name,
        supName: schema.supplier.name,
        unitName: schema.unit.name,
      })
      .from(schema.productSku)
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .leftJoin(schema.inventory, eq(schema.productSku.id, schema.inventory.skuId))
      .leftJoin(schema.category, eq(schema.product.categoryId, schema.category.id))
      .leftJoin(schema.supplier, eq(schema.product.supplierId, schema.supplier.id))
      .leftJoin(schema.unit, eq(schema.product.unitId, schema.unit.id))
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

    if (rows.length === 0) return [];

    const skuIds = rows.map((r) => r.sku.id);
    const bcRows = this.ctx.db
      .select()
      .from(schema.productBarcode)
      .where(inArray(schema.productBarcode.skuId, skuIds))
      .orderBy(desc(schema.productBarcode.isPrimary))
      .all();
    const bcMap = new Map<number, string>();
    for (const b of bcRows) {
      if (!bcMap.has(b.skuId)) bcMap.set(b.skuId, b.barcode);
    }

    // 读取每个商品最近一次已审核采购入库明细中的生产日期标签
    const latestPoItems = this.ctx.db
      .select({
        skuId: schema.purchaseOrderItem.skuId,
        remark: schema.purchaseOrderItem.remark,
      })
      .from(schema.purchaseOrderItem)
      .innerJoin(
        schema.purchaseOrder,
        eq(schema.purchaseOrderItem.purchaseOrderId, schema.purchaseOrder.id),
      )
      .where(
        and(
          eq(schema.purchaseOrder.type, 'in'),
          eq(schema.purchaseOrder.status, 'approved'),
        ),
      )
      .orderBy(desc(schema.purchaseOrder.approvedAt), desc(schema.purchaseOrderItem.id))
      .all();

    const prodDateMap = new Map<number, string>();
    for (const pi of latestPoItems) {
      if (!prodDateMap.has(pi.skuId)) {
        const decoded = decodeBatchRemark(pi.remark);
        if (decoded.productionDate) {
          prodDateMap.set(pi.skuId, decoded.productionDate);
        }
      }
    }

    return rows.map((r) => {
      const qtyMilli = r.inv?.qty ?? 0;
      const rawCostAmountFen = r.inv?.costAmount ?? 0;
      const unitCostRaw =
        qtyMilli > 0 && rawCostAmountFen > 0
          ? divRound(rawCostAmountFen * 1000, qtyMilli)
          : (r.sku.refPurchasePrice ?? 0);
      const retailValueFen = qtyMilli > 0 ? divRound(r.sku.retailPrice * qtyMilli, 1000) : 0;

      let stockAlert: InventoryOverviewItemDTO['stockAlert'] = 'normal';
      if (qtyMilli < 0) {
        stockAlert = 'negative';
      } else if (r.sku.minStock !== null && qtyMilli < r.sku.minStock) {
        stockAlert = 'low';
      } else if (r.sku.maxStock !== null && qtyMilli > r.sku.maxStock) {
        stockAlert = 'high';
      }

      const latestProductionDate = prodDateMap.get(r.sku.id) ?? null;
      const shelfEval = evaluateShelfLifeAlert({
        qtyMilli,
        shelfLifeDays: r.prod.shelfLifeDays,
        productionDateYmd: latestProductionDate,
        fallbackInAtMs: r.inv?.lastInAt ?? r.prod.createdAt,
        currentBizDateYmd: bizDate,
      });

      return {
        skuId: r.sku.id,
        productId: r.prod.id,
        productCode: r.prod.code,
        skuCode: r.sku.skuCode,
        barcode: bcMap.get(r.sku.id) ?? r.sku.skuCode,
        productName: r.prod.name,
        specText: r.sku.specText,
        unitName: r.unitName ?? '',
        categoryId: r.prod.categoryId,
        categoryName: r.catName ?? '未分类',
        supplierId: r.prod.supplierId,
        supplierName: r.supName ?? '-',
        isWeighted: r.prod.productType === 'weighted',
        qtyMilli,
        retailPriceFen: r.sku.retailPrice,
        retailValueFen,
        unitCostFen: canCost ? unitCostRaw : null,
        costAmountFen: canCost ? rawCostAmountFen : null,
        minStockMilli: r.sku.minStock,
        maxStockMilli: r.sku.maxStock,
        shelfLifeDays: r.prod.shelfLifeDays,
        frozen: r.inv?.frozen === 1,
        stockAlert,
        expiryAlert: shelfEval.expiryAlert,
        daysToExpiry: shelfEval.daysToExpiry,
        latestProductionDate,
        lastInAt: r.inv?.lastInAt ?? null,
        lastOutAt: r.inv?.lastOutAt ?? null,
        rawCostAmountFen,
        pinyin: r.prod.pinyin,
      };
    });
  }
}
