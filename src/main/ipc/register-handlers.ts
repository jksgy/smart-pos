/**
 * 注册全部白名单 IPC 处理器
 */

import { app, BrowserWindow } from 'electron';
import { z } from 'zod';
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
import { EmployeeService } from '../services/employee-service';
import { SettingService } from '../services/setting-service';
import { SetupService } from '../services/setup-service';
import { registerIpc } from './router';

export function registerAllIpcHandlers(logFilePath: string): void {
  // 1. 引导与初始化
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

  // 2. 登录、锁屏、授权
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

  // 3. 员工与角色权限管理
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

  // 4. 系统设置与硬件
  registerIpc('setting:updateStore', updateStoreSchema, (input) => {
    const svc = new SettingService();
    return svc.updateStore(input);
  });

  registerIpc('setting:updateTerminal', updateTerminalSchema, (input) => {
    const svc = new SettingService();
    return svc.updateTerminal(input);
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
}
