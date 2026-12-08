/**
 * 注册全部白名单 IPC 处理器（含第 1 阶段与第 2 阶段商品/分类/供应商/导入导出接口）
 */

import path from 'path';
import { app, BrowserWindow, dialog } from 'electron';
import { z } from 'zod';
import {
  barcodeLookupSchema,
  batchChangeCategorySchema,
  batchChangePriceSchema,
  batchChangeStatusSchema,
  commitProductImportSchema,
  fastSearchProductSchema,
  generateSampleImportExcelSchema,
  queryPriceHistorySchema,
  queryProductsSchema,
  querySuppliersSchema,
  saveBrandSchema,
  saveCategorySchema,
  saveLabelTemplateSchema,
  saveProductSchema,
  saveSupplierSchema,
  saveUnitSchema,
} from '@shared/validation/product-schemas';
import {
  cartSnapshotSchema,
  openShiftSchema,
  posQuickCreateMemberSchema,
  posQuickCreateProductSchema,
  posRecordAuditSchema,
  posSearchMemberSchema,
  reprintReceiptSchema,
  submitCheckoutSchema,
  suspendCartSchema,
} from '@shared/validation/pos-schemas';
import {
  dailySettlementSchema,
  lookupRefundableOrderSchema,
  queryBizDocsSchema,
  submitManualRefundSchema,
  submitOrderRefundSchema,
  submitShiftHandoverSchema,
} from '@shared/validation/refund-shift-schemas';
import {
  approveStocktakeSchema,
  createStocktakeSchema,
  createSupplierPaymentSchema,
  queryInventoryLedgerSchema,
  queryInventorySchema,
  queryPurchaseOrdersSchema,
  queryStockAdjustsSchema,
  queryStocktakesSchema,
  querySupplierLedgerSchema,
  recordStocktakeScanSchema,
  savePurchaseOrderSchema,
  saveStockAdjustSchema,
  setStocktakeItemCountSchema,
} from '@shared/validation/inventory-schemas';
import {
  baseReportFilterSchema,
  exportReportExcelSchema,
  queryDashboardSchema,
  queryGrossProfitReportSchema,
  queryInventoryJxcReportSchema,
  queryProductRankingSchema,
  querySalesDetailReportSchema,
} from '@shared/validation/report-schemas';
import {
  cleanNonBusinessLogsSchema,
  createManualBackupSchema,
  printTsplLabelsSchema,
  pushCustomerDisplayStateSchema,
  restoreBackupSchema,
  systemDataReinitSchema,
  updateBackupPolicySchema,
  updateCustomerDisplayConfigSchema,
  updateLabelPrinterConfigSchema,
  updateScaleConfigSchema,
  verifyBackupFileSchema,
} from '@shared/validation/backup-hardware-schemas';
import {
  approveLanPeerSchema,
  discoverLanHostsSchema,
  switchTerminalModeSchema,
  updateLanClientConfigSchema,
  updateLanHostConfigSchema,
} from '@shared/validation/lan-schemas';
import {
  createCouponsSchema,
  listCouponsSchema,
  listPromotionsSchema,
  queryMemberPromoUsageSchema,
  savePromotionSchema,
  updatePromotionStatusSchema,
  verifyCouponCodeSchema,
  voidCouponSchema,
} from '@shared/validation/promotion-schemas';
import {
  memberPointsAdjustSchema,
  memberRechargeRefundSchema,
  memberRechargeSchema,
  queryCreditAccountsSchema,
  queryMembersSchema,
  repayCreditAccountSchema,
  saveCreditAccountSchema,
  saveMemberLevelSchema,
  saveMemberSchema,
  saveRechargeRuleSchema,
} from '@shared/validation/member-schemas';
import {
  changeOwnPasswordSchema,
  clearDemoDataSchema,
  createEmployeeSchema,
  loginInputSchema,
  openCashDrawerSchema,
  queryLogsSchema,
  resetEmployeePasswordSchema,
  saveRoleSchema,
  setupInitSchema,
  supervisorAuthorizeSchema,
  unlockScreenSchema,
  updateBusinessSettingsSchema,
  updateEmployeeSchema,
  updateHotkeysSchema,
  updatePrinterConfigSchema,
  updateStoreSchema,
  updateTerminalSchema,
} from '@shared/validation/schemas';
import { AuthService } from '../services/auth-service';
import { BackupService } from '../services/backup-service';
import { CatalogService } from '../services/catalog-service';
import { PeripheralsService } from '../hardware/peripherals-service';
import { lanClusterManager } from '../lan/lan-cluster-service';
import { CreditService } from '../services/credit-service';
import { EmployeeService } from '../services/employee-service';
import { MemberService } from '../services/member-service';
import { PosService } from '../services/pos-service';
import { ProductExcelService } from '../services/product-excel-service';
import { ProductService } from '../services/product-service';
import { PromotionService } from '../services/promotion-service';
import { PurchaseService } from '../services/purchase-service';
import { RefundService } from '../services/refund-service';
import { ReportService } from '../services/report-service';
import { SettingService } from '../services/setting-service';
import { SetupService } from '../services/setup-service';
import { ShiftService } from '../services/shift-service';
import { StockQueryService } from '../services/stock-query-service';
import { StocktakeAndAdjustService } from '../services/stocktake-adjust-service';
import { registerIpc } from './router';

export function registerAllIpcHandlers(logFilePath: string): void {
  // ==================== 1. 引导与初始化 ====================
  registerIpc('app:bootstrap', null, () => {
    const svc = new SetupService();
    return svc.getBootstrapStatus(app.getVersion(), logFilePath);
  });

  registerIpc('setup:initialize', setupInitSchema, (input) => {
    const svc = new SetupService();
    return svc.initializeSystem(input);
  });

  registerIpc('system:listPrinters', null, async (__, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return [];
    const printers = await win.webContents.getPrintersAsync();
    return printers.map((p) => p.name);
  });

  registerIpc('system:clearDemoData', clearDemoDataSchema, (input) => {
    const svc = new SettingService();
    return svc.clearDemo(input);
  });

  // ==================== 2. 登录、锁屏、授权 ====================
  registerIpc('auth:login', loginInputSchema, (input) => {
    const svc = new AuthService();
    return svc.login(input);
  });

  registerIpc('auth:logout', null, () => {
    const svc = new AuthService();
    return svc.logout();
  });

  registerIpc('auth:lock', null, () => {
    const svc = new AuthService();
    return svc.lockScreen();
  });

  registerIpc('auth:unlock', unlockScreenSchema, (input) => {
    const svc = new AuthService();
    return svc.unlockScreen(input);
  });

  registerIpc('auth:changeOwnPassword', changeOwnPasswordSchema, (input) => {
    const svc = new AuthService();
    return svc.changeOwnPassword(input);
  });

  registerIpc('auth:supervisorAuthorize', supervisorAuthorizeSchema, (input) => {
    const svc = new AuthService();
    return svc.supervisorAuthorize(input);
  });

  // ==================== 3. 员工与角色权限管理 ====================
  registerIpc(
    'employee:list',
    z.object({ includeDisabled: z.boolean().optional() }),
    (input) => {
      const svc = new EmployeeService();
      return svc.listEmployees(input.includeDisabled ?? true);
    },
  );

  registerIpc('employee:create', createEmployeeSchema, (input) => {
    const svc = new EmployeeService();
    return svc.createEmployee(input);
  });

  registerIpc('employee:update', updateEmployeeSchema, (input) => {
    const svc = new EmployeeService();
    return svc.updateEmployee(input);
  });

  registerIpc('employee:resetPassword', resetEmployeePasswordSchema, (input) => {
    const svc = new EmployeeService();
    return svc.resetEmployeePassword(input);
  });

  registerIpc('employee:loginLogs', queryLogsSchema, (input) => {
    const svc = new EmployeeService();
    return svc.queryLoginLogs(input);
  });

  registerIpc('role:list', null, () => {
    const svc = new EmployeeService();
    return svc.listRoles();
  });

  registerIpc('role:save', saveRoleSchema, (input) => {
    const svc = new EmployeeService();
    return svc.saveRole(input);
  });

  registerIpc('role:delete', z.object({ roleId: z.number().int().positive() }), (input) => {
    const svc = new EmployeeService();
    return svc.deleteRole(input.roleId);
  });

  // ==================== 4. 系统设置与硬件 ====================
  registerIpc('setting:updateStore', updateStoreSchema, (input) => {
    const svc = new SettingService();
    return svc.updateStore(input);
  });

  registerIpc('setting:updateTerminal', updateTerminalSchema, async (input) => {
    const svc = new SettingService();
    const updated = svc.updateTerminal(input);
    await lanClusterManager.bootByCurrentMode();
    return updated;
  });

  registerIpc('setting:updateBusiness', updateBusinessSettingsSchema, (input) => {
    const svc = new SettingService();
    return svc.updateBusinessSettings(input);
  });

  registerIpc('setting:updatePrinter', updatePrinterConfigSchema, (input) => {
    const svc = new SettingService();
    return svc.updatePrinterConfig(input);
  });

  registerIpc('setting:updateHotkeys', updateHotkeysSchema, (input) => {
    const svc = new SettingService();
    return svc.updateHotkeys(input);
  });

  registerIpc('hardware:testPrint', null, () => {
    const svc = new SettingService();
    return svc.testPrint();
  });

  registerIpc('hardware:openCashDrawer', openCashDrawerSchema, (input) => {
    const svc = new SettingService();
    return svc.openCashDrawer(input);
  });

  registerIpc('audit:queryLogs', queryLogsSchema, (input) => {
    const svc = new SettingService();
    return svc.queryOperationLogs(input);
  });

  // ==================== 5. 分类、品牌、单位、供应商 ====================
  registerIpc('category:tree', null, () => {
    return new CatalogService().getCategoryTree();
  });

  registerIpc('category:save', saveCategorySchema, (input) => {
    return new CatalogService().saveCategory(input);
  });

  registerIpc('category:delete', z.object({ id: z.number().int().positive() }), (input) => {
    return new CatalogService().deleteCategory(input.id);
  });

  registerIpc('brand:list', null, () => {
    return new CatalogService().listBrands();
  });

  registerIpc('brand:save', saveBrandSchema, (input) => {
    return new CatalogService().saveBrand(input);
  });

  registerIpc('brand:delete', z.object({ id: z.number().int().positive() }), (input) => {
    return new CatalogService().deleteBrand(input.id);
  });

  registerIpc('unit:list', null, () => {
    return new CatalogService().listUnits();
  });

  registerIpc('unit:save', saveUnitSchema, (input) => {
    return new CatalogService().saveUnit(input);
  });

  registerIpc('unit:delete', z.object({ id: z.number().int().positive() }), (input) => {
    return new CatalogService().deleteUnit(input.id);
  });

  registerIpc('supplier:list', querySuppliersSchema, (input) => {
    return new CatalogService().listSuppliers(input);
  });

  registerIpc('supplier:save', saveSupplierSchema, (input) => {
    return new CatalogService().saveSupplier(input);
  });

  registerIpc('supplier:delete', z.object({ id: z.number().int().positive() }), (input) => {
    return new CatalogService().deleteSupplier(input.id);
  });

  // ==================== 6. 商品管理、高速索引、导入导出、价签 ====================
  registerIpc('product:query', queryProductsSchema, (input) => {
    return new ProductService().queryProducts(input);
  });

  registerIpc('product:detail', z.object({ productId: z.number().int().positive() }), (input) => {
    return new ProductService().getProductDetail(input.productId);
  });

  registerIpc('product:save', saveProductSchema, (input) => {
    return new ProductService().saveProduct(input);
  });

  registerIpc('product:delete', z.object({ productId: z.number().int().positive() }), (input) => {
    return new ProductService().deleteProduct(input.productId);
  });

  registerIpc('product:generateBarcode', null, () => {
    return new ProductService().generateInternalBarcode();
  });

  registerIpc('product:generateCode', null, () => {
    return new ProductService().generateProductCode();
  });

  registerIpc('product:pinyin', z.object({ name: z.string() }), (input) => {
    return new ProductService().generatePinyin(input.name);
  });

  registerIpc('product:batchPrice', batchChangePriceSchema, (input) => {
    return new ProductService().batchChangePrice(input);
  });

  registerIpc('product:batchCategory', batchChangeCategorySchema, (input) => {
    return new ProductService().batchChangeCategory(input);
  });

  registerIpc('product:batchStatus', batchChangeStatusSchema, (input) => {
    return new ProductService().batchChangeStatus(input);
  });

  registerIpc('product:priceHistory', queryPriceHistorySchema, (input) => {
    return new ProductService().queryPriceHistory(input);
  });

  registerIpc('product:lookupBarcode', barcodeLookupSchema, (input) => {
    return new ProductService().lookupBarcode(input);
  });

  registerIpc('product:fastSearch', fastSearchProductSchema, (input) => {
    return new ProductService().fastSearch(input);
  });

  registerIpc('product:downloadTemplate', null, async (__, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const defaultPath = path.join(app.getPath('downloads'), '智慧收银_商品导入标准模板.xlsx');
    const dialogRes = win
      ? await dialog.showSaveDialog(win, {
          title: '保存商品导入标准模板',
          defaultPath,
          filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        })
      : { canceled: false, filePath: defaultPath };

    if (dialogRes.canceled || !dialogRes.filePath) {
      return { saved: false, filePath: '' };
    }
    const excelSvc = new ProductExcelService();
    await excelSvc.writeTemplateFile(dialogRes.filePath);
    return { saved: true, filePath: dialogRes.filePath };
  });

  registerIpc('product:generateSampleExcel', generateSampleImportExcelSchema, async (input, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    let targetPath = input.filePath ?? '';
    if (!targetPath) {
      const defaultPath = path.join(
        app.getPath('downloads'),
        `智慧收银_测试商品_${input.count}条.xlsx`,
      );
      const dialogRes = win
        ? await dialog.showSaveDialog(win, {
            title: `生成 ${input.count} 条测试商品 Excel 文件`,
            defaultPath,
            filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
          })
        : { canceled: false, filePath: defaultPath };
      if (dialogRes.canceled || !dialogRes.filePath) {
        return { saved: false, filePath: '', count: 0 };
      }
      targetPath = dialogRes.filePath;
    }

    const excelSvc = new ProductExcelService();
    const count = await excelSvc.writeSampleBulkExcel(targetPath, input.count);
    return { saved: true, filePath: targetPath, count };
  });

  registerIpc(
    'product:previewImport',
    z.object({ filePath: z.string().trim().optional() }),
    async (input, event) => {
      let targetPath = input.filePath ?? '';
      if (!targetPath) {
        const win = BrowserWindow.fromWebContents(event.sender);
        const dialogRes = win
          ? await dialog.showOpenDialog(win, {
              title: '选择要导入的商品 Excel 文件',
              properties: ['openFile'],
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
            })
          : { canceled: true, filePaths: [] };
        if (dialogRes.canceled || dialogRes.filePaths.length === 0) {
          return null;
        }
        targetPath = dialogRes.filePaths[0]!;
      }

      const excelSvc = new ProductExcelService();
      return excelSvc.previewImportFile(targetPath);
    },
  );

  registerIpc('product:commitImport', commitProductImportSchema, (input) => {
    const excelSvc = new ProductExcelService();
    return excelSvc.commitImport(input.previewToken);
  });

  registerIpc('product:exportExcel', queryProductsSchema, async (input, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const defaultPath = path.join(app.getPath('downloads'), `商品档案导出_${stamp}.xlsx`);
    const dialogRes = win
      ? await dialog.showSaveDialog(win, {
          title: '导出商品档案 Excel',
          defaultPath,
          filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        })
      : { canceled: false, filePath: defaultPath };

    if (dialogRes.canceled || !dialogRes.filePath) {
      return { saved: false, filePath: '', exportedCount: 0 };
    }
    const excelSvc = new ProductExcelService();
    const exportedCount = await excelSvc.exportProductsToFile(input, dialogRes.filePath);
    return { saved: true, filePath: dialogRes.filePath, exportedCount };
  });

  registerIpc('product:getLabelTemplate', null, () => {
    return new ProductService().getLabelTemplate();
  });

  registerIpc('product:saveLabelTemplate', saveLabelTemplateSchema, (input) => {
    return new ProductService().saveLabelTemplate(input);
  });

  // ==================== 7. 第 3 阶段：收银前台核心闭环 ====================
  registerIpc('pos:getInitData', null, () => {
    return new PosService().getInitData();
  });

  registerIpc('pos:openShift', openShiftSchema, (input) => {
    return new PosService().openShift(input);
  });

  registerIpc('pos:saveCurrentCart', cartSnapshotSchema, (input) => {
    return new PosService().saveCurrentCart(input);
  });

  registerIpc('pos:clearCurrentCart', null, () => {
    return new PosService().clearCurrentCart();
  });

  registerIpc('pos:suspendCart', suspendCartSchema, (input) => {
    return new PosService().suspendCart(input);
  });

  registerIpc('pos:listSuspended', null, () => {
    return new PosService().listSuspended();
  });

  registerIpc('pos:resumeSuspended', z.object({ id: z.string().min(1) }), (input) => {
    return new PosService().resumeSuspended(input.id);
  });

  registerIpc('pos:cancelSuspended', z.object({ id: z.string().min(1) }), (input) => {
    return new PosService().cancelSuspended(input.id);
  });

  registerIpc('pos:quickCreateProduct', posQuickCreateProductSchema, (input) => {
    return new PosService().quickCreateProduct(input);
  });

  registerIpc('pos:searchMember', posSearchMemberSchema, (input) => {
    return new PosService().searchMember(input);
  });

  registerIpc('pos:quickCreateMember', posQuickCreateMemberSchema, (input) => {
    return new PosService().quickCreateMember(input);
  });

  registerIpc('pos:checkout', submitCheckoutSchema, (input) => {
    return new PosService().submitCheckout(input);
  });

  registerIpc('pos:reprintReceipt', reprintReceiptSchema, (input) => {
    return new PosService().reprintReceipt(input);
  });

  registerIpc('pos:recordAudit', posRecordAuditSchema, (input) => {
    return new PosService().recordPosAudit(input);
  });

  // ==================== 8. 第 4 阶段：退货、交接班、日结与单据核对 ====================
  registerIpc('refund:lookupOrder', lookupRefundableOrderSchema, (input) => {
    return new RefundService().lookupRefundableOrder(input);
  });

  registerIpc('refund:submitWithOrder', submitOrderRefundSchema, (input) => {
    return new RefundService().submitWithOrder(input);
  });

  registerIpc('refund:submitWithoutOrder', submitManualRefundSchema, (input) => {
    return new RefundService().submitWithoutOrder(input);
  });

  registerIpc('refund:reprint', z.object({ refundNo: z.string().trim().optional() }), (input) => {
    return new RefundService().reprintRefund(input);
  });

  registerIpc('shift:currentOverview', null, () => {
    return new ShiftService().getCurrentShiftOverview();
  });

  registerIpc('shift:detailOverview', z.object({ shiftId: z.string().min(1) }), (input) => {
    return new ShiftService().getShiftDetailOverview(input.shiftId);
  });

  registerIpc('shift:handover', submitShiftHandoverSchema, (input) => {
    return new ShiftService().submitHandover(input);
  });

  registerIpc('shift:reprint', z.object({ shiftId: z.string().min(1) }), (input) => {
    return new ShiftService().reprintShift(input.shiftId);
  });

  registerIpc('settlement:preview', dailySettlementSchema, (input) => {
    return new ShiftService().previewDailySettlement(input);
  });

  registerIpc('settlement:execute', dailySettlementSchema, (input) => {
    return new ShiftService().executeDailySettlement(input);
  });

  registerIpc('order:querySales', queryBizDocsSchema, (input) => {
    return new ShiftService().querySalesOrders(input);
  });

  registerIpc('order:queryRefunds', queryBizDocsSchema, (input) => {
    return new ShiftService().queryRefundOrders(input);
  });

  registerIpc('shift:queryHistory', queryBizDocsSchema, (input) => {
    return new ShiftService().queryShiftHistory(input);
  });

  // ==================== 9. 第 5 阶段：库存查询、采购入库/退货、供应商往来、盘点、报损与预警 ====================
  registerIpc('stock:queryInventory', queryInventorySchema, (input) => {
    return new StockQueryService().queryInventory(input);
  });

  registerIpc('stock:alertDigest', null, () => {
    return new StockQueryService().getAlertDigest();
  });

  registerIpc('stock:queryLedger', queryInventoryLedgerSchema, (input) => {
    return new StockQueryService().queryInventoryLedger(input);
  });

  registerIpc('purchase:query', queryPurchaseOrdersSchema, (input) => {
    return new PurchaseService().queryPurchaseOrders(input);
  });

  registerIpc('purchase:detail', z.object({ id: z.string().min(1) }), (input) => {
    return new PurchaseService().getPurchaseOrderDetail(input.id);
  });

  registerIpc('purchase:save', savePurchaseOrderSchema, (input) => {
    return new PurchaseService().savePurchaseOrder(input);
  });

  registerIpc('purchase:approve', z.object({ id: z.string().min(1) }), (input) => {
    return new PurchaseService().approvePurchaseOrder(input.id);
  });

  registerIpc('purchase:void', z.object({ id: z.string().min(1) }), (input) => {
    return new PurchaseService().voidPurchaseOrder(input.id);
  });

  registerIpc('supplierLedger:queryLedger', querySupplierLedgerSchema, (input) => {
    return new PurchaseService().querySupplierLedger(input);
  });

  registerIpc('supplierLedger:queryPayments', querySupplierLedgerSchema, (input) => {
    return new PurchaseService().querySupplierPayments(input);
  });

  registerIpc('supplierLedger:createPayment', createSupplierPaymentSchema, (input) => {
    return new PurchaseService().createSupplierPayment(input);
  });

  registerIpc('stocktake:query', queryStocktakesSchema, (input) => {
    return new StocktakeAndAdjustService().queryStocktakes(input);
  });

  registerIpc('stocktake:detail', z.object({ id: z.string().min(1) }), (input) => {
    return new StocktakeAndAdjustService().getStocktakeDetail(input.id);
  });

  registerIpc('stocktake:create', createStocktakeSchema, (input) => {
    return new StocktakeAndAdjustService().createStocktake(input);
  });

  registerIpc('stocktake:recordScan', recordStocktakeScanSchema, (input) => {
    return new StocktakeAndAdjustService().recordStocktakeScan(input);
  });

  registerIpc('stocktake:setItemCount', setStocktakeItemCountSchema, (input) => {
    return new StocktakeAndAdjustService().setStocktakeItemCount(input);
  });

  registerIpc('stocktake:approve', approveStocktakeSchema, (input) => {
    return new StocktakeAndAdjustService().approveStocktake(input);
  });

  registerIpc('stocktake:void', z.object({ id: z.string().min(1) }), (input) => {
    return new StocktakeAndAdjustService().voidStocktake(input.id);
  });

  registerIpc('stockAdjust:query', queryStockAdjustsSchema, (input) => {
    return new StocktakeAndAdjustService().queryStockAdjusts(input);
  });

  registerIpc('stockAdjust:detail', z.object({ id: z.string().min(1) }), (input) => {
    return new StocktakeAndAdjustService().getStockAdjustDetail(input.id);
  });

  registerIpc('stockAdjust:save', saveStockAdjustSchema, (input) => {
    return new StocktakeAndAdjustService().saveStockAdjust(input);
  });

  registerIpc('stockAdjust:approve', z.object({ id: z.string().min(1) }), (input) => {
    return new StocktakeAndAdjustService().approveStockAdjust(input.id);
  });

  registerIpc('stockAdjust:void', z.object({ id: z.string().min(1) }), (input) => {
    return new StocktakeAndAdjustService().voidStockAdjust(input.id);
  });

  // ==================== 10. 第 6 阶段：会员管理、储值分账、积分与赊账挂账 ====================
  registerIpc('member:query', queryMembersSchema, (input) => {
    return new MemberService().queryMembers(input);
  });

  registerIpc('member:detail', z.object({ memberId: z.number().int().positive() }), (input) => {
    return new MemberService().getMemberDetail(input.memberId);
  });

  registerIpc('member:save', saveMemberSchema, (input) => {
    return new MemberService().saveMember(input);
  });

  registerIpc('member:listLevels', null, () => {
    return new MemberService().listLevels();
  });

  registerIpc('member:saveLevel', saveMemberLevelSchema, (input) => {
    return new MemberService().saveLevel(input);
  });

  registerIpc('member:deleteLevel', z.object({ id: z.number().int().positive() }), (input) => {
    return new MemberService().deleteLevel(input.id);
  });

  registerIpc('member:listRechargeRules', null, () => {
    return new MemberService().listRechargeRules();
  });

  registerIpc('member:saveRechargeRule', saveRechargeRuleSchema, (input) => {
    return new MemberService().saveRechargeRule(input);
  });

  registerIpc(
    'member:deleteRechargeRule',
    z.object({ id: z.number().int().positive() }),
    (input) => {
      return new MemberService().deleteRechargeRule(input.id);
    },
  );

  registerIpc('member:recharge', memberRechargeSchema, (input) => {
    return new MemberService().rechargeMember(input);
  });

  registerIpc('member:refundRecharge', memberRechargeRefundSchema, (input) => {
    return new MemberService().refundMemberRecharge(input);
  });

  registerIpc('member:adjustPoints', memberPointsAdjustSchema, (input) => {
    return new MemberService().adjustOrExchangePoints(input);
  });

  registerIpc('member:downloadTemplate', null, async (__, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const defaultPath = path.join(app.getPath('downloads'), '智慧收银_会员导入标准模板.xlsx');
    const dialogRes = win
      ? await dialog.showSaveDialog(win, {
          title: '保存会员导入标准模板',
          defaultPath,
          filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        })
      : { canceled: false, filePath: defaultPath };
    if (dialogRes.canceled || !dialogRes.filePath) {
      return { saved: false, filePath: '' };
    }
    await new MemberService().writeMemberTemplateFile(dialogRes.filePath);
    return { saved: true, filePath: dialogRes.filePath };
  });

  registerIpc(
    'member:importExcel',
    z.object({ filePath: z.string().trim().optional() }),
    async (input, event) => {
      let targetPath = input.filePath ?? '';
      if (!targetPath) {
        const win = BrowserWindow.fromWebContents(event.sender);
        const dialogRes = win
          ? await dialog.showOpenDialog(win, {
              title: '选择会员导入 Excel 文件',
              properties: ['openFile'],
              filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
            })
          : { canceled: true, filePaths: [] };
        if (dialogRes.canceled || dialogRes.filePaths.length === 0) return null;
        targetPath = dialogRes.filePaths[0]!;
      }
      return new MemberService().importMembersFromFile(targetPath);
    },
  );

  registerIpc('member:exportExcel', null, async (__, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const defaultPath = path.join(app.getPath('downloads'), `会员档案导出_${stamp}.xlsx`);
    const dialogRes = win
      ? await dialog.showSaveDialog(win, {
          title: '导出会员档案 Excel',
          defaultPath,
          filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        })
      : { canceled: false, filePath: defaultPath };
    if (dialogRes.canceled || !dialogRes.filePath) {
      return { saved: false, filePath: '', exportedCount: 0 };
    }
    const exportedCount = await new MemberService().exportMembersToFile(dialogRes.filePath);
    return { saved: true, filePath: dialogRes.filePath, exportedCount };
  });

  registerIpc('credit:listAccounts', queryCreditAccountsSchema, (input) => {
    return new CreditService().listAccounts(input);
  });

  registerIpc('credit:saveAccount', saveCreditAccountSchema, (input) => {
    return new CreditService().saveAccount(input);
  });

  registerIpc(
    'credit:listLedgers',
    z.object({ creditAccountId: z.number().int().positive().optional() }),
    (input) => {
      return new CreditService().listLedgers(input.creditAccountId);
    },
  );

  registerIpc('credit:repayAccount', repayCreditAccountSchema, (input) => {
    return new CreditService().repayAccount(input);
  });

  // ==================== 8. 第 7 阶段：促销活动与代金券管理 ====================
  registerIpc('promotion:getPosBootstrap', null, () => {
    return new PromotionService().getPosPromoBootstrap();
  });

  registerIpc('promotion:memberUsage', queryMemberPromoUsageSchema, (input) => {
    return new PromotionService().getMemberPromoUsage(input);
  });

  registerIpc('promotion:verifyCouponForPos', verifyCouponCodeSchema, (input) => {
    return new PromotionService().verifyCouponForPos(input);
  });

  registerIpc('promotion:getConflictMode', null, () => {
    return new PromotionService().getConflictMode();
  });

  registerIpc(
    'promotion:setConflictMode',
    z.object({ mode: z.enum(['best_saving', 'priority']) }),
    (input) => {
      return new PromotionService().setConflictMode(input.mode);
    },
  );

  registerIpc('promotion:list', listPromotionsSchema, (input) => {
    return new PromotionService().listPromotions(input);
  });

  registerIpc('promotion:save', savePromotionSchema, (input) => {
    return new PromotionService().savePromotion(input);
  });

  registerIpc('promotion:updateStatus', updatePromotionStatusSchema, (input) => {
    return new PromotionService().updatePromotionStatus(input);
  });

  registerIpc(
    'promotion:duplicate',
    z.object({ id: z.number().int().positive() }),
    (input) => {
      return new PromotionService().duplicatePromotion(input.id);
    },
  );

  registerIpc(
    'promotion:delete',
    z.object({ id: z.number().int().positive() }),
    (input) => {
      return new PromotionService().deletePromotion(input.id);
    },
  );

  registerIpc('coupon:list', listCouponsSchema, (input) => {
    return new PromotionService().listCoupons(input);
  });

  registerIpc('coupon:create', createCouponsSchema, (input) => {
    return new PromotionService().createCoupons(input);
  });

  registerIpc('coupon:void', voidCouponSchema, (input) => {
    return new PromotionService().voidCoupon(input);
  });

  // ==================== 9. 第 8 阶段：营业概况仪表盘与报表中心 ====================
  registerIpc('report:filterOptions', null, () => {
    return new ReportService().getFilterOptions();
  });

  registerIpc('report:crossCheck', baseReportFilterSchema, (input) => {
    return new ReportService().getCrossCheck(input);
  });

  registerIpc('report:dashboard', queryDashboardSchema, (input) => {
    return new ReportService().getDashboard(input);
  });

  registerIpc('report:salesDetail', querySalesDetailReportSchema, (input) => {
    return new ReportService().getSalesDetailReport(input);
  });

  registerIpc('report:productRanking', queryProductRankingSchema, (input) => {
    return new ReportService().getProductRankingReport(input);
  });

  registerIpc('report:categorySales', baseReportFilterSchema, (input) => {
    return new ReportService().getCategorySalesReport(input);
  });

  registerIpc('report:cashierPerformance', baseReportFilterSchema, (input) => {
    return new ReportService().getCashierPerformanceReport(input);
  });

  registerIpc('report:paymentSummary', baseReportFilterSchema, (input) => {
    return new ReportService().getPaymentSummaryReport(input);
  });

  registerIpc('report:shiftAndSettlement', baseReportFilterSchema, (input) => {
    return new ReportService().getShiftAndSettlementReport(input);
  });

  registerIpc('report:refundAnalysis', baseReportFilterSchema, (input) => {
    return new ReportService().getRefundAnalysisReport(input);
  });

  registerIpc('report:grossProfit', queryGrossProfitReportSchema, (input) => {
    return new ReportService().getGrossProfitReport(input);
  });

  registerIpc('report:inventoryJxc', queryInventoryJxcReportSchema, (input) => {
    return new ReportService().getInventoryJxcReport(input);
  });

  registerIpc('report:memberReport', baseReportFilterSchema, (input) => {
    return new ReportService().getMemberReport(input);
  });

  registerIpc('report:promotionEffect', baseReportFilterSchema, (input) => {
    return new ReportService().getPromotionEffectReport(input);
  });

  registerIpc('report:exportExcel', exportReportExcelSchema, async (input, event) => {
    let targetPath = input.filePath ?? '';
    if (!targetPath) {
      const win = BrowserWindow.fromWebContents(event.sender);
      const defaultPath = path.join(
        app.getPath('downloads'),
        `智慧收银_报表_${input.reportKind}_${input.startDate}_${input.endDate}.xlsx`,
      );
      const dialogRes = win
        ? await dialog.showSaveDialog(win, {
            title: '导出统计报表 Excel',
            defaultPath,
            filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
          })
        : { canceled: false, filePath: defaultPath };
      if (dialogRes.canceled || !dialogRes.filePath) {
        return { saved: false, filePath: '', exportedRows: 0 };
      }
      targetPath = dialogRes.filePath;
    }

    const exportedRows = await new ReportService().exportReportToFile(input, targetPath);
    return { saved: true, filePath: targetPath, exportedRows };
  });

  // ==================== 10. 第 9 阶段：自动加密备份恢复、双屏/VFD客显、电子秤与 TSPL 标签机 ====================
  registerIpc('backup:getPolicy', null, () => {
    return new BackupService().getPolicy();
  });

  registerIpc('backup:updatePolicy', updateBackupPolicySchema, (input) => {
    return new BackupService().updatePolicy(input);
  });

  registerIpc(
    'backup:pickDirectory',
    z.object({ title: z.string().optional() }),
    async (input, event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const res = win
        ? await dialog.showOpenDialog(win, {
            title: input.title || '选择数据备份保存目录',
            properties: ['openDirectory', 'createDirectory'],
          })
        : { canceled: true, filePaths: [] };
      if (res.canceled || res.filePaths.length === 0) {
        return { dirPath: null };
      }
      return { dirPath: res.filePaths[0] ?? null };
    },
  );

  registerIpc('backup:listRecords', null, () => {
    return new BackupService().listRecords();
  });

  registerIpc('backup:createManual', createManualBackupSchema, (input) => {
    return new BackupService().createBackup({ trigger: 'manual', input });
  });

  registerIpc('backup:pickBackupFile', null, async (__, event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: '选择要恢复的备份文件 (.db / .db.gz / .db.gz.enc)',
          properties: ['openFile'],
          filters: [
            { name: '智慧收银备份文件', extensions: ['enc', 'gz', 'db'] },
            { name: '全部文件', extensions: ['*'] },
          ],
        })
      : { canceled: true, filePaths: [] };
    if (res.canceled || res.filePaths.length === 0) {
      return { filePath: null };
    }
    return { filePath: res.filePaths[0] ?? null };
  });

  registerIpc('backup:verifyFile', verifyBackupFileSchema, (input) => {
    return new BackupService().verifyBackupFile(input);
  });

  registerIpc('backup:restore', restoreBackupSchema, (input) => {
    return new BackupService().restoreFromBackup(input);
  });

  registerIpc('system:cleanLogs', cleanNonBusinessLogsSchema, (input) => {
    return new BackupService().cleanNonBusinessLogs(input);
  });

  registerIpc('system:reinitData', systemDataReinitSchema, (input) => {
    return new BackupService().reinitializeSystemData(input);
  });

  registerIpc('system:getAutoLaunch', null, () => {
    return new PeripheralsService().getAutoLaunch();
  });

  registerIpc('system:setAutoLaunch', z.object({ openAtLogin: z.boolean() }), (input) => {
    return new PeripheralsService().setAutoLaunch(input.openAtLogin);
  });

  registerIpc('hardware:listDisplays', null, () => {
    return new PeripheralsService().listDisplays();
  });

  registerIpc('hardware:getCustomerDisplayConfig', null, () => {
    return new PeripheralsService().getCustomerDisplayConfig();
  });

  registerIpc(
    'hardware:updateCustomerDisplayConfig',
    updateCustomerDisplayConfigSchema,
    (input) => {
      return new PeripheralsService().updateCustomerDisplayConfig(input);
    },
  );

  registerIpc('hardware:openCustomerDisplayWindow', null, () => {
    return new PeripheralsService().openCustomerDisplayWindow();
  });

  registerIpc('hardware:getCustomerDisplayState', null, () => {
    return new PeripheralsService().getCustomerDisplayState();
  });

  registerIpc('hardware:pushCustomerDisplayState', pushCustomerDisplayStateSchema, (input) => {
    return new PeripheralsService().pushCustomerDisplayState(input);
  });

  registerIpc('hardware:getScaleConfig', null, () => {
    return new PeripheralsService().getScaleConfig();
  });

  registerIpc('hardware:updateScaleConfig', updateScaleConfigSchema, (input) => {
    return new PeripheralsService().updateScaleConfig(input);
  });

  registerIpc('hardware:readScaleWeight', null, () => {
    return new PeripheralsService().readScaleWeight();
  });

  registerIpc('hardware:getLabelPrinterConfig', null, () => {
    return new PeripheralsService().getLabelPrinterConfig();
  });

  registerIpc('hardware:updateLabelPrinterConfig', updateLabelPrinterConfigSchema, (input) => {
    return new PeripheralsService().updateLabelPrinterConfig(input);
  });

  registerIpc('hardware:printTsplLabels', printTsplLabelsSchema, (input) => {
    return new PeripheralsService().printTsplLabels(input);
  });

  // ==================== 11. 第 10 阶段：局域网一主多副多收银机协同模式 ====================
  registerIpc('lan:getStatus', null, () => {
    return lanClusterManager.getRuntimeStatus();
  });

  registerIpc('lan:switchMode', switchTerminalModeSchema, (input) => {
    return lanClusterManager.switchMode(input);
  });

  registerIpc('lan:updateHostConfig', updateLanHostConfigSchema, (input) => {
    return lanClusterManager.updateHostConfig(input);
  });

  registerIpc('lan:regenerateSecret', null, () => {
    return lanClusterManager.regenerateSharedSecret();
  });

  registerIpc('lan:approvePeer', approveLanPeerSchema, (input) => {
    return lanClusterManager.approveOrRevokePeer(input);
  });

  registerIpc('lan:discoverHosts', discoverLanHostsSchema, (input) => {
    return lanClusterManager.discoverHosts(input);
  });

  registerIpc('lan:updateClientAndConnect', updateLanClientConfigSchema, (input) => {
    return lanClusterManager.updateClientConfigAndConnect(input);
  });

  registerIpc('lan:syncSnapshotNow', null, () => {
    return lanClusterManager.syncSnapshotNow();
  });

  registerIpc('lan:flushOutboxNow', null, () => {
    return lanClusterManager.flushOutboxNow();
  });
}
