/**
 * 系统设置、硬件测试、开钱箱与审计日志查询 Service
 */

import type {
  BusinessSettings,
  HotkeySettings,
  OperationLogDTO,
  PaginatedResult,
  PosTerminalInfo,
  PrinterConfig,
  StoreInfo,
} from '@shared/types/domain';
import type {
  ClearDemoDataInput,
  OpenCashDrawerInput,
  QueryLogsInput,
  UpdateBusinessSettingsInput,
  UpdateHotkeysInput,
  UpdatePrinterConfigInput,
  UpdateStoreInput,
  UpdateTerminalInput,
} from '@shared/validation/schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext, runInTransaction } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { OrgRepository } from '../db/repositories/org-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { clearDemoData } from '../db/seed';
import { SimulatorHardware } from '../hardware/simulator';
import { getAppPaths } from '../utils/paths';
import { productIndexCache } from './product-index-cache';

export class SettingService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  updateStore(input: UpdateStoreInput): StoreInfo {
    const { session } = sessionManager.requirePermission('setting.store.manage');

    return runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = orgRepo.getStore();
        const updated = orgRepo.upsertStore(input);

        auditRepo.insert({
          action: 'setting.update_store',
          module: 'setting',
          targetType: 'store',
          targetId: updated.id,
          beforeValue: before,
          afterValue: updated,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        sessionManager.refreshContext({ store: updated });
        return updated;
      },
      { ctx: this.ctx },
    );
  }

  updateTerminal(input: UpdateTerminalInput): PosTerminalInfo {
    const { session } = sessionManager.requirePermission('setting.terminal.manage');

    return runInTransaction(
      (txCtx) => {
        const orgRepo = new OrgRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = orgRepo.getPrimaryTerminal();
        const updated = orgRepo.upsertPrimaryTerminal(input);

        auditRepo.insert({
          action: 'setting.update_terminal',
          module: 'setting',
          targetType: 'pos_terminal',
          targetId: updated.id,
          beforeValue: before,
          afterValue: updated,
          operatorId: session.employee.id,
          terminalId: updated.id,
        });

        sessionManager.refreshContext({ terminal: updated });
        return updated;
      },
      { ctx: this.ctx },
    );
  }

  updateBusinessSettings(input: UpdateBusinessSettingsInput): BusinessSettings {
    const { session } = sessionManager.requirePermission('setting.business.manage');

    return runInTransaction(
      (txCtx) => {
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = settingRepo.getBusinessSettings();
        const saved = settingRepo.saveBusinessSettings(input, session.employee.id);

        auditRepo.insert({
          action: 'setting.update_business',
          module: 'setting',
          targetType: 'system_setting',
          targetId: 'setting.business',
          beforeValue: before,
          afterValue: saved,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return saved;
      },
      { ctx: this.ctx },
    );
  }

  updatePrinterConfig(input: UpdatePrinterConfigInput): PrinterConfig {
    const { session } = sessionManager.requirePermission('setting.hardware.manage');

    return runInTransaction(
      (txCtx) => {
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = settingRepo.getPrinterConfig(0);
        const saved = settingRepo.savePrinterConfig(input, session.employee.id, 0);

        auditRepo.insert({
          action: 'setting.update_printer',
          module: 'setting',
          targetType: 'system_setting',
          targetId: 'setting.printer',
          beforeValue: before,
          afterValue: saved,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return saved;
      },
      { ctx: this.ctx },
    );
  }

  updateHotkeys(input: UpdateHotkeysInput): HotkeySettings {
    const { session } = sessionManager.requirePermission('setting.hotkey.manage');

    return runInTransaction(
      (txCtx) => {
        const settingRepo = new SettingRepository(txCtx.db);
        const auditRepo = new AuditRepository(txCtx.db);
        const before = settingRepo.getHotkeys(0);
        const saved = settingRepo.saveHotkeys(input, session.employee.id, 0);

        auditRepo.insert({
          action: 'setting.update_hotkeys',
          module: 'setting',
          targetType: 'system_setting',
          targetId: 'setting.hotkeys',
          beforeValue: before,
          afterValue: saved,
          operatorId: session.employee.id,
          terminalId: session.terminal.id,
        });

        return saved;
      },
      { ctx: this.ctx },
    );
  }

  /** 打印联机测试小票并记录 print_log */
  async testPrint(): Promise<{ previewText: string; filePath: string }> {
    const session = sessionManager.requireActiveSession();
    const settingRepo = new SettingRepository(this.ctx.db);
    const printerConfig = settingRepo.getPrinterConfig(0);
    const paths = getAppPaths();

    const simulator = new SimulatorHardware(paths.printPreviewDir);
    const result = await simulator.printTestReceipt({
      store: session.store,
      terminalCode: session.terminal.code,
      terminalName: session.terminal.name,
      operatorName: `${session.employee.name}(${session.employee.code})`,
      printerConfig,
    });

    this.ctx.db
      .insert(schema.printLog)
      .values({
        jobType: 'test',
        refId: 'TEST_RECEIPT',
        isReprint: 0,
        printer: printerConfig.target || simulator.name,
        status: 'success',
        operatorId: session.employee.id,
        createdAt: Date.now(),
      })
      .run();

    return result;
  }

  /** 手动弹开钱箱（需 pos.open_drawer 权限，无权限收银员可通过店长单次授权令牌放行，全程记录审计日志） */
  async openCashDrawer(
    input: OpenCashDrawerInput,
  ): Promise<{ openedAt: number; previewText: string }> {
    const { session, authorizerId } = sessionManager.requirePermission(
      'pos.open_drawer',
      input.grantToken,
    );

    const settingRepo = new SettingRepository(this.ctx.db);
    const auditRepo = new AuditRepository(this.ctx.db);
    const printerConfig = settingRepo.getPrinterConfig(0);
    const paths = getAppPaths();

    const simulator = new SimulatorHardware(paths.printPreviewDir);
    const result = await simulator.openDrawer(printerConfig.drawerPulseCommand);

    auditRepo.insert({
      action: 'pos.open_drawer',
      module: 'pos',
      targetType: 'cash_drawer',
      targetId: session.terminal.code,
      afterValue: { openedAt: result.openedAt },
      reason: input.reason,
      operatorId: session.employee.id,
      authorizerId,
      terminalId: session.terminal.id,
    });

    return result;
  }

  /** 一键清除演示数据 */
  clearDemo(_input: ClearDemoDataInput): { removedProducts: number; removedMembers: number } {
    const { session } = sessionManager.requirePermission('system.demo.clear');
    const res = clearDemoData(this.ctx, session.employee.id);
    productIndexCache.rebuild(this.ctx);
    return res;
  }

  /** 查询敏感操作审计日志 */
  queryOperationLogs(input: QueryLogsInput): PaginatedResult<OperationLogDTO> {
    sessionManager.requirePermission('report.audit_log.view');
    const auditRepo = new AuditRepository(this.ctx.db);
    return auditRepo.query(input);
  }
}
