import fs from 'fs';
import os from 'os';
import path from 'path';
import ExcelJS from 'exceljs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calcEan13CheckDigit } from '@shared/barcode';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import { AuthService } from '@main/services/auth-service';
import { CatalogService } from '@main/services/catalog-service';
import { ProductExcelService } from '@main/services/product-excel-service';
import { ProductService } from '@main/services/product-service';
import { SetupService } from '@main/services/setup-service';
import { initAppPaths } from '@main/utils/paths';

describe('第 2 阶段集成与性能测试：分类/供应商、多规格/一品多码、1000+ 商品导入与毫秒级扫码', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase2-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();

    // 初始化门店与演示员工（店主 1001、店长 1002、收银员 1003、库管 1004）
    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '极速便利测试店',
      storeShortName: '极速便利',
      storeAddress: '科技路88号',
      storePhone: '13800001111',
      receiptFooter: '谢谢惠顾',
      terminalCode: '01',
      terminalName: '1号收银机',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '模拟打印机',
      generateDemoData: true,
    });
  });

  afterEach(() => {
    sessionManager.clear();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('3 级分类层级限制、一品多码、多规格、调价记录及进价 RBAC 脱敏保护正常', () => {
    const catSvc = new CatalogService(ctx);
    const prodSvc = new ProductService(ctx);
    const authSvc = new AuthService(ctx);

    // 1. 建立 1 -> 2 -> 3 级分类，尝试建第 4 级必须被拦截
    const tree1 = catSvc.saveCategory({ parentId: null, name: '服饰百货', code: 'C99', sort: 1 });
    const lv1 = tree1.find((c) => c.name === '服饰百货')!;
    const tree2 = catSvc.saveCategory({ parentId: lv1.id, name: '棉袜内衣', code: null, sort: 1 });
    const lv2 = tree2.find((c) => c.id === lv1.id)!.children![0]!;
    const tree3 = catSvc.saveCategory({ parentId: lv2.id, name: '男士短袜', code: null, sort: 1 });
    const lv3 = tree3.find((c) => c.id === lv1.id)!.children![0]!.children![0]!;

    expect(() =>
      catSvc.saveCategory({ parentId: lv3.id, name: '非法四级分类', code: null, sort: 1 }),
    ).toThrow(/最多支持 3 级/);

    // 2. 新建一个含一品多码与多规格的商品
    const bc1 = prodSvc.generateInternalBarcode().barcode;
    const bc2 = prodSvc.generateInternalBarcode().barcode;
    const bc3 = prodSvc.generateInternalBarcode().barcode;

    const created = prodSvc.saveProduct({
      code: '',
      name: '纯棉透气运动短袜',
      shortName: '纯棉短袜',
      pinyin: '',
      categoryId: lv3.id,
      brandId: null,
      unitId: null,
      supplierId: null,
      productType: 'normal',
      specMode: 'multi',
      specDef: [{ name: '颜色', values: ['黑色', '白色'] }],
      allowDiscount: true,
      earnPoints: true,
      shelfLifeDays: null,
      origin: '浙江诸暨',
      imagePath: '',
      status: 1,
      remark: '',
      priceChangeReason: '',
      skus: [
        {
          skuCode: '',
          specText: '黑色',
          specValues: { 颜色: '黑色' },
          barcodes: [bc1, bc2], // 一品双码
          retailPrice: 990,
          memberPrice: 890,
          wholesalePrice: null,
          refPurchasePrice: 450,
          stockBaseSkuId: null,
          stockRatio: 1,
          minStock: 5000,
          maxStock: null,
          initStockQty: 30000,
          isDefault: true,
          status: 1,
        },
        {
          skuCode: '',
          specText: '白色',
          specValues: { 颜色: '白色' },
          barcodes: [bc3],
          retailPrice: 990,
          memberPrice: 890,
          wholesalePrice: null,
          refPurchasePrice: 450,
          stockBaseSkuId: null,
          stockRatio: 1,
          minStock: 5000,
          maxStock: null,
          initStockQty: 20000,
          isDefault: false,
          status: 1,
        },
      ],
      comboItems: [],
    });

    expect(created.skus).toHaveLength(2);
    expect(created.pinyin).toBe('cmtqyddw');

    // 一品多码的两个条码均能毫秒级命中同一黑色 SKU
    const hit1 = prodSvc.lookupBarcode({ barcode: bc1 });
    const hit2 = prodSvc.lookupBarcode({ barcode: bc2 });
    expect(hit1.hit?.skuId).toBe(created.skus[0]!.id);
    expect(hit2.hit?.skuId).toBe(created.skus[0]!.id);

    // 批量调价（9 折即 90%）并校验调价历史记录
    const batchRes = prodSvc.batchChangePrice({
      skuIds: created.skus.map((s) => s.id!),
      targetField: 'retail',
      adjustMode: 'percent',
      value: 90,
      reason: '换季9折调价',
    });
    expect(batchRes.updatedCount).toBe(2);

    const history = prodSvc.queryPriceHistory({
      page: 1,
      pageSize: 10,
      skuId: created.skus[0]!.id,
      keyword: '',
    });
    expect(history.items[0]?.newPrice).toBe(891); // round(990 * 0.9) = 891
    expect(history.items[0]?.oldPrice).toBe(990);

    // 3. 切换为库管（1004，不含 product.cost_view 权限）：验证进价自动脱敏隐藏，且编辑保存不会丢失原进价！
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1004', password: '123456' });

    const keeperView = prodSvc.getProductDetail(created.id);
    expect(keeperView.skus[0]!.refPurchasePrice).toBeNull();

    prodSvc.saveProduct({
      id: created.id,
      code: created.code,
      name: '纯棉透气运动短袜(升级装)',
      shortName: created.shortName,
      pinyin: created.pinyin,
      categoryId: lv3.id,
      brandId: null,
      unitId: null,
      supplierId: null,
      productType: 'normal',
      specMode: 'multi',
      specDef: created.specDef,
      allowDiscount: true,
      earnPoints: true,
      shelfLifeDays: null,
      origin: '浙江诸暨',
      imagePath: '',
      status: 1,
      remark: '',
      priceChangeReason: '',
      skus: keeperView.skus.map((s, idx) => ({
        id: s.id,
        skuCode: s.skuCode,
        specText: s.specText,
        specValues: s.specValues,
        barcodes: s.barcodes,
        retailPrice: 891,
        memberPrice: s.memberPrice,
        wholesalePrice: null,
        refPurchasePrice: null, // 库管提交为 null
        stockBaseSkuId: null,
        stockRatio: 1,
        minStock: s.minStock,
        maxStock: null,
        initStockQty: 0,
        isDefault: idx === 0,
        status: 1,
      })),
      comboItems: [],
    });

    // 切回店主确认原进价 450 分毫未损！
    authSvc.logout();
    authSvc.login({ mode: 'password', code: '1001', password: 'owner888' });
    const ownerView = prodSvc.getProductDetail(created.id);
    expect(ownerView.skus[0]!.refPurchasePrice).toBe(450);
  });

  it('Excel 逐行错误校验报告、“仅导入正确行”以及导入 1000 个商品后毫秒级扫码与导出验证', async () => {
    const excelSvc = new ProductExcelService(ctx);
    const prodSvc = new ProductService(ctx);

    // 1. 验证混合错误 Excel 的“仅导入正确行”能力
    const mixedPath = path.join(tempDir, 'mixed-errors.xlsx');
    await excelSvc.writeTemplateFile(mixedPath);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(mixedPath);
    const sheet = wb.worksheets[0]!;
    // 追加 3 条故意构造的错误行：空品名、重复条码 6901939621257（演示库可口可乐已有）、非法价格
    sheet.addRow(['8800000000012', '', '', '零食', '袋', '50g', '', '5.00']);
    sheet.addRow(['6901939621257', '冲突可乐', '', '饮料', '瓶', '500ml', '', '3.50']);
    sheet.addRow(['8800000000029', '价格错误商品', '', '零食', '袋', '50g', '', 'abc']);
    await wb.xlsx.writeFile(mixedPath);

    const mixedPreview = await excelSvc.previewImportFile(mixedPath);
    expect(mixedPreview.validCount).toBe(3); // 模板自带的 3 条示例行合法
    expect(mixedPreview.errorCount).toBe(3); // 追加的 3 条错误行全部精准拦截

    const mixedCommit = excelSvc.commitImport(mixedPreview.previewToken);
    expect(mixedCommit.importedCount).toBe(3);
    expect(mixedCommit.skippedErrorCount).toBe(3);

    // 2. 生成并导入 1,000 个商品 Excel（第 2 阶段核心验收标准）
    const bulk1000Path = path.join(tempDir, 'bulk-1000.xlsx');
    const generatedCnt = await excelSvc.writeSampleBulkExcel(bulk1000Path, 1000);
    expect(generatedCnt).toBe(1000);

    const bulkPreview = await excelSvc.previewImportFile(bulk1000Path);
    expect(bulkPreview.validCount).toBe(1000);
    expect(bulkPreview.errorCount).toBe(0);

    const commitRes = excelSvc.commitImport(bulkPreview.previewToken);
    expect(commitRes.importedCount).toBe(1000);

    // 3. 验证扫码查询 (< 100ms) 与模糊搜索 (< 200ms) 性能及准确性
    const sampleBarcode = bulkPreview.sampleValidRows[15]!.barcode;
    const lookupRes = prodSvc.lookupBarcode({ barcode: sampleBarcode });
    expect(lookupRes.hit).not.toBeNull();
    expect(lookupRes.hit?.primaryBarcode).toBe(sampleBarcode);
    expect(lookupRes.elapsedMs).toBeLessThan(100);

    // 验证电子秤 13 位称重条码解析命中：红富士苹果 PLU 10001（售价 ¥11.96/kg = 1196 分），称重金额 ¥17.94 (01794 分) -> 重量 1.500kg (1500)
    const wBody = '221000101794';
    const wFull = `${wBody}${calcEan13CheckDigit(wBody)}`;
    const weightedHit = prodSvc.lookupBarcode({ barcode: wFull });
    expect(weightedHit.isWeightedBarcode).toBe(true);
    expect(weightedHit.hit?.name).toContain('红富士苹果');
    expect(weightedHit.hit?.weightedParsed).toEqual({
      weightMilli: 1500,
      amountFen: 1794,
    });

    // 验证拼音首字母检索（1053 个在售 SKU）
    const searchRes = prodSvc.fastSearch({ keyword: 'kkkl', limit: 20 });
    expect(searchRes.totalIndexedSkus).toBeGreaterThanOrEqual(1050);
    expect(searchRes.items.some((i) => i.name.includes('可口可乐'))).toBe(true);
    expect(searchRes.elapsedMs).toBeLessThan(200);

    // 4. 导出全部商品到 Excel 并校验行数
    const exportPath = path.join(tempDir, 'exported-all.xlsx');
    const exportedCount = await excelSvc.exportProductsToFile(
      {
        page: 1,
        pageSize: 50000,
        keyword: '',
        categoryId: null,
        supplierId: null,
        productType: 'all',
        status: 'all',
      },
      exportPath,
    );
    expect(exportedCount).toBeGreaterThanOrEqual(1053);
    expect(fs.existsSync(exportPath)).toBe(true);
  });
});
