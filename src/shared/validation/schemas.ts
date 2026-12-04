/**
 * Zod 入参校验 Schema（前后端共用，主进程 IPC 强制执行）
 */

import { z } from 'zod';
import { PERMISSION_CODES } from '../permissions';

export const terminalCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{2}$/, '收银机编号必须是 2 位字母或数字（如 01）');

export const employeeCodeSchema = z
  .string()
  .trim()
  .min(2, '工号至少 2 位字符')
  .max(20, '工号最多 20 位字符')
  .regex(/^[A-Za-z0-9_-]+$/, '工号仅支持字母、数字、下划线或短横线');

export const passwordSchema = z
  .string()
  .min(4, '密码长度至少为 4 位')
  .max(64, '密码长度不能超过 64 位');

/** 首次运行初始化向导 Schema */
export const setupInitSchema = z.object({
  storeName: z.string().trim().min(1, '请输入店铺名称').max(60, '店铺名称不超过 60 字'),
  storeShortName: z.string().trim().max(30).optional().default(''),
  storeAddress: z.string().trim().max(120).optional().default(''),
  storePhone: z.string().trim().max(30).optional().default(''),
  receiptFooter: z
    .string()
    .trim()
    .max(200)
    .optional()
    .default('谢谢惠顾，请当面点清商品与找零，凭小票7日内退换！'),
  terminalCode: terminalCodeSchema.default('01'),
  terminalName: z.string().trim().min(1, '请输入收银机名称').max(30).default('1号收银机'),
  adminCode: employeeCodeSchema.default('1001'),
  adminName: z.string().trim().min(1, '请输入管理员姓名').max(30).default('店主'),
  adminPassword: passwordSchema,
  adminPhone: z.string().trim().max(20).optional().default(''),
  printerConnectionType: z
    .enum(['simulator', 'windows_raw', 'windows_driver', 'network', 'serial'])
    .default('simulator'),
  printerPaperWidth: z.union([z.literal(58), z.literal(80)]).default(80),
  printerTarget: z.string().trim().max(120).optional().default('模拟热敏打印机 (80mm)'),
  generateDemoData: z.boolean().default(true),
});

export type SetupInitInput = z.infer<typeof setupInitSchema>;

/** 员工登录 Schema（支持工号+密码 或 员工卡扫码） */
export const loginInputSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('password'),
    code: z.string().trim().min(1, '请输入工号'),
    password: z.string().min(1, '请输入密码'),
  }),
  z.object({
    mode: z.literal('card'),
    cardCode: z.string().trim().min(1, '请刷员工卡'),
  }),
]);

export type LoginInput = z.infer<typeof loginInputSchema>;

/** 锁屏解锁 Schema */
export const unlockScreenSchema = z.object({
  password: z.string().min(1, '请输入当前登录员工的密码或店主密码'),
});

export type UnlockScreenInput = z.infer<typeof unlockScreenSchema>;

/** 修改本人密码 Schema */
export const changeOwnPasswordSchema = z.object({
  oldPassword: z.string().min(1, '请输入原密码'),
  newPassword: passwordSchema,
});

export type ChangeOwnPasswordInput = z.infer<typeof changeOwnPasswordSchema>;

/** 店长单次授权 Schema */
export const supervisorAuthorizeSchema = z.object({
  mode: z.enum(['password', 'card']),
  code: z.string().trim().optional(),
  password: z.string().optional(),
  cardCode: z.string().trim().optional(),
  requiredPermission: z.enum(PERMISSION_CODES).optional(),
  requiredDiscountBp: z.number().int().min(0).max(10000).optional(),
  reason: z.string().trim().max(100).optional(),
});

export type SupervisorAuthorizeInput = z.infer<typeof supervisorAuthorizeSchema>;

/** 新增员工 Schema */
export const createEmployeeSchema = z.object({
  code: employeeCodeSchema,
  name: z.string().trim().min(1, '请输入员工姓名').max(30, '姓名最多 30 字'),
  password: passwordSchema,
  roleId: z.number().int().positive('请选择角色'),
  cardCode: z.string().trim().max(40).nullable().optional(),
  maxDiscountBp: z.number().int().min(0).max(10000).nullable().optional(),
  phone: z.string().trim().max(20).optional().default(''),
  status: z.union([z.literal(0), z.literal(1)]).default(1),
});

export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

/** 修改员工 Schema */
export const updateEmployeeSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().trim().min(1, '请输入员工姓名').max(30),
  roleId: z.number().int().positive(),
  cardCode: z.string().trim().max(40).nullable().optional(),
  maxDiscountBp: z.number().int().min(0).max(10000).nullable().optional(),
  phone: z.string().trim().max(20).optional().default(''),
  status: z.union([z.literal(0), z.literal(1)]),
});

export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

/** 重置员工密码 Schema */
export const resetEmployeePasswordSchema = z.object({
  employeeId: z.number().int().positive(),
  newPassword: passwordSchema,
});

export type ResetEmployeePasswordInput = z.infer<typeof resetEmployeePasswordSchema>;

/** 创建或修改角色及权限 Schema */
export const saveRoleSchema = z.object({
  id: z.number().int().positive().optional(),
  code: z
    .string()
    .trim()
    .min(2, '角色编码至少 2 位')
    .max(30)
    .regex(/^[a-z0-9_]+$/, '角色编码仅限小写字母、数字和下划线'),
  name: z.string().trim().min(1, '请输入角色名称').max(30),
  maxDiscountBp: z.number().int().min(0).max(10000),
  remark: z.string().trim().max(120).optional().default(''),
  permissionCodes: z.array(z.enum(PERMISSION_CODES)),
});

export type SaveRoleInput = z.infer<typeof saveRoleSchema>;

/** 店铺信息更新 Schema */
export const updateStoreSchema = z.object({
  name: z.string().trim().min(1, '请输入店铺名称').max(60),
  shortName: z.string().trim().max(30).default(''),
  address: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(30).default(''),
  logoPath: z.string().trim().max(260).default(''),
  receiptFooter: z.string().trim().max(200).default(''),
  payQrPath: z.string().trim().max(260).default(''),
});

export type UpdateStoreInput = z.infer<typeof updateStoreSchema>;

/** 收银机设置更新 Schema */
export const updateTerminalSchema = z.object({
  code: terminalCodeSchema,
  name: z.string().trim().min(1, '请输入收银机名称').max(30),
  mode: z.enum(['standalone', 'host', 'client']).default('standalone'),
});

export type UpdateTerminalInput = z.infer<typeof updateTerminalSchema>;

/** 业务参数更新 Schema */
export const updateBusinessSettingsSchema = z.object({
  roundingMode: z.enum(['none', 'drop_fen', 'drop_jiao', 'round_jiao']),
  allowNegativeStock: z.boolean(),
  mergeDuplicateScan: z.boolean(),
  bizDayCutoff: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, '切换时间格式应为 HH:mm（如 00:00 或 02:00）'),
  pointsPerFen: z.number().int().min(1, '积分比例至少为 1 分').max(1000000),
  pointsRedeemRate: z.number().int().min(1, '抵现比例至少为 1').max(1000000),
  defaultPayMethod: z.string().trim().min(1),
  refundMaxDays: z.number().int().min(0).max(3650),
  autoLockMinutes: z.number().int().min(0).max(1440),
  requireAuthOnDeleteLine: z.boolean(),
  suspendWarnMinutes: z.number().int().min(1).max(10080),
  posTheme: z.enum(['light', 'dark']),
  enableSound: z.boolean(),
});

export type UpdateBusinessSettingsInput = z.infer<typeof updateBusinessSettingsSchema>;

/** 打印机配置更新 Schema */
export const updatePrinterConfigSchema = z.object({
  connectionType: z.enum(['simulator', 'windows_raw', 'windows_driver', 'network', 'serial']),
  paperWidth: z.union([z.literal(58), z.literal(80)]),
  target: z.string().trim().max(120),
  port: z.number().int().min(1).max(65535),
  baudRate: z.number().int().positive(),
  copies: z.number().int().min(0).max(5),
  autoPrint: z.boolean(),
  openDrawerOnCash: z.boolean(),
  drawerPulseCommand: z.array(z.number().int().min(0).max(255)).min(2).max(16),
});

export type UpdatePrinterConfigInput = z.infer<typeof updatePrinterConfigSchema>;

/** 快捷键配置更新 Schema */
export const updateHotkeysSchema = z.object({
  help: z.string().trim().min(1),
  member: z.string().trim().min(1),
  search: z.string().trim().min(1),
  suspend: z.string().trim().min(1),
  resume: z.string().trim().min(1),
  orderDiscount: z.string().trim().min(1),
  refund: z.string().trim().min(1),
  reprint: z.string().trim().min(1),
  openDrawer: z.string().trim().min(1),
  shift: z.string().trim().min(1),
  priceQuery: z.string().trim().min(1),
  checkout: z.string().trim().min(1),
  lockScreen: z.string().trim().min(1),
});

export type UpdateHotkeysInput = z.infer<typeof updateHotkeysSchema>;

/** 分页日志查询 Schema */
export const queryLogsSchema = z.object({
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(5).max(100).default(20),
  keyword: z.string().trim().optional(),
  module: z.string().trim().optional(),
});

export type QueryLogsInput = z.infer<typeof queryLogsSchema>;

/** 手动弹钱箱 Schema（支持附带单次店长授权令牌） */
export const openCashDrawerSchema = z.object({
  reason: z.string().trim().min(1, '请填写或选择开钱箱原因').max(100),
  grantToken: z.string().optional(),
});

export type OpenCashDrawerInput = z.infer<typeof openCashDrawerSchema>;

/** 清空演示数据 Schema */
export const clearDemoDataSchema = z.object({
  confirmText: z.literal('确认清除演示数据', {
    errorMap: () => ({ message: '请输入“确认清除演示数据”以继续' }),
  }),
});

export type ClearDemoDataInput = z.infer<typeof clearDemoDataSchema>;
