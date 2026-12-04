/**
 * 店铺、收银终端、角色、权限点、员工及登录记录表定义
 */

import { sqliteTable, integer, text, primaryKey, index } from 'drizzle-orm/sqlite-core';

/** 店铺信息表（单行表，id 固定为 1） */
export const store = sqliteTable('store', {
  id: integer('id').primaryKey(),
  name: text('name').notNull(),
  shortName: text('short_name').notNull().default(''),
  address: text('address').notNull().default(''),
  phone: text('phone').notNull().default(''),
  logoPath: text('logo_path').notNull().default(''),
  receiptFooter: text('receipt_footer').notNull().default(''),
  payQrPath: text('pay_qr_path').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 收银机 / 终端表 */
export const posTerminal = sqliteTable('pos_terminal', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(), // 2 位编号，用于订单号前缀
  name: text('name').notNull(),
  mode: text('mode').notNull().default('standalone'), // standalone | host | client
  deviceFingerprint: text('device_fingerprint'),
  approved: integer('approved').notNull().default(1),
  approvedBy: integer('approved_by'),
  lastSeenAt: integer('last_seen_at'),
  status: integer('status').notNull().default(1),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 角色表 */
export const role = sqliteTable('role', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(), // owner | manager | cashier | stock_keeper | 自定义
  name: text('name').notNull(),
  isSystem: integer('is_system').notNull().default(0),
  maxDiscountBp: integer('max_discount_bp').notNull().default(10000),
  remark: text('remark').notNull().default(''),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 权限点字典表 */
export const permission = sqliteTable('permission', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  module: text('module').notNull(),
  parentCode: text('parent_code'),
  sort: integer('sort').notNull().default(0),
});

/** 角色-权限关联表 */
export const rolePermission = sqliteTable(
  'role_permission',
  {
    roleId: integer('role_id')
      .notNull()
      .references(() => role.id, { onDelete: 'cascade' }),
    permissionCode: text('permission_code')
      .notNull()
      .references(() => permission.code, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionCode] })],
);

/** 员工表 */
export const employee = sqliteTable('employee', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(), // 工号
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(), // bcryptjs 哈希
  cardCode: text('card_code').unique(), // 员工卡扫码登录/授权
  roleId: integer('role_id')
    .notNull()
    .references(() => role.id),
  maxDiscountBp: integer('max_discount_bp'), // 为空则继承角色默认值
  phone: text('phone').notNull().default(''),
  status: integer('status').notNull().default(1), // 1 启用 0 停用
  mustChangePwd: integer('must_change_pwd').notNull().default(0),
  lastLoginAt: integer('last_login_at'),
  deletedAt: integer('deleted_at'),
  createdBy: integer('created_by'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

/** 员工登录与授权审计日志表 */
export const employeeLoginLog = sqliteTable(
  'employee_login_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    employeeId: integer('employee_id').references(() => employee.id),
    loginCode: text('login_code').notNull().default(''),
    terminalId: integer('terminal_id').references(() => posTerminal.id),
    action: text('action').notNull(), // login | logout | lock | unlock | fail | authorize
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_login_log_emp').on(t.employeeId, t.createdAt)],
);
