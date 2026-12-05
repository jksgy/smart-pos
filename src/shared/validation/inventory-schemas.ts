/**
 * 第 5 阶段：采购入库/退货、供应商往来付款、库存盘点、报损报溢与库存流水查询 Zod Schema
 */

import { z } from 'zod';

/** 1. 库存列表与预警查询 */
export const queryInventorySchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  keyword: z.string().trim().optional().default(''),
  categoryId: z.number().int().positive().nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(),
  alertFilter: z
    .enum(['all', 'low', 'high', 'negative', 'near_expiry', 'expired', 'frozen'])
    .default('all'),
});
export type QueryInventoryInput = z.infer<typeof queryInventorySchema>;

/** 2. 库存变动台账流水查询 */
export const queryInventoryLedgerSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  skuId: z.number().int().positive().nullable().optional(),
  keyword: z.string().trim().optional().default(''),
  bizType: z.string().trim().optional().default(''),
  bizDate: z.string().trim().optional().default(''),
});
export type QueryInventoryLedgerInput = z.infer<typeof queryInventoryLedgerSchema>;

/** 3. 采购入库 / 采购退货单保存与审核 */
export const purchaseOrderLineInputSchema = z.object({
  skuId: z.number().int().positive(),
  qtyMilli: z.number().int().positive('采购数量必须大于 0'),
  priceFen: z.number().int().min(0, '采购进价不能为负数'),
  productionDate: z
    .string()
    .trim()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/, '生产日期格式应为 YYYY-MM-DD')
    .optional()
    .default(''),
  remark: z.string().trim().max(120).optional().default(''),
});

export const savePurchaseOrderSchema = z.object({
  id: z.string().optional(),
  type: z.enum(['in', 'return']),
  supplierId: z.number().int().positive('请选择供应商'),
  bizDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  remark: z.string().trim().max(200).default(''),
  items: z.array(purchaseOrderLineInputSchema).min(1, '请至少添加一行商品'),
  autoApprove: z.boolean().default(false),
});
export type SavePurchaseOrderInput = z.infer<typeof savePurchaseOrderSchema>;

export const queryPurchaseOrdersSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  type: z.enum(['all', 'in', 'return']).default('all'),
  status: z.enum(['all', 'draft', 'approved', 'void']).default('all'),
  supplierId: z.number().int().positive().nullable().optional(),
  keyword: z.string().trim().optional().default(''),
});
export type QueryPurchaseOrdersInput = z.infer<typeof queryPurchaseOrdersSchema>;

/** 4. 供应商往来账与结算付款 */
export const createSupplierPaymentSchema = z.object({
  supplierId: z.number().int().positive('请选择供应商'),
  amountFen: z.number().int().positive('付款金额必须大于 0'),
  payMethod: z.string().trim().min(1).default('cash'),
  remark: z.string().trim().max(150).default(''),
});
export type CreateSupplierPaymentInput = z.infer<typeof createSupplierPaymentSchema>;

export const querySupplierLedgerSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  supplierId: z.number().int().positive().nullable().optional(),
});
export type QuerySupplierLedgerInput = z.infer<typeof querySupplierLedgerSchema>;

/** 5. 库存盘点单（新建、分区扫码累加、手工核定、审核调账） */
export const createStocktakeSchema = z.object({
  scopeType: z.enum(['full', 'category', 'sample']),
  categoryId: z.number().int().positive().optional(),
  sampleSkuIds: z.array(z.number().int().positive()).optional(),
  freezeSales: z.boolean().default(false),
  remark: z.string().trim().max(150).default(''),
});
export type CreateStocktakeInput = z.infer<typeof createStocktakeSchema>;

export const recordStocktakeScanSchema = z.object({
  stocktakeId: z.string().min(1),
  skuId: z.number().int().positive(),
  qtyMilli: z.number().int().positive('每次扫码累加数量必须大于 0'),
  zone: z.string().trim().max(40).default('默认盘点区'),
});
export type RecordStocktakeScanInput = z.infer<typeof recordStocktakeScanSchema>;

export const setStocktakeItemCountSchema = z.object({
  stocktakeId: z.string().min(1),
  skuId: z.number().int().positive(),
  countedQtyMilli: z.number().int().min(0, '实盘数量不能为负数'),
  zone: z.string().trim().max(40).default('人工核定'),
});
export type SetStocktakeItemCountInput = z.infer<typeof setStocktakeItemCountSchema>;

export const approveStocktakeSchema = z.object({
  stocktakeId: z.string().min(1),
  fillUncountedWithBook: z.boolean().default(true),
});
export type ApproveStocktakeInput = z.infer<typeof approveStocktakeSchema>;

export const queryStocktakesSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  status: z.enum(['all', 'counting', 'approved', 'void']).default('all'),
});
export type QueryStocktakesInput = z.infer<typeof queryStocktakesSchema>;

/** 6. 报损 / 报溢单 */
export const saveStockAdjustSchema = z.object({
  id: z.string().optional(),
  type: z.enum(['damage', 'overflow']),
  reasonCode: z.enum(['expired', 'broken', 'lost', 'gift', 'self_use', 'other']),
  remark: z.string().trim().max(150).default(''),
  items: z
    .array(
      z.object({
        skuId: z.number().int().positive(),
        qtyMilli: z.number().int().positive('数量必须大于 0'),
        remark: z.string().trim().max(100).optional().default(''),
      }),
    )
    .min(1, '请至少添加一行商品'),
  autoApprove: z.boolean().default(false),
});
export type SaveStockAdjustInput = z.infer<typeof saveStockAdjustSchema>;

export const queryStockAdjustsSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  type: z.enum(['all', 'damage', 'overflow']).default('all'),
  status: z.enum(['all', 'draft', 'approved', 'void']).default('all'),
});
export type QueryStockAdjustsInput = z.infer<typeof queryStockAdjustsSchema>;
