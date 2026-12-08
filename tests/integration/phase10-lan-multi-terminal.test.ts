/**
 * 第 10 阶段集成测试：真实双 SQLite 实例（主机 01 + 副机 02）局域网并发收银、UDP 发现、设备审批、断网临时离线收银与恢复防重补传
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calculateCart } from '@shared/pricing/cart-calculator';
import type { CartLineInput, CartSnapshot } from '@shared/types/pos';
import type { PosSkuHitDTO } from '@shared/types/product';
import { generateUuidV7 } from '@shared/utils/uuid';
import { sessionManager } from '@main/app/session-manager';
import { closeDatabase, DbContext, initDatabase } from '@main/db/client';
import * as schema from '@main/db/schema';
import { LanClusterService } from '@main/lan/lan-cluster-service';
import { AuthService } from '@main/services/auth-service';
import { PosService } from '@main/services/pos-service';
import { productIndexCache } from '@main/services/product-index-cache';
import { ProductService } from '@main/services/product-service';
import { ReportService } from '@main/services/report-service';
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

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('第 10 阶段集成测试：局域网一主多副 UDP 自动发现、设备审批、双机并发收银库存一致与断网离线自动续传', () => {
  let rootDir: string;
  let hostCtx: DbContext;
  let clientCtx: DbContext;
  let hostCluster: LanClusterService;
  let clientCluster: LanClusterService;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartpos-phase10-lan-'));
    const hostDir = path.join(rootDir, 'host-machine');
    const clientDir = path.join(rootDir, 'client-machine');

    // 1. 初始化主机数据库（含 50 个演示商品与 10 位会员）
    const hostPaths = initAppPaths(hostDir);
    hostCtx = initDatabase({
      dbPath: hostPaths.dbPath,
      backupDir: hostPaths.backupDir,
    });
    sessionManager.clear();
    new SetupService(hostCtx).initializeSystem({
      storeName: '好邻居多机联调总店',
      storeShortName: '好邻居总店',
      storeAddress: '中心路 1 号',
      storePhone: '010-88880001',
      receiptFooter: '欢迎光临',
      terminalCode: '01',
      terminalName: '01号主收银台',
      adminCode: '1001',
      adminName: '张店主',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '主机模拟打印机',
      generateDemoData: true,
    });

    // 2. 初始化副机数据库（全新空商品库 generateDemoData: false，完全靠从主机同步商品与会员！）
    const clientPaths = initAppPaths(clientDir);
    clientCtx = initDatabase({
      dbPath: clientPaths.dbPath,
      backupDir: clientPaths.backupDir,
    });
    sessionManager.clear();
    new SetupService(clientCtx).initializeSystem({
      storeName: '副机待同步初始门店',
      storeShortName: '副机',
      storeAddress: '',
      storePhone: '',
      receiptFooter: '',
      terminalCode: '02',
      terminalName: '02号副收银台',
      adminCode: '1001',
      adminName: '临时管理员',
      adminPassword: 'owner888',
      adminPhone: '',
      printerConnectionType: 'simulator',
      printerPaperWidth: 80,
      printerTarget: '副机模拟打印机',
      generateDemoData: false,
    });

    hostCluster = new LanClusterService(() => hostCtx);
    clientCluster = new LanClusterService(() => clientCtx);
  });

  afterEach(async () => {
    await clientCluster.shutdown();
    await hostCluster.shutdown();
    sessionManager.clear();
    try {
      hostCtx.sqlite.close();
    } catch {
      // ignore
    }
    try {
      clientCtx.sqlite.close();
    } catch {
      // ignore
    }
    closeDatabase();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('完成 UDP 自动发现、密钥鉴权与设备审批、主副双机同时收银库存 100% 一致、断网离线收银与恢复幂等续传全闭环', async () => {
    // ==================== 1. 启动主机局域网服务（动态分配可用端口防测试冲突） ====================
    const hostSecret = 'SPOS-HOST-2026-KEY9';
    await hostCluster.switchMode(
      { mode: 'host', terminalCode: '01', terminalName: '01号主收银台' },
      true,
    );
    const dynamicUdpPort = 28000 + Math.floor(Math.random() * 10000);
    // 使用随机空闲端口启动主机服务
    const startedPorts = await hostCluster.hostServer.start({
      httpPort: 0,
      udpDiscoveryPort: dynamicUdpPort,
      sharedSecret: hostSecret,
      allowClientAdmin: false,
    });
    // 写回真实分配的端口以便验签与查询一致
    await hostCluster.updateHostConfig(
      {
        httpPort: startedPorts.httpPort,
        udpDiscoveryPort: startedPorts.udpPort || dynamicUdpPort,
        sharedSecret: hostSecret,
        allowClientAdmin: false,
      },
      true,
    );
    const actualPorts = hostCluster.hostServer.getActualPorts();
    expect(actualPorts.httpPort).toBeGreaterThan(1024);

    // ==================== 2. 副机 UDP 局域网自动扫描发现主机 ====================
    if (actualPorts.udpPort > 0) {
      const discovered = await clientCluster.discoverHosts({
        udpDiscoveryPort: actualPorts.udpPort,
        timeoutMs: 800,
      });
      expect(discovered.length).toBeGreaterThanOrEqual(1);
      expect(discovered[0]?.storeName).toBe('好邻居多机联调总店');
      expect(discovered[0]?.httpPort).toBe(actualPorts.httpPort);
    }

    // ==================== 3. 副机错误密钥拦截 -> 正确密钥申请 -> 主机店长审批 ====================
    await clientCluster.switchMode(
      { mode: 'client', terminalCode: '02', terminalName: '02号副收银台' },
      true,
    );

    // 3.1 故意填错共享通信密钥 -> 必须被主机 401 拒绝
    const badKeyStatus = await clientCluster.updateClientConfigAndConnect(
      {
        hostIp: '127.0.0.1',
        hostPort: actualPorts.httpPort,
        udpDiscoveryPort: actualPorts.udpPort || dynamicUdpPort,
        sharedSecret: 'WRONG-SECRET-000',
        clientCode: '02',
        clientName: '02号副收银台',
        syncIntervalSec: 60,
      },
      true,
    );
    expect(badKeyStatus.clientState).toBe('rejected');

    // 3.2 填入正确密钥发起接入申请 -> 进入 pending_approval 等待主机店长审批
    const pendingStatus = await clientCluster.updateClientConfigAndConnect(
      {
        hostIp: '127.0.0.1',
        hostPort: actualPorts.httpPort,
        udpDiscoveryPort: actualPorts.udpPort || dynamicUdpPort,
        sharedSecret: hostSecret,
        clientCode: '02',
        clientName: '02号副收银台',
        syncIntervalSec: 60,
      },
      true,
    );
    expect(pendingStatus.clientState).toBe('pending_approval');

    // 未审批前副机本地依然是 0 个商品（无法偷拉主机数据）
    const clientSkuBeforeApprove = clientCtx.db.select().from(schema.productSku).all();
    expect(clientSkuBeforeApprove.length).toBe(0);

    // 主机后台看到 1 台待审批副机 -> 店长点击批准接入！
    const hostStatusWithPending = hostCluster.getRuntimeStatus(true);
    expect(hostStatusWithPending.pendingApprovalCount).toBe(1);
    const peer02 = hostStatusWithPending.peers.find((p) => p.code === '02')!;
    expect(peer02.approved).toBe(false);

    hostCluster.approveOrRevokePeer(
      { terminalId: peer02.id, approved: true, enabled: true },
      true,
    );

    // 3.3 批准后副机同步全店数据并建立 WebSocket 长连接
    const onlineStatus = await clientCluster.syncSnapshotNow();
    expect(onlineStatus.clientState).toBe('online');
    await delay(120); // 等待 WebSocket Upgrade 握手完成
    expect(hostCluster.getRuntimeStatus(true).connectedWsClientCount).toBe(1);

    // 验证副机已完整同步主机的 50 个商品、收银员 1003 与会员 8001！
    const clientSkusAfterSync = clientCtx.db.select().from(schema.productSku).all();
    expect(clientSkusAfterSync.length).toBeGreaterThanOrEqual(50);

    // ==================== 4. 主机 01 与副机 02 同时收银，验证库存 100% 一致 ====================
    const hostAuth = new AuthService(hostCtx);
    const hostProd = new ProductService(hostCtx);
    const hostPos = new PosService(hostCtx, hostCluster);

    const clientAuth = new AuthService(clientCtx);
    const clientProd = new ProductService(clientCtx);
    const clientPos = new PosService(clientCtx, clientCluster);

    // 查询可口可乐初始库存（120 瓶 = 120,000）
    hostAuth.login({ mode: 'password', code: '1001', password: 'owner888' });
    productIndexCache.rebuild(hostCtx);
    const colaHostHit = hostProd.lookupBarcode({ barcode: '6901939621257' }).hit!;
    const initialColaQty = colaHostHit.currentStockQty;
    expect(initialColaQty).toBe(120_000);

    // 4.1 主机 01 结账卖出 3 瓶可乐 -> 主机库存变 117 瓶，并通过 WebSocket 自动实时通知副机！
    const hostLine = hitToLine(colaHostHit, 3000);
    const hostCalc = calculateCart([hostLine], null, { mode: 'none' }, { roundingMode: 'none' });
    const hostOut = hostPos.submitCheckout({
      cart: {
        cartId: generateUuidV7(),
        lines: [hostLine],
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: '主机01收银单',
        updatedAt: Date.now(),
      },
      expectedPayableFen: hostCalc.payableAmountFen,
      payments: [{ payMethod: 'cash', tenderedAmountFen: hostCalc.payableAmountFen }],
    });
    expect(hostOut.orderNo.slice(0, 2)).toBe('01');

    // 等待 WebSocket 实时推送触发副机刷新快照
    await delay(200);

    // 4.2 副机 02 使用从主机同步过来的收银员 1003 登录，同时卖出 5 瓶可乐！
    sessionManager.clear();
    clientAuth.login({ mode: 'password', code: '1003', password: '123456' });
    productIndexCache.rebuild(clientCtx);
    const colaClientHit = clientProd.lookupBarcode({ barcode: '6901939621257' }).hit!;
    // 验证 WebSocket 已让副机感知到主机刚卖了 3 瓶（库存已经是 117,000）！
    expect(colaClientHit.currentStockQty).toBe(117_000);

    const clientLine1 = hitToLine(colaClientHit, 5000);
    const clientCalc1 = calculateCart(
      [clientLine1],
      null,
      { mode: 'none' },
      { roundingMode: 'none' },
    );
    const clientOut1 = clientPos.submitCheckout({
      cart: {
        cartId: generateUuidV7(),
        lines: [clientLine1],
        member: null,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: '副机02在线收银单',
        updatedAt: Date.now(),
      },
      expectedPayableFen: clientCalc1.payableAmountFen,
      payments: [{ payMethod: 'wechat', tenderedAmountFen: clientCalc1.payableAmountFen }],
    });
    // 副机订单号前 2 位内嵌 02 机号，与主机 01 天然不冲突！
    expect(clientOut1.orderNo.slice(0, 2)).toBe('02');

    // 等待副机异步直传主机完成
    await delay(200);

    const hostInvAfterOnline = hostCtx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHostHit.skuId))
      .get()!;
    const clientInvAfterOnline = clientCtx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHostHit.skuId))
      .get()!;

    // 120 - 3(主机) - 5(副机) = 112 瓶 (112,000)，主副两台收银机库存 100% 一致！
    expect(hostInvAfterOnline.qty).toBe(112_000);
    expect(clientInvAfterOnline.qty).toBe(112_000);
    expect(clientCluster.getRuntimeStatus(true).pendingOutboxCount).toBe(0);

    // ==================== 5. 模拟主机断网掉线 -> 副机自动转临时离线收银 -> 主机恢复后防重补传 ====================
    await hostCluster.shutdown();
    expect(hostCluster.hostServer.isListening()).toBe(false);

    // 副机在断网期间连续结账 2 笔订单（4 瓶可乐 + 6 瓶可乐，绑定会员 8001）
    const vipOnClient = clientPos.searchMember({ keyword: '8001' })[0]!;
    expect(vipOnClient).toBeDefined();

    const offlineOrderIds: string[] = [];
    for (const qtyMilli of [4000, 6000]) {
      const offLine = hitToLine(colaClientHit, qtyMilli);
      const offCalc = calculateCart(
        [offLine],
        vipOnClient,
        { mode: 'none' },
        { roundingMode: 'none' },
      );
      const cartId = generateUuidV7();
      offlineOrderIds.push(cartId);

      const offSnap: CartSnapshot = {
        cartId,
        lines: [offLine],
        member: vipOnClient,
        orderAdjustment: { mode: 'none' },
        isPractice: false,
        remark: '断网临时离线收银单',
        updatedAt: Date.now(),
      };
      const offOut = clientPos.submitCheckout({
        cart: offSnap,
        expectedPayableFen: offCalc.payableAmountFen,
        payments: [{ payMethod: 'cash', tenderedAmountFen: offCalc.payableAmountFen }],
      });
      expect(offOut.orderNo).toHaveLength(15);
    }

    // 等待异步上传尝试失败并自动切换为 offline_degraded 离线降级状态
    await delay(250);
    const degradedStatus = clientCluster.getRuntimeStatus(true);
    expect(degradedStatus.clientState).toBe('offline_degraded');
    expect(degradedStatus.pendingOutboxCount).toBe(2);

    // 主机重新开机恢复监听同一端口！
    await hostCluster.hostServer.start({
      httpPort: actualPorts.httpPort,
      udpDiscoveryPort: 0,
      sharedSecret: hostSecret,
      allowClientAdmin: false,
    });

    // 副机执行恢复重连与离线队列自动补传
    const recoveredStatus = await clientCluster.syncSnapshotNow();
    expect(recoveredStatus.clientState).toBe('online');
    expect(recoveredStatus.pendingOutboxCount).toBe(0);

    // 验证主机库存精准扣减：112 - 4 - 6 = 102 瓶 (102,000)，且副机同步后也是 102,000！
    const hostInvFinal = hostCtx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHostHit.skuId))
      .get()!;
    const clientInvFinal = clientCtx.db
      .select()
      .from(schema.inventory)
      .where(eq(schema.inventory.skuId, colaHostHit.skuId))
      .get()!;
    expect(hostInvFinal.qty).toBe(102_000);
    expect(clientInvFinal.qty).toBe(102_000);

    // 验证离线补传订单在主机中准确标记了 source = 'offline_upload'
    const uploadedOrderRow = hostCtx.db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, offlineOrderIds[0]!))
      .get()!;
    expect(uploadedOrderRow.source).toBe('offline_upload');

    // 验证 UUIDv7 严格防重：把刚才已同步的 sync_outbox 强行改回 'pending' 再重传一次，主机绝不重复扣减库存！
    clientCtx.db
      .update(schema.syncOutbox)
      .set({ status: 'pending' })
      .where(eq(schema.syncOutbox.entityId, offlineOrderIds[0]!))
      .run();
    const dupFlush = await clientCluster.flushOutboxNow();
    expect(dupFlush.uploadedCount).toBe(1);
    expect(
      hostCtx.db
        .select()
        .from(schema.inventory)
        .where(eq(schema.inventory.skuId, colaHostHit.skuId))
        .get()!.qty,
    ).toBe(102_000);

    // 验证主机 13 张报表的 5 重账实交叉核对（含主机订单 + 副机在线订单 + 副机离线补传订单）依然 100% 零分差全绿通过！
    sessionManager.clear();
    hostAuth.login({ mode: 'password', code: '1001', password: 'owner888' });
    const crossCheck = new ReportService(hostCtx).getCrossCheck({
      startDate: '2020-01-01',
      endDate: '2099-12-31',
      cashierId: null,
      terminalId: null,
      categoryId: null,
    });
    expect(crossCheck.allMatched).toBe(true);
  });
});
