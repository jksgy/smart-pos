/**
 * 第 2 阶段：商品、分类、品牌、单位、供应商、调价记录、导入导出与价签共享类型定义
 */

export type ProductType = 'normal' | 'weighted' | 'combo' | 'service';
export type SpecMode = 'single' | 'multi';

/** 3 级商品分类树节点 */
export interface CategoryNodeDTO {
  id: number;
  parentId: number | null;
  code: string | null;
  name: string;
  level: 1 | 2 | 3;
  path: string;
  sort: number;
  productCount: number;
  children?: CategoryNodeDTO[];
}

/** 品牌 DTO */
export interface BrandDTO {
  id: number;
  name: string;
  productCount: number;
}

/** 计量单位 DTO */
export interface UnitDTO {
  id: number;
  name: string;
}

/** 供应商 DTO */
export interface SupplierDTO {
  id: number;
  code: string;
  name: string;
  contact: string;
  phone: string;
  address: string;
  bankInfo: string;
  /** 当前应付账款余额（分） */
  payableAmount: number;
  status: number;
  remark: string;
  createdAt: number;
  updatedAt: number;
}

/** 多规格维度定义（如 颜色: ["红", "黑"]） */
export interface SpecDimension {
  name: string;
  values: string[];
}

/** 组合商品/套餐子项 DTO */
export interface ComboItemDTO {
  childSkuId: number;
  childBarcode: string;
  childName: string;
  childSpec: string;
  childRetailPrice: number;
  /** 子商品数量（千分位，1000 = 1 件） */
  qty: number;
  /** 成交额分摊权重（分） */
  priceWeight: number;
}

/** 商品 SKU 详情 DTO */
export interface ProductSkuDTO {
  id?: number;
  skuCode: string;
  specText: string;
  specValues: Record<string, string> | null;
  /** 绑定的全部条码，第 1 个为主条码 */
  barcodes: string[];
  /** 零售价（分；称重商品为每千克分） */
  retailPrice: number;
  /** 会员价（分，可选） */
  memberPrice: number | null;
  /** 批发价（分，可选） */
  wholesalePrice: number | null;
  /** 参考进价（分，无进价查看权限时为 null） */
  refPurchasePrice: number | null;
  /** 拆零关联基础库存 SKU ID（为空代表自身独立核算库存） */
  stockBaseSkuId: number | null;
  stockBaseSkuName?: string;
  /** 拆零换算比例：销售 1 个本 SKU 扣减多少个基础 SKU（默认 1，整箱可为 24） */
  stockRatio: number;
  /** 库存下限（千分位） */
  minStock: number | null;
  /** 库存上限（千分位） */
  maxStock: number | null;
  /** 当前库存数量（千分位，创建新商品时可作为期初库存） */
  currentStockQty?: number;
  isDefault: boolean;
  status: number;
}

/** 商品完整档案详情（SPU + 多 SKU + 组合子项） */
export interface ProductDetailDTO {
  id: number;
  code: string;
  name: string;
  shortName: string;
  pinyin: string;
  categoryId: number | null;
  brandId: number | null;
  unitId: number | null;
  supplierId: number | null;
  productType: ProductType;
  specMode: SpecMode;
  specDef: SpecDimension[];
  allowDiscount: boolean;
  earnPoints: boolean;
  shelfLifeDays: number | null;
  origin: string;
  imagePath: string;
  status: number;
  remark: string;
  skus: ProductSkuDTO[];
  comboItems: ComboItemDTO[];
  createdAt: number;
  updatedAt: number;
}

/** 商品后台管理表格行 DTO（SKU 粒度扁平化展示，支持勾选批量改价/改分类/停售/打价签） */
export interface ProductListItemDTO {
  skuId: number;
  productId: number;
  productCode: string;
  skuCode: string;
  primaryBarcode: string;
  allBarcodes: string[];
  name: string;
  shortName: string;
  pinyin: string;
  categoryId: number | null;
  categoryName: string;
  brandId: number | null;
  brandName: string;
  unitId: number | null;
  unitName: string;
  supplierId: number | null;
  supplierName: string;
  productType: ProductType;
  specMode: SpecMode;
  specText: string;
  retailPrice: number;
  memberPrice: number | null;
  wholesalePrice: number | null;
  /** 无 product.cost_view 权限时返回 null */
  refPurchasePrice: number | null;
  stockBaseSkuId: number | null;
  stockRatio: number;
  currentStockQty: number;
  minStock: number | null;
  maxStock: number | null;
  allowDiscount: boolean;
  earnPoints: boolean;
  shelfLifeDays: number | null;
  origin: string;
  status: number;
  updatedAt: number;
}

/** 收银台极速扫码与模糊搜索命中结构（常驻主进程内存索引） */
export interface PosSkuHitDTO {
  skuId: number;
  productId: number;
  productCode: string;
  skuCode: string;
  matchedBarcode: string;
  primaryBarcode: string;
  allBarcodes: string[];
  name: string;
  shortName: string;
  pinyin: string;
  specText: string;
  unitName: string;
  categoryId: number | null;
  categoryName: string;
  brandId: number | null;
  productType: ProductType;
  retailPrice: number;
  memberPrice: number | null;
  allowDiscount: boolean;
  earnPoints: boolean;
  currentStockQty: number;
  /** 若由电子秤 13/18 位称重条码解析命中，则携带解析出的重量或总价 */
  weightedParsed?: {
    weightMilli: number;
    amountFen: number;
  };
}

/** 扫码精确查询返回结果（含主进程耗时毫秒数） */
export interface BarcodeLookupResult {
  hit: PosSkuHitDTO | null;
  elapsedMs: number;
  isWeightedBarcode: boolean;
}

/** 关键字模糊检索返回结果（支持条码/编码/拼音首字母/商品名称，含耗时） */
export interface FastSearchResult {
  items: PosSkuHitDTO[];
  elapsedMs: number;
  totalIndexedSkus: number;
}

/** 商品调价历史记录 DTO */
export interface PriceHistoryDTO {
  id: number;
  skuId: number;
  barcode: string;
  productName: string;
  specText: string;
  priceType: 'retail' | 'member' | 'wholesale' | 'purchase';
  oldPrice: number | null;
  newPrice: number;
  source: 'manual' | 'batch' | 'import' | 'pos_quick_create';
  reason: string;
  operatorName: string | null;
  createdAt: number;
}

/** Excel 导入逐行错误明细 */
export interface ProductImportRowError {
  rowNumber: number;
  barcode: string;
  name: string;
  reason: string;
}

/** Excel 导入预检解析报告 */
export interface ProductImportPreviewResult {
  filePath: string;
  totalRows: number;
  validCount: number;
  errorCount: number;
  errors: ProductImportRowError[];
  sampleValidRows: Array<{
    rowNumber: number;
    code: string;
    barcode: string;
    name: string;
    categoryName: string;
    unitName: string;
    specText: string;
    retailPriceFen: number;
    memberPriceFen: number | null;
    purchasePriceFen: number | null;
    initStockMilli: number;
    isWeighted: boolean;
  }>;
  /** 主进程缓存令牌，确认导入时免二次解析 */
  previewToken: string;
}

/** Excel 导入正式入库结果 */
export interface ProductImportCommitResult {
  importedCount: number;
  skippedErrorCount: number;
  elapsedMs: number;
}

/** 价签/条码标签打印模板配置 */
export interface PriceLabelTemplate {
  size: '40x30' | '50x30' | '60x40';
  showStoreName: boolean;
  showSpec: boolean;
  showOrigin: boolean;
  showUnit: boolean;
  showMemberPrice: boolean;
  showBarcode: boolean;
  copiesPerItem: number;
}

export const DEFAULT_PRICE_LABEL_TEMPLATE: PriceLabelTemplate = {
  size: '50x30',
  showStoreName: true,
  showSpec: true,
  showOrigin: true,
  showUnit: true,
  showMemberPrice: true,
  showBarcode: true,
  copiesPerItem: 1,
};
