/**
 * 商品档案（SPU + SKU + 一品多码 + 组合套餐 + 拆零 + 调价记录 + 期初库存）数据访问层
 */

import { and, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import { divRound } from '@shared/money';
import type { PaginatedResult } from '@shared/types/domain';
import type {
  ComboItemDTO,
  PriceHistoryDTO,
  ProductDetailDTO,
  ProductListItemDTO,
  ProductSkuDTO,
  ProductType,
  SpecDimension,
  SpecMode,
} from '@shared/types/product';
import type {
  BatchChangePriceInput,
  QueryPriceHistoryInput,
  QueryProductsInput,
  SaveProductInput,
} from '@shared/validation/product-schemas';
import type { DrizzleDb } from '../client';
import * as schema from '../schema';

export class ProductRepository {
  constructor(private readonly db: DrizzleDb) {}

  /** 检查条码是否已被其他 SKU 占用 */
  findBarcodeConflict(barcode: string, excludeProductId?: number): {
    barcode: string;
    productName: string;
    skuCode: string;
  } | null {
    const row = this.db
      .select({
        barcode: schema.productBarcode.barcode,
        productId: schema.product.id,
        productName: schema.product.name,
        skuCode: schema.productSku.skuCode,
      })
      .from(schema.productBarcode)
      .innerJoin(schema.productSku, eq(schema.productBarcode.skuId, schema.productSku.id))
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(
        and(
          eq(schema.productBarcode.barcode, barcode),
          isNull(schema.product.deletedAt),
          isNull(schema.productSku.deletedAt),
        ),
      )
      .get();

    if (!row) return null;
    if (excludeProductId && row.productId === excludeProductId) {
      return null;
    }
    return {
      barcode: row.barcode,
      productName: row.productName,
      skuCode: row.skuCode,
    };
  }

  /** 判断条码在库内是否已存在 */
  barcodeExists(barcode: string): boolean {
    const row = this.db
      .select({ id: schema.productBarcode.id })
      .from(schema.productBarcode)
      .where(eq(schema.productBarcode.barcode, barcode))
      .get();
    return Boolean(row);
  }

  /** 判断商品编码是否已被其他商品占用 */
  productCodeExists(code: string, excludeProductId?: number): boolean {
    const row = this.db
      .select({ id: schema.product.id })
      .from(schema.product)
      .where(and(eq(schema.product.code, code), isNull(schema.product.deletedAt)))
      .get();
    if (!row) return false;
    return excludeProductId ? row.id !== excludeProductId : true;
  }

  /**
   * 分页多条件查询商品列表（SKU 扁平维度）
   * 支持选中父分类时自动通过物化路径匹配全部子孙分类下的商品
   */
  queryProductList(
    params: QueryProductsInput,
    canViewCost: boolean,
  ): PaginatedResult<ProductListItemDTO> {
    const offset = (params.page - 1) * params.pageSize;
    const conditions = [isNull(schema.product.deletedAt), isNull(schema.productSku.deletedAt)];

    if (params.categoryId) {
      const cat = this.db
        .select()
        .from(schema.category)
        .where(eq(schema.category.id, params.categoryId))
        .get();
      if (cat) {
        const subCatIds = this.db
          .select({ id: schema.category.id })
          .from(schema.category)
          .where(and(like(schema.category.path, `${cat.path}%`), isNull(schema.category.deletedAt)))
          .all()
          .map((r) => r.id);
        if (subCatIds.length > 0) {
          conditions.push(inArray(schema.product.categoryId, subCatIds));
        } else {
          conditions.push(eq(schema.product.categoryId, params.categoryId));
        }
      }
    }

    if (params.supplierId) {
      conditions.push(eq(schema.product.supplierId, params.supplierId));
    }
    if (params.productType && params.productType !== 'all') {
      conditions.push(eq(schema.product.productType, params.productType));
    }
    if (params.status && params.status !== 'all') {
      conditions.push(eq(schema.productSku.status, Number(params.status)));
    }

    if (params.keyword?.trim()) {
      const kw = `%${params.keyword.trim()}%`;
      // 支持搜条码、商品编码、SKU 编码、拼音首字母、商品名称
      const matchedSkuIdsByBarcode = this.db
        .select({ skuId: schema.productBarcode.skuId })
        .from(schema.productBarcode)
        .where(like(schema.productBarcode.barcode, kw))
        .limit(500)
        .all()
        .map((r) => r.skuId);

      const kwOr = [
        like(schema.product.name, kw),
        like(schema.product.pinyin, kw.toLowerCase()),
        like(schema.product.code, kw),
        like(schema.productSku.skuCode, kw),
      ];
      if (matchedSkuIdsByBarcode.length > 0) {
        kwOr.push(inArray(schema.productSku.id, matchedSkuIdsByBarcode));
      }
      conditions.push(or(...kwOr)!);
    }

    const whereExpr = and(...conditions);

    const totalRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.productSku)
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(whereExpr)
      .get();

    const rows = this.db
      .select({
        sku: schema.productSku,
        prod: schema.product,
        catName: schema.category.name,
        brandName: schema.brand.name,
        unitName: schema.unit.name,
        supplierName: schema.supplier.name,
        stockQty: schema.inventory.qty,
      })
      .from(schema.productSku)
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .leftJoin(schema.category, eq(schema.product.categoryId, schema.category.id))
      .leftJoin(schema.brand, eq(schema.product.brandId, schema.brand.id))
      .leftJoin(schema.unit, eq(schema.product.unitId, schema.unit.id))
      .leftJoin(schema.supplier, eq(schema.product.supplierId, schema.supplier.id))
      .leftJoin(schema.inventory, eq(schema.inventory.skuId, schema.productSku.id))
      .where(whereExpr)
      .orderBy(desc(schema.product.id), schema.productSku.id)
      .limit(params.pageSize)
      .offset(offset)
      .all();

    const skuIds = rows.map((r) => r.sku.id);
    const barcodeMap = new Map<number, string[]>();
    if (skuIds.length > 0) {
      const bcRows = this.db
        .select()
        .from(schema.productBarcode)
        .where(inArray(schema.productBarcode.skuId, skuIds))
        .orderBy(desc(schema.productBarcode.isPrimary), schema.productBarcode.id)
        .all();
      for (const b of bcRows) {
        const list = barcodeMap.get(b.skuId) ?? [];
        list.push(b.barcode);
        barcodeMap.set(b.skuId, list);
      }
    }

    return {
      total: Number(totalRow?.cnt ?? 0),
      page: params.page,
      pageSize: params.pageSize,
      items: rows.map((r) => {
        const barcodes = barcodeMap.get(r.sku.id) ?? [];
        return {
          skuId: r.sku.id,
          productId: r.prod.id,
          productCode: r.prod.code,
          skuCode: r.sku.skuCode,
          primaryBarcode: barcodes[0] ?? '',
          allBarcodes: barcodes,
          name: r.prod.name,
          shortName: r.prod.shortName,
          pinyin: r.prod.pinyin,
          categoryId: r.prod.categoryId,
          categoryName: r.catName ?? '未分类',
          brandId: r.prod.brandId,
          brandName: r.brandName ?? '',
          unitId: r.prod.unitId,
          unitName: r.unitName ?? '',
          supplierId: r.prod.supplierId,
          supplierName: r.supplierName ?? '',
          productType: r.prod.productType as ProductType,
          specMode: r.prod.specMode as SpecMode,
          specText: r.sku.specText,
          retailPrice: r.sku.retailPrice,
          memberPrice: r.sku.memberPrice,
          wholesalePrice: r.sku.wholesalePrice,
          refPurchasePrice: canViewCost ? r.sku.refPurchasePrice : null,
          stockBaseSkuId: r.sku.stockBaseSkuId,
          stockRatio: r.sku.stockRatio,
          currentStockQty: r.stockQty ?? 0,
          minStock: r.sku.minStock,
          maxStock: r.sku.maxStock,
          allowDiscount: r.prod.allowDiscount === 1,
          earnPoints: r.prod.earnPoints === 1,
          shelfLifeDays: r.prod.shelfLifeDays,
          origin: r.prod.origin,
          status: r.sku.status === 1 && r.prod.status === 1 ? 1 : 0,
          updatedAt: r.sku.updatedAt,
        };
      }),
    };
  }

  /** 获取单个商品 SPU 的完整详情（含多规格 SKU、一品多码、组合子项） */
  getProductDetail(productId: number, canViewCost: boolean): ProductDetailDTO | null {
    const prod = this.db
      .select()
      .from(schema.product)
      .where(and(eq(schema.product.id, productId), isNull(schema.product.deletedAt)))
      .get();
    if (!prod) return null;

    const skus = this.db
      .select({
        sku: schema.productSku,
        stockQty: schema.inventory.qty,
      })
      .from(schema.productSku)
      .leftJoin(schema.inventory, eq(schema.inventory.skuId, schema.productSku.id))
      .where(and(eq(schema.productSku.productId, productId), isNull(schema.productSku.deletedAt)))
      .orderBy(schema.productSku.id)
      .all();

    const skuIds = skus.map((s) => s.sku.id);
    const barcodeMap = new Map<number, string[]>();
    if (skuIds.length > 0) {
      const bcs = this.db
        .select()
        .from(schema.productBarcode)
        .where(inArray(schema.productBarcode.skuId, skuIds))
        .orderBy(desc(schema.productBarcode.isPrimary), schema.productBarcode.id)
        .all();
      for (const b of bcs) {
        const arr = barcodeMap.get(b.skuId) ?? [];
        arr.push(b.barcode);
        barcodeMap.set(b.skuId, arr);
      }
    }

    // 组合套餐子项（挂在默认 SKU 上）
    const defaultSkuId = skus[0]?.sku.id;
    const comboItems: ComboItemDTO[] = [];
    if (defaultSkuId && prod.productType === 'combo') {
      const comboRows = this.db
        .select({
          item: schema.productComboItem,
          childSku: schema.productSku,
          childProd: schema.product,
        })
        .from(schema.productComboItem)
        .innerJoin(schema.productSku, eq(schema.productComboItem.childSkuId, schema.productSku.id))
        .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
        .where(eq(schema.productComboItem.comboSkuId, defaultSkuId))
        .orderBy(schema.productComboItem.sort)
        .all();

      for (const cr of comboRows) {
        const primaryBc = this.db
          .select()
          .from(schema.productBarcode)
          .where(eq(schema.productBarcode.skuId, cr.childSku.id))
          .orderBy(desc(schema.productBarcode.isPrimary))
          .get();
        comboItems.push({
          childSkuId: cr.childSku.id,
          childBarcode: primaryBc?.barcode ?? cr.childSku.skuCode,
          childName: cr.childProd.name,
          childSpec: cr.childSku.specText,
          childRetailPrice: cr.childSku.retailPrice,
          qty: cr.item.qty,
          priceWeight: cr.item.priceWeight,
        });
      }
    }

    let parsedSpecDef: SpecDimension[] = [];
    if (prod.specDef) {
      try {
        parsedSpecDef = JSON.parse(prod.specDef) as SpecDimension[];
      } catch {
        parsedSpecDef = [];
      }
    }

    const skuDtos: ProductSkuDTO[] = skus.map((s) => {
      let specValues: Record<string, string> | null = null;
      if (s.sku.specValues) {
        try {
          specValues = JSON.parse(s.sku.specValues) as Record<string, string>;
        } catch {
          specValues = null;
        }
      }

      let stockBaseSkuName: string | undefined;
      if (s.sku.stockBaseSkuId) {
        const baseRow = this.db
          .select({ name: schema.product.name, spec: schema.productSku.specText })
          .from(schema.productSku)
          .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
          .where(eq(schema.productSku.id, s.sku.stockBaseSkuId))
          .get();
        if (baseRow) {
          stockBaseSkuName = baseRow.spec ? `${baseRow.name} (${baseRow.spec})` : baseRow.name;
        }
      }

      return {
        id: s.sku.id,
        skuCode: s.sku.skuCode,
        specText: s.sku.specText,
        specValues,
        barcodes: barcodeMap.get(s.sku.id) ?? [],
        retailPrice: s.sku.retailPrice,
        memberPrice: s.sku.memberPrice,
        wholesalePrice: s.sku.wholesalePrice,
        refPurchasePrice: canViewCost ? s.sku.refPurchasePrice : null,
        stockBaseSkuId: s.sku.stockBaseSkuId,
        stockBaseSkuName,
        stockRatio: s.sku.stockRatio,
        minStock: s.sku.minStock,
        maxStock: s.sku.maxStock,
        currentStockQty: s.stockQty ?? 0,
        isDefault: s.sku.isDefault === 1,
        status: s.sku.status,
      };
    });

    return {
      id: prod.id,
      code: prod.code,
      name: prod.name,
      shortName: prod.shortName,
      pinyin: prod.pinyin,
      categoryId: prod.categoryId,
      brandId: prod.brandId,
      unitId: prod.unitId,
      supplierId: prod.supplierId,
      productType: prod.productType as ProductType,
      specMode: prod.specMode as SpecMode,
      specDef: parsedSpecDef,
      allowDiscount: prod.allowDiscount === 1,
      earnPoints: prod.earnPoints === 1,
      shelfLifeDays: prod.shelfLifeDays,
      origin: prod.origin,
      imagePath: prod.imagePath,
      status: prod.status,
      remark: prod.remark,
      skus: skuDtos,
      comboItems,
      createdAt: prod.createdAt,
      updatedAt: prod.updatedAt,
    };
  }

  /**
   * 创建或更新商品完整档案（必须在外部事务中调用）
   */
  saveProduct(params: {
    input: SaveProductInput;
    resolvedCode: string;
    resolvedPinyin: string;
    operatorId: number;
    canEditCost: boolean;
    bizDate: string;
  }): number {
    const { input, resolvedCode, resolvedPinyin, operatorId, canEditCost, bizDate } = params;
    const now = Date.now();
    const reason = input.priceChangeReason || (input.id ? '商品档案编辑调价' : '新商品建档定价');

    // 1. 校验本次提交内部所有 SKU 的条码是否有重复，以及是否与其他商品冲突
    const seenBarcodes = new Set<string>();
    for (const sku of input.skus) {
      for (const bc of sku.barcodes) {
        const cleanBc = bc.trim();
        if (seenBarcodes.has(cleanBc)) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `当前表单中存在重复条码「${cleanBc}」`,
            suggestion: '同一条码只能绑定在一个规格上。',
          });
        }
        seenBarcodes.add(cleanBc);

        const conflict = this.findBarcodeConflict(cleanBc, input.id);
        if (conflict) {
          throw new AppError({
            code: 'DUPLICATE_RECORD',
            message: `条码「${cleanBc}」已被商品「${conflict.productName}」占用`,
            suggestion: '请核对条码或使用「生成店内码」自动分配唯一条码。',
          });
        }
      }
    }

    let productId = input.id;
    if (productId) {
      this.db
        .update(schema.product)
        .set({
          code: resolvedCode,
          name: input.name,
          shortName: input.shortName || input.name.slice(0, 14),
          pinyin: resolvedPinyin,
          categoryId: input.categoryId ?? null,
          brandId: input.brandId ?? null,
          unitId: input.unitId ?? null,
          supplierId: input.supplierId ?? null,
          productType: input.productType,
          specMode: input.specMode,
          specDef: input.specDef.length > 0 ? JSON.stringify(input.specDef) : null,
          allowDiscount: input.allowDiscount ? 1 : 0,
          earnPoints: input.earnPoints ? 1 : 0,
          shelfLifeDays: input.shelfLifeDays ?? null,
          origin: input.origin,
          imagePath: input.imagePath,
          status: input.status,
          remark: input.remark,
          updatedAt: now,
        })
        .where(eq(schema.product.id, productId))
        .run();
    } else {
      const inserted = this.db
        .insert(schema.product)
        .values({
          code: resolvedCode,
          name: input.name,
          shortName: input.shortName || input.name.slice(0, 14),
          pinyin: resolvedPinyin,
          categoryId: input.categoryId ?? null,
          brandId: input.brandId ?? null,
          unitId: input.unitId ?? null,
          supplierId: input.supplierId ?? null,
          productType: input.productType,
          specMode: input.specMode,
          specDef: input.specDef.length > 0 ? JSON.stringify(input.specDef) : null,
          allowDiscount: input.allowDiscount ? 1 : 0,
          earnPoints: input.earnPoints ? 1 : 0,
          shelfLifeDays: input.shelfLifeDays ?? null,
          origin: input.origin,
          imagePath: input.imagePath,
          status: input.status,
          remark: input.remark,
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: schema.product.id })
        .get();
      productId = inserted.id;
    }

    // 读取旧 SKU 映射以便比对价格变化及软删除被移除的规格
    const oldSkus = this.db
      .select()
      .from(schema.productSku)
      .where(and(eq(schema.productSku.productId, productId), isNull(schema.productSku.deletedAt)))
      .all();
    const oldSkuMap = new Map(oldSkus.map((s) => [s.id, s]));
    const keptSkuIds = new Set<number>();

    // 先清理当前商品下所有旧条码，防止多规格调整条码归属时撞唯一索引
    if (oldSkus.length > 0) {
      this.db
        .delete(schema.productBarcode)
        .where(
          inArray(
            schema.productBarcode.skuId,
            oldSkus.map((s) => s.id),
          ),
        )
        .run();
    }

    let firstSavedSkuId = 0;

    for (let idx = 0; idx < input.skus.length; idx++) {
      const skuIn = input.skus[idx]!;
      const skuCode =
        skuIn.skuCode.trim() || `${resolvedCode}-${String(idx + 1).padStart(2, '0')}`;
      const isDefault = idx === 0 ? 1 : 0;

      let skuId = skuIn.id;
      const oldSku = skuId ? oldSkuMap.get(skuId) : undefined;

      if (skuId && oldSku) {
        keptSkuIds.add(skuId);
        const nextPurchasePrice = canEditCost
          ? (skuIn.refPurchasePrice ?? null)
          : oldSku.refPurchasePrice;

        this.db
          .update(schema.productSku)
          .set({
            skuCode,
            specText: skuIn.specText,
            specValues: skuIn.specValues ? JSON.stringify(skuIn.specValues) : null,
            retailPrice: skuIn.retailPrice,
            memberPrice: skuIn.memberPrice ?? null,
            wholesalePrice: skuIn.wholesalePrice ?? null,
            refPurchasePrice: nextPurchasePrice,
            stockBaseSkuId: skuIn.stockBaseSkuId ?? null,
            stockRatio: skuIn.stockRatio,
            minStock: skuIn.minStock ?? null,
            maxStock: skuIn.maxStock ?? null,
            isDefault,
            status: skuIn.status,
            updatedAt: now,
          })
          .where(eq(schema.productSku.id, skuId))
          .run();

        // 价格有变化时自动写入调价记录
        this.recordPriceDiff(skuId, 'retail', oldSku.retailPrice, skuIn.retailPrice, 'manual', reason, operatorId, now);
        this.recordPriceDiff(skuId, 'member', oldSku.memberPrice, skuIn.memberPrice ?? null, 'manual', reason, operatorId, now);
        if (canEditCost) {
          this.recordPriceDiff(skuId, 'purchase', oldSku.refPurchasePrice, nextPurchasePrice, 'manual', reason, operatorId, now);
        }
      } else {
        const nextPurchasePrice = canEditCost ? (skuIn.refPurchasePrice ?? null) : null;
        const createdSku = this.db
          .insert(schema.productSku)
          .values({
            productId,
            skuCode,
            specText: skuIn.specText,
            specValues: skuIn.specValues ? JSON.stringify(skuIn.specValues) : null,
            retailPrice: skuIn.retailPrice,
            memberPrice: skuIn.memberPrice ?? null,
            wholesalePrice: skuIn.wholesalePrice ?? null,
            refPurchasePrice: nextPurchasePrice,
            stockBaseSkuId: skuIn.stockBaseSkuId ?? null,
            stockRatio: skuIn.stockRatio,
            minStock: skuIn.minStock ?? null,
            maxStock: skuIn.maxStock ?? null,
            isDefault,
            status: skuIn.status,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.productSku.id })
          .get();
        skuId = createdSku.id;
        keptSkuIds.add(skuId);

        // 首次定价记录
        this.recordPriceDiff(skuId, 'retail', null, skuIn.retailPrice, 'manual', reason, operatorId, now);

        // 初始化库存快照（若填写了期初库存则同步写一条 init 台账流水）
        const initQty = skuIn.initStockQty ?? 0;
        const unitPurchase = nextPurchasePrice ?? 0;
        const initCost = divRound(unitPurchase * initQty, 1000);

        this.db
          .insert(schema.inventory)
          .values({
            skuId,
            qty: initQty,
            costAmount: initCost,
            frozen: 0,
            lastInAt: initQty > 0 ? now : null,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .run();

        if (initQty > 0) {
          this.db
            .insert(schema.inventoryLedger)
            .values({
              skuId,
              bizType: 'init',
              bizId: `PROD_INIT_${skuId}`,
              bizNo: resolvedCode,
              qtyChange: initQty,
              qtyAfter: initQty,
              costChange: initCost,
              costAmountAfter: initCost,
              bizDate,
              operatorId,
              remark: '商品建档期初库存',
              createdAt: now,
            })
            .run();
        }
      }

      if (idx === 0) firstSavedSkuId = skuId;

      // 绑定一品多码（第 1 个条码设为 isPrimary = 1）
      skuIn.barcodes.forEach((bc, bIdx) => {
        this.db
          .insert(schema.productBarcode)
          .values({
            barcode: bc.trim(),
            skuId: skuId!,
            isPrimary: bIdx === 0 ? 1 : 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      });
    }

    // 对编辑时被移除的旧 SKU 执行软删除
    for (const old of oldSkus) {
      if (!keptSkuIds.has(old.id)) {
        this.db
          .update(schema.productSku)
          .set({ status: 0, deletedAt: now, updatedAt: now })
          .where(eq(schema.productSku.id, old.id))
          .run();
      }
    }

    // 维护组合商品子项（comboItems）
    if (firstSavedSkuId > 0) {
      this.db
        .delete(schema.productComboItem)
        .where(eq(schema.productComboItem.comboSkuId, firstSavedSkuId))
        .run();

      if (input.productType === 'combo' && input.comboItems.length > 0) {
        input.comboItems.forEach((ci, cIdx) => {
          if (ci.childSkuId === firstSavedSkuId) {
            throw new AppError({
              code: 'BUSINESS_RULE_VIOLATION',
              message: '组合套餐不能将自身设为子商品',
            });
          }
          this.db
            .insert(schema.productComboItem)
            .values({
              comboSkuId: firstSavedSkuId,
              childSkuId: ci.childSkuId,
              qty: ci.qty,
              priceWeight: ci.priceWeight,
              sort: cIdx + 1,
            })
            .run();
        });
      }
    }

    return productId;
  }

  private recordPriceDiff(
    skuId: number,
    priceType: 'retail' | 'member' | 'wholesale' | 'purchase',
    oldPrice: number | null,
    newPrice: number | null,
    source: 'manual' | 'batch' | 'import' | 'pos_quick_create',
    reason: string,
    operatorId: number,
    now: number,
  ): void {
    if (newPrice === null || oldPrice === newPrice) return;
    this.db
      .insert(schema.priceHistory)
      .values({
        skuId,
        priceType,
        oldPrice,
        newPrice,
        source,
        reason,
        createdBy: operatorId,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  /** 软删除商品及其全部 SKU，同时释放条码绑定以便后续重用 */
  softDeleteProduct(productId: number): void {
    const now = Date.now();
    const skus = this.db
      .select({ id: schema.productSku.id })
      .from(schema.productSku)
      .where(eq(schema.productSku.productId, productId))
      .all();

    if (skus.length > 0) {
      const ids = skus.map((s) => s.id);
      this.db.delete(schema.productBarcode).where(inArray(schema.productBarcode.skuId, ids)).run();
      this.db
        .update(schema.productSku)
        .set({ status: 0, deletedAt: now, updatedAt: now })
        .where(inArray(schema.productSku.id, ids))
        .run();
    }

    this.db
      .update(schema.product)
      .set({ status: 0, deletedAt: now, updatedAt: now })
      .where(eq(schema.product.id, productId))
      .run();
  }

  /** 批量调价（记录每条调价历史） */
  batchChangePrice(input: BatchChangePriceInput, operatorId: number): number {
    const now = Date.now();
    const skus = this.db
      .select()
      .from(schema.productSku)
      .where(and(inArray(schema.productSku.id, input.skuIds), isNull(schema.productSku.deletedAt)))
      .all();

    let updatedCount = 0;
    for (const s of skus) {
      const basePrice =
        input.targetField === 'retail' ? s.retailPrice : (s.memberPrice ?? s.retailPrice);
      let nextPrice = basePrice;

      if (input.adjustMode === 'fixed') {
        nextPrice = Math.max(0, input.value);
      } else if (input.adjustMode === 'add_fen') {
        nextPrice = Math.max(0, basePrice + input.value);
      } else if (input.adjustMode === 'percent') {
        nextPrice = Math.max(0, divRound(basePrice * input.value, 100));
      }

      if (input.targetField === 'retail') {
        if (nextPrice !== s.retailPrice) {
          this.db
            .update(schema.productSku)
            .set({ retailPrice: nextPrice, updatedAt: now })
            .where(eq(schema.productSku.id, s.id))
            .run();
          this.recordPriceDiff(
            s.id,
            'retail',
            s.retailPrice,
            nextPrice,
            'batch',
            input.reason,
            operatorId,
            now,
          );
          updatedCount++;
        }
      } else {
        if (nextPrice !== s.memberPrice) {
          this.db
            .update(schema.productSku)
            .set({ memberPrice: nextPrice, updatedAt: now })
            .where(eq(schema.productSku.id, s.id))
            .run();
          this.recordPriceDiff(
            s.id,
            'member',
            s.memberPrice,
            nextPrice,
            'batch',
            input.reason,
            operatorId,
            now,
          );
          updatedCount++;
        }
      }
    }
    return updatedCount;
  }

  /** 批量修改分类 */
  batchChangeCategory(productIds: number[], categoryId: number): number {
    const now = Date.now();
    const res = this.db
      .update(schema.product)
      .set({ categoryId, updatedAt: now })
      .where(and(inArray(schema.product.id, productIds), isNull(schema.product.deletedAt)))
      .run();
    return res.changes;
  }

  /** 批量启售 / 停售 */
  batchChangeStatus(skuIds: number[], status: 0 | 1): number {
    const now = Date.now();
    const res = this.db
      .update(schema.productSku)
      .set({ status, updatedAt: now })
      .where(and(inArray(schema.productSku.id, skuIds), isNull(schema.productSku.deletedAt)))
      .run();

    // 若启售某 SKU，同时确保其所属 SPU 处于启用态
    if (status === 1) {
      const prodIds = this.db
        .select({ productId: schema.productSku.productId })
        .from(schema.productSku)
        .where(inArray(schema.productSku.id, skuIds))
        .all()
        .map((r) => r.productId);
      if (prodIds.length > 0) {
        this.db
          .update(schema.product)
          .set({ status: 1, updatedAt: now })
          .where(inArray(schema.product.id, prodIds))
          .run();
      }
    }

    return res.changes;
  }

  /** 分页查询调价历史 */
  queryPriceHistory(params: QueryPriceHistoryInput): PaginatedResult<PriceHistoryDTO> {
    const offset = (params.page - 1) * params.pageSize;
    const conds = [];
    if (params.skuId) {
      conds.push(eq(schema.priceHistory.skuId, params.skuId));
    }
    if (params.keyword?.trim()) {
      const kw = `%${params.keyword.trim()}%`;
      conds.push(or(like(schema.product.name, kw), like(schema.productSku.skuCode, kw))!);
    }
    const whereExpr = conds.length > 0 ? and(...conds) : undefined;

    const totalRow = this.db
      .select({ cnt: sql<number>`count(*)` })
      .from(schema.priceHistory)
      .innerJoin(schema.productSku, eq(schema.priceHistory.skuId, schema.productSku.id))
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .where(whereExpr)
      .get();

    const rows = this.db
      .select({
        ph: schema.priceHistory,
        prodName: schema.product.name,
        specText: schema.productSku.specText,
        skuCode: schema.productSku.skuCode,
        opName: schema.employee.name,
      })
      .from(schema.priceHistory)
      .innerJoin(schema.productSku, eq(schema.priceHistory.skuId, schema.productSku.id))
      .innerJoin(schema.product, eq(schema.productSku.productId, schema.product.id))
      .leftJoin(schema.employee, eq(schema.priceHistory.createdBy, schema.employee.id))
      .where(whereExpr)
      .orderBy(desc(schema.priceHistory.id))
      .limit(params.pageSize)
      .offset(offset)
      .all();

    return {
      total: Number(totalRow?.cnt ?? 0),
      page: params.page,
      pageSize: params.pageSize,
      items: rows.map((r) => ({
        id: r.ph.id,
        skuId: r.ph.skuId,
        barcode: r.skuCode,
        productName: r.prodName,
        specText: r.specText,
        priceType: r.ph.priceType as PriceHistoryDTO['priceType'],
        oldPrice: r.ph.oldPrice,
        newPrice: r.ph.newPrice,
        source: r.ph.source as PriceHistoryDTO['source'],
        reason: r.ph.reason,
        operatorName: r.opName ?? null,
        createdAt: r.ph.createdAt,
      })),
    };
  }
}
