/**
 * IPC 通道白名单与强类型调用契约（preload contextBridge 唯一暴露的接口定义）
 *
 * 安全原则（见需求第 2 节）：
 * - 渲染进程严禁直接访问 Node / Electron API；
 * - 仅允许调用 IPC_CHANNELS 中列出的白名单通道；
 * - 所有返回值统一封装在 IpcResult<T> 中。
 */

import type { IpcResult } from './errors';
import type {
  BootstrapStatus,
  BusinessSettings,
  EmployeeDTO,
  EmployeeLoginLogDTO,
  HotkeySettings,
  OperationLogDTO,
  PaginatedResult,
  PosTerminalInfo,
  PrinterConfig,
  RoleDTO,
  SessionInfo,
  StoreInfo,
  SupervisorAuthResult,
} from './types/domain';
import type {
  ChangeOwnPasswordInput,
  ClearDemoDataInput,
  CreateEmployeeInput,
  LoginInput,
  OpenCashDrawerInput,
  QueryLogsInput,
  ResetEmployeePasswordInput,
  SaveRoleInput,
  SetupInitInput,
  SupervisorAuthorizeInput,
  UnlockScreenInput,
  UpdateBusinessSettingsInput,
  UpdateEmployeeInput,
  UpdateHotkeysInput,
  UpdatePrinterConfigInput,
  UpdateStoreInput,
  UpdateTerminalInput,
} from './validation/schemas';

/** IPC 通道映射表：ChannelName -> { req: 请求参数类型; res: 成功返回数据类型 } */
export interface IpcContractMap {
  // 系统引导与状态
  'app:bootstrap': { req: void; res: BootstrapStatus };
  'setup:initialize': { req: SetupInitInput; res: SessionInfo };
  'system:listPrinters': { req: void; res: string[] };
  'system:clearDemoData': { req: ClearDemoDataInput; res: { removedProducts: number; removedMembers: number } };

  // 认证、会话与店长授权
  'auth:login': { req: LoginInput; res: SessionInfo };
  'auth:logout': { req: void; res: { loggedOut: true } };
  'auth:lock': { req: void; res: { locked: true } };
  'auth:unlock': { req: UnlockScreenInput; res: SessionInfo };
  'auth:changeOwnPassword': { req: ChangeOwnPasswordInput; res: { changed: true } };
  'auth:supervisorAuthorize': { req: SupervisorAuthorizeInput; res: SupervisorAuthResult };

  // 员工与角色权限管理
  'employee:list': { req: { includeDisabled?: boolean }; res: EmployeeDTO[] };
  'employee:create': { req: CreateEmployeeInput; res: EmployeeDTO };
  'employee:update': { req: UpdateEmployeeInput; res: EmployeeDTO };
  'employee:resetPassword': { req: ResetEmployeePasswordInput; res: { reset: true } };
  'employee:loginLogs': { req: QueryLogsInput; res: PaginatedResult<EmployeeLoginLogDTO> };

  'role:list': { req: void; res: RoleDTO[] };
  'role:save': { req: SaveRoleInput; res: RoleDTO };
  'role:delete': { req: { roleId: number }; res: { deleted: true } };

  // 系统设置
  'setting:updateStore': { req: UpdateStoreInput; res: StoreInfo };
  'setting:updateTerminal': { req: UpdateTerminalInput; res: PosTerminalInfo };
  'setting:updateBusiness': { req: UpdateBusinessSettingsInput; res: BusinessSettings };
  'setting:updatePrinter': { req: UpdatePrinterConfigInput; res: PrinterConfig };
  'setting:updateHotkeys': { req: UpdateHotkeysInput; res: HotkeySettings };

  // 硬件基础测试与收银台动作（第 1 阶段支持模拟测试小票与开钱箱审计）
  'hardware:testPrint': { req: void; res: { previewText: string; filePath: string } };
  'hardware:openCashDrawer': { req: OpenCashDrawerInput; res: { openedAt: number; previewText: string } };

  // 审计日志
  'audit:queryLogs': { req: QueryLogsInput; res: PaginatedResult<OperationLogDTO> };
}

export type IpcChannel = keyof IpcContractMap;

/** 运行时白名单数组，preload 中严格校验 channel 是否在此列表中 */
export const ALLOWED_IPC_CHANNELS: readonly IpcChannel[] = [
  'app:bootstrap',
  'setup:initialize',
  'system:listPrinters',
  'system:clearDemoData',
  'auth:login',
  'auth:logout',
  'auth:lock',
  'auth:unlock',
  'auth:changeOwnPassword',
  'auth:supervisorAuthorize',
  'employee:list',
  'employee:create',
  'employee:update',
  'employee:resetPassword',
  'employee:loginLogs',
  'role:list',
  'role:save',
  'role:delete',
  'setting:updateStore',
  'setting:updateTerminal',
  'setting:updateBusiness',
  'setting:updatePrinter',
  'setting:updateHotkeys',
  'hardware:testPrint',
  'hardware:openCashDrawer',
  'audit:queryLogs',
] as const;

/** 暴露在 window.posApi 上的客户端接口类型 */
export interface PosBridgeApi {
  invoke<K extends IpcChannel>(
    channel: K,
    ...args: IpcContractMap[K]['req'] extends void ? [] : [payload: IpcContractMap[K]['req']]
  ): Promise<IpcResult<IpcContractMap[K]['res']>>;
}
