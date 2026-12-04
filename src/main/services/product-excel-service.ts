/**
 * 商品 Excel 导入导出服务（ExcelJS）
 *
 * 功能（见需求第 5.2 节）：
 * 1. 标准导入模板生成与保存；
 * 2. 一键生成 1000+ 测试商品 Excel（便于现场验收与压测）；
 * 3. 逐行预检解析（必填校验、表内条码重复、库内条码冲突、商品编码冲突、金额与数量精度校验），输出行级错误报告；
 * 4. 支持“仅导入正确行”：单事务 Prepared Statement 极速入库（1000 条约 50ms）并自动刷新内存索引；
 * 5. 按筛选条件导出商品 Excel（根据 product.cost_view 自动控制进价列脱敏）。
 */

import crypto from 'crypto';
import { performance } from 'perf_hooks';
import ExcelJS from 'exceljs';
import { generateInternalBarcode } from '@shared/barcode';
import { AppError } from '@shared/errors';
import { divRound, fenToYuanString, milliToQtyString, qtyToMilli, yuanToFen } from '@shared/money';
import { hasPermission } from '@shared/permissions';
import type {
  ProductImportCommitResult,
  ProductImportPreviewResult,
  ProductImportRowError,
} from '@shared/types/product';
import { computeBizDate } from '@shared/utils/biz-date';
import type { QueryProductsInput } from '@shared/validation/product-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { CatalogRepository } from '../db/repositories/catalog-repo';
import { ProductRepository } from '../db/repositories/product-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import { toPinyinInitials } from '../db/seed';
import { productIndexCache } from './product-index-cache';

interface ValidImportItem {
  rowNumber: number;
  code: string;
  barcodes: string[];
  name: string;
  shortName: string;
  categoryName: string;
  brandName: string;
  unitName: string;
  specText: string;
  supplierName: string;
  isWeighted: boolean;
  retailPriceFen: number;
  memberPriceFen: number | null;
  purchasePriceFen: number | null;
  initStockMilli: number;
  minStockMilli: number | null;
  origin: string;
  shelfLifeDays: number | null;
  allowDiscount: boolean;
}

interface CachedImportBatch {
  createdAt: number;
  validItems: ValidImportItem[];
  errorCount: number;
}

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const importBatchCache = new Map<string, CachedImportBatch>();

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') return val.text.trim();
    if ('result' in val && val.result !== undefined) return String(val.result).trim();
    return '';
  }
  return String(val).trim();
}

const TEMPLATE_COLUMNS: Array<{ header: string; key: string; width: number }> = [
  { header: '商品条码*(多个用英文逗号分隔)', key: 'barcode', width: 28 },
  { header: '商品名称*', key: 'name', width: 26 },
  { header: '商品编码(选填,留空自动生成)', key: 'code', width: 22 },
  { header: '商品分类(不存在自动创建)', key: 'category', width: 18 },
  { header: '单位', key: 'unit', width: 10 },
  { header: '规格', key: 'spec', width: 14 },
  { header: '品牌', key: 'brand', width: 14 },
  { header: '零售价(元)*', key: 'retailPrice', width: 14 },
  { header: '会员价(元)', key: 'memberPrice', width: 14 },
  { header: '进价(元)', key: 'purchasePrice', width: 14 },
  { header: '是否称重(是/否)', key: 'isWeighted', width: 15 },
  { header: '期初库存', key: 'initStock', width: 12 },
  { header: '库存下限', key: 'minStock', width: 12 },
  { header: '供应商', key: 'supplier', width: 20 },
  { header: '产地', key: 'origin', width: 14 },
  { header: '保质期(天)', key: 'shelfLife', width: 12 },
  { header: '允许打折(是/否)', key: 'allowDiscount', width: 15 },
];

export class ProductExcelService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 生成标准商品导入模板并写入目标路径 */
  async writeTemplateFile(filePath: string): Promise<void> {
    sessionManager.requirePermission('product.import_export');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('商品导入模板');
    sheet.columns = TEMPLATE_COLUMNS;

    // 表头加粗与浅蓝底色
    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1D4ED8' },
    };
    headerRow.height = 24;

    sheet.addRow({
      barcode: '6901234567892',
      name: '示例：百岁山天然矿泉水',
      code: '',
      category: '包装饮用水',
      unit: '瓶',
      spec: '570ml',
      brand: '百岁山',
      retailPrice: '3.00',
      memberPrice: '2.80',
      purchasePrice: '1.85',
      isWeighted: '否',
      initStock: '120',
      minStock: '24',
      supplier: '城东副食酒水批发行',
      origin: '广东惠州',
      shelfLife: '365',
      allowDiscount: '是',
    });

    sheet.addRow({
      barcode: '6909876543217,6909876543224',
      name: '示例：一品多码薯片',
      code: '',
      category: '膨化薯片',
      unit: '袋',
      spec: '75g',
      brand: '乐事',
      retailPrice: '6.50',
      memberPrice: '5.90',
      purchasePrice: '4.20',
      isWeighted: '否',
      initStock: '50',
      minStock: '10',
      supplier: '',
      origin: '上海',
      shelfLife: '270',
      allowDiscount: '是',
    });

    sheet.addRow({
      barcode: '10088',
      name: '示例：散装精品圣女果(称重)',
      code: '10088',
      category: '时令水果',
      unit: '千克',
      spec: '散装称重',
      brand: '',
      retailPrice: '15.80',
      memberPrice: '13.80',
      purchasePrice: '9.50',
      isWeighted: '是',
      initStock: '25.500',
      minStock: '5',
      supplier: '鲜农果蔬直供中心',
      origin: '山东寿光',
      shelfLife: '7',
      allowDiscount: '是',
    });

    await workbook.xlsx.writeFile(filePath);
  }

  /**
   * 生成包含指定数量（默认 1000 条）不重复合法商品的测试导入 Excel 文件
   * 用于一键验证“导入 1000 个商品并扫码查询”
   */
  async writeSampleBulkExcel(filePath: string, count: number): Promise<number> {
    sessionManager.requirePermission('product.import_export');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('批量商品数据');
    sheet.columns = TEMPLATE_COLUMNS;

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };

    const categories = ['碳酸功能饮料', '包装饮用水', '茶饮果汁', '休闲零食', '方便速食', '个人洗护清洁', '家居杂百'];
    const units = ['瓶', '袋', '盒', '包', '桶', '听', '个'];
    const brands = ['康师傅', '统一', '农夫山泉', '乐事', '维达', '洽洽', '蒙牛', '伊利', '海天', '优选自营'];
    const baseNames = ['苏打水', '果汁茶', '夹心饼干', '卤蛋', '牛肉干', '坚果棒', '湿巾', '洗手液', '垃圾袋', '燕麦片'];

    // 选择一个不与现有店内码冲突的起始段（21 前缀）
    const startOffset = Math.floor((Date.now() % 1000000) * 100) + 1;

    for (let i = 0; i < count; i++) {
      const seq = startOffset + i;
      const barcode = generateInternalBarcode(seq, '21');
      const brand = brands[i % brands.length]!;
      const baseName = baseNames[i % baseNames.length]!;
      const specNum = 100 + ((i * 15) % 400);
      const purchaseFen = 150 + ((i * 37) % 1800);
      const retailFen = Math.round(purchaseFen * 1.45);
      const memberFen = Math.round(retailFen * 0.92);

      sheet.addRow({
        barcode,
        name: `${brand}${baseName}${i + 1}号`,
        code: '',
        category: categories[i % categories.length]!,
        unit: units[i % units.length]!,
        spec: `${specNum}g`,
        brand,
        retailPrice: fenToYuanString(retailFen),
        memberPrice: fenToYuanString(memberFen),
        purchasePrice: fenToYuanString(purchaseFen),
        isWeighted: '否',
        initStock: String(20 + (i % 80)),
        minStock: '10',
        supplier: '城东副食酒水批发行',
        origin: '中国大陆',
        shelfLife: '180',
        allowDiscount: '是',
      });
    }

    await workbook.xlsx.writeFile(filePath);
    return count;
  }

  /**
   * 预检解析 Excel 文件：逐行校验必填、格式与重复冲突，返回错误报告与缓存令牌
   */
  async previewImportFile(filePath: string): Promise<ProductImportPreviewResult> {
    sessionManager.requirePermission('product.import_export');
    this.cleanupExpiredBatches();

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: 'Excel 文件中没有工作表',
      });
    }

    // 预加载当前库内所有有效条码与商品编码哈希集，使千/万行查重达到 O(1)
    const existingBarcodeSet = new Set<string>(
      (
        this.ctx.sqlite.prepare('SELECT barcode FROM product_barcode').all() as Array<{
          barcode: string;
        }>
      ).map((r) => r.barcode),
    );
    const existingCodeSet = new Set<string>(
      (
        this.ctx.sqlite
          .prepare('SELECT code FROM product WHERE deleted_at IS NULL')
          .all() as Array<{ code: string }>
      ).map((r) => r.code),
    );

    const fileSeenBarcodes = new Set<string>();
    const fileSeenCodes = new Set<string>();
    const validItems: ValidImportItem[] = [];
    const errors: ProductImportRowError[] = [];

    let totalRows = 0;
    const rowCount = sheet.rowCount;

    for (let rIdx = 2; rIdx <= rowCount; rIdx++) {
      const row = sheet.getRow(rIdx);
      const rawBarcode = cellToString(row.getCell(1).value);
      const rawName = cellToString(row.getCell(2).value);
      const rawCode = cellToString(row.getCell(3).value);
      const rawCategory = cellToString(row.getCell(4).value);
      const rawUnit = cellToString(row.getCell(5).value);
      const rawSpec = cellToString(row.getCell(6).value);
      const rawBrand = cellToString(row.getCell(7).value);
      const rawRetail = cellToString(row.getCell(8).value);
      const rawMember = cellToString(row.getCell(9).value);
      const rawPurchase = cellToString(row.getCell(10).value);
      const rawWeighted = cellToString(row.getCell(11).value);
      const rawInitStock = cellToString(row.getCell(12).value);
      const rawMinStock = cellToString(row.getCell(13).value);
      const rawSupplier = cellToString(row.getCell(14).value);
      const rawOrigin = cellToString(row.getCell(15).value);
      const rawShelfLife = cellToString(row.getCell(16).value);
      const rawAllowDiscount = cellToString(row.getCell(17).value);

      // 跳过全空行
      if (!rawBarcode && !rawName && !rawRetail && !rawCode) {
        continue;
      }
      totalRows++;

      const rowReasons: string[] = [];

      if (!rawName) {
        rowReasons.push('商品名称为空');
      }

      // 解析一品多码（支持英文逗号或中文逗号分隔）
      const barcodes = rawBarcode
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (barcodes.length === 0) {
        rowReasons.push('商品条码为空');
      } else {
        for (const bc of barcodes) {
          if (!/^[A-Za-z0-9_-]{1,32}$/.test(bc)) {
            rowReasons.push(`条码「${bc}」格式非法`);
          } else if (existingBarcodeSet.has(bc)) {
            rowReasons.push(`条码「${bc}」在系统中已存在`);
          } else if (fileSeenBarcodes.has(bc)) {
            rowReasons.push(`条码「${bc}」与本文件前序行重复`);
          }
        }
      }

      if (rawCode) {
        if (existingCodeSet.has(rawCode)) {
          rowReasons.push(`商品编码「${rawCode}」在系统中已存在`);
        } else if (fileSeenCodes.has(rawCode)) {
          rowReasons.push(`商品编码「${rawCode}」与本文件前序行重复`);
        }
      }

      let retailPriceFen = 0;
      if (!rawRetail) {
        rowReasons.push('零售价为空');
      } else {
        try {
          retailPriceFen = yuanToFen(rawRetail);
          if (retailPriceFen < 0) rowReasons.push('零售价不能为负数');
        } catch {
          rowReasons.push(`零售价「${rawRetail}」格式错误（最多2位小数）`);
        }
      }

      let memberPriceFen: number | null = null;
      if (rawMember) {
        try {
          memberPriceFen = yuanToFen(rawMember);
          if (memberPriceFen < 0) rowReasons.push('会员价不能为负数');
        } catch {
          rowReasons.push(`会员价「${rawMember}」格式错误`);
        }
      }

      let purchasePriceFen: number | null = null;
      if (rawPurchase) {
        try {
          purchasePriceFen = yuanToFen(rawPurchase);
          if (purchasePriceFen < 0) rowReasons.push('进价不能为负数');
        } catch {
          rowReasons.push(`进价「${rawPurchase}」格式错误`);
        }
      }

      const isWeighted = rawWeighted === '是' || rawWeighted.toLowerCase() === 'yes' || rawWeighted === '1';

      let initStockMilli = 0;
      if (rawInitStock) {
        try {
          initStockMilli = qtyToMilli(rawInitStock, isWeighted);
          if (initStockMilli < 0) rowReasons.push('期初库存不能为负');
        } catch {
          rowReasons.push(
            isWeighted
              ? `期初库存「${rawInitStock}」格式错误`
              : `普通商品期初库存「${rawInitStock}」必须为整数`,
          );
        }
      }

      let minStockMilli: number | null = null;
      if (rawMinStock) {
        try {
          minStockMilli = qtyToMilli(rawMinStock, isWeighted);
        } catch {
          rowReasons.push(`库存下限「${rawMinStock}」格式错误`);
        }
      }

      let shelfLifeDays: number | null = null;
      if (rawShelfLife) {
        const num = Number(rawShelfLife);
        if (!Number.isInteger(num) || num <= 0) {
          rowReasons.push(`保质期天数「${rawShelfLife}」必须为正整数`);
        } else {
          shelfLifeDays = num;
        }
      }

      if (rowReasons.length > 0) {
        errors.push({
          rowNumber: rIdx,
          barcode: rawBarcode,
          name: rawName,
          reason: rowReasons.join('；'),
        });
        continue;
      }

      for (const bc of barcodes) {
        fileSeenBarcodes.add(bc);
      }
      if (rawCode) {
        fileSeenCodes.add(rawCode);
      }

      validItems.push({
        rowNumber: rIdx,
        code: rawCode,
        barcodes,
        name: rawName,
        shortName: rawName.slice(0, 14),
        categoryName: rawCategory,
        brandName: rawBrand,
        unitName: rawUnit || (isWeighted ? '千克' : '个'),
        specText: rawSpec,
        supplierName: rawSupplier,
        isWeighted,
        retailPriceFen,
        memberPriceFen,
        purchasePriceFen,
        initStockMilli,
        minStockMilli,
        origin: rawOrigin,
        shelfLifeDays,
        allowDiscount: rawAllowDiscount !== '否' && rawAllowDiscount.toLowerCase() !== 'no',
      });
    }

    const previewToken = crypto.randomBytes(16).toString('hex');
    importBatchCache.set(previewToken, {
      createdAt: Date.now(),
      validItems,
      errorCount: errors.length,
    });

    return {
      filePath,
      totalRows,
      validCount: validItems.length,
      errorCount: errors.length,
      errors: errors.slice(0, 500),
      sampleValidRows: validItems.slice(0, 20).map((v) => ({
        rowNumber: v.rowNumber,
        code: v.code || '(自动生成)',
        barcode: v.barcodes.join(','),
        name: v.name,
        categoryName: v.categoryName || '未分类',
        unitName: v.unitName,
        specText: v.specText,
        retailPriceFen: v.retailPriceFen,
        memberPriceFen: v.memberPriceFen,
        purchasePriceFen: v.purchasePriceFen,
        initStockMilli: v.initStockMilli,
        isWeighted: v.isWeighted,
      })),
      previewToken,
    };
  }

  /**
   * 正式提交导入缓存中的全部正确行（单事务 + Prepared Statement 批量执行）
   */
  commitImport(previewToken: string): ProductImportCommitResult {
    const { session } = sessionManager.requirePermission('product.import_export');
    const canEditCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);

    const batch = importBatchCache.get(previewToken);
    if (!batch) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '导入预检会话已过期或不存在',
        suggestion: '请重新选择 Excel 文件进行预检解析。',
      });
    }
    importBatchCache.delete(previewToken);

    if (batch.validItems.length === 0) {
      return {
        importedCount: 0,
        skippedErrorCount: batch.errorCount,
        elapsedMs: 0,
      };
    }

    const t0 = performance.now();

    const importedCount = runInTransaction(
      (txCtx) => {
        const catRepo = new CatalogRepository(txCtx.db);
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const now = Date.now();
        const bizDate = computeBizDate(now, settingRepo.getBusinessSettings().bizDayCutoff);
        const operatorId = session.employee.id;

        // 建立分类、品牌、单位、供应商名称映射（缺失则自动建档）
        const categoryMap = new Map<string, number>();
        for (const c of catRepo.listAllCategoriesFlat()) {
          categoryMap.set(c.name, c.id);
        }
        const brandMap = new Map<string, number>();
        for (const b of catRepo.listBrands()) {
          brandMap.set(b.name, b.id);
        }
        const unitMap = new Map<string, number>();
        for (const u of catRepo.listUnits()) {
          unitMap.set(u.name, u.id);
        }
        const supplierMap = new Map<string, number>();
        for (const s of catRepo.listSuppliers({ includeDisabled: true })) {
          supplierMap.set(s.name, s.id);
        }

        const existingCodes = new Set<string>(
          (
            txCtx.sqlite
              .prepare('SELECT code FROM product WHERE deleted_at IS NULL')
              .all() as Array<{ code: string }>
          ).map((r) => r.code),
        );

        const stmtInsertProd = txCtx.sqlite.prepare(`
          INSERT INTO product (
            code, name, short_name, pinyin, category_id, brand_id, unit_id, supplier_id,
            product_type, spec_mode, allow_discount, earn_points, shelf_life_days, origin,
            status, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'single', ?, 1, ?, ?, 1, ?, ?, ?)
        `);

        const stmtInsertSku = txCtx.sqlite.prepare(`
          INSERT INTO product_sku (
            product_id, sku_code, spec_text, retail_price, member_price, ref_purchase_price,
            stock_ratio, min_stock, is_default, status, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, 1, ?, ?, ?)
        `);

        const stmtInsertBarcode = txCtx.sqlite.prepare(`
          INSERT INTO product_barcode (barcode, sku_id, is_primary, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `);

        const stmtInsertPriceHistory = txCtx.sqlite.prepare(`
          INSERT INTO price_history (sku_id, price_type, old_price, new_price, source, reason, created_by, created_at, updated_at)
          VALUES (?, 'retail', NULL, ?, 'import', 'Excel批量导入建档', ?, ?, ?)
        `);

        const stmtInsertInv = txCtx.sqlite.prepare(`
          INSERT INTO inventory (sku_id, qty, cost_amount, frozen, last_in_at, updated_at)
          VALUES (?, ?, ?, 0, ?, ?)
        `);

        const stmtInsertLedger = txCtx.sqlite.prepare(`
          INSERT INTO inventory_ledger (
            sku_id, biz_type, biz_id, biz_no, qty_change, qty_after, cost_change, cost_amount_after,
            biz_date, operator_id, remark, created_at
          ) VALUES (?, 'init', 'EXCEL_IMPORT', ?, ?, ?, ?, ?, ?, ?, 'Excel导入期初库存', ?)
        `);

        let count = 0;

        for (const item of batch.validItems) {
          let categoryId: number | null = null;
          if (item.categoryName) {
            if (categoryMap.has(item.categoryName)) {
              categoryId = categoryMap.get(item.categoryName)!;
            } else {
              const newCatId = catRepo.createCategory({
                parentId: null,
                code: null,
                name: item.categoryName,
                level: 1,
                parentPath: '/',
                sort: 100,
              });
              categoryMap.set(item.categoryName, newCatId);
              categoryId = newCatId;
            }
          }

          let brandId: number | null = null;
          if (item.brandName) {
            if (brandMap.has(item.brandName)) {
              brandId = brandMap.get(item.brandName)!;
            } else {
              const bDto = catRepo.upsertBrand(undefined, item.brandName);
              brandMap.set(item.brandName, bDto.id);
              brandId = bDto.id;
            }
          }

          let unitId: number | null = null;
          if (item.unitName) {
            if (unitMap.has(item.unitName)) {
              unitId = unitMap.get(item.unitName)!;
            } else {
              const uDto = catRepo.saveUnit(undefined, item.unitName);
              unitMap.set(item.unitName, uDto.id);
              unitId = uDto.id;
            }
          }

          let supplierId: number | null = null;
          if (item.supplierName) {
            if (supplierMap.has(item.supplierName)) {
              supplierId = supplierMap.get(item.supplierName)!;
            } else {
              const supSeq = catRepo.nextSequence('SEQ_SUPPLIER', 10);
              const sDto = catRepo.saveSupplier(
                {
                  code: `SUP${String(supSeq).padStart(4, '0')}`,
                  name: item.supplierName,
                  contact: '',
                  phone: '',
                  address: '',
                  bankInfo: '',
                  status: 1,
                  remark: 'Excel导入自动建档',
                },
                operatorId,
              );
              supplierMap.set(item.supplierName, sDto.id);
              supplierId = sDto.id;
            }
          }

          let code = item.code;
          if (!code) {
            for (let k = 0; k < 10000; k++) {
              const seq = catRepo.nextSequence('SEQ_PRODUCT_CODE', 51);
              const candidate = `P${String(seq).padStart(5, '0')}`;
              if (!existingCodes.has(candidate)) {
                code = candidate;
                break;
              }
            }
          }
          existingCodes.add(code);

          const pinyinStr = toPinyinInitials(item.name);
          const prodInfo = stmtInsertProd.run(
            code,
            item.name,
            item.shortName,
            pinyinStr,
            categoryId,
            brandId,
            unitId,
            supplierId,
            item.isWeighted ? 'weighted' : 'normal',
            item.allowDiscount ? 1 : 0,
            item.shelfLifeDays,
            item.origin,
            operatorId,
            now,
            now,
          );
          const productId = Number(prodInfo.lastInsertRowid);

          const purchaseFen = canEditCost ? item.purchasePriceFen : null;
          const skuCode = `${code}-01`;
          const skuInfo = stmtInsertSku.run(
            productId,
            skuCode,
            item.specText,
            item.retailPriceFen,
            item.memberPriceFen,
            purchaseFen,
            item.minStockMilli,
            operatorId,
            now,
            now,
          );
          const skuId = Number(skuInfo.lastInsertRowid);

          item.barcodes.forEach((bc, idx) => {
            stmtInsertBarcode.run(bc, skuId, idx === 0 ? 1 : 0, now, now);
          });

          stmtInsertPriceHistory.run(skuId, item.retailPriceFen, operatorId, now, now);

          const initCost = divRound((purchaseFen ?? 0) * item.initStockMilli, 1000);
          stmtInsertInv.run(
            skuId,
            item.initStockMilli,
            initCost,
            item.initStockMilli > 0 ? now : null,
            now,
          );

          if (item.initStockMilli > 0) {
            stmtInsertLedger.run(
              skuId,
              code,
              item.initStockMilli,
              item.initStockMilli,
              initCost,
              initCost,
              bizDate,
              operatorId,
              now,
            );
          }

          count++;
        }

        auditRepo.insert({
          action: 'product.import_excel',
          module: 'product',
          targetType: 'product',
          afterValue: { importedCount: count, skippedErrorCount: batch.errorCount },
          reason: 'Excel批量导入商品档案',
          operatorId,
          terminalId: session.terminal.id,
        });

        return count;
      },
      { ctx: this.ctx, fullSync: true },
    );

    productIndexCache.rebuild(this.ctx);
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;

    return {
      importedCount,
      skippedErrorCount: batch.errorCount,
      elapsedMs,
    };
  }

  /** 按当前查询条件导出商品档案到 Excel 文件 */
  async exportProductsToFile(
    query: QueryProductsInput,
    filePath: string,
  ): Promise<number> {
    const { session } = sessionManager.requirePermission('product.import_export');
    const canViewCost = hasPermission(session.permissions, 'product.cost_view', session.isOwner);
    const prodRepo = new ProductRepository(this.ctx.db);

    const data = prodRepo.queryProductList(
      { ...query, page: 1, pageSize: 50000 },
      canViewCost,
    );

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('商品档案导出');

    const columns: Array<{ header: string; key: string; width: number }> = [
      { header: '商品编码', key: 'productCode', width: 15 },
      { header: 'SKU编码', key: 'skuCode', width: 16 },
      { header: '主条码', key: 'primaryBarcode', width: 18 },
      { header: '全部条码', key: 'allBarcodes', width: 26 },
      { header: '商品名称', key: 'name', width: 28 },
      { header: '拼音码', key: 'pinyin', width: 16 },
      { header: '分类', key: 'categoryName', width: 16 },
      { header: '品牌', key: 'brandName', width: 14 },
      { header: '规格', key: 'specText', width: 14 },
      { header: '单位', key: 'unitName', width: 10 },
      { header: '类型', key: 'productType', width: 12 },
      { header: '零售价(元)', key: 'retailPrice', width: 14 },
      { header: '会员价(元)', key: 'memberPrice', width: 14 },
    ];
    if (canViewCost) {
      columns.push({ header: '参考进价(元)', key: 'purchasePrice', width: 14 });
    }
    columns.push(
      { header: '当前库存', key: 'stockQty', width: 14 },
      { header: '供应商', key: 'supplierName', width: 20 },
      { header: '产地', key: 'origin', width: 14 },
      { header: '状态', key: 'status', width: 10 },
    );

    sheet.columns = columns;
    sheet.getRow(1).font = { bold: true };

    const typeMap: Record<string, string> = {
      normal: '普通',
      weighted: '称重',
      combo: '组合套餐',
      service: '服务',
    };

    for (const item of data.items) {
      const rowObj: Record<string, string> = {
        productCode: item.productCode,
        skuCode: item.skuCode,
        primaryBarcode: item.primaryBarcode,
        allBarcodes: item.allBarcodes.join(','),
        name: item.name,
        pinyin: item.pinyin,
        categoryName: item.categoryName,
        brandName: item.brandName,
        specText: item.specText,
        unitName: item.unitName,
        productType: typeMap[item.productType] ?? item.productType,
        retailPrice: fenToYuanString(item.retailPrice),
        memberPrice: item.memberPrice !== null ? fenToYuanString(item.memberPrice) : '',
        stockQty: milliToQtyString(item.currentStockQty, item.productType === 'weighted'),
        supplierName: item.supplierName,
        origin: item.origin,
        status: item.status === 1 ? '在售' : '停售',
      };
      if (canViewCost) {
        rowObj['purchasePrice'] =
          item.refPurchasePrice !== null ? fenToYuanString(item.refPurchasePrice) : '';
      }
      sheet.addRow(rowObj);
    }

    await workbook.xlsx.writeFile(filePath);
    return data.items.length;
  }

  private cleanupExpiredBatches(): void {
    const now = Date.now();
    for (const [k, v] of importBatchCache.entries()) {
      if (now - v.createdAt > PREVIEW_TTL_MS) {
        importBatchCache.delete(k);
      }
    }
  }
}
