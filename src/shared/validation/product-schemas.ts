/**
 * 第 2 阶段：分类、品牌、单位、供应商、商品档案、批量操作与导入导出 Zod 校验 Schema
 */

import { z } from 'zod';

/** 分类新增/修改 Schema */
export const saveCategorySchema = z.object({
  id: z.number().int().positive().optional(),
  parentId: z.number().int().positive().nullable().optional().default(null),
  code: z.string().trim().max(30).nullable().optional().default(null),
  name: z.string().trim().min(1, '请输入分类名称').max(30, '分类名称最多 30 字'),
  sort: z.number().int().min(0).max(99999).default(0),
});
export type SaveCategoryInput = z.infer<typeof saveCategorySchema>;

/** 品牌新增/修改 Schema */
export const saveBrandSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入品牌名称').max(40),
});
export type SaveBrandInput = z.infer<typeof saveBrandSchema>;

/** 计量单位新增/修改 Schema */
export const saveUnitSchema = z.object({
  id: z.number().int().positive().optional(),
  name: z.string().trim().min(1, '请输入单位名称').max(20),
});
export type SaveUnitInput = z.infer<typeof saveUnitSchema>;

/** 供应商新增/修改 Schema */
export const saveSupplierSchema = z.object({
  id: z.number().int().positive().optional(),
  code: z.string().trim().max(30).optional().default(''),
  name: z.string().trim().min(1, '请输入供应商名称').max(60),
  contact: z.string().trim().max(30).default(''),
  phone: z.string().trim().max(30).default(''),
  address: z.string().trim().max(150).default(''),
  bankInfo: z.string().trim().max(150).default(''),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
  remark: z.string().trim().max(200).default(''),
});
export type SaveSupplierInput = z.infer<typeof saveSupplierSchema>;

/** 供应商分页筛选 Schema */
export const querySuppliersSchema = z.object({
  keyword: z.string().trim().optional().default(''),
  includeDisabled: z.boolean().default(true),
});
export type QuerySuppliersInput = z.infer<typeof querySuppliersSchema>;

/** 商品单个 SKU 提交项 Schema */
export const productSkuInputSchema = z.object({
  id: z.number().int().positive().optional(),
  skuCode: z.string().trim().max(40).optional().default(''),
  specText: z.string().trim().max(60).default(''),
  specValues: z.record(z.string(), z.string()).nullable().optional().default(null),
  barcodes: z
    .array(
      z
        .string()
        .trim()
        .min(1, '条码不能为空')
        .max(32, '条码长度不能超过 32 位')
        .regex(/^[A-Za-z0-9_-]+$/, '条码仅允许字母、数字、短横线或下划线'),
    )
    .min(1, '每个规格至少需要绑定 1 个条码'),
  retailPrice: z.number().int().min(0, '零售价不能为负数'),
  memberPrice: z.number().int().min(0).nullable().optional().default(null),
  wholesalePrice: z.number().int().min(0).nullable().optional().default(null),
  refPurchasePrice: z.number().int().min(0).nullable().optional().default(null),
  stockBaseSkuId: z.number().int().positive().nullable().optional().default(null),
  stockRatio: z.number().int().min(1, '拆零换算比例至少为 1').max(10000).default(1),
  minStock: z.number().int().min(0).nullable().optional().default(null),
  maxStock: z.number().int().min(0).nullable().optional().default(null),
  /** 新建商品时可选填期初库存（千分位） */
  initStockQty: z.number().int().min(0).optional().default(0),
  isDefault: z.boolean().default(true),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
});

/** 组合商品子项提交 Schema */
export const comboItemInputSchema = z.object({
  childSkuId: z.number().int().positive(),
  qty: z.number().int().positive('子商品数量必须大于 0'),
  priceWeight: z.number().int().min(0).default(0),
});

/** 商品完整档案新增/修改 Schema（SPU + 多规格 SKU + 组合子项） */
export const saveProductSchema = z.object({
  id: z.number().int().positive().optional(),
  code: z.string().trim().max(32).optional().default(''),
  name: z.string().trim().min(1, '请输入商品名称').max(80, '商品名称不超过 80 字'),
  shortName: z.string().trim().max(30).default(''),
  pinyin: z.string().trim().max(80).default(''),
  categoryId: z.number().int().positive().nullable().optional().default(null),
  brandId: z.number().int().positive().nullable().optional().default(null),
  unitId: z.number().int().positive().nullable().optional().default(null),
  supplierId: z.number().int().positive().nullable().optional().default(null),
  productType: z.enum(['normal', 'weighted', 'combo', 'service']).default('normal'),
  specMode: z.enum(['single', 'multi']).default('single'),
  specDef: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        values: z.array(z.string().trim().min(1)).min(1),
      }),
    )
    .default([]),
  allowDiscount: z.boolean().default(true),
  earnPoints: z.boolean().default(true),
  shelfLifeDays: z.number().int().min(1).max(36500).nullable().optional().default(null),
  origin: z.string().trim().max(50).default(''),
  imagePath: z.string().trim().max(260).default(''),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
  remark: z.string().trim().max(200).default(''),
  priceChangeReason: z.string().trim().max(100).optional().default(''),
  skus: z.array(productSkuInputSchema).min(1, '商品至少包含 1 个 SKU'),
  comboItems: z.array(comboItemInputSchema).default([]),
});
export type SaveProductInput = z.infer<typeof saveProductSchema>;

/** 后台商品列表分页多条件查询 Schema */
export const queryProductsSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(200).default(20),
  keyword: z.string().trim().optional().default(''),
  categoryId: z.number().int().positive().nullable().optional().default(null),
  supplierId: z.number().int().positive().nullable().optional().default(null),
  productType: z.enum(['all', 'normal', 'weighted', 'combo', 'service']).default('all'),
  status: z.enum(['all', '1', '0']).default('all'),
});
export type QueryProductsInput = z.infer<typeof queryProductsSchema>;

/** 批量改价 Schema */
export const batchChangePriceSchema = z.object({
  skuIds: z.array(z.number().int().positive()).min(1, '请至少勾选 1 个商品'),
  targetField: z.enum(['retail', 'member']),
  adjustMode: z.enum(['fixed', 'add_fen', 'percent']),
  /** fixed 为目标分；add_fen 为增减分（可正负）；percent 为百分比整数如 95 表示原价 95%，110 表示上浮 10% */
  value: z.number().int(),
  reason: z.string().trim().max(100).default('批量调价'),
});
export type BatchChangePriceInput = z.infer<typeof batchChangePriceSchema>;

/** 批量修改分类 Schema */
export const batchChangeCategorySchema = z.object({
  productIds: z.array(z.number().int().positive()).min(1, '请至少勾选 1 个商品'),
  categoryId: z.number().int().positive('请选择目标分类'),
});
export type BatchChangeCategoryInput = z.infer<typeof batchChangeCategorySchema>;

/** 批量启售 / 停售 Schema */
export const batchChangeStatusSchema = z.object({
  skuIds: z.array(z.number().int().positive()).min(1, '请至少勾选 1 个商品'),
  status: z.union([z.literal(0), z.literal(1)]),
});
export type BatchChangeStatusInput = z.infer<typeof batchChangeStatusSchema>;

/** 调价历史分页查询 Schema */
export const queryPriceHistorySchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  skuId: z.number().int().positive().optional(),
  keyword: z.string().trim().optional().default(''),
});
export type QueryPriceHistoryInput = z.infer<typeof queryPriceHistorySchema>;

/** 收银台极速扫码查询 Schema */
export const barcodeLookupSchema = z.object({
  barcode: z.string().trim().min(1, '条码不能为空').max(40),
});
export type BarcodeLookupInput = z.infer<typeof barcodeLookupSchema>;

/** 收银台/选择器极速模糊搜索 Schema */
export const fastSearchProductSchema = z.object({
  keyword: z.string().trim().max(60),
  limit: z.number().int().min(1).max(100).default(30),
});
export type FastSearchProductInput = z.infer<typeof fastSearchProductSchema>;

/** Excel 导入确认提交 Schema */
export const commitProductImportSchema = z.object({
  previewToken: z.string().min(1),
});
export type CommitProductImportInput = z.infer<typeof commitProductImportSchema>;

/** 生成测试大批量商品 Excel 文件 Schema（方便一键验收 1000+ 商品导入） */
export const generateSampleImportExcelSchema = z.object({
  count: z.number().int().min(10).max(30000).default(1000),
  filePath: z.string().trim().optional(),
});
export type GenerateSampleImportExcelInput = z.infer<typeof generateSampleImportExcelSchema>;

/** 价签模板保存 Schema */
export const saveLabelTemplateSchema = z.object({
  size: z.enum(['40x30', '50x30', '60x40']),
  showStoreName: z.boolean(),
  showSpec: z.boolean(),
  showOrigin: z.boolean(),
  showUnit: z.boolean(),
  showMemberPrice: z.boolean(),
  showBarcode: z.boolean(),
  copiesPerItem: z.number().int().min(1).max(20),
});
export type SaveLabelTemplateInput = z.infer<typeof saveLabelTemplateSchema>;
