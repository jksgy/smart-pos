/**
 * 系统键值配置、敏感操作审计日志、按日销售汇总、流水号生成器、备份记录、打印日志与离线同步队列表定义
 */

import { sqliteTable, integer, text, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { employee, posTerminal } from './org';

/** 系统配置键值表（scopeTerminalId = 0 表示全局配置，> 0 表示单台终端配置） */
export const systemSetting = sqliteTable(
  'system_setting',
  {
    key: text('key').notNull(),
    scopeTerminalId: integer('scope_terminal_id').notNull().default(0),
    value: text('value').notNull(), // JSON 字符串
    updatedBy: integer('updated_by'),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.scopeTerminalId] })],
);

/** 敏感操作审计日志表（触发器保护禁止物理删除） */
export const operationLog = sqliteTable(
  'operation_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    action: text('action').notNull(),
    module: text('module').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    beforeValue: text('before_value'), // JSON
    afterValue: text('after_value'), // JSON
    reason: text('reason'),
    operatorId: integer('operator_id').references(() => employee.id),
    authorizerId: integer('authorizer_id').references(() => employee.id),
    terminalId: integer('terminal_id').references(() => posTerminal.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_oplog_time').on(t.createdAt),
    index('idx_oplog_action').on(t.action, t.createdAt),
    index('idx_oplog_operator').on(t.operatorId, t.createdAt),
  ],
);

/** 按日商品销售汇总表（用于 100 万级明细下秒级查询报表） */
export const dailySalesSummary = sqliteTable(
  'daily_sales_summary',
  {
    bizDate: text('biz_date').notNull(),
    skuId: integer('sku_id').notNull(), // 临时商品记为 0
    categoryId: integer('category_id'),
    brandId: integer('brand_id'),
    saleQty: integer('sale_qty').notNull().default(0),
    saleAmount: integer('sale_amount').notNull().default(0),
    saleCost: integer('sale_cost').notNull().default(0),
    discountAmount: integer('discount_amount').notNull().default(0),
    refundQty: integer('refund_qty').notNull().default(0),
    refundAmount: integer('refund_amount').notNull().default(0),
    refundCost: integer('refund_cost').notNull().default(0),
    orderCount: integer('order_count').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.bizDate, t.skuId] }),
    index('idx_dss_cat').on(t.categoryId, t.bizDate),
  ],
);

/** 单据流水号计数器表（与业务单据同事务原子递增） */
export const docSequence = sqliteTable('doc_sequence', {
  seqKey: text('seq_key').primaryKey(), // 如 SO:01:20261204
  currentValue: integer('current_value').notNull(),
});

/** 数据备份记录表 */
export const backupRecord = sqliteTable('backup_record', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  filePath: text('file_path').notNull(),
  fileSize: integer('file_size'),
  trigger: text('trigger').notNull(), // schedule | settlement | shutdown | manual | pre_restore | pre_migrate
  compressed: integer('compressed').notNull().default(1),
  encrypted: integer('encrypted').notNull().default(0),
  sha256: text('sha256'),
  status: text('status').notNull(), // success | failed
  error: text('error'),
  createdBy: integer('created_by').references(() => employee.id),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 小票与标签打印记录表 */
export const printLog = sqliteTable('print_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobType: text('job_type').notNull(), // receipt | refund | shift | settlement | label | test
  refId: text('ref_id'),
  isReprint: integer('is_reprint').notNull().default(0),
  printer: text('printer').notNull().default(''),
  status: text('status').notNull(), // success | failed
  error: text('error'),
  operatorId: integer('operator_id'),
  createdAt: integer('created_at').notNull(),
});

/** 局域网副机离线待上传队列表 */
export const syncOutbox = sqliteTable(
  'sync_outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    payload: text('payload').notNull(),
    status: text('status').notNull().default('pending'),
    retries: integer('retries').notNull().default(0),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [uniqueIndex('uq_sync_entity').on(t.entityType, t.entityId)],
);
