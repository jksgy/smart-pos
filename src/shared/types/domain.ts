/**
 * 领域模型类型定义（前后端共享 DTO）
 */

import type { RoundingMode } from '../money';
import type { PermissionCode } from '../permissions';

export type TerminalMode = 'standalone' | 'host' | 'client';

/** 店铺信息 */
export interface StoreInfo {
  id: number;
  name: string;
  shortName: string;
  address: string;
  phone: string;
  logoPath: string;
  receiptFooter: string;
  payQrPath: string;
  updatedAt: number;
}

/** 收银机终端信息 */
export interface PosTerminalInfo {
  id: number;
  code: string;
  name: string;
  mode: TerminalMode;
  approved: boolean;
  status: number;
  updatedAt: number;
}

/** 打印机连接模式 */
export type PrinterConnectionType = 'simulator' | 'windows_raw' | 'windows_driver' | 'network' | 'serial';

/** 小票打印机配置 */
export interface PrinterConfig {
  connectionType: PrinterConnectionType;
  paperWidth: 58 | 80;
  /** Windows 打印机队列名称 / 网口 IP / 串口号 */
  target: string;
  port: number;
  baudRate: number;
  copies: number;
  autoPrint: boolean;
  openDrawerOnCash: boolean;
  /** 钱箱脉冲指令十进制数组，默认 [27, 112, 0, 25, 250] */
  drawerPulseCommand: number[];
}

/** 全局业务参数设置 */
export interface BusinessSettings {
  roundingMode: RoundingMode;
  allowNegativeStock: boolean;
  mergeDuplicateScan: boolean;
  /** 营业日切换时间 HH:mm，如 "00:00" 或 "02:00" */
  bizDayCutoff: string;
  /** 消费多少分积 1 分（如 100 表示消费 1 元得 1 分） */
  pointsPerFen: number;
  /** 多少积分抵扣 1 元（100 分），如 100 表示 100 积分抵 1 元 */
  pointsRedeemRate: number;
  defaultPayMethod: string;
  refundMaxDays: number;
  /** 无操作自动锁屏分钟数（默认 15，0 表示关闭） */
  autoLockMinutes: number;
  /** 收银台删除行是否需要权限/店长授权 */
  requireAuthOnDeleteLine: boolean;
  /** 挂单超时提醒分钟数（默认 120） */
  suspendWarnMinutes: number;
  /** 浅色或深色收银台主题 */
  posTheme: 'light' | 'dark';
  /** 是否开启操作提示音 */
  enableSound: boolean;
}

/** 快捷键映射配置（功能标识 -> 按键字符串） */
export type HotkeyAction =
  | 'help'
  | 'member'
  | 'search'
  | 'suspend'
  | 'resume'
  | 'orderDiscount'
  | 'refund'
  | 'reprint'
  | 'openDrawer'
  | 'shift'
  | 'priceQuery'
  | 'checkout'
  | 'lockScreen';

export type HotkeySettings = Record<HotkeyAction, string>;

export const DEFAULT_HOTKEY_SETTINGS: HotkeySettings = {
  help: 'F1',
  member: 'F2',
  search: 'F3',
  suspend: 'F4',
  resume: 'F5',
  orderDiscount: 'F6',
  refund: 'F7',
  reprint: 'F8',
  openDrawer: 'F9',
  shift: 'F10',
  priceQuery: 'F11',
  checkout: 'F12',
  lockScreen: 'Ctrl+L',
};

export const DEFAULT_BUSINESS_SETTINGS: BusinessSettings = {
  roundingMode: 'none',
  allowNegativeStock: true,
  mergeDuplicateScan: true,
  bizDayCutoff: '00:00',
  pointsPerFen: 100,
  pointsRedeemRate: 100,
  defaultPayMethod: 'cash',
  refundMaxDays: 7,
  autoLockMinutes: 15,
  requireAuthOnDeleteLine: false,
  suspendWarnMinutes: 120,
  posTheme: 'light',
  enableSound: true,
};

export const DEFAULT_PRINTER_CONFIG: PrinterConfig = {
  connectionType: 'simulator',
  paperWidth: 80,
  target: '模拟热敏打印机 (80mm)',
  port: 9100,
  baudRate: 9600,
  copies: 1,
  autoPrint: true,
  openDrawerOnCash: true,
  drawerPulseCommand: [27, 112, 0, 25, 250],
};

/** 角色信息 */
export interface RoleDTO {
  id: number;
  code: string;
  name: string;
  isSystem: boolean;
  maxDiscountBp: number;
  remark: string;
  permissionCodes: PermissionCode[];
  employeeCount?: number;
}

/** 员工信息（脱敏，不含密码哈希） */
export interface EmployeeDTO {
  id: number;
  code: string;
  name: string;
  cardCode: string | null;
  roleId: number;
  roleCode: string;
  roleName: string;
  /** 员工个人设置的最大折扣万分比（为空时继承角色默认值） */
  maxDiscountBp: number | null;
  /** 实际生效的最大折扣万分比 */
  effectiveMaxDiscountBp: number;
  phone: string;
  status: number;
  mustChangePwd: boolean;
  lastLoginAt: number | null;
  createdAt: number;
}

/** 当前登录会话信息 */
export interface SessionInfo {
  employee: EmployeeDTO;
  permissions: PermissionCode[];
  isOwner: boolean;
  locked: boolean;
  loginAt: number;
  terminal: PosTerminalInfo;
  store: StoreInfo;
}

/** 应用启动引导状态 */
export interface BootstrapStatus {
  initialized: boolean;
  appVersion: string;
  dbPath: string;
  logPath: string;
  integrityOk: boolean;
  integrityMessage?: string;
  hasDemoData: boolean;
  store: StoreInfo | null;
  terminal: PosTerminalInfo | null;
  session: SessionInfo | null;
  businessSettings: BusinessSettings;
  printerConfig: PrinterConfig;
  hotkeys: HotkeySettings;
}

/** 店长单次授权令牌结果 */
export interface SupervisorAuthResult {
  authorizerId: number;
  authorizerCode: string;
  authorizerName: string;
  roleName: string;
  authorizedAt: number;
  /** 单次放行令牌（主进程签发，短效一次性消费） */
  grantToken: string;
}

/** 员工登录日志 */
export interface EmployeeLoginLogDTO {
  id: number;
  employeeId: number | null;
  employeeName: string | null;
  loginCode: string;
  terminalCode: string | null;
  action: 'login' | 'logout' | 'lock' | 'unlock' | 'fail' | 'authorize';
  createdAt: number;
}

/** 操作审计日志 */
export interface OperationLogDTO {
  id: number;
  action: string;
  module: string;
  targetType: string | null;
  targetId: string | null;
  beforeValue: string | null;
  afterValue: string | null;
  reason: string | null;
  operatorId: number | null;
  operatorName: string | null;
  authorizerId: number | null;
  authorizerName: string | null;
  terminalCode: string | null;
  createdAt: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
