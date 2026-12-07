/**
 * 第 9 阶段：自动加密备份恢复、双屏/VFD客显、电子秤与 TSPL 标签打印 Zod 校验 Schema
 */

import { z } from 'zod';

const hhmmRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

// ==================== 1. 备份策略、手动备份、一键恢复、日志清理与高危初始化 ====================

export const updateBackupPolicySchema = z.object({
  primaryDir: z.string().trim().min(1, '主备份目录不能为空').max(260),
  secondaryDir: z.string().trim().max(260).default(''),
  dailyAutoEnabled: z.boolean().default(true),
  dailyAutoTime: z.string().regex(hhmmRegex, '定时备份时间格式应为 HH:mm').default('23:30'),
  backupOnSettlement: z.boolean().default(true),
  backupOnShutdown: z.boolean().default(true),
  retainCount: z.number().int().min(3).max(365).default(30),
  compress: z.boolean().default(true),
  encrypt: z.boolean().default(false),
  /** 若填写非空字符串则更新加密密码；留空或 undefined 时保留原密码 */
  newPassword: z.string().max(64).optional(),
});
export type UpdateBackupPolicyInput = z.infer<typeof updateBackupPolicySchema>;

export const createManualBackupSchema = z.object({
  /** 可选临时覆盖密码（不传则使用系统备份策略保存的加密密码） */
  passwordOverride: z.string().max(64).optional(),
});
export type CreateManualBackupInput = z.infer<typeof createManualBackupSchema>;

export const restoreBackupSchema = z.object({
  /** 备份记录 ID 或外部选择的备份文件绝对路径二选一 */
  backupId: z.number().int().positive().optional(),
  filePath: z.string().trim().max(320).optional(),
  /** 若该备份文件经过 AES-256 加密，需输入解密密码 */
  password: z.string().max(64).optional(),
});
export type RestoreBackupInput = z.infer<typeof restoreBackupSchema>;

export const verifyBackupFileSchema = z.object({
  filePath: z.string().trim().min(1),
  password: z.string().max(64).optional(),
});
export type VerifyBackupFileInput = z.infer<typeof verifyBackupFileSchema>;

export const cleanNonBusinessLogsSchema = z.object({
  /** 保留最近多少天的打印日志与登录日志（默认保留最近 30 天） */
  keepDays: z.number().int().min(1).max(365).default(30),
});
export type CleanNonBusinessLogsInput = z.infer<typeof cleanNonBusinessLogsSchema>;

export const systemDataReinitSchema = z.object({
  adminPassword: z.string().min(1, '请输入超级管理员登录密码'),
  confirmPhrase: z.string().trim(),
});
export type SystemDataReinitInput = z.infer<typeof systemDataReinitSchema>;

// ==================== 2. 双屏 LCD 与串口 VFD 客显 ====================

export const updateCustomerDisplayConfigSchema = z.object({
  lcdEnabled: z.boolean(),
  targetDisplayIndex: z.number().int().min(-1).max(16).default(-1),
  welcomeHeadline: z.string().trim().min(1).max(60),
  promoBanners: z.array(z.string().trim().min(1).max(100)).max(10).default([]),
  vfdEnabled: z.boolean(),
  vfdConnection: z.enum(['simulator', 'serial']).default('simulator'),
  vfdPort: z.string().trim().max(20).default('COM2'),
  vfdBaudRate: z.number().int().positive().default(2400),
});
export type UpdateCustomerDisplayConfigInput = z.infer<typeof updateCustomerDisplayConfigSchema>;

export const pushCustomerDisplayStateSchema = z.object({
  mode: z.enum(['idle', 'shopping', 'settled']),
  memberName: z.string().nullable().default(null),
  memberPoints: z.number().int().nullable().default(null),
  lines: z
    .array(
      z.object({
        lineNo: z.number().int().positive(),
        name: z.string(),
        qtyText: z.string(),
        unitPriceFen: z.number().int(),
        amountFen: z.number().int(),
        discountLabel: z.string().default(''),
      }),
    )
    .default([]),
  totalPieceCount: z.number().int().min(0).default(0),
  originalAmountFen: z.number().int().min(0).default(0),
  totalSavedFen: z.number().int().min(0).default(0),
  payableAmountFen: z.number().int().min(0).default(0),
  paidAmountFen: z.number().int().min(0).default(0),
  changeAmountFen: z.number().int().min(0).default(0),
  lastOrderNo: z.string().nullable().default(null),
});
export type PushCustomerDisplayStateInput = z.infer<typeof pushCustomerDisplayStateSchema>;

// ==================== 3. 电子秤与 TSPL 标签打印机 ====================

export const updateScaleConfigSchema = z.object({
  enabled: z.boolean(),
  connectionType: z.enum(['simulator', 'serial']),
  protocol: z.enum(['dahua', 'aclas', 'toledo']),
  port: z.string().trim().max(20).default('COM3'),
  baudRate: z.number().int().positive().default(9600),
  simulatedWeightMilli: z.number().int().min(1).max(999_000).default(1250),
  simulatedStable: z.boolean().default(true),
});
export type UpdateScaleConfigInput = z.infer<typeof updateScaleConfigSchema>;

export const updateLabelPrinterConfigSchema = z.object({
  connectionType: z.enum(['simulator', 'network', 'windows_driver']),
  target: z.string().trim().max(120).default('模拟 TSPL 条码标签打印机'),
  port: z.number().int().min(1).max(65535).default(9100),
  density: z.number().int().min(1).max(15).default(8),
  speed: z.number().int().min(1).max(6).default(4),
  gapMm: z.number().int().min(0).max(10).default(2),
});
export type UpdateLabelPrinterConfigInput = z.infer<typeof updateLabelPrinterConfigSchema>;

export const printTsplLabelsSchema = z.object({
  size: z.enum(['40x30', '50x30', '60x40']).default('40x30'),
  storeName: z.string().trim().max(40).default(''),
  showStoreName: z.boolean().default(true),
  showSpec: z.boolean().default(true),
  showUnit: z.boolean().default(true),
  showOrigin: z.boolean().default(false),
  showMemberPrice: z.boolean().default(true),
  showBarcode: z.boolean().default(true),
  items: z
    .array(
      z.object({
        name: z.string().min(1),
        specText: z.string().default(''),
        unitName: z.string().default(''),
        origin: z.string().default(''),
        barcode: z.string().default(''),
        retailPriceFen: z.number().int().min(0),
        memberPriceFen: z.number().int().min(0).nullable().default(null),
        copies: z.number().int().min(1).max(50).default(1),
      }),
    )
    .min(1, '请至少选择一个要打印标签的商品'),
});
export type PrintTsplLabelsInput = z.infer<typeof printTsplLabelsSchema>;
