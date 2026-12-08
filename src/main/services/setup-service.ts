/**
 * 系统启动引导与首次运行初始化向导 Service
 */

import bcrypt from 'bcryptjs';
import { AppError } from '@shared/errors';
import { DEFAULT_PRINTER_CONFIG, BootstrapStatus, SessionInfo } from '@shared/types/domain';
import type { SetupInitInput } from '@shared/validation/schemas';
import { sessionManager } from '../app/session-manager';
import { checkDatabaseIntegrity, DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { OrgRepository } from '../db/repositories/org-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import { ensureBaseDictionaries, seedDemoData } from '../db/seed';
import { getAppPaths } from '../utils/paths';

const BCRYPT_ROUNDS = 10;

export class SetupService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  /** 获取客户端冷启动所需的全部基础上下文 */
  getBootstrapStatus(appVersion: string, logPath: string): BootstrapStatus {
    ensureBaseDictionaries(this.ctx);

    const orgRepo = new OrgRepository(this.ctx.db);
    const settingRepo = new SettingRepository(this.ctx.db);
    const integrity = checkDatabaseIntegrity(this.ctx, 'startup');

    const store = orgRepo.getStore();
    const terminal = orgRepo.getPrimaryTerminal();
    const employees = orgRepo.listEmployees(true);
    const initialized = Boolean(store && terminal && employees.length > 0);

    return {
      initialized,
      appVersion,
      dbPath: this.ctx.dbPath,
      logPath,
      integrityOk: integrity.ok,
      integrityMessage: integrity.ok ? undefined : integrity.message,
      hasDemoData: settingRepo.hasDemoData(),
      store,
      terminal,
      session: sessionManager.getSession(),
      businessSettings: settingRepo.getBusinessSettings(),
      printerConfig: settingRepo.getPrinterConfig(terminal?.id ?? 0),
      hotkeys: settingRepo.getHotkeys(terminal?.id ?? 0),
    };
  }

  /**
   * 首次运行向导提交：原子创建店铺、收银终端、超级管理员、打印机配置及可选演示数据
   */
  initializeSystem(input: SetupInitInput): SessionInfo {
    ensureBaseDictionaries(this.ctx);

    const orgRepoCheck = new OrgRepository(this.ctx.db);
    if (orgRepoCheck.getStore() && orgRepoCheck.listEmployees(true).length > 0) {
      throw new AppError({
        code: 'ALREADY_INITIALIZED',
        message: '系统已完成初始化，无需重复执行向导',
        suggestion: '请直接使用管理员账号登录。',
      });
    }

    const adminHash = bcrypt.hashSync(input.adminPassword, BCRYPT_ROUNDS);
    const demoStaffHash = input.generateDemoData ? bcrypt.hashSync('123456', BCRYPT_ROUNDS) : '';

    const result = runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);

        const store = orgRepo.upsertStore({
          name: input.storeName,
          shortName: input.storeShortName || input.storeName.slice(0, 12),
          address: input.storeAddress,
          phone: input.storePhone,
          logoPath: '',
          receiptFooter: input.receiptFooter,
          payQrPath: '',
        });

        const terminal = orgRepo.upsertPrimaryTerminal({
          code: input.terminalCode,
          name: input.terminalName,
          mode: 'standalone',
        });

        const ownerRole = orgRepo.getRoleByCode('owner');
        if (!ownerRole) {
          throw new AppError({
            code: 'INTERNAL_ERROR',
            message: '系统内置角色缺失，请重启软件重试',
          });
        }

        const ownerEmp = orgRepo.createEmployee({
          code: input.adminCode,
          name: input.adminName,
          passwordHash: adminHash,
          cardCode: `CARD${input.adminCode}`,
          roleId: ownerRole.id,
          maxDiscountBp: 0,
          phone: input.adminPhone,
          status: 1,
        });

        settingRepo.savePrinterConfig(
          {
            ...DEFAULT_PRINTER_CONFIG,
            connectionType: input.printerConnectionType,
            paperWidth: input.printerPaperWidth,
            target: input.printerTarget || DEFAULT_PRINTER_CONFIG.target,
          },
          ownerEmp.id,
          0,
        );

        settingRepo.saveBusinessSettings(settingRepo.getBusinessSettings(), ownerEmp.id);
        settingRepo.saveHotkeys(settingRepo.getHotkeys(0), ownerEmp.id, 0);

        // 若勾选生成演示数据，额外创建店长(1002)、收银员(1003)、库管(1004)演示员工账号，方便开箱切换角色体验
        if (input.generateDemoData) {
          const managerRole = orgRepo.getRoleByCode('manager');
          const cashierRole = orgRepo.getRoleByCode('cashier');
          const stockRole = orgRepo.getRoleByCode('stock_keeper');

          const tryCreateDemoStaff = (
            code: string,
            name: string,
            roleId: number | undefined,
            card: string,
          ): void => {
            if (!roleId || code === input.adminCode) return;
            orgRepo.createEmployee({
              code,
              name,
              passwordHash: demoStaffHash,
              cardCode: card,
              roleId,
              maxDiscountBp: null,
              phone: '',
              status: 1,
              createdBy: ownerEmp.id,
            });
          };

          tryCreateDemoStaff('1002', '李店长(演示)', managerRole?.id, 'CARD1002');
          tryCreateDemoStaff('1003', '王收银(演示)', cashierRole?.id, 'CARD1003');
          tryCreateDemoStaff('1004', '赵库管(演示)', stockRole?.id, 'CARD1004');
        }

        orgRepo.touchEmployeeLogin(ownerEmp.id);
        orgRepo.insertLoginLog({
          employeeId: ownerEmp.id,
          loginCode: ownerEmp.code,
          terminalId: terminal.id,
          action: 'login',
        });

        auditRepo.insert({
          action: 'setup.initialize',
          module: 'system',
          targetType: 'store',
          targetId: store.id,
          afterValue: {
            storeName: store.name,
            terminalCode: terminal.code,
            adminCode: ownerEmp.code,
            generateDemoData: input.generateDemoData,
          },
          reason: '首次运行向导完成初始化',
          operatorId: ownerEmp.id,
          terminalId: terminal.id,
        });

        return { store, terminal, ownerEmp, permissions: ownerRole.permissionCodes };
      },
      { ctx: this.ctx, fullSync: true },
    );

    if (input.generateDemoData) {
      seedDemoData(this.ctx, result.ownerEmp.id);
    }

    // 确保预览目录已就绪
    getAppPaths();

    return sessionManager.setSession({
      employee: result.ownerEmp,
      permissions: result.permissions,
      store: result.store,
      terminal: result.terminal,
    });
  }
}
