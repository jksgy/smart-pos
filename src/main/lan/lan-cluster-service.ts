/**
 * 第 10 阶段：局域网一主多副多机协同统一管理服务（LanClusterService）
 *
 * 既支持主进程全局单例（供 Electron 应用生命周期与 IPC 调用），
 * 也支持在自动化集成测试中为 Host 与 Client 创建两个完全隔离的实例进行真实 TCP/WebSocket/UDP 联调测试！
 */

import { and, desc, eq } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import {
  DEFAULT_LAN_CLIENT_CONFIG,
  DEFAULT_LAN_HOST_CONFIG,
  DiscoveredLanHostDTO,
  LanClientConfig,
  LanClientPeerDTO,
  LanHostConfig,
  LanOrderUploadPayload,
  LanRuntimeStatusDTO,
  SyncOutboxItemDTO,
} from '@shared/types/lan';
import type {
  ApproveLanPeerInput,
  DiscoverLanHostsInput,
  SwitchTerminalModeInput,
  UpdateLanClientConfigInput,
  UpdateLanHostConfigInput,
} from '@shared/validation/lan-schemas';
import { sessionManager } from '../app/session-manager';
import { DbContext, getDbContext } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import { OrgRepository } from '../db/repositories/org-repo';
import * as schema from '../db/schema';
import { LanClientAgent } from './lan-client-agent';
import {
  generateDeviceFingerprint,
  generateLanSharedSecret,
  listLocalLanIpv4Addresses,
} from './lan-crypto';
import { discoverLanHostsViaUdp, LanHostServer } from './lan-host-server';

const KEY_LAN_HOST = 'lan.host_config';
const KEY_LAN_CLIENT = 'lan.client_config';

export class LanClusterService {
  readonly hostServer: LanHostServer;
  readonly clientAgent: LanClientAgent;

  constructor(private readonly getCtxFn: () => DbContext = () => getDbContext()) {
    this.hostServer = new LanHostServer(
      () => this.getCtxFn(),
      () => this.readHostConfig(),
    );
    this.clientAgent = new LanClientAgent(
      () => this.getCtxFn(),
      () => this.readClientConfig(),
    );
  }

  private readJsonSetting<T>(key: string): Partial<T> | null {
    const ctx = this.getCtxFn();
    const row = ctx.db
      .select()
      .from(schema.systemSetting)
      .where(
        and(eq(schema.systemSetting.key, key), eq(schema.systemSetting.scopeTerminalId, 0)),
      )
      .get();
    if (!row) return null;
    try {
      return JSON.parse(row.value) as Partial<T>;
    } catch {
      return null;
    }
  }

  private writeJsonSetting(key: string, value: unknown, operatorId: number | null): void {
    const ctx = this.getCtxFn();
    const now = Date.now();
    ctx.db
      .insert(schema.systemSetting)
      .values({
        key,
        scopeTerminalId: 0,
        value: JSON.stringify(value),
        updatedBy: operatorId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
        set: {
          value: JSON.stringify(value),
          updatedBy: operatorId,
          updatedAt: now,
        },
      })
      .run();
  }

  /** 读取主机配置（首次自动生成持久化高熵共享密钥） */
  readHostConfig(): LanHostConfig {
    const saved = this.readJsonSetting<LanHostConfig>(KEY_LAN_HOST);
    if (saved && saved.sharedSecret) {
      return {
        httpPort: saved.httpPort ?? DEFAULT_LAN_HOST_CONFIG.httpPort,
        udpDiscoveryPort: saved.udpDiscoveryPort ?? DEFAULT_LAN_HOST_CONFIG.udpDiscoveryPort,
        sharedSecret: saved.sharedSecret,
        allowClientAdmin: saved.allowClientAdmin ?? false,
      };
    }
    const generated: LanHostConfig = {
      ...DEFAULT_LAN_HOST_CONFIG,
      sharedSecret: generateLanSharedSecret(),
    };
    this.writeJsonSetting(KEY_LAN_HOST, generated, null);
    return generated;
  }

  /** 读取副机配置（首次自动生成持久化唯一设备指纹） */
  readClientConfig(): LanClientConfig {
    const ctx = this.getCtxFn();
    const primary = new OrgRepository(ctx.db).getPrimaryTerminal();
    const saved = this.readJsonSetting<LanClientConfig>(KEY_LAN_CLIENT);

    const fingerprint = saved?.deviceFingerprint || generateDeviceFingerprint();
    const result: LanClientConfig = {
      hostIp: saved?.hostIp ?? DEFAULT_LAN_CLIENT_CONFIG.hostIp,
      hostPort: saved?.hostPort ?? DEFAULT_LAN_CLIENT_CONFIG.hostPort,
      udpDiscoveryPort: saved?.udpDiscoveryPort ?? DEFAULT_LAN_CLIENT_CONFIG.udpDiscoveryPort,
      sharedSecret: saved?.sharedSecret ?? '',
      clientCode:
        saved?.clientCode ??
        (primary && primary.code !== '01' ? primary.code : DEFAULT_LAN_CLIENT_CONFIG.clientCode),
      clientName:
        saved?.clientName ??
        (primary && primary.mode === 'client' ? primary.name : DEFAULT_LAN_CLIENT_CONFIG.clientName),
      deviceFingerprint: fingerprint,
      syncIntervalSec: saved?.syncIntervalSec ?? DEFAULT_LAN_CLIENT_CONFIG.syncIntervalSec,
    };

    if (!saved?.deviceFingerprint) {
      this.writeJsonSetting(KEY_LAN_CLIENT, result, null);
    }
    return result;
  }

  /** 应用启动时根据本机当前终端模式（standalone / host / client）自动挂载主机或副机守护服务 */
  async bootByCurrentMode(): Promise<void> {
    await this.shutdown();
    const ctx = this.getCtxFn();
    const primary = new OrgRepository(ctx.db).getPrimaryTerminal();
    if (!primary) return;

    if (primary.mode === 'host') {
      await this.hostServer.start(this.readHostConfig());
    } else if (primary.mode === 'client') {
      await this.clientAgent.start();
    }
  }

  /** 应用退出或切换模式时安全停止所有网络监听与定时器 */
  async shutdown(): Promise<void> {
    this.clientAgent.stop();
    await this.hostServer.stop();
  }

  /** 获取前后台实时展示的完整局域网运行状态 */
  getRuntimeStatus(skipAuth = false): LanRuntimeStatusDTO {
    if (!skipAuth) {
      sessionManager.requireActiveSession();
    }
    const ctx = this.getCtxFn();
    const orgRepo = new OrgRepository(ctx.db);
    const primary = orgRepo.getPrimaryTerminal();
    const mode = primary?.mode ?? 'standalone';
    const hostConfig = this.readHostConfig();
    const clientConfig = this.readClientConfig();

    // 查询全部已登记副机（排除本机主终端）
    const wsConnectedSet = new Set(this.hostServer.getConnectedWsCodes());
    const now = Date.now();
    const allTerminals = ctx.db
      .select()
      .from(schema.posTerminal)
      .orderBy(schema.posTerminal.id)
      .all();

    const peers: LanClientPeerDTO[] = allTerminals
      .filter((t) => !primary || t.id !== primary.id)
      .map((t) => {
        const wsOn = wsConnectedSet.has(t.code.toUpperCase());
        const recentHeartbeat = Boolean(t.lastSeenAt && now - t.lastSeenAt <= 45_000);
        return {
          id: t.id,
          code: t.code,
          name: t.name,
          mode: t.mode as LanClientPeerDTO['mode'],
          deviceFingerprint: t.deviceFingerprint,
          approved: t.approved === 1,
          status: t.status,
          lastSeenAt: t.lastSeenAt,
          isOnline: wsOn || recentHeartbeat,
          wsConnected: wsOn,
        };
      });

    const pendingApprovalCount = peers.filter((p) => !p.approved && p.status === 1).length;

    // 统计副机离线队列
    const pendingRow = ctx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'pending'")
      .get() as { cnt: number };
    const failedRow = ctx.sqlite
      .prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status = 'failed'")
      .get() as { cnt: number };

    const outboxRows = ctx.db
      .select()
      .from(schema.syncOutbox)
      .orderBy(desc(schema.syncOutbox.id))
      .limit(20)
      .all();

    const recentOutboxItems: SyncOutboxItemDTO[] = outboxRows.map((r) => {
      let orderNo = r.entityId;
      let payableAmountFen = 0;
      try {
        const p = JSON.parse(r.payload) as Partial<LanOrderUploadPayload>;
        if (p.orderNo) orderNo = p.orderNo;
        if (typeof p.payableAmount === 'number') payableAmountFen = p.payableAmount;
      } catch {
        // ignore
      }
      return {
        id: r.id,
        entityType: r.entityType,
        entityId: r.entityId,
        orderNo,
        payableAmountFen,
        status: (r.status === 'synced'
          ? 'synced'
          : r.status === 'failed'
            ? 'failed'
            : 'pending') as SyncOutboxItemDTO['status'],
        retries: r.retries,
        lastError: r.lastError,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    const clientInfo = this.clientAgent.getRuntimeInfo();

    return {
      mode,
      terminalCode: primary?.code ?? '01',
      terminalName: primary?.name ?? '01号收银机',
      localIpv4List: listLocalLanIpv4Addresses(),
      hostServerListening: this.hostServer.isListening(),
      hostConfig,
      connectedWsClientCount: wsConnectedSet.size,
      pendingApprovalCount,
      peers,
      clientConfig,
      clientState: clientInfo.clientState,
      clientStateMessage: clientInfo.clientStateMessage,
      wsRealtimeConnected: clientInfo.wsRealtimeConnected,
      hostAllowClientAdmin: clientInfo.hostAllowClientAdmin,
      lastSyncAt: clientInfo.lastSyncAt,
      pendingOutboxCount: pendingRow.cnt,
      failedOutboxCount: failedRow.cnt,
      recentOutboxItems,
    };
  }

  /** 切换本机运行模式：纯单机 standalone / 主机 host / 副机 client */
  async switchMode(
    input: SwitchTerminalModeInput,
    skipAuth = false,
  ): Promise<LanRuntimeStatusDTO> {
    let operatorId = 1;
    if (!skipAuth) {
      const { session } = sessionManager.requirePermission('setting.terminal.manage');
      operatorId = session.employee.id;
    }

    const ctx = this.getCtxFn();
    const orgRepo = new OrgRepository(ctx.db);
    const updatedTerm = orgRepo.upsertPrimaryTerminal({
      code: input.terminalCode.toUpperCase(),
      name: input.terminalName,
      mode: input.mode,
    });
    sessionManager.refreshContext({ terminal: updatedTerm });

    if (input.mode === 'client') {
      const curClient = this.readClientConfig();
      this.writeJsonSetting(
        KEY_LAN_CLIENT,
        {
          ...curClient,
          clientCode: updatedTerm.code,
          clientName: updatedTerm.name,
        },
        operatorId,
      );
    }

    const auditRepo = new AuditRepository(ctx.db);
    auditRepo.insert({
      action: 'lan.mode.switch',
      module: 'setting',
      targetType: 'pos_terminal',
      targetId: updatedTerm.code,
      afterValue: input,
      operatorId,
      terminalId: updatedTerm.id,
    });

    await this.bootByCurrentMode();
    return this.getRuntimeStatus(true);
  }

  /** 更新主机端口、共享通信密钥与副机后台管理授权策略（若当前在 host 模式自动热重启服务） */
  async updateHostConfig(
    input: UpdateLanHostConfigInput,
    skipAuth = false,
  ): Promise<LanRuntimeStatusDTO> {
    let operatorId = 1;
    if (!skipAuth) {
      const { session } = sessionManager.requirePermission('setting.terminal.manage');
      operatorId = session.employee.id;
    }
    this.writeJsonSetting(KEY_LAN_HOST, input, operatorId);

    const ctx = this.getCtxFn();
    const primary = new OrgRepository(ctx.db).getPrimaryTerminal();
    if (primary?.mode === 'host') {
      await this.hostServer.start(input);
    }
    return this.getRuntimeStatus(true);
  }

  /** 重新生成高强度随机共享通信密钥 */
  async regenerateSharedSecret(): Promise<{ sharedSecret: string }> {
    const { session } = sessionManager.requirePermission('setting.terminal.manage');
    const cur = this.readHostConfig();
    const nextSecret = generateLanSharedSecret();
    const nextCfg: LanHostConfig = { ...cur, sharedSecret: nextSecret };
    this.writeJsonSetting(KEY_LAN_HOST, nextCfg, session.employee.id);

    const primary = new OrgRepository(this.getCtxFn().db).getPrimaryTerminal();
    if (primary?.mode === 'host') {
      await this.hostServer.start(nextCfg);
    }
    return { sharedSecret: nextSecret };
  }

  /** 主机管理员审批/吊销副机接入授权 */
  approveOrRevokePeer(input: ApproveLanPeerInput, skipAuth = false): LanRuntimeStatusDTO {
    let operatorId = 1;
    if (!skipAuth) {
      const { session } = sessionManager.requirePermission('setting.terminal.manage');
      operatorId = session.employee.id;
    }

    const ctx = this.getCtxFn();
    const peer = ctx.db
      .select()
      .from(schema.posTerminal)
      .where(eq(schema.posTerminal.id, input.terminalId))
      .get();

    if (!peer) {
      throw new AppError({ code: 'NOT_FOUND', message: '未找到对应的副机设备记录' });
    }

    const now = Date.now();
    ctx.db
      .update(schema.posTerminal)
      .set({
        approved: input.approved ? 1 : 0,
        approvedBy: input.approved ? operatorId : null,
        status: input.enabled ? 1 : 0,
        updatedAt: now,
      })
      .where(eq(schema.posTerminal.id, peer.id))
      .run();

    if (!input.approved || !input.enabled) {
      this.hostServer.disconnectPeerWs(peer.code);
    }

    const auditRepo = new AuditRepository(ctx.db);
    auditRepo.insert({
      action: input.approved ? 'lan.peer.approve' : 'lan.peer.revoke',
      module: 'setting',
      targetType: 'pos_terminal',
      targetId: peer.code,
      afterValue: input,
      operatorId,
    });

    return this.getRuntimeStatus(true);
  }

  /** 保存副机连接参数并立即发起注册/同步 */
  async updateClientConfigAndConnect(
    input: UpdateLanClientConfigInput,
    skipAuth = false,
  ): Promise<LanRuntimeStatusDTO> {
    let operatorId = 1;
    if (!skipAuth) {
      const { session } = sessionManager.requirePermission('setting.terminal.manage');
      operatorId = session.employee.id;
    }

    const prev = this.readClientConfig();
    const nextCfg: LanClientConfig = {
      ...prev,
      hostIp: input.hostIp,
      hostPort: input.hostPort,
      udpDiscoveryPort: input.udpDiscoveryPort,
      sharedSecret: input.sharedSecret,
      clientCode: input.clientCode.toUpperCase(),
      clientName: input.clientName,
      syncIntervalSec: input.syncIntervalSec,
    };
    this.writeJsonSetting(KEY_LAN_CLIENT, nextCfg, operatorId);

    // 同步更新副机本机终端机号与名称（确保副机生成的订单号前缀与 clientCode 一致！）
    const ctx = this.getCtxFn();
    const orgRepo = new OrgRepository(ctx.db);
    const primary = orgRepo.getPrimaryTerminal();
    const nextMode = primary?.mode === 'client' ? 'client' : 'client';
    const updatedTerm = orgRepo.upsertPrimaryTerminal({
      code: nextCfg.clientCode,
      name: nextCfg.clientName,
      mode: nextMode,
    });
    sessionManager.refreshContext({ terminal: updatedTerm });

    await this.clientAgent.start();
    return this.getRuntimeStatus(true);
  }

  /** 扫描局域网内在线的收银主机 */
  async discoverHosts(input: DiscoverLanHostsInput): Promise<DiscoveredLanHostDTO[]> {
    return discoverLanHostsViaUdp({
      udpDiscoveryPort: input.udpDiscoveryPort,
      timeoutMs: input.timeoutMs,
    });
  }

  /** 手动立即从主机拉取全店共享数据快照 */
  async syncSnapshotNow(): Promise<LanRuntimeStatusDTO> {
    await this.clientAgent.registerAndSyncCycle();
    return this.getRuntimeStatus(true);
  }

  /** 手动立即补传副机本地离线待传订单队列 */
  async flushOutboxNow(): Promise<{
    uploadedCount: number;
    remainingCount: number;
    status: LanRuntimeStatusDTO;
  }> {
    const res = await this.clientAgent.flushOutbox();
    return {
      ...res,
      status: this.getRuntimeStatus(true),
    };
  }

  /**
   * 副机在结账事务内将刚生成的订单原子写入本地 sync_outbox 队列（保障断电不丢待传单）
   */
  enqueueOrderInTx(txCtx: DbContext, payload: LanOrderUploadPayload): void {
    const now = Date.now();
    txCtx.db
      .insert(schema.syncOutbox)
      .values({
        entityType: 'sales_order',
        entityId: payload.orderId,
        payload: JSON.stringify(payload),
        status: 'pending',
        retries: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
  }

  /**
   * 当主机发生商品/库存/会员/促销修改或结账，或副机刚完成一笔结账时触发实时网络联动
   */
  notifyLocalBusinessCommitted(reason: string): void {
    try {
      const ctx = this.getCtxFn();
      const primary = new OrgRepository(ctx.db).getPrimaryTerminal();
      if (!primary) return;

      if (primary.mode === 'host') {
        this.hostServer.broadcastSyncSignal(reason);
      } else if (primary.mode === 'client') {
        void this.clientAgent.flushOutbox();
      }
    } catch {
      // 忽略单机测试或未就绪时的通知
    }
  }
}

/** 主进程全局局域网多机集群调度单例 */
export const lanClusterManager = new LanClusterService();
