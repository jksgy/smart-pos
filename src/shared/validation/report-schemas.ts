/**
 * 第 8 阶段：报表中心多维查询与 Excel 导出 Zod 校验 Schema
 */

import { z } from 'zod';

const ymdRegex = /^\d{4}-\d{2}-\d{2}$/;

/** 所有报表通用的基础筛选条件 */
export const baseReportFilterSchema = z.object({
  startDate: z.string().regex(ymdRegex, '开始日期格式须为 YYYY-MM-DD'),
  endDate: z.string().regex(ymdRegex, '结束日期格式须为 YYYY-MM-DD'),
  cashierId: z.number().int().positive().nullable().optional().default(null),
  terminalId: z.number().int().positive().nullable().optional().default(null),
  categoryId: z.number().int().positive().nullable().optional().default(null),
});
export type BaseReportFilterInput = z.infer<typeof baseReportFilterSchema>;

/** 1. 首页仪表盘查询 Schema */
export const queryDashboardSchema = baseReportFilterSchema.extend({
  /** 趋势图展示天数：7 天 | 30 天 | 0（跟随所选 startDate~endDate 区间） */
  trendDays: z.enum(['7', '30', 'custom']).optional().default('7'),
});
export type QueryDashboardInput = z.infer<typeof queryDashboardSchema>;

/** 2. 销售明细分页查询 Schema */
export const querySalesDetailReportSchema = baseReportFilterSchema.extend({
  keyword: z.string().trim().max(50).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(200).default(30),
});
export type QuerySalesDetailReportInput = z.infer<typeof querySalesDetailReportSchema>;

/** 3. 商品销售排行 & 滞销商品查询 Schema */
export const queryProductRankingSchema = baseReportFilterSchema.extend({
  orderBy: z.enum(['amount', 'qty', 'profit']).default('amount'),
  topN: z.number().int().min(5).max(200).default(30),
  slowMovingDays: z.number().int().min(1).max(365).default(30),
});
export type QueryProductRankingInput = z.infer<typeof queryProductRankingSchema>;

/** 9. 毛利分析报表查询 Schema */
export const queryGrossProfitReportSchema = baseReportFilterSchema.extend({
  groupBy: z.enum(['date', 'product', 'category']).default('product'),
});
export type QueryGrossProfitReportInput = z.infer<typeof queryGrossProfitReportSchema>;

/** 10. 进销存汇总报表查询 Schema */
export const queryInventoryJxcReportSchema = baseReportFilterSchema.extend({
  keyword: z.string().trim().max(50).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(500).default(100),
});
export type QueryInventoryJxcReportInput = z.infer<typeof queryInventoryJxcReportSchema>;

/** 报表统一导出 Excel 请求 Schema */
export const exportReportExcelSchema = baseReportFilterSchema.extend({
  reportKind: z.enum([
    'dashboard',
    'sales_detail',
    'product_ranking',
    'slow_moving',
    'category_sales',
    'cashier_performance',
    'payment_summary',
    'shift_settlement',
    'refund_analysis',
    'gross_profit',
    'inventory_jxc',
    'member_report',
    'promotion_effect',
    'audit_log',
  ]),
  orderBy: z.enum(['amount', 'qty', 'profit']).optional().default('amount'),
  topN: z.number().int().min(5).max(500).optional().default(50),
  slowMovingDays: z.number().int().min(1).max(365).optional().default(30),
  groupBy: z.enum(['date', 'product', 'category']).optional().default('product'),
  keyword: z.string().trim().max(60).optional(),
  filePath: z.string().trim().optional(),
});
export type ExportReportExcelInput = z.infer<typeof exportReportExcelSchema>;
