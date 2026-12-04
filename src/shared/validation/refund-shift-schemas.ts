/**
 * 第 4 阶段：按原单/无原单退货、交接班核算、营业日结与后台单据查询 Zod Schema
 */

import { z } from 'zod';

export const lookupRefundableOrderSchema = z.object({
  orderNo: z.string().trim().min(1, '请扫描或输入销售订单号').max(32),
});
export type LookupRefundableOrderInput = z.infer<typeof lookupRefundableOrderSchema>;

export const refundPaymentItemSchema = z.object({
  payMethod: z.string().trim().min(1),
  amountFen: z.number().int().min(0),
});

/** 按原单退货提交 Schema */
export const submitOrderRefundSchema = z.object({
  originOrderId: z.string().min(1),
  items: z
    .array(
      z.object({
        originItemId: z.number().int().positive(),
        qtyMilli: z.number().int().positive('退货数量必须大于 0'),
      }),
    )
    .min(1, '请至少勾选一行要退货的商品'),
  stockMode: z.enum(['restock', 'damage', 'no_restock']).default('restock'),
  reasonCode: z.string().trim().max(30).default('customer_return'),
  reason: z.string().trim().max(150).default('顾客无理由/退换货'),
  payments: z.array(refundPaymentItemSchema).min(1, '请选择退款方式'),
  grantToken: z.string().optional(),
});
export type SubmitOrderRefundInput = z.infer<typeof submitOrderRefundSchema>;

/** 无原单退货提交 Schema */
export const submitManualRefundSchema = z.object({
  items: z
    .array(
      z.object({
        skuId: z.number().int().positive().nullable(),
        barcode: z.string().trim().max(32).default(''),
        productName: z.string().trim().min(1, '商品名称不能为空').max(80),
        specText: z.string().trim().max(40).default(''),
        isWeighted: z.boolean().default(false),
        qtyMilli: z.number().int().positive('退货数量必须大于 0'),
        refundAmountFen: z.number().int().min(0, '退款金额不能为负'),
      }),
    )
    .min(1, '请至少添加一件退货商品'),
  stockMode: z.enum(['restock', 'damage', 'no_restock']).default('restock'),
  reasonCode: z.string().trim().max(30).default('without_receipt'),
  reason: z.string().trim().min(1, '无原单退货必须填写退货原因').max(150),
  payments: z.array(refundPaymentItemSchema).min(1, '请选择退款方式'),
  isPractice: z.boolean().default(false),
  grantToken: z.string().optional(),
});
export type SubmitManualRefundInput = z.infer<typeof submitManualRefundSchema>;

/** 交接班提交 Schema */
export const submitShiftHandoverSchema = z.object({
  countedCashFen: z.number().int().min(0, '实点现金不能为负数'),
  denominations: z.record(z.string(), z.number().int().min(0)).optional().default({}),
  remark: z.string().trim().max(150).default(''),
});
export type SubmitShiftHandoverInput = z.infer<typeof submitShiftHandoverSchema>;

/** 营业日结预览与提交 Schema */
export const dailySettlementSchema = z.object({
  bizDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, '营业日格式应为 YYYY-MM-DD')
    .optional(),
  grantToken: z.string().optional(),
});
export type DailySettlementInput = z.infer<typeof dailySettlementSchema>;

/** 后台销售订单 / 退货单 / 班次分页查询 Schema */
export const queryBizDocsSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  keyword: z.string().trim().optional().default(''),
  bizDate: z.string().trim().optional().default(''),
  includePractice: z.boolean().default(true),
});
export type QueryBizDocsInput = z.infer<typeof queryBizDocsSchema>;
