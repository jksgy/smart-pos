/**
 * 主进程商品高速内存索引（ProductIndexCache）
 *
 * 性能目标（见需求第 10 节）：
 * - 30,000 SKU 规模下：扫码精确命中 < 5ms（要求 ≤ 100ms）；
 * - 编码 / 条码 / 拼音首字母 / 商品名称模糊搜索 < 20ms（要求 ≤ 200ms）；
 * - 同时支持电子秤 13/18 位称重条码自动解析并反算重量或金额。
 */

import { performance } from 'perf_hooks';
import {
  DEFAULT_WEIGHTED_BARCODE_RULE,
  parseWeightedBarcode,
  WeightedBarcodeRule,
} from '@shared/barcode';
import { calcLineAmount, divRound } from '@shared/money';
import type {
  BarcodeLookupResult,
  FastSearchResult,
  PosSkuHitDTO,
  ProductType,
} from '@shared/types/product';
import { DbContext, getDbContext } from '../db/client';

interface RawIndexRow {
  sku_id: number;
  product_id: number;
  product_code: string;
  sku_code: string;
  name: string;
  short_name: string;
  pinyin: string;
  spec_text: string;
  unit_name: string | null;
  category_id: number | null;
  category_name: string | null;
  brand_id: number | null;
  product_type: string;
  retail_price: number;
  member_price: number | null;
  allow_discount: number;
  earn_points: number;
  stock_qty: number | null;
}

interface RawBarcodeRow {
  sku_id: number;
  barcode: string;
  is_primary: number;
}

interface SearchEntry {
  hit: PosSkuHitDTO;
  /** 预计算小写检索串：条码 + 编码 + 拼音 + 名称（搜索循环内零数组分配） */
  exactCodesLower: string[];
  pinyinTokens: string[];
  pinyinLower: string;
  nameLower: string;
  codesJoined: string;
}

function calcElapsedMs(t0: number): number {
  return Math.round((performance.now() - t0) * 1000) / 1000;
}

class ProductIndexCache {
  private loaded = false;
  private lastDbRef: unknown = null;
  private barcodeMap = new Map<string, PosSkuHitDTO>();
  private pluMap = new Map<string, PosSkuHitDTO>();
  private searchEntries: SearchEntry[] = [];

  /** 确保索引与当前激活的数据库连接保持同步 */
  ensureLoaded(ctx: DbContext = getDbContext()): void {
    if (!this.loaded || this.lastDbRef !== ctx.sqlite) {
      this.rebuild(ctx);
    }
  }

  /** 全量重建内存商品索引（原生 SQL 单次扫描，3 万 SKU 耗时约 40~80ms） */
  rebuild(ctx: DbContext = getDbContext()): void {
    const skuRows = ctx.sqlite
      .prepare(
        `
        SELECT
          s.id AS sku_id,
          p.id AS product_id,
          p.code AS product_code,
          s.sku_code,
          p.name,
          p.short_name,
          p.pinyin,
          s.spec_text,
          u.name AS unit_name,
          p.category_id,
          c.name AS category_name,
          p.brand_id,
          p.product_type,
          s.retail_price,
          s.member_price,
          p.allow_discount,
          p.earn_points,
          inv.qty AS stock_qty
        FROM product_sku s
        INNER JOIN product p ON p.id = s.product_id
        LEFT JOIN unit u ON u.id = p.unit_id
        LEFT JOIN category c ON c.id = p.category_id
        LEFT JOIN inventory inv ON inv.sku_id = s.id
        WHERE p.deleted_at IS NULL
          AND s.deleted_at IS NULL
          AND p.status = 1
          AND s.status = 1
        ORDER BY p.id ASC, s.id ASC
      `,
      )
      .all() as RawIndexRow[];

    const barcodeRows = ctx.sqlite
      .prepare(
        `
        SELECT pb.sku_id, pb.barcode, pb.is_primary
        FROM product_barcode pb
        INNER JOIN product_sku s ON s.id = pb.sku_id
        INNER JOIN product p ON p.id = s.product_id
        WHERE p.deleted_at IS NULL AND s.deleted_at IS NULL AND p.status = 1 AND s.status = 1
        ORDER BY pb.is_primary DESC, pb.id ASC
      `,
      )
      .all() as RawBarcodeRow[];

    const skuBarcodes = new Map<number, string[]>();
    for (const b of barcodeRows) {
      const list = skuBarcodes.get(b.sku_id);
      if (list) {
        list.push(b.barcode);
      } else {
        skuBarcodes.set(b.sku_id, [b.barcode]);
      }
    }

    const nextBarcodeMap = new Map<string, PosSkuHitDTO>();
    const nextPluMap = new Map<string, PosSkuHitDTO>();
    const nextEntries: SearchEntry[] = [];

    for (const r of skuRows) {
      const barcodes = skuBarcodes.get(r.sku_id) ?? [];
      const primaryBarcode = barcodes[0] ?? r.sku_code;

      const hit: PosSkuHitDTO = {
        skuId: r.sku_id,
        productId: r.product_id,
        productCode: r.product_code,
        skuCode: r.sku_code,
        matchedBarcode: primaryBarcode,
        primaryBarcode,
        allBarcodes: barcodes,
        name: r.name,
        shortName: r.short_name || r.name,
        pinyin: r.pinyin,
        specText: r.spec_text,
        unitName: r.unit_name ?? '',
        categoryId: r.category_id,
        categoryName: r.category_name ?? '未分类',
        brandId: r.brand_id,
        productType: r.product_type as ProductType,
        retailPrice: r.retail_price,
        memberPrice: r.member_price,
        allowDiscount: r.allow_discount === 1,
        earnPoints: r.earn_points === 1,
        currentStockQty: r.stock_qty ?? 0,
      };

      for (const bc of barcodes) {
        nextBarcodeMap.set(bc, { ...hit, matchedBarcode: bc });
      }

      if (r.product_type === 'weighted') {
        nextPluMap.set(r.product_code, hit);
        if (primaryBarcode) {
          nextPluMap.set(primaryBarcode, hit);
        }
      }

      const exactCodesLower = [
        ...barcodes.map((b) => b.toLowerCase()),
        r.product_code.toLowerCase(),
        r.sku_code.toLowerCase(),
      ];
      const pinyinLower = r.pinyin.toLowerCase();

      nextEntries.push({
        hit,
        exactCodesLower,
        pinyinTokens: pinyinLower.includes('|')
          ? pinyinLower.split('|').filter(Boolean)
          : [pinyinLower],
        pinyinLower,
        nameLower: `${r.name} ${r.short_name} ${r.spec_text}`.toLowerCase(),
        codesJoined: exactCodesLower.join(' '),
      });
    }

    this.barcodeMap = nextBarcodeMap;
    this.pluMap = nextPluMap;
    this.searchEntries = nextEntries;
    this.loaded = true;
    this.lastDbRef = ctx.sqlite;
  }

  /**
   * 扫码精确查找：优先匹配普通条码哈希表；未命中时尝试解析电子秤 13/18 位称重条码
   */
  lookupBarcode(
    barcode: string,
    ctx: DbContext = getDbContext(),
    weightedRule: WeightedBarcodeRule = DEFAULT_WEIGHTED_BARCODE_RULE,
  ): BarcodeLookupResult {
    const t0 = performance.now();
    this.ensureLoaded(ctx);
    const clean = barcode.trim();

    // 1. 直接匹配普通或一品多码条码
    const directHit = this.barcodeMap.get(clean);
    if (directHit) {
      const elapsedMs = calcElapsedMs(t0);
      return { hit: directHit, elapsedMs, isWeightedBarcode: false };
    }

    // 2. 尝试解析电子秤称重条码（如 22 + 5位PLU + 5位金额 + 校验位）
    const parsed = parseWeightedBarcode(clean, weightedRule);
    if (parsed) {
      const baseHit =
        this.pluMap.get(parsed.pluCode) ??
        this.pluMap.get(String(Number(parsed.pluCode))) ??
        this.barcodeMap.get(parsed.pluCode);

      if (baseHit) {
        let weightMilli = parsed.weightMilli ?? 0;
        let amountFen = parsed.amountFen ?? 0;

        if (parsed.weightMilli === null && parsed.amountFen !== null) {
          // 条码仅含总金额（分），按零售价（分/kg）反算重量（克/千分位）
          weightMilli =
            baseHit.retailPrice > 0
              ? divRound(parsed.amountFen * 1000, baseHit.retailPrice)
              : 1000;
        } else if (parsed.amountFen === null && parsed.weightMilli !== null) {
          // 条码仅含重量（克），按零售价计算金额（分）
          amountFen = calcLineAmount(baseHit.retailPrice, parsed.weightMilli);
        }

        const elapsedMs = calcElapsedMs(t0);
        return {
          hit: {
            ...baseHit,
            matchedBarcode: clean,
            weightedParsed: { weightMilli, amountFen },
          },
          elapsedMs,
          isWeightedBarcode: true,
        };
      }
    }

    const elapsedMs = calcElapsedMs(t0);
    return { hit: null, elapsedMs, isWeightedBarcode: false };
  }

  /**
   * 极速关键字检索（条码前缀/尾号、商品编码、拼音首字母如 kkkl、商品中文名模糊匹配）
   * 按相关性分档排序：精确匹配 -> 条码/拼音前缀匹配 -> 名称/条码包含匹配
   */
  fastSearch(keyword: string, limit = 30, ctx: DbContext = getDbContext()): FastSearchResult {
    const t0 = performance.now();
    this.ensureLoaded(ctx);
    const q = keyword.trim().toLowerCase();

    if (!q) {
      const items = this.searchEntries.slice(0, limit).map((e) => e.hit);
      return {
        items,
        elapsedMs: calcElapsedMs(t0),
        totalIndexedSkus: this.searchEntries.length,
      };
    }

    const tier1Exact: PosSkuHitDTO[] = [];
    const tier2Prefix: PosSkuHitDTO[] = [];
    const tier3Contains: PosSkuHitDTO[] = [];

    for (const entry of this.searchEntries) {
      if (entry.exactCodesLower.some((c) => c === q)) {
        tier1Exact.push(entry.hit);
      } else if (
        entry.pinyinLower.startsWith(q) ||
        entry.pinyinTokens.some((py) => py.startsWith(q)) ||
        entry.exactCodesLower.some((c) => c.startsWith(q))
      ) {
        tier2Prefix.push(entry.hit);
      } else if (
        entry.nameLower.includes(q) ||
        entry.pinyinLower.includes(q) ||
        entry.codesJoined.includes(q)
      ) {
        tier3Contains.push(entry.hit);
      }

      if (tier1Exact.length >= limit) break;
    }

    const merged = [...tier1Exact, ...tier2Prefix, ...tier3Contains].slice(0, limit);
    const elapsedMs = calcElapsedMs(t0);
    return {
      items: merged,
      elapsedMs,
      totalIndexedSkus: this.searchEntries.length,
    };
  }
}

export const productIndexCache = new ProductIndexCache();
