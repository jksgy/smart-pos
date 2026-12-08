/**
 * IPC 通道白名单与强类型调用契约（preload contextBridge 唯一暴露的接口定义）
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
  ActiveShiftDTO,
  CartMemberSnapshot,
  CartSnapshot,
  CheckoutResultDTO,
  PayMethodDTO,
  QuickPanelGroupDTO,
  SalesReceiptDTO,
  SuspendedOrderDTO,
} from './types/pos';
import type {
  BarcodeLookupResult,
  BrandDTO,
  CategoryNodeDTO,
  FastSearchResult,
  PosSkuHitDTO,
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
  DailySettlementPreviewDTO,
  DailySettlementResultDTO,
  RefundOrderListItemDTO,
  RefundReceiptDTO,
  RefundResultDTO,
  RefundableOrderDTO,
  SalesOrderListItemDTO,
  ShiftHandoverResultDTO,
  ShiftOverviewDTO,
  ShiftRecordListItemDTO,
} from './types/refund-shift';
import type {
  InventoryLedgerItemDTO,
  InventoryOverviewItemDTO,
  InventorySummaryBannerDTO,
  PurchaseOrderDTO,
  StockAdjustDTO,
  StockAlertDigestDTO,
  StocktakeDTO,
  SupplierLedgerItemDTO,
  SupplierPaymentDTO,
} from './types/inventory';
import type {
  CreditAccountDTO,
  CreditLedgerDTO,
  MemberDetailDTO,
  MemberImportResultDTO,
  MemberLevelDTO,
  MemberListItemDTO,
  MemberRechargeDTO,
  RechargeRuleDTO,
} from './types/member';
import type {
  AppliedCouponDTO,
  ConflictResolutionMode,
  CouponDTO,
  PromotionDefDTO,
} from './types/promotion';
import type {
  CashierPerformanceReportDTO,
  CategorySalesReportDTO,
  DashboardReportDTO,
  GrossProfitReportDTO,
  InventoryJxcReportDTO,
  MemberReportDTO,
  PaymentSummaryReportDTO,
  ProductRankingReportDTO,
  PromotionEffectReportDTO,
  RefundAnalysisReportDTO,
  ReportCrossCheckDTO,
  ReportFilterOptionsDTO,
  SalesDetailReportDTO,
  ShiftAndSettlementReportDTO,
} from './types/report';
import type {
  BackupPolicyConfig,
  BackupRecordDTO,
  CustomerDisplayConfig,
  CustomerDisplayStateDTO,
  DisplayScreenInfoDTO,
  LabelPrinterConfig,
  RestoreBackupResultDTO,
  ScaleConfig,
  ScaleReadingDTO,
  TsplPrintResultDTO,
} from './types/backup-hardware';
import type {
  DiscoveredLanHostDTO,
  LanRuntimeStatusDTO,
} from './types/lan';
import type {
  ApproveLanPeerInput,
  DiscoverLanHostsInput,
  SwitchTerminalModeInput,
  UpdateLanClientConfigInput,
  UpdateLanHostConfigInput,
} from './validation/lan-schemas';
import type {
  CleanNonBusinessLogsInput,
  CreateManualBackupInput,
  PrintTsplLabelsInput,
  PushCustomerDisplayStateInput,
  RestoreBackupInput,
  SystemDataReinitInput,
  UpdateBackupPolicyInput,
  UpdateCustomerDisplayConfigInput,
  UpdateLabelPrinterConfigInput,
  UpdateScaleConfigInput,
  VerifyBackupFileInput,
} from './validation/backup-hardware-schemas';
import type {
  BaseReportFilterInput,
  ExportReportExcelInput,
  QueryDashboardInput,
  QueryGrossProfitReportInput,
  QueryInventoryJxcReportInput,
  QueryProductRankingInput,
  QuerySalesDetailReportInput,
} from './validation/report-schemas';
import type {
  CreateCouponsInput,
  ListCouponsInput,
  ListPromotionsInput,
  QueryMemberPromoUsageInput,
  SavePromotionInput,
  UpdatePromotionStatusInput,
  VerifyCouponCodeInput,
  VoidCouponInput,
} from './validation/promotion-schemas';
import type {
  MemberPointsAdjustInput,
  MemberRechargeInput,
  MemberRechargeRefundInput,
  QueryCreditAccountsInput,
  QueryMembersInput,
  RepayCreditAccountInput,
  SaveCreditAccountInput,
  SaveMemberInput,
  SaveMemberLevelInput,
  SaveRechargeRuleInput,
} from './validation/member-schemas';
import type {
  ApproveStocktakeInput,
  CreateStocktakeInput,
  CreateSupplierPaymentInput,
  QueryInventoryInput,
  QueryInventoryLedgerInput,
  QueryPurchaseOrdersInput,
  QueryStockAdjustsInput,
  QueryStocktakesInput,
  QuerySupplierLedgerInput,
  RecordStocktakeScanInput,
  SavePurchaseOrderInput,
  SaveStockAdjustInput,
  SetStocktakeItemCountInput,
} from './validation/inventory-schemas';
import type {
  OpenShiftInput,
  PosQuickCreateMemberInput,
  PosQuickCreateProductInput,
  PosRecordAuditInput,
  PosSearchMemberInput,
  ReprintReceiptInput,
  SubmitCheckoutInput,
  SuspendCartInput,
} from './validation/pos-schemas';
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
  DailySettlementInput,
  LookupRefundableOrderInput,
  QueryBizDocsInput,
  SubmitManualRefundInput,
  SubmitOrderRefundInput,
  SubmitShiftHandoverInput,
} from './validation/refund-shift-schemas';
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

  // 分类、品牌、单位、供应商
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

  // 商品档案、高速检索、导入导出、价签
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

  // 第 3 阶段：收银前台核心闭环
  'pos:getInitData': {
    req: void;
    res: {
      payMethods: PayMethodDTO[];
      quickGroups: QuickPanelGroupDTO[];
      activeShift: ActiveShiftDTO | null;
      restoredCart: CartSnapshot | null;
      suspendedCount: number;
      activePromotions: PromotionDefDTO[];
      conflictResolution: ConflictResolutionMode;
    };
  };
  'pos:openShift': { req: OpenShiftInput; res: ActiveShiftDTO };
  'pos:saveCurrentCart': { req: CartSnapshot; res: { saved: true } };
  'pos:clearCurrentCart': { req: void; res: { cleared: true } };

  'pos:suspendCart': { req: SuspendCartInput; res: SuspendedOrderDTO };
  'pos:listSuspended': { req: void; res: SuspendedOrderDTO[] };
  'pos:resumeSuspended': { req: { id: string }; res: CartSnapshot };
  'pos:cancelSuspended': { req: { id: string }; res: { cancelled: true } };

  'pos:quickCreateProduct': { req: PosQuickCreateProductInput; res: PosSkuHitDTO };
  'pos:searchMember': { req: PosSearchMemberInput; res: CartMemberSnapshot[] };
  'pos:quickCreateMember': { req: PosQuickCreateMemberInput; res: CartMemberSnapshot };

  'pos:checkout': { req: SubmitCheckoutInput; res: CheckoutResultDTO };
  'pos:reprintReceipt': { req: ReprintReceiptInput; res: { previewText: string; receipt: SalesReceiptDTO } };
  'pos:recordAudit': { req: PosRecordAuditInput; res: { recorded: true; authorizerId: number | null } };

  // ==================== 第 4 阶段：退货、交接班、日结与单据查询 ====================
  'refund:lookupOrder': { req: LookupRefundableOrderInput; res: RefundableOrderDTO };
  'refund:submitWithOrder': { req: SubmitOrderRefundInput; res: RefundResultDTO };
  'refund:submitWithoutOrder': { req: SubmitManualRefundInput; res: RefundResultDTO };
  'refund:reprint': { req: { refundNo?: string }; res: { previewText: string; receipt: RefundReceiptDTO } };

  'shift:currentOverview': { req: void; res: ShiftOverviewDTO };
  'shift:detailOverview': { req: { shiftId: string }; res: ShiftOverviewDTO };
  'shift:handover': { req: SubmitShiftHandoverInput; res: ShiftHandoverResultDTO };
  'shift:reprint': { req: { shiftId: string }; res: { previewText: string } };

  'settlement:preview': { req: DailySettlementInput; res: DailySettlementPreviewDTO };
  'settlement:execute': { req: DailySettlementInput; res: DailySettlementResultDTO };

  'order:querySales': { req: QueryBizDocsInput; res: PaginatedResult<SalesOrderListItemDTO> };
  'order:queryRefunds': { req: QueryBizDocsInput; res: PaginatedResult<RefundOrderListItemDTO> };
  'shift:queryHistory': { req: QueryBizDocsInput; res: PaginatedResult<ShiftRecordListItemDTO> };

  // ==================== 第 5 阶段：库存、采购入库/退货、供应商往来、盘点、报损报溢与预警 ====================
  'stock:queryInventory': {
    req: QueryInventoryInput;
    res: PaginatedResult<InventoryOverviewItemDTO> & { summary: InventorySummaryBannerDTO };
  };
  'stock:alertDigest': { req: void; res: StockAlertDigestDTO };
  'stock:queryLedger': {
    req: QueryInventoryLedgerInput;
    res: PaginatedResult<InventoryLedgerItemDTO>;
  };

  'purchase:query': { req: QueryPurchaseOrdersInput; res: PaginatedResult<PurchaseOrderDTO> };
  'purchase:detail': { req: { id: string }; res: PurchaseOrderDTO };
  'purchase:save': { req: SavePurchaseOrderInput; res: PurchaseOrderDTO };
  'purchase:approve': { req: { id: string }; res: PurchaseOrderDTO };
  'purchase:void': { req: { id: string }; res: { voided: true } };

  'supplierLedger:queryLedger': {
    req: QuerySupplierLedgerInput;
    res: PaginatedResult<SupplierLedgerItemDTO>;
  };
  'supplierLedger:queryPayments': {
    req: QuerySupplierLedgerInput;
    res: PaginatedResult<SupplierPaymentDTO>;
  };
  'supplierLedger:createPayment': { req: CreateSupplierPaymentInput; res: SupplierPaymentDTO };

  'stocktake:query': { req: QueryStocktakesInput; res: PaginatedResult<StocktakeDTO> };
  'stocktake:detail': { req: { id: string }; res: StocktakeDTO };
  'stocktake:create': { req: CreateStocktakeInput; res: StocktakeDTO };
  'stocktake:recordScan': { req: RecordStocktakeScanInput; res: StocktakeDTO };
  'stocktake:setItemCount': { req: SetStocktakeItemCountInput; res: StocktakeDTO };
  'stocktake:approve': { req: ApproveStocktakeInput; res: StocktakeDTO };
  'stocktake:void': { req: { id: string }; res: { voided: true } };

  'stockAdjust:query': { req: QueryStockAdjustsInput; res: PaginatedResult<StockAdjustDTO> };
  'stockAdjust:detail': { req: { id: string }; res: StockAdjustDTO };
  'stockAdjust:save': { req: SaveStockAdjustInput; res: StockAdjustDTO };
  'stockAdjust:approve': { req: { id: string }; res: StockAdjustDTO };
  'stockAdjust:void': { req: { id: string }; res: { voided: true } };

  // ==================== 第 6 阶段：会员管理、等级、积分、储值分账与赊账挂账 ====================
  'member:query': { req: QueryMembersInput; res: PaginatedResult<MemberListItemDTO> };
  'member:detail': { req: { memberId: number }; res: MemberDetailDTO };
  'member:save': { req: SaveMemberInput; res: MemberListItemDTO };

  'member:listLevels': { req: void; res: MemberLevelDTO[] };
  'member:saveLevel': { req: SaveMemberLevelInput; res: MemberLevelDTO };
  'member:deleteLevel': { req: { id: number }; res: { deleted: true } };

  'member:listRechargeRules': { req: void; res: RechargeRuleDTO[] };
  'member:saveRechargeRule': { req: SaveRechargeRuleInput; res: RechargeRuleDTO };
  'member:deleteRechargeRule': { req: { id: number }; res: { deleted: true } };

  'member:recharge': { req: MemberRechargeInput; res: MemberRechargeDTO };
  'member:refundRecharge': { req: MemberRechargeRefundInput; res: MemberRechargeDTO };
  'member:adjustPoints': { req: MemberPointsAdjustInput; res: { pointsAfter: number } };

  'member:downloadTemplate': { req: void; res: { saved: boolean; filePath: string } };
  'member:importExcel': { req: { filePath?: string }; res: MemberImportResultDTO | null };
  'member:exportExcel': { req: void; res: { saved: boolean; filePath: string; exportedCount: number } };

  'credit:listAccounts': { req: QueryCreditAccountsInput; res: CreditAccountDTO[] };
  'credit:saveAccount': { req: SaveCreditAccountInput; res: CreditAccountDTO };
  'credit:listLedgers': { req: { creditAccountId?: number }; res: CreditLedgerDTO[] };
  'credit:repayAccount': { req: RepayCreditAccountInput; res: CreditAccountDTO };

  // ==================== 第 7 阶段：促销营销引擎与预制代金券 ====================
  'promotion:getPosBootstrap': {
    req: void;
    res: { promotions: PromotionDefDTO[]; conflictResolution: ConflictResolutionMode };
  };
  'promotion:memberUsage': {
    req: QueryMemberPromoUsageInput;
    res: Record<number, number>;
  };
  'promotion:verifyCouponForPos': {
    req: VerifyCouponCodeInput;
    res: AppliedCouponDTO;
  };
  'promotion:getConflictMode': { req: void; res: { mode: ConflictResolutionMode } };
  'promotion:setConflictMode': {
    req: { mode: ConflictResolutionMode };
    res: { mode: ConflictResolutionMode };
  };
  'promotion:list': { req: ListPromotionsInput; res: PromotionDefDTO[] };
  'promotion:save': { req: SavePromotionInput; res: PromotionDefDTO };
  'promotion:updateStatus': { req: UpdatePromotionStatusInput; res: PromotionDefDTO };
  'promotion:duplicate': { req: { id: number }; res: PromotionDefDTO };
  'promotion:delete': { req: { id: number }; res: { deleted: true } };

  'coupon:list': { req: ListCouponsInput; res: { items: CouponDTO[]; total: number } };
  'coupon:create': {
    req: CreateCouponsInput;
    res: { createdCount: number; codes: string[] };
  };
  'coupon:void': { req: VoidCouponInput; res: { voided: true } };

  // ==================== 第 8 阶段：营业概况仪表盘与 13 张专业报表中心 ====================
  'report:filterOptions': { req: void; res: ReportFilterOptionsDTO };
  'report:crossCheck': { req: BaseReportFilterInput; res: ReportCrossCheckDTO };
  'report:dashboard': { req: QueryDashboardInput; res: DashboardReportDTO };
  'report:salesDetail': { req: QuerySalesDetailReportInput; res: SalesDetailReportDTO };
  'report:productRanking': { req: QueryProductRankingInput; res: ProductRankingReportDTO };
  'report:categorySales': { req: BaseReportFilterInput; res: CategorySalesReportDTO };
  'report:cashierPerformance': { req: BaseReportFilterInput; res: CashierPerformanceReportDTO };
  'report:paymentSummary': { req: BaseReportFilterInput; res: PaymentSummaryReportDTO };
  'report:shiftAndSettlement': { req: BaseReportFilterInput; res: ShiftAndSettlementReportDTO };
  'report:refundAnalysis': { req: BaseReportFilterInput; res: RefundAnalysisReportDTO };
  'report:grossProfit': { req: QueryGrossProfitReportInput; res: GrossProfitReportDTO };
  'report:inventoryJxc': { req: QueryInventoryJxcReportInput; res: InventoryJxcReportDTO };
  'report:memberReport': { req: BaseReportFilterInput; res: MemberReportDTO };
  'report:promotionEffect': { req: BaseReportFilterInput; res: PromotionEffectReportDTO };
  'report:exportExcel': {
    req: ExportReportExcelInput;
    res: { saved: boolean; filePath: string; exportedRows: number };
  };

  // ==================== 第 9 阶段：自动加密备份恢复、双屏/VFD客显、电子秤与 TSPL 标签机 ====================
  'backup:getPolicy': { req: void; res: BackupPolicyConfig };
  'backup:updatePolicy': { req: UpdateBackupPolicyInput; res: BackupPolicyConfig };
  'backup:pickDirectory': { req: { title?: string }; res: { dirPath: string | null } };
  'backup:listRecords': { req: void; res: BackupRecordDTO[] };
  'backup:createManual': { req: CreateManualBackupInput; res: BackupRecordDTO };
  'backup:pickBackupFile': { req: void; res: { filePath: string | null } };
  'backup:verifyFile': {
    req: VerifyBackupFileInput;
    res: {
      encrypted: boolean;
      integrityCheck: string;
      orderCount: number;
      productCount: number;
    };
  };
  'backup:restore': { req: RestoreBackupInput; res: RestoreBackupResultDTO };

  'system:cleanLogs': {
    req: CleanNonBusinessLogsInput;
    res: { deletedPrintLogs: number; deletedLoginLogs: number };
  };
  'system:reinitData': {
    req: SystemDataReinitInput;
    res: { safetyBackupPath: string; reinitialized: true };
  };
  'system:getAutoLaunch': { req: void; res: { openAtLogin: boolean } };
  'system:setAutoLaunch': { req: { openAtLogin: boolean }; res: { openAtLogin: boolean } };

  'hardware:listDisplays': { req: void; res: DisplayScreenInfoDTO[] };
  'hardware:getCustomerDisplayConfig': { req: void; res: CustomerDisplayConfig };
  'hardware:updateCustomerDisplayConfig': {
    req: UpdateCustomerDisplayConfigInput;
    res: CustomerDisplayConfig;
  };
  'hardware:openCustomerDisplayWindow': {
    req: void;
    res: { opened: boolean; fullscreenOnSecondary: boolean };
  };
  'hardware:getCustomerDisplayState': {
    req: void;
    res: { config: CustomerDisplayConfig; state: CustomerDisplayStateDTO };
  };
  'hardware:pushCustomerDisplayState': {
    req: PushCustomerDisplayStateInput;
    res: CustomerDisplayStateDTO;
  };

  'hardware:getScaleConfig': { req: void; res: ScaleConfig };
  'hardware:updateScaleConfig': { req: UpdateScaleConfigInput; res: ScaleConfig };
  'hardware:readScaleWeight': { req: void; res: ScaleReadingDTO };

  'hardware:getLabelPrinterConfig': { req: void; res: LabelPrinterConfig };
  'hardware:updateLabelPrinterConfig': {
    req: UpdateLabelPrinterConfigInput;
    res: LabelPrinterConfig;
  };
  'hardware:printTsplLabels': { req: PrintTsplLabelsInput; res: TsplPrintResultDTO };

  // ==================== 第 10 阶段：局域网一主多副多收银机协同模式 ====================
  'lan:getStatus': { req: void; res: LanRuntimeStatusDTO };
  'lan:switchMode': { req: SwitchTerminalModeInput; res: LanRuntimeStatusDTO };
  'lan:updateHostConfig': { req: UpdateLanHostConfigInput; res: LanRuntimeStatusDTO };
  'lan:regenerateSecret': { req: void; res: { sharedSecret: string } };
  'lan:approvePeer': { req: ApproveLanPeerInput; res: LanRuntimeStatusDTO };
  'lan:discoverHosts': { req: DiscoverLanHostsInput; res: DiscoveredLanHostDTO[] };
  'lan:updateClientAndConnect': { req: UpdateLanClientConfigInput; res: LanRuntimeStatusDTO };
  'lan:syncSnapshotNow': { req: void; res: LanRuntimeStatusDTO };
  'lan:flushOutboxNow': {
    req: void;
    res: { uploadedCount: number; remainingCount: number; status: LanRuntimeStatusDTO };
  };
}

export type IpcChannel = keyof IpcContractMap;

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
  'pos:getInitData',
  'pos:openShift',
  'pos:saveCurrentCart',
  'pos:clearCurrentCart',
  'pos:suspendCart',
  'pos:listSuspended',
  'pos:resumeSuspended',
  'pos:cancelSuspended',
  'pos:quickCreateProduct',
  'pos:searchMember',
  'pos:quickCreateMember',
  'pos:checkout',
  'pos:reprintReceipt',
  'pos:recordAudit',
  'refund:lookupOrder',
  'refund:submitWithOrder',
  'refund:submitWithoutOrder',
  'refund:reprint',
  'shift:currentOverview',
  'shift:detailOverview',
  'shift:handover',
  'shift:reprint',
  'settlement:preview',
  'settlement:execute',
  'order:querySales',
  'order:queryRefunds',
  'shift:queryHistory',
  'stock:queryInventory',
  'stock:alertDigest',
  'stock:queryLedger',
  'purchase:query',
  'purchase:detail',
  'purchase:save',
  'purchase:approve',
  'purchase:void',
  'supplierLedger:queryLedger',
  'supplierLedger:queryPayments',
  'supplierLedger:createPayment',
  'stocktake:query',
  'stocktake:detail',
  'stocktake:create',
  'stocktake:recordScan',
  'stocktake:setItemCount',
  'stocktake:approve',
  'stocktake:void',
  'stockAdjust:query',
  'stockAdjust:detail',
  'stockAdjust:save',
  'stockAdjust:approve',
  'stockAdjust:void',
  'member:query',
  'member:detail',
  'member:save',
  'member:listLevels',
  'member:saveLevel',
  'member:deleteLevel',
  'member:listRechargeRules',
  'member:saveRechargeRule',
  'member:deleteRechargeRule',
  'member:recharge',
  'member:refundRecharge',
  'member:adjustPoints',
  'member:downloadTemplate',
  'member:importExcel',
  'member:exportExcel',
  'credit:listAccounts',
  'credit:saveAccount',
  'credit:listLedgers',
  'credit:repayAccount',
  'promotion:getPosBootstrap',
  'promotion:memberUsage',
  'promotion:verifyCouponForPos',
  'promotion:getConflictMode',
  'promotion:setConflictMode',
  'promotion:list',
  'promotion:save',
  'promotion:updateStatus',
  'promotion:duplicate',
  'promotion:delete',
  'coupon:list',
  'coupon:create',
  'coupon:void',
  'report:filterOptions',
  'report:crossCheck',
  'report:dashboard',
  'report:salesDetail',
  'report:productRanking',
  'report:categorySales',
  'report:cashierPerformance',
  'report:paymentSummary',
  'report:shiftAndSettlement',
  'report:refundAnalysis',
  'report:grossProfit',
  'report:inventoryJxc',
  'report:memberReport',
  'report:promotionEffect',
  'report:exportExcel',
  'backup:getPolicy',
  'backup:updatePolicy',
  'backup:pickDirectory',
  'backup:listRecords',
  'backup:createManual',
  'backup:pickBackupFile',
  'backup:verifyFile',
  'backup:restore',
  'system:cleanLogs',
  'system:reinitData',
  'system:getAutoLaunch',
  'system:setAutoLaunch',
  'hardware:listDisplays',
  'hardware:getCustomerDisplayConfig',
  'hardware:updateCustomerDisplayConfig',
  'hardware:openCustomerDisplayWindow',
  'hardware:getCustomerDisplayState',
  'hardware:pushCustomerDisplayState',
  'hardware:getScaleConfig',
  'hardware:updateScaleConfig',
  'hardware:readScaleWeight',
  'hardware:getLabelPrinterConfig',
  'hardware:updateLabelPrinterConfig',
  'hardware:printTsplLabels',
  'lan:getStatus',
  'lan:switchMode',
  'lan:updateHostConfig',
  'lan:regenerateSecret',
  'lan:approvePeer',
  'lan:discoverHosts',
  'lan:updateClientAndConnect',
  'lan:syncSnapshotNow',
  'lan:flushOutboxNow',
] as const;

export interface PosBridgeApi {
  invoke<K extends IpcChannel>(
    channel: K,
    ...args: IpcContractMap[K]['req'] extends void ? [] : [payload: IpcContractMap[K]['req']]
  ): Promise<IpcResult<IpcContractMap[K]['res']>>;
  onCustomerDisplayUpdate(callback: (state: CustomerDisplayStateDTO) => void): () => void;
}
