import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '@shared/errors';
import { sessionManager } from '@main/app/session-manager';
import {
  checkDatabaseIntegrity,
  closeDatabase,
  DbContext,
  initDatabase,
} from '@main/db/client';
import * as schema from '@main/db/schema';
import { AuthService } from '@main/services/auth-service';
import { EmployeeService } from '@main/services/employee-service';
import { SettingService } from '@main/services/setting-service';
import { SetupService } from '@main/services/setup-service';
import { initAppPaths } from '@main/utils/paths';

describe('第 1 阶段集成测试：数据库迁移、首次向导、多角色切换、店长单次授权与防删触发器', () => {
  let ctx: DbContext;
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-test-'));
    initAppPaths(tempDir);
    ctx = initDatabase({ dbPath: ':memory:' });
    sessionManager.clear();
  });

  afterEach(() => {
    sessionManager.clear();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('完成首次向导初始化、生成 50 个演示商品、多角色切换与店长授权开钱箱全闭环', async () => {
    const setupSvc = new SetupService(ctx);
    const authSvc = new AuthService(ctx);
    const empSvc = new EmployeeService(ctx);
    const settingSvc = new SettingService(ctx);

    // 1. 初始化前 bootstrap 状态为未初始化，数据库完整性自检通过
    const bootBefore = setupSvc.getBootstrapStatus('0.1.0', 'test.log');
    expect(bootBefore.initialized).toBe(false);
    expect(checkDatabaseIntegrity(ctx).ok).toBe(true);

    // 2. 执行首次运行向导（含开启演示数据）
    const ownerSession = setupSvc.initializeSystem({
      storeName: '幸福社区便利店',
      storeShortName: '幸福便利',
      storeAddress: '测试路1号',
      storePhone: '13800000000',
      receiptFooter: '谢谢惠顾',
      terminalCode: '01',
      terminalName: '1号收银机',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '13800000001',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '模拟打印机',
      generateDemoData: true,
    });

    expect(ownerSession.isOwner).toBe(true);
    expect(ownerSession.store.name).toBe('幸福社区便利店');

    // 验证 50 个演示商品与 10 位演示会员已入库
    const prodCount = ctx.db.select().from(schema.product).all().length;
    const memberCount = ctx.db.select().from(schema.member).all().length;
    expect(prodCount).toBe(50);
    expect(memberCount).toBe(10);

    // 3. 保护规则验证：禁止停用系统中唯一的超级管理员
    expect(() =>
      empSvc.updateEmployee({
        id: ownerSession.employee.id,
        name: '张店主',
        roleId: ownerSession.employee.roleId,
        phone: '',
        status: 0,
      }),
    ).toThrow(AppError);

    // 4. 切换到收银员（1003）登录，验证无权限拦截与店长（1002）单次授权放行
    authSvc.logout();
    const cashierSession = authSvc.login({
      mode: 'password',
      code: '1003',
      password: '123456',
    });
    expect(cashierSession.employee.roleCode).toBe('cashier');
    expect(cashierSession.isOwner).toBe(false);

    // 收银员未授权直接开钱箱 -> 抛出 PERMISSION_DENIED 且标记可由店长授权
    await expect(
      settingSvc.openCashDrawer({ reason: '兑零钱' }),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });

    // 店长（1002）刷卡进行单次授权
    const grant = authSvc.supervisorAuthorize({
      mode: 'card',
      cardCode: 'CARD1002',
      requiredPermission: 'pos.open_drawer',
      reason: '同意兑零开箱',
    });
    expect(grant.authorizerCode).toBe('1002');
    expect(grant.grantToken).toBeTruthy();

    // 收银员携带一次性 grantToken 执行开钱箱 -> 成功放行
    const openRes = await settingSvc.openCashDrawer({
      reason: '兑零钱',
      grantToken: grant.grantToken,
    });
    expect(openRes.openedAt).toBeGreaterThan(0);

    // 同一个 grantToken 尝试重放第二次 -> 立即失效被拦截！
    await expect(
      settingSvc.openCashDrawer({
        reason: '企图重放令牌',
        grantToken: grant.grantToken,
      }),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });

    // 5. 锁屏与店主应急密码解锁验证
    authSvc.lockScreen();
    expect(sessionManager.getSession()?.locked).toBe(true);
    const unlocked = authSvc.unlockScreen({ password: 'owner888' });
    expect(unlocked.locked).toBe(false);

    // 6. 切换回店主查看审计日志，确认刚才“收银员操作 + 店长授权”完整留痕
    authSvc.logout();
    authSvc.login({ mode: 'card', cardCode: 'CARD1001' });

    const logsPage = settingSvc.queryOperationLogs({
      page: 1,
      pageSize: 20,
      module: 'pos',
    });
    const drawerLog = logsPage.items.find((i) => i.action === 'pos.open_drawer');
    expect(drawerLog).toBeDefined();
    expect(drawerLog?.operatorName).toContain('王收银');
    expect(drawerLog?.authorizerName).toContain('李店长');

    // 7. 数据库防删触发器验证：直接执行物理 DELETE 必须被 SQLite 拦截拒绝
    expect(() => {
      ctx.sqlite.prepare('DELETE FROM operation_log').run();
    }).toThrow(/DATA_DELETE_FORBIDDEN/);

    expect(() => {
      ctx.sqlite.prepare('DELETE FROM inventory_ledger').run();
    }).toThrow(/DATA_DELETE_FORBIDDEN/);

    // 8. 一键清除演示数据验证
    const clearRes = settingSvc.clearDemo({ confirmText: '确认清除演示数据' });
    expect(clearRes.removedProducts).toBe(50);
    expect(clearRes.removedMembers).toBe(10);
  });
});
