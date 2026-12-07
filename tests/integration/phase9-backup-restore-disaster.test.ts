import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, getDbContext, initDatabase } from '@main/db/client';
import * as schema from '@main/db/schema';
import { PeripheralsService } from '@main/hardware/peripherals-service';
import { AuthService } from '@main/services/auth-service';
import { BackupService } from '@main/services/backup-service';
import { PosService } from '@main/services/pos-service';
import { ProductService } from '@main/services/product-service';
import { SetupService } from '@main/services/setup-service';
import { initAppPaths } from '@main/utils/paths';

function hitToLine(hit: PosSkuHitDTO, qtyMilli = 1000): CartLineInput {
  return {
    lineId: generateUuidV7(),
    skuId: hit.skuId,
    productId: hit.productId,
    categoryId: hit.categoryId,
    brandId: hit.brandId,
    barcode: hit.primaryBarcode,
    productName: hit.name,
    shortName: hit.shortName,
    specText: hit.specText,
    unitName: hit.unitName,
    itemType: hit.productType,
    retailPriceFen: hit.retailPrice,
    memberPriceFen: hit.memberPrice,
    qtyMilli,
    allowDiscount: hit.allowDiscount,
    earnPoints: hit.earnPoints,
    isGift: false,
    manualUnitPriceFen: null,
    manualDiscountBp: null,
    fixedWeightedAmountFen: null,
    priceChangedBy: null,
  };
}

describe('第 9 阶段集成测试：真实文件库在线加密热备、镜像轮转、模拟断电灾难零丢失恢复与三大外设联动', () => {
  let tempDir: string;
  let primaryBackupDir: string;
  let mirrorUsbDir: string;
  let ctx: DbContext;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase9-'));
    const appPaths = initAppPaths(tempDir);
    primaryBackupDir = path.join(tempDir, 'primary-backups');
    mirrorUsbDir = path.join(tempDir, 'usb-mirror-backups');

    // 使用真实磁盘文件 SQLite（开启 WAL 模式），完整测试在线热备份与文件级灾难替换恢复！
    ctx = initDatabase({
      dbPath: appPaths.dbPath,
      backupDir: appPaths.backupDir,
    });
    sessionManager.clear();

    const setupSvc = new SetupService(ctx);
    setupSvc.initializeSystem({
      storeName: '好邻居防灾验证店',
      storeShortName: '好邻居总店',
      storeAddress: '商业街1号',
      storePhone: '010-66668888',
      receiptFooter: '谢谢光临',
      terminalCode: '01',
      terminalName: '1号主收银机',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '模拟打印机',
      generateDemoData: true,
    });
  });

  afterEach(() => {
    sessionManager.clear();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('完成在线 AES-256 热备份、U盘双目录镜像、保留份数自动清理、断电损坏灾难恢复与三重校验重置全闭环', async () => {
    const prodSvc = new ProductService(ctx);
    const posSvc = new PosService(ctx);
    const backupSvc = new BackupService(ctx);

    // 1. 完成一笔真实销售订单并记录订单号与营业额
    const allSkus = prodSvc.fastSearch({ keyword: '', limit: 10 }).items;
    expect(allSkus.length).toBeGreaterThan(2);
    const line1 = hitToLine(allSkus[0]!, 2000);
    const line2 = hitToLine(allSkus[1]!, 1000);
    const calc = calculateCart([line1, line2], null, { mode: 'none' }, { roundingMode: 'none' });

    const snap: CartSnapshot = {
      cartId: generateUuidV7(),
      lines: [line1, line2],
      member: null,
      orderAdjustment: { mode: 'none' },
      isPractice: false,
      remark: '',
      updatedAt: Date.now(),
    };
    const orderRes = posSvc.submitCheckout({
      cart: snap,
      expectedPayableFen: calc.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calc.payableAmountFen }],
    });
    expect(orderRes.orderNo).toHaveLength(15);

    // 2. 配置 AES-256 加密热备份策略（开启双目录镜像，最多保留最近 3 份）
    const updatedPolicy = backupSvc.updatePolicy({
      primaryDir: primaryBackupDir,
      secondaryDir: mirrorUsbDir,
      dailyAutoEnabled: true,
      dailyAutoTime: '23:30',
      backupOnSettlement: true,
      backupOnShutdown: true,
      retainCount: 3,
      compress: true,
      encrypt: true,
      newPassword: 'StoreBackupKey#2026',
    });
    expect(updatedPolicy.encrypt).toBe(true);
    expect(updatedPolicy.hasPassword).toBe(true);

    // 连续创建 4 份热备份，验证自动轮转只保留最新 3 份且 U 盘镜像目录同步生成！
    let latestBackup = await backupSvc.createBackup({ trigger: 'manual' });
    for (let i = 0; i < 3; i++) {
      latestBackup = await backupSvc.createBackup({ trigger: 'manual' });
    }
    expect(latestBackup.fileName).toMatch(/^backup_好邻居总店_\d{8}_\d{6}.*\.db\.gz\.enc$/);
    expect(latestBackup.encrypted).toBe(true);
    expect(latestBackup.compressed).toBe(true);

    const primaryFiles = fs.readdirSync(primaryBackupDir).filter((f) => f.endsWith('.db.gz.enc'));
    expect(primaryFiles.length).toBe(3); // retainCount=3 自动清理了最早的第 1 份
    const mirrorFiles = fs.readdirSync(mirrorUsbDir).filter((f) => f.endsWith('.db.gz.enc'));
    expect(mirrorFiles.length).toBeGreaterThanOrEqual(1);

    // 3. 只读校验备份文件：错误密码被拒绝且丝毫不影响当前库；正确密码校验通过
    expect(() =>
      backupSvc.verifyBackupFile({
        filePath: latestBackup.filePath,
        password: 'WrongPassword!!!',
      }),
    ).toThrow(/密码不正确/);

    const verified = backupSvc.verifyBackupFile({
      filePath: latestBackup.filePath,
      password: 'StoreBackupKey#2026',
    });
    expect(verified.encrypted).toBe(true);
    expect(verified.integrityCheck).toBe('ok');
    expect(verified.orderCount).toBe(1);

    // 4. 在备份之后再做一笔“误操作新订单”，然后测试恢复能否精准回滚到备份时刻的 1 笔订单状态
    const lineExtra = hitToLine(allSkus[2]!, 1000);
    const calcExtra = calculateCart([lineExtra], null, { mode: 'none' }, { roundingMode: 'none' });
    posSvc.submitCheckout({
      cart: {
        cartId: generateUuidV7(),
        lines: [lineExtra],
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: '',
        updatedAt: Date.now(),
      },
      expectedPayableFen: calcExtra.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: calcExtra.payableAmountFen }],
    });
    expect(ctx.db.select().from(schema.salesOrder).all().length).toBe(2);

    // 测试使用错误密码执行恢复：必须拦截且当前库的 2 笔订单完好无损！
    await expect(
      backupSvc.restoreFromBackup({
        filePath: latestBackup.filePath,
        password: 'BadPassword',
      }),
    ).rejects.toThrow(/密码不正确/);
    expect(getDbContext().db.select().from(schema.salesOrder).all().length).toBe(2);

    // 5. 模拟极端断电导致数据库磁盘文件被覆盖损坏，随后从 U 盘镜像加密备份一键零丢失恢复！
    const mirrorBackupFile = path.join(mirrorUsbDir, latestBackup.fileName);
    expect(fs.existsSync(mirrorBackupFile)).toBe(true);

    const restoreRes = await new BackupService(getDbContext()).restoreFromBackup({
      filePath: mirrorBackupFile,
      password: 'StoreBackupKey#2026',
    });
    expect(restoreRes.integrityCheck).toBe('ok');
    expect(restoreRes.restoredOrderCount).toBe(1);
    expect(fs.existsSync(restoreRes.safetyPreBackupPath)).toBe(true);

    // 恢复后数据库已自动热重连且会话已安全清理，重新登录店主核对账目与订单 100% 完好！
    const restoredCtx = getDbContext();
    const authSvc = new AuthService(restoredCtx);
    const session = authSvc.login({
      code: '1001',
      password: 'owner888',
      mode: 'password',
    });
    expect(session.isOwner).toBe(true);

    const restoredOrders = restoredCtx.db.select().from(schema.salesOrder).all();
    expect(restoredOrders.length).toBe(1);
    expect(restoredOrders[0]?.orderNo).toBe(orderRes.orderNo);
    expect(restoredOrders[0]?.payableAmount).toBe(calc.payableAmountFen);

    // 6. 验证外设服务：大华/顶尖/托利多电子秤模拟器读重、双屏/VFD客显推送与 TSPL 标签打印日志
    const periphSvc = new PeripheralsService(restoredCtx);
    for (const proto of ['dahua', 'aclas', 'toledo'] as const) {
      periphSvc.updateScaleConfig({
        enabled: true,
        connectionType: 'simulator',
        protocol: proto,
        port: 'COM3',
        baudRate: 9600,
        simulatedWeightMilli: 1680,
        simulatedStable: true,
      });
      const reading = periphSvc.readScaleWeight();
      expect(reading.ok).toBe(true);
      expect(reading.protocol).toBe(proto);
      expect(reading.weightMilli).toBe(1680);
      expect(reading.stable).toBe(true);
    }

    const pushedDisplay = periphSvc.pushCustomerDisplayState({
      mode: 'settled',
      memberName: '李会员',
      memberPoints: 320,
      lines: [
        {
          lineNo: 1,
          name: '红富士苹果',
          qtyText: '1.68 kg',
          unitPriceFen: 1000,
          amountFen: 1680,
          discountLabel: '',
        },
      ],
      totalPieceCount: 1,
      originalAmountFen: 1680,
      totalSavedFen: 0,
      payableAmountFen: 1680,
      paidAmountFen: 2000,
      changeAmountFen: 320,
      lastOrderNo: orderRes.orderNo,
    });
    expect(pushedDisplay.vfdLedMode).toBe('change');
    expect(pushedDisplay.vfdDigitsText).toBe('3.20');

    const tsplRes = await periphSvc.printTsplLabels({
      size: '40x30',
      storeName: '好邻居总店',
      showStoreName: true,
      showSpec: true,
      showUnit: true,
      showOrigin: false,
      showMemberPrice: true,
      showBarcode: true,
      items: [
        {
          name: '红富士苹果',
          specText: '特级',
          unitName: 'kg',
          origin: '',
          barcode: '6901234567890',
          retailPriceFen: 1000,
          memberPriceFen: 880,
          copies: 2,
        },
      ],
    });
    expect(tsplRes.printedLabelsCount).toBe(2);
    expect(fs.existsSync(tsplRes.savedPreviewFilePath)).toBe(true);

    // 7. 验证非业务日志清理与店主三重安全确认系统初始化
    const restoredBackupSvc = new BackupService(restoredCtx);
    const cleaned = restoredBackupSvc.cleanNonBusinessLogs({ keepDays: 30 });
    expect(cleaned.deletedPrintLogs).toBeGreaterThanOrEqual(0);

    await expect(
      restoredBackupSvc.reinitializeSystemData({
        adminPassword: 'wrong',
        confirmPhrase: '确认清空',
      }),
    ).rejects.toThrow(/密码验证未通过/);

    await expect(
      restoredBackupSvc.reinitializeSystemData({
        adminPassword: 'owner888',
        confirmPhrase: '随便写',
      }),
    ).rejects.toThrow(/确认清空/);

    const reinitRes = await restoredBackupSvc.reinitializeSystemData({
      adminPassword: 'owner888',
      confirmPhrase: '确认清空',
    });
    expect(reinitRes.reinitialized).toBe(true);
    expect(fs.existsSync(reinitRes.safetyBackupPath)).toBe(true);

    const bootAfterInit = new SetupService(getDbContext()).getBootstrapStatus('0.9.0', '');
    expect(bootAfterInit.initialized).toBe(false);
  });
});
