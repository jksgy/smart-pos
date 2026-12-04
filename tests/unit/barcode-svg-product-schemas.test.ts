import { describe, expect, it } from 'vitest';
import { buildBarcodeSvg, encodeCode128B } from '@shared/barcode/svg';
import {
  barcodeLookupSchema,
  batchChangeCategorySchema,
  batchChangePriceSchema,
  batchChangeStatusSchema,
  commitProductImportSchema,
  fastSearchProductSchema,
  generateSampleImportExcelSchema,
  queryPriceHistorySchema,
  queryProductsSchema,
  querySuppliersSchema,
  saveBrandSchema,
  saveCategorySchema,
  saveLabelTemplateSchema,
  saveProductSchema,
  saveSupplierSchema,
  saveUnitSchema,
} from '@shared/validation/product-schemas';

describe('shared/barcode/svg 离线 CODE128-B 矢量条码生成', () => {
  it('成功将标准 EAN-13 与字母数字条码编码为合法 SVG', () => {
    const widths = encodeCode128B('6901939621257');
    expect(widths.length).toBeGreaterThan(30);

    const svgWithText = buildBarcodeSvg('6901939621257', {
      barHeight: 30,
      moduleWidth: 1.5,
      showText: true,
    });
    expect(svgWithText.startsWith('<svg')).toBe(true);
    expect(svgWithText).toContain('6901939621257');

    const svgNoText = buildBarcodeSvg('SKU-001', { showText: false });
    expect(svgNoText).not.toContain('<text');

    expect(() => encodeCode128B('')).toThrow('不能为空');
    expect(() => encodeCode128B('中文非法条码')).toThrow('非 ASCII');
  });
});

describe('shared/validation/product-schemas 商品领域入参校验', () => {
  it('校验分类、品牌、单位、供应商、商品 SPU/SKU、批量操作与价签模板 Schema', () => {
    expect(saveCategorySchema.safeParse({ name: '低温鲜奶' }).success).toBe(true);
    expect(saveBrandSchema.safeParse({ name: '光明' }).success).toBe(true);
    expect(saveUnitSchema.safeParse({ name: '提' }).success).toBe(true);
    expect(saveSupplierSchema.safeParse({ name: '光明乳业直供' }).success).toBe(true);
    expect(querySuppliersSchema.safeParse({}).success).toBe(true);

    expect(
      saveProductSchema.safeParse({
        name: '光明鲜牛奶 950ml',
        skus: [{ barcodes: ['6901234567892'], retailPrice: 1690 }],
      }).success,
    ).toBe(true);

    // 缺少条码应拦截
    expect(
      saveProductSchema.safeParse({
        name: '无码错误商品',
        skus: [{ barcodes: [], retailPrice: 500 }],
      }).success,
    ).toBe(false);

    expect(queryProductsSchema.safeParse({}).success).toBe(true);
    expect(
      batchChangePriceSchema.safeParse({
        skuIds: [1, 2],
        targetField: 'retail',
        adjustMode: 'percent',
        value: 95,
      }).success,
    ).toBe(true);
    expect(batchChangeCategorySchema.safeParse({ productIds: [1], categoryId: 2 }).success).toBe(true);
    expect(batchChangeStatusSchema.safeParse({ skuIds: [1], status: 0 }).success).toBe(true);
    expect(queryPriceHistorySchema.safeParse({}).success).toBe(true);
    expect(barcodeLookupSchema.safeParse({ barcode: '6901939621257' }).success).toBe(true);
    expect(fastSearchProductSchema.safeParse({ keyword: 'kkkl' }).success).toBe(true);
    expect(commitProductImportSchema.safeParse({ previewToken: 'tok_123' }).success).toBe(true);
    expect(generateSampleImportExcelSchema.safeParse({ count: 1000 }).success).toBe(true);
    expect(
      saveLabelTemplateSchema.safeParse({
        size: '50x30',
        showStoreName: true,
        showSpec: true,
        showOrigin: true,
        showUnit: true,
        showMemberPrice: true,
        showBarcode: true,
        copiesPerItem: 1,
      }).success,
    ).toBe(true);
  });
});
