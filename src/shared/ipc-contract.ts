/**
 * IPC 通道白名单与强类型调用契约（preload contextBridge 唯一暴露的接口定义）
 *
 * 安全原则（见需求第 2 节）：
 * - 渲染进程严禁直接访问 Node / Electron API；
 * - 仅允许调用 ALLOWED_IPC_CHANNELS 中列出的白名单通道；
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
  BarcodeLookupResult,
  BrandDTO,
  CategoryNodeDTO,
  FastSearchResult,
  PriceHistoryDTO,
  PriceLabelTemplate,
  ProductDetailDTO,
  ProductImportCommitResult,
  ProductImportPreviewResult,
  ProductListItemDTO,
  SupplierDTO,
  UnitDTO,
} from './types/product';
import type {
  BatchChangeCategoryInput,
  BatchChangePriceInput,
  BatchChangeStatusInput,
  BarcodeLookupInput,
  CommitProductImportInput,
  FastSearchProductInput,
  GenerateSampleImportExcelInput,
  QueryPriceHistoryInput,
  QueryProductsInput,
  QuerySuppliersInput,
  SaveBrandInput,
  SaveCategoryInput,
  SaveLabelTemplateInput,
  SaveProductInput,
  SaveSupplierInput,
  SaveUnitInput,
} from './validation/product-schemas';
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

  // 硬件基础测试与收银台动作
  'hardware:testPrint': { req: void; res: { previewText: string; filePath: string } };
  'hardware:openCashDrawer': { req: OpenCashDrawerInput; res: { openedAt: number; previewText: string } };

  // 审计日志
  'audit:queryLogs': { req: QueryLogsInput; res: PaginatedResult<OperationLogDTO> };

  // ==================== 第 2 阶段：分类、品牌、单位、供应商 ====================
  'category:tree': { req: void; res: CategoryNodeDTO[] };
  'category:save': { req: SaveCategoryInput; res: CategoryNodeDTO[] };
  'category:delete': { req: { id: number }; res: CategoryNodeDTO[] };

  'brand:list': { req: void; res: BrandDTO[] };
  'brand:save': { req: SaveBrandInput; res: BrandDTO };
  'brand:delete': { req: { id: number }; res: { deleted: true } };

  'unit:list': { req: void; res: UnitDTO[] };
  'unit:save': { req: SaveUnitInput; res: UnitDTO };
  'unit:delete': { req: { id: number }; res: { deleted: true } };

  'supplier:list': { req: QuerySuppliersInput; res: SupplierDTO[] };
  'supplier:save': { req: SaveSupplierInput; res: SupplierDTO };
  'supplier:delete': { req: { id: number }; res: { deleted: true } };

  // ==================== 第 2 阶段：商品档案、高速检索、导入导出、价签 ====================
  'product:query': { req: QueryProductsInput; res: PaginatedResult<ProductListItemDTO> };
  'product:detail': { req: { productId: number }; res: ProductDetailDTO };
  'product:save': { req: SaveProductInput; res: ProductDetailDTO };
  'product:delete': { req: { productId: number }; res: { deleted: true } };
  'product:generateBarcode': { req: void; res: { barcode: string } };
  'product:generateCode': { req: void; res: { code: string } };
  'product:pinyin': { req: { name: string }; res: { pinyin: string } };

  'product:batchPrice': { req: BatchChangePriceInput; res: { updatedCount: number } };
  'product:batchCategory': { req: BatchChangeCategoryInput; res: { updatedCount: number } };
  'product:batchStatus': { req: BatchChangeStatusInput; res: { updatedCount: number } };
  'product:priceHistory': { req: QueryPriceHistoryInput; res: PaginatedResult<PriceHistoryDTO> };

  'product:lookupBarcode': { req: BarcodeLookupInput; res: BarcodeLookupResult };
  'product:fastSearch': { req: FastSearchProductInput; res: FastSearchResult };

  'product:downloadTemplate': { req: void; res: { saved: boolean; filePath: string } };
  'product:generateSampleExcel': { req: GenerateSampleImportExcelInput; res: { saved: boolean; filePath: string; count: number } };
  'product:previewImport': { req: { filePath?: string }; res: ProductImportPreviewResult | null };
  'product:commitImport': { req: CommitProductImportInput; res: ProductImportCommitResult };
  'product:exportExcel': { req: QueryProductsInput; res: { saved: boolean; filePath: string; exportedCount: number } };

  'product:getLabelTemplate': { req: void; res: PriceLabelTemplate };
  'product:saveLabelTemplate': { req: SaveLabelTemplateInput; res: PriceLabelTemplate };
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
  'category:tree',
  'category:save',
  'category:delete',
  'brand:list',
  'brand:save',
  'brand:delete',
  'unit:list',
  'unit:save',
  'unit:delete',
  'supplier:list',
  'supplier:save',
  'supplier:delete',
  'product:query',
  'product:detail',
  'product:save',
  'product:delete',
  'product:generateBarcode',
  'product:generateCode',
  'product:pinyin',
  'product:batchPrice',
  'product:batchCategory',
  'product:batchStatus',
  'product:priceHistory',
  'product:lookupBarcode',
  'product:fastSearch',
  'product:downloadTemplate',
  'product:generateSampleExcel',
  'product:previewImport',
  'product:commitImport',
  'product:exportExcel',
  'product:getLabelTemplate',
  'product:saveLabelTemplate',
] as const;

/** 暴露在 window.posApi 上的客户端接口类型 */
export interface PosBridgeApi {
  invoke<K extends IpcChannel>(
    channel: K,
    ...args: IpcContractMap[K]['req'] extends void ? [] : [payload: IpcContractMap[K]['req']]
  ): Promise<IpcResult<IpcContractMap[K]['res']>>;
}
