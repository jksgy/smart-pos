/**
 * 第 10 阶段：局域网副机（Client）同步代理、原生 WebSocket 实时监听、断网离线收银降级与自动补传引擎
 */

import crypto from 'crypto';
import http from 'http';
import net from 'net';
import { asc, eq, inArray } from 'drizzle-orm';
import type {
  LanBootstrapSnapshotDTO,
  LanClientConfig,
  LanClientConnectionState,
  LanOrderUploadPayload,
  LanOrderUploadResponseDTO,
} from '@shared/types/lan';
import { DbContext } from '../db/client';
import { OrgRepository } from '../db/repositories/org-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { productIndexCache } from '../services/product-index-cache';
import { logger } from '../utils/logger';
import { buildLanSignedHeaders } from './lan-crypto';

/** 发起带 HMAC-SHA256 签名的原生 HTTP JSON 请求（内置超时控制，零外部依赖） */
function requestLanHostJson<T>(params: {
  config: LanClientConfig;
  method: 'GET' | 'POST';
  pathWithQuery: string;
  bodyObj?: unknown;
  timeoutMs?: number;
}): Promise<{ statusCode: number; data: T }> {
  return new Promise((resolve, reject) => {
    const bodyText = params.bodyObj !== undefined ? JSON.stringify(params.bodyObj) : '';
    const signedHeaders = buildLanSignedHeaders({
      sharedSecret: params.config.sharedSecret,
      method: params.method,
      pathWithQuery: params.pathWithQuery,
      clientCode: params.config.clientCode,
      deviceId: params.config.deviceFingerprint,
      bodyText,
    });

    const headers: Record<string, string | number> = {
      ...signedHeaders,
      Accept: 'application/json',
    };
    if (bodyText) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(bodyText, 'utf-8');
    }

    const req = http.request(
      {
        host: params.config.hostIp,
        port: params.config.hostPort,
        method: params.method,
        path: params.pathWithQuery,
        headers,
        timeout: params.timeoutMs ?? 3500,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf-8');
          try {
            const parsed = (raw ? JSON.parse(raw) : {}) as T;
            resolve({ statusCode: res.statusCode ?? 500, data: parsed });
          } catch {
            reject(new Error(`主机响应不是有效 JSON (HTTP ${res.statusCode})`));
          }
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('连接收银主机超时'));
    });
    req.on('error', reject);

    if (bodyText) {
      req.write(bodyText);
    }
    req.end();
  });
}

/** 解析服务端发来的无掩码 RFC 6455 WebSocket 文本帧负载 */
function decodeServerWsTextFrames(buf: Buffer): string[] {
  const messages: string[] = [];
  let offset = 0;

  while (offset + 2 <= buf.length) {
    const byte0 = buf[offset] ?? 0;
    const byte1 = buf[offset + 1] ?? 0;
    const opcode = byte0 & 0x0f;
    let payloadLen = byte1 & 0x7f;
    let headerLen = 2;

    if (payloadLen === 126) {
      if (offset + 4 > buf.length) break;
      payloadLen = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (payloadLen === 127) {
      if (offset + 10 > buf.length) break;
      payloadLen = Number(buf.readBigUInt64BE(offset + 2));
      headerLen = 10;
    }

    if (offset + headerLen + payloadLen > buf.length) break;
    if (opcode === 0x01) {
      messages.push(buf.subarray(offset + headerLen, offset + headerLen + payloadLen).toString('utf-8'));
    }
    offset += headerLen + payloadLen;
  }

  return messages;
}

/** 将表格行字典安全批量 Upsert 到副机本地 SQLite 表中 */
function replaceRowsIntoTable(
  ctx: DbContext,
  tableName: string,
  rows: Array<Record<string, unknown>>,
  clearFirst: boolean,
): void {
  if (clearFirst) {
    ctx.sqlite.prepare(`DELETE FROM "${tableName}"`).run();
  }
  if (rows.length === 0) return;

  const cols = Object.keys(rows[0]!);
  if (cols.length === 0) return;
  const quotedCols = cols.map((c) => `"${c}"`).join(', ');
  const placeholders = cols.map(() => '?').join(', ');
  const stmt = ctx.sqlite.prepare(
    `INSERT OR REPLACE INTO "${tableName}" (${quotedCols}) VALUES (${placeholders})`,
  );

  for (const r of rows) {
    const vals = cols.map((c) => {
      const v = r[c];
      return v === undefined ? null : v;
    });
    stmt.run(...vals);
  }
}

export class LanClientAgent {
  private state: LanClientConnectionState = 'disabled';
  private stateMessage = '未启用副机模式';
  private hostAllowClientAdmin = false;
  private lastSyncAt: number | null = null;
  private wsSocket: net.Socket | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private wsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;
  private active = false;

  constructor(
    private readonly getCtx: () => DbContext,
    private readonly getConfig: () => LanClientConfig,
  ) {}

  getRuntimeInfo(): {
    clientState: LanClientConnectionState;
    clientStateMessage: string;
    wsRealtimeConnected: boolean;
    hostAllowClientAdmin: boolean;
    lastSyncAt: number | null;
  } {
    return {
      clientState: this.state,
      clientStateMessage: this.stateMessage,
      wsRealtimeConnected: Boolean(this.wsSocket && !this.wsSocket.destroyed),
      hostAllowClientAdmin: this.hostAllowClientAdmin,
      lastSyncAt: this.lastSyncAt,
    };
  }

  /** 启动副机自动连接、快照同步、离线队列补传与定时心跳守护 */
  async start(): Promise<void> {
    this.stop();
    this.active = true;
    const cfg = this.getConfig();

    if (!cfg.hostIp || !cfg.sharedSecret) {
      this.state = 'unconfigured';
      this.stateMessage = '请先填写主机 IP 地址与共享通信密钥';
      return;
    }

    await this.registerAndSyncCycle();

    const intervalMs = Math.max(5000, cfg.syncIntervalSec * 1000);
    this.pollTimer = setInterval(() => {
      if (!this.active) return;
      void this.registerAndSyncCycle();
    }, intervalMs);
  }

  /** 停止副机后台同步与 WebSocket 连接 */
  stop(): void {
    this.active = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.wsDebounceTimer) {
      clearTimeout(this.wsDebounceTimer);
      this.wsDebounceTimer = null;
    }
    if (this.wsSocket) {
      try {
        this.wsSocket.destroy();
      } catch {
        // ignore
      }
      this.wsSocket = null;
    }
    this.state = 'disabled';
    this.stateMessage = '未处于副机联机模式';
  }

  /** 向主机发起设备注册/心跳探测，已批准时自动先补传离线订单再拉取最新全店快照并建立 WebSocket */
  async registerAndSyncCycle(): Promise<{
    state: LanClientConnectionState;
    message: string;
    syncedOrdersCount: number;
  }> {
    const cfg = this.getConfig();
    if (!cfg.hostIp || !cfg.sharedSecret) {
      this.state = 'unconfigured';
      this.stateMessage = '尚未配置主机连接信息';
      return { state: this.state, message: this.stateMessage, syncedOrdersCount: 0 };
    }

    try {
      const regRes = await requestLanHostJson<{
        ok: boolean;
        approved?: boolean;
        status?: number;
        allowClientAdmin?: boolean;
        message?: string;
        error?: string;
      }>({
        config: cfg,
        method: 'POST',
        pathWithQuery: '/api/lan/register',
        bodyObj: { clientName: cfg.clientName },
      });

      if (regRes.statusCode === 401 || regRes.statusCode === 400 || !regRes.data.ok) {
        this.state = 'rejected';
        this.stateMessage = regRes.data.error ?? '共享通信密钥不正确或机号与主机冲突';
        this.closeWs();
        return { state: this.state, message: this.stateMessage, syncedOrdersCount: 0 };
      }

      this.hostAllowClientAdmin = Boolean(regRes.data.allowClientAdmin);

      if (regRes.data.status === 0) {
        this.state = 'rejected';
        this.stateMessage = '本副机已被主机管理员停用';
        this.closeWs();
        return { state: this.state, message: this.stateMessage, syncedOrdersCount: 0 };
      }

      if (!regRes.data.approved) {
        this.state = 'pending_approval';
        this.stateMessage =
          regRes.data.message ?? '已连接主机，正在等待主机管理员批准设备接入';
        this.closeWs();
        return { state: this.state, message: this.stateMessage, syncedOrdersCount: 0 };
      }

      // 已批准：1) 先将本地离线队列中的待传订单全部补传给主机 -> 2) 再拉取最新权威库存与商品快照 -> 3) 确保 WebSocket 在线
      const flushed = await this.flushOutbox();
      await this.pullSnapshot();
      this.ensureWebSocketConnected();

      this.state = 'online';
      this.stateMessage = '已连接收银主机 · 商品与库存实时同步中';
      return {
        state: this.state,
        message: this.stateMessage,
        syncedOrdersCount: flushed.uploadedCount,
      };
    } catch (err) {
      // 主机不可达（断网、路由器掉电或主机关机）-> 自动平滑降级进入“临时离线收银模式”！
      this.closeWs();
      this.state = 'offline_degraded';
      this.stateMessage = `主机暂时无法连接（${err instanceof Error ? err.message : '网络中断'}），已自动进入【临时离线收银模式】：使用本地缓存商品正常收银，主机恢复后自动上传订单`;
      return { state: this.state, message: this.stateMessage, syncedOrdersCount: 0 };
    }
  }

  /** 从主机拉取最新全店共享数据快照并写入副机本地缓存库 */
  async pullSnapshot(): Promise<{ snapshotAt: number }> {
    if (this.syncing) {
      return { snapshotAt: this.lastSyncAt ?? Date.now() };
    }
    this.syncing = true;
    try {
      const cfg = this.getConfig();
      const res = await requestLanHostJson<{
        ok: boolean;
        data?: LanBootstrapSnapshotDTO;
        error?: string;
      }>({
        config: cfg,
        method: 'GET',
        pathWithQuery: '/api/lan/bootstrap-snapshot',
        timeoutMs: 8000,
      });

      if (res.statusCode !== 200 || !res.data.ok || !res.data.data) {
        throw new Error(res.data.error ?? `拉取主机数据快照失败 (HTTP ${res.statusCode})`);
      }

      const snap = res.data.data;
      this.hostAllowClientAdmin = snap.allowClientAdmin;
      const ctx = this.getCtx();
      this.applySnapshotToLocalDb(ctx, snap);
      this.lastSyncAt = snap.snapshotAt;
      this.state = 'online';
      this.stateMessage = '已连接收银主机 · 商品与库存实时同步中';
      return { snapshotAt: snap.snapshotAt };
    } finally {
      this.syncing = false;
    }
  }

  /** 将副机本地 sync_outbox 中的待上传订单实时或批量续传至主机 */
  async flushOutbox(): Promise<{ uploadedCount: number; remainingCount: number }> {
    const ctx = this.getCtx();
    const cfg = this.getConfig();

    const pendingRows = ctx.db
      .select()
      .from(schema.syncOutbox)
      .where(inArray(schema.syncOutbox.status, ['pending', 'failed']))
      .orderBy(asc(schema.syncOutbox.id))
      .limit(50)
      .all();

    if (pendingRows.length === 0) {
      return { uploadedCount: 0, remainingCount: 0 };
    }

    const payloads: LanOrderUploadPayload[] = [];
    for (const row of pendingRows) {
      const parsed = JSON.parse(row.payload) as LanOrderUploadPayload;
      payloads.push({
        ...parsed,
        isOfflineUpload: parsed.isOfflineUpload || row.retries > 0 || this.state === 'offline_degraded',
      });
    }

    try {
      const res = await requestLanHostJson<{
        ok: boolean;
        results?: LanOrderUploadResponseDTO[];
        error?: string;
      }>({
        config: cfg,
        method: 'POST',
        pathWithQuery: '/api/lan/orders/upload',
        bodyObj: { orders: payloads },
        timeoutMs: 8000,
      });

      if (res.statusCode !== 200 || !res.data.ok || !res.data.results) {
        throw new Error(res.data.error ?? `订单同步至主机失败 (HTTP ${res.statusCode})`);
      }

      const now = Date.now();
      const acceptedSet = new Set(res.data.results.filter((r) => r.accepted).map((r) => r.orderId));

      const markTx = ctx.sqlite.transaction(() => {
        for (const row of pendingRows) {
          if (acceptedSet.has(row.entityId)) {
            ctx.db
              .update(schema.syncOutbox)
              .set({ status: 'synced', lastError: null, updatedAt: now })
              .where(eq(schema.syncOutbox.id, row.id))
              .run();
          }
        }

        // 立即用主机返回的最新权威库存刷新副机本地库存快照
        for (const r of res.data.results ?? []) {
          for (const st of r.updatedStocks) {
            ctx.db
              .insert(schema.inventory)
              .values({
                skuId: st.skuId,
                qty: st.qty,
                costAmount: st.costAmount,
                frozen: 0,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: schema.inventory.skuId,
                set: {
                  qty: st.qty,
                  costAmount: st.costAmount,
                  updatedAt: now,
                },
              })
              .run();
          }
        }
      });
      markTx();
      productIndexCache.rebuild(ctx);

      this.state = 'online';
      this.stateMessage = '已连接收银主机 · 商品与库存实时同步中';

      const remainRow = ctx.sqlite
        .prepare(
          "SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('pending', 'failed')",
        )
        .get() as { cnt: number };

      return {
        uploadedCount: acceptedSet.size,
        remainingCount: remainRow.cnt,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const now = Date.now();
      for (const row of pendingRows) {
        ctx.db
          .update(schema.syncOutbox)
          .set({
            status: 'pending',
            retries: row.retries + 1,
            lastError: errMsg,
            updatedAt: now,
          })
          .where(eq(schema.syncOutbox.id, row.id))
          .run();
      }
      this.closeWs();
      this.state = 'offline_degraded';
      this.stateMessage = `主机连接中断，订单已安全存入副机本地离线队列，主机恢复后将自动续传`;

      const remainRow = ctx.sqlite
        .prepare(
          "SELECT COUNT(*) AS cnt FROM sync_outbox WHERE status IN ('pending', 'failed')",
        )
        .get() as { cnt: number };

      return { uploadedCount: 0, remainingCount: remainRow.cnt };
    }
  }

  private closeWs(): void {
    if (this.wsSocket) {
      try {
        this.wsSocket.destroy();
      } catch {
        // ignore
      }
      this.wsSocket = null;
    }
  }

  private ensureWebSocketConnected(): void {
    if (!this.active) return;
    if (this.wsSocket && !this.wsSocket.destroyed) return;

    const cfg = this.getConfig();
    const wsPath = '/ws';
    const wsKey = crypto.randomBytes(16).toString('base64');
    const signed = buildLanSignedHeaders({
      sharedSecret: cfg.sharedSecret,
      method: 'GET',
      pathWithQuery: wsPath,
      clientCode: cfg.clientCode,
      deviceId: cfg.deviceFingerprint,
      bodyText: '',
    });

    const req = http.request({
      host: cfg.hostIp,
      port: cfg.hostPort,
      method: 'GET',
      path: wsPath,
      headers: {
        ...signed,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
      },
      timeout: 3500,
    });

    req.on('upgrade', (_res, socket) => {
      if (!this.active) {
        socket.destroy();
        return;
      }
      this.wsSocket = socket as net.Socket;
      this.wsSocket.setNoDelay(true);

      this.wsSocket.on('data', (buf: Buffer) => {
        const texts = decodeServerWsTextFrames(buf);
        if (texts.length > 0) {
          if (this.wsDebounceTimer) clearTimeout(this.wsDebounceTimer);
          this.wsDebounceTimer = setTimeout(() => {
            if (!this.active) return;
            void this.pullSnapshot().catch((e) =>
              logger.warn('[LanClient] WebSocket 触发实时拉取快照跳过:', e),
            );
          }, 40);
        }
      });

      const onClosed = (): void => {
        if (this.wsSocket === socket) {
          this.wsSocket = null;
        }
      };
      this.wsSocket.on('close', onClosed);
      this.wsSocket.on('error', onClosed);
    });

    req.on('error', () => {
      // 忽略握手失败，由定期心跳守护自动接管降级或重连
    });
    req.on('timeout', () => req.destroy());
    req.end();
  }

  /**
   * 在临时关闭外键约束的保护下，将主机下发的全店共享数据快照原子同步到副机本地 SQLite
   */
  private applySnapshotToLocalDb(ctx: DbContext, snap: LanBootstrapSnapshotDTO): void {
    // 重要：SQLite 必须在事务开启前切换 PRAGMA foreign_keys = OFF，避免 REPLACE 父记录时误触本地历史订单外键
    ctx.sqlite.pragma('foreign_keys = OFF');
    try {
      const syncTx = ctx.sqlite.transaction(() => {
        const orgRepo = new OrgRepository(ctx.db);
        const settingRepo = new SettingRepository(ctx.db);

        orgRepo.upsertStore({
          name: snap.store.name,
          shortName: snap.store.shortName,
          address: snap.store.address,
          phone: snap.store.phone,
          logoPath: snap.store.logoPath,
          receiptFooter: snap.store.receiptFooter,
          payQrPath: snap.store.payQrPath,
        });
        settingRepo.saveBusinessSettings(snap.businessSettings, 1);

        replaceRowsIntoTable(ctx, 'role', snap.roles, false);
        replaceRowsIntoTable(ctx, 'role_permission', snap.rolePermissions, true);
        replaceRowsIntoTable(ctx, 'employee', snap.employees, false);

        replaceRowsIntoTable(ctx, 'category', snap.categories, false);
        replaceRowsIntoTable(ctx, 'brand', snap.brands, false);
        replaceRowsIntoTable(ctx, 'unit', snap.units, false);
        replaceRowsIntoTable(ctx, 'supplier', snap.suppliers, false);

        replaceRowsIntoTable(ctx, 'product', snap.products, false);
        replaceRowsIntoTable(ctx, 'product_sku', snap.productSkus, false);
        replaceRowsIntoTable(ctx, 'product_barcode', snap.productBarcodes, true);
        replaceRowsIntoTable(ctx, 'product_combo_item', snap.productComboItems, true);
        replaceRowsIntoTable(ctx, 'inventory', snap.inventories, false);

        replaceRowsIntoTable(ctx, 'quick_panel_group', snap.quickPanelGroups, true);
        replaceRowsIntoTable(ctx, 'quick_panel_item', snap.quickPanelItems, true);
        replaceRowsIntoTable(ctx, 'pay_method', snap.payMethods, false);

        replaceRowsIntoTable(ctx, 'member_level', snap.memberLevels, false);
        replaceRowsIntoTable(ctx, 'member', snap.members, false);
        replaceRowsIntoTable(ctx, 'recharge_rule', snap.rechargeRules, true);
        replaceRowsIntoTable(ctx, 'credit_account', snap.creditAccounts, false);

        replaceRowsIntoTable(ctx, 'promotion', snap.promotions, false);
        replaceRowsIntoTable(ctx, 'promotion_rule', snap.promotionRules, true);
        replaceRowsIntoTable(ctx, 'promotion_scope', snap.promotionScopes, true);
        replaceRowsIntoTable(ctx, 'coupon', snap.coupons, false);
      });
      syncTx();
    } finally {
      ctx.sqlite.pragma('foreign_keys = ON');
    }

    productIndexCache.rebuild(ctx);
  }
}
