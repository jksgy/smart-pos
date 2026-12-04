/**
 * 数据库级防物理删除触发器（见需求第 3.6 节：数据不可删除原则）
 *
 * 已完成订单、退货单、库存台账、交接班记录、会员积分/储值流水、敏感操作日志严禁物理删除，
 * 只能通过退货单 / 冲红 / 调整流水修正。
 */

import type Database from 'better-sqlite3';

const IMMUTABLE_TABLES: ReadonlyArray<{ table: string; label: string }> = [
  { table: 'sales_order', label: '已完成销售订单' },
  { table: 'sales_order_item', label: '销售订单明细' },
  { table: 'sales_payment', label: '销售支付记录' },
  { table: 'refund_order', label: '退货单' },
  { table: 'refund_order_item', label: '退货单明细' },
  { table: 'refund_payment', label: '退货退款记录' },
  { table: 'inventory_ledger', label: '库存变动流水' },
  { table: 'shift', label: '收银交接班记录' },
  { table: 'daily_settlement', label: '营业日结记录' },
  { table: 'member_points_ledger', label: '会员积分流水' },
  { table: 'member_balance_ledger', label: '会员储值流水' },
  { table: 'operation_log', label: '操作审计日志' },
];

/** 幂等注册全部防删触发器 */
export function ensureImmutableTriggers(sqlite: Database.Database): void {
  const statements = IMMUTABLE_TABLES.map(
    ({ table, label }) => `
    CREATE TRIGGER IF NOT EXISTS trg_${table}_no_delete
    BEFORE DELETE ON ${table}
    BEGIN
      SELECT RAISE(ABORT, 'DATA_DELETE_FORBIDDEN: ${label}禁止物理删除，请通过退货、冲红或调整单修正');
    END;
  `,
  ).join('\n');

  sqlite.exec(statements);
}
