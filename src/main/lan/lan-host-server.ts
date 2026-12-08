/**
 * 第 10 阶段：局域网主机（Host）内置 HTTP + 原生 RFC 6455 WebSocket + UDP 广播自动发现服务器
 *
 * 核心能力：
 * 1. 零第三方网络库依赖（纯 Node 原生 `http` + `crypto` + `dgram` + `net`）；
 * 2. 全链路 HMAC-SHA256 共享密钥请求验签 + ±5 分钟防重放保护 + 副机设备指纹审批授权；
 * 3. 支持 UDP 局域网广播自动发现主机 IP 与端口；
 * 4. 向已授权副机下发全店共享基础数据快照（店铺/员工权限/商品条码/库存/会员/促销/业务设置）；
 * 5. 单一原子事务幂等合并副机实时或断网离线补传的订单（UUIDv7 严格防重），同步扣减主机权威库存并向全网副机实时 WebSocket 广播。
 */

import crypto from 'crypto';
import dgram from 'dgram';
import http from 'http';
import net from 'net';
import { asc, eq, sql } from 'drizzle-orm';
import { divRound, fenToYuanString } from '@shared/money';
import {
  calcStoredValueConsume,
  resolveUpgradedMemberLevel,
} from '@shared/pricing/member-calc';
import type {
  DiscoveredLanHostDTO,
  LanBootstrapSnapshotDTO,
  LanHostConfig,
  LanOrderUploadPayload,
  LanOrderUploadResponseDTO,
} from '@shared/types/lan';
import { DbContext, runInTransaction } from '../db/client';
import { OrgRepository } from '../db/repositories/org-repo';
import { SettingRepository } from '../db/repositories/setting-repo';
import * as schema from '../db/schema';
import { productIndexCache } from '../services/product-index-cache';
import { logger } from '../utils/logger';
import { verifyLanSignedHeaders } from './lan-crypto';

export const LAN_DISCOVER_MAGIC_REQ = 'SMARTPOS_DISCOVER_V1';
export const LAN_DISCOVER_MAGIC_RES = 'SMARTPOS_HOST_V1';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** 构造标准 RFC 6455 服务端无掩码文本帧 */
function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf-8');
  const len = payload.length;
  let header: Buffer;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + Text opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function readHttpBody(req: http.IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('请求体超出最大允许体积'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf-8'),
  });
  res.end(body);
}

export class LanHostServer {
  private httpServer: http.Server | null = null;
  private udpSocket: dgram.Socket | null = null;
  private wsClients = new Map<string, net.Socket>();
  private activeConfig: LanHostConfig | null = null;
  private actualHttpPort = 0;
  private actualUdpPort = 0;

  constructor(
    private readonly getCtx: () => DbContext,
    private readonly getConfig: () => LanHostConfig,
  ) {}

  isListening(): boolean {
    return Boolean(this.httpServer && this.httpServer.listening);
  }

  getActualPorts(): { httpPort: number; udpPort: number } {
    return { httpPort: this.actualHttpPort, udpPort: this.actualUdpPort };
  }

  getConnectedWsCodes(): string[] {
    return Array.from(this.wsClients.keys());
  }

  /** 启动或热重载主机 HTTP + WebSocket + UDP 发现服务 */
  async start(config: LanHostConfig): Promise<{ httpPort: number; udpPort: number }> {
    await this.stop();
    this.activeConfig = config;

    // 1. 启动 HTTP + WebSocket Upgrade 服务
    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    server.on('upgrade', (req, socket) => {
      this.handleWsUpgrade(req, socket as net.Socket);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.httpPort, '0.0.0.0', () => {
        server.removeListener('error', reject);
        const addr = server.address();
        this.actualHttpPort = typeof addr === 'object' && addr ? addr.port : config.httpPort;
        resolve();
      });
    });
    this.httpServer = server;

    // 2. 启动 UDP 局域网广播发现响应器（端口冲突时不阻塞主 HTTP 服务）
    try {
      const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      udp.on('message', (msg, rinfo) => {
        const text = msg.toString('utf-8').trim();
        if (text !== LAN_DISCOVER_MAGIC_REQ) return;
        try {
          const ctx = this.getCtx();
          const orgRepo = new OrgRepository(ctx.db);
          const store = orgRepo.getStore();
          const primary = orgRepo.getPrimaryTerminal();
          const reply = JSON.stringify({
            magic: LAN_DISCOVER_MAGIC_RES,
            storeName: store?.name ?? '智慧收银主机',
            hostTerminalCode: primary?.code ?? '01',
            httpPort: this.actualHttpPort,
          });
          udp.send(Buffer.from(reply, 'utf-8'), rinfo.port, rinfo.address);
        } catch {
          // 忽略探测瞬时错误
        }
      });

      await new Promise<void>((resolve, reject) => {
        udp.once('error', reject);
        udp.bind(config.udpDiscoveryPort, '0.0.0.0', () => {
          udp.removeListener('error', reject);
          const addr = udp.address();
          this.actualUdpPort =
            typeof addr === 'object' && addr ? addr.port : config.udpDiscoveryPort;
          resolve();
        });
      });
      this.udpSocket = udp;
    } catch (udpErr) {
      logger.warn('[LanHost] UDP 自动发现端口绑定跳过，副机仍可通过 IP 直连:', udpErr);
      this.actualUdpPort = 0;
    }

    logger.info(
      `[LanHost] 主机局域网服务已启动 HTTP/WS=0.0.0.0:${this.actualHttpPort}, UDP=${this.actualUdpPort}`,
    );
    return { httpPort: this.actualHttpPort, udpPort: this.actualUdpPort };
  }

  /** 安全停止主机服务并断开所有副机长连接 */
  async stop(): Promise<void> {
    for (const sock of this.wsClients.values()) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.wsClients.clear();

    if (this.udpSocket) {
      const u = this.udpSocket;
      this.udpSocket = null;
      await new Promise<void>((resolve) => {
        try {
          u.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }

    if (this.httpServer) {
      const s = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
      });
    }
    this.actualHttpPort = 0;
    this.actualUdpPort = 0;
  }

  /** 向所有在线已授权副机实时推送变更通知（商品/价格/库存/会员/促销更新） */
  broadcastSyncSignal(reason: string): void {
    if (this.wsClients.size === 0) return;
    const frame = encodeWsTextFrame(
      JSON.stringify({
        type: 'SYNC_NOTIFY',
        reason,
        timestamp: Date.now(),
      }),
    );
    for (const [code, sock] of this.wsClients.entries()) {
      if (sock.destroyed || !sock.writable) {
        this.wsClients.delete(code);
        continue;
      }
      try {
        sock.write(frame);
      } catch {
        this.wsClients.delete(code);
      }
    }
  }

  /** 吊销或禁用某台副机时主动踢下线其 WebSocket 连接 */
  disconnectPeerWs(clientCode: string): void {
    const code = clientCode.toUpperCase();
    const sock = this.wsClients.get(code);
    if (sock) {
      this.wsClients.delete(code);
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
  }

  private handleWsUpgrade(req: http.IncomingMessage, socket: net.Socket): void {
    const cfg = this.getConfig();
    const urlPath = req.url ?? '/ws';
    const verified = verifyLanSignedHeaders({
      sharedSecret: cfg.sharedSecret,
      method: 'GET',
      pathWithQuery: urlPath,
      headers: req.headers,
      bodyText: '',
    });

    if (!verified.ok) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const ctx = this.getCtx();
    const peer = ctx.db
      .select()
      .from(schema.posTerminal)
      .where(eq(schema.posTerminal.code, verified.clientCode))
      .get();

    if (
      !peer ||
      peer.approved !== 1 ||
      peer.status !== 1 ||
      (peer.deviceFingerprint && peer.deviceFingerprint !== verified.deviceId)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey || typeof wsKey !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(wsKey + WS_GUID)
      .digest('base64');

    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '\r\n',
    ].join('\r\n');

    socket.write(responseHeaders);
    socket.setNoDelay(true);

    const old = this.wsClients.get(verified.clientCode);
    if (old && old !== socket) {
      try {
        old.destroy();
      } catch {
        // ignore
      }
    }
    this.wsClients.set(verified.clientCode, socket);

    const now = Date.now();
    ctx.db
      .update(schema.posTerminal)
      .set({ lastSeenAt: now, updatedAt: now })
      .where(eq(schema.posTerminal.id, peer.id))
      .run();

    socket.on('data', (buf: Buffer) => {
      if (buf.length < 2) return;
      const opcode = (buf[0] ?? 0) & 0x0f;
      if (opcode === 0x08) {
        // Close frame
        this.wsClients.delete(verified.clientCode);
        socket.end();
      } else if (opcode === 0x09) {
        // Ping -> Pong (0x8A 0x00)
        try {
          socket.write(Buffer.from([0x8a, 0x00]));
        } catch {
          // ignore
        }
      }
    });

    const cleanup = (): void => {
      if (this.wsClients.get(verified.clientCode) === socket) {
        this.wsClients.delete(verified.clientCode);
      }
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const cfg = this.activeConfig ?? this.getConfig();
      const method = (req.method ?? 'GET').toUpperCase();
      const urlPath = req.url ?? '/';
      const bodyText = method === 'POST' || method === 'PUT' ? await readHttpBody(req) : '';

      // 1. 全端点强制校验 HMAC-SHA256 共享密钥签名与时间戳
      const verified = verifyLanSignedHeaders({
        sharedSecret: cfg.sharedSecret,
        method,
        pathWithQuery: urlPath,
        headers: req.headers,
        bodyText,
      });

      if (!verified.ok) {
        sendJson(res, 401, { ok: false, error: verified.reason ?? '鉴权签名失败' });
        return;
      }

      const ctx = this.getCtx();
      const orgRepo = new OrgRepository(ctx.db);
      const primaryTerm = orgRepo.getPrimaryTerminal();
      const store = orgRepo.getStore();
      const now = Date.now();

      if (primaryTerm && verified.clientCode === primaryTerm.code.toUpperCase()) {
        sendJson(res, 400, {
          ok: false,
          error: `副机编号 (${verified.clientCode}) 不能与主机收银机编号 (${primaryTerm.code}) 相同，请改为 02、03 等唯一编号`,
        });
        return;
      }

      // 2. 副机注册/申请接入（无需已审批，但必须持有正确共享密钥）
      if (method === 'POST' && urlPath === '/api/lan/register') {
        const parsed = bodyText ? (JSON.parse(bodyText) as { clientName?: string }) : {};
        const clientName = (parsed.clientName ?? `${verified.clientCode}号副机`).trim();

        const existing = ctx.db
          .select()
          .from(schema.posTerminal)
          .where(eq(schema.posTerminal.code, verified.clientCode))
          .get();

        if (!existing) {
          ctx.db
            .insert(schema.posTerminal)
            .values({
              code: verified.clientCode,
              name: clientName,
              mode: 'client',
              deviceFingerprint: verified.deviceId,
              approved: 0, // 默认待主机店长审批！
              status: 1,
              lastSeenAt: now,
              createdAt: now,
              updatedAt: now,
            })
            .run();

          sendJson(res, 200, {
            ok: true,
            approved: false,
            status: 1,
            storeName: store?.name ?? '智慧收银',
            allowClientAdmin: cfg.allowClientAdmin,
            message: '已向主机提交设备接入申请，请在主机「系统设置 → 局域网多机协同」中点击批准接入',
          });
          return;
        }

        // 若更换了新电脑（设备指纹变化），必须重置为待重新审批，防止伪造机号顶替
        const fingerprintChanged = Boolean(
          existing.deviceFingerprint && existing.deviceFingerprint !== verified.deviceId,
        );
        const nextApproved = fingerprintChanged ? 0 : existing.approved;

        ctx.db
          .update(schema.posTerminal)
          .set({
            name: clientName || existing.name,
            mode: 'client',
            deviceFingerprint: verified.deviceId,
            approved: nextApproved,
            lastSeenAt: now,
            updatedAt: now,
          })
          .where(eq(schema.posTerminal.id, existing.id))
          .run();

        const isApproved = nextApproved === 1 && existing.status === 1;
        sendJson(res, 200, {
          ok: true,
          approved: isApproved,
          status: existing.status,
          storeName: store?.name ?? '智慧收银',
          allowClientAdmin: cfg.allowClientAdmin,
          message: isApproved
            ? '设备已通过主机授权'
            : existing.status === 0
              ? '该副机已被主机管理员停用'
              : '等待主机管理员批准设备接入',
        });
        return;
      }

      // 3. 心跳与授权状态探针
      const peerRow = ctx.db
        .select()
        .from(schema.posTerminal)
        .where(eq(schema.posTerminal.code, verified.clientCode))
        .get();

      if (method === 'GET' && urlPath === '/api/lan/ping') {
        if (peerRow && peerRow.deviceFingerprint === verified.deviceId) {
          ctx.db
            .update(schema.posTerminal)
            .set({ lastSeenAt: now, updatedAt: now })
            .where(eq(schema.posTerminal.id, peerRow.id))
            .run();
        }
        const isApproved = Boolean(
          peerRow &&
            peerRow.approved === 1 &&
            peerRow.status === 1 &&
            peerRow.deviceFingerprint === verified.deviceId,
        );
        sendJson(res, 200, {
          ok: true,
          online: true,
          registered: Boolean(peerRow),
          approved: isApproved,
          status: peerRow?.status ?? 0,
          storeName: store?.name ?? '智慧收银',
          allowClientAdmin: cfg.allowClientAdmin,
          serverTime: now,
        });
        return;
      }

      // 4. 严格设备授权守卫：未在主机批准接入的副机一律禁止读写业务数据
      if (
        !peerRow ||
        peerRow.approved !== 1 ||
        peerRow.status !== 1 ||
        peerRow.deviceFingerprint !== verified.deviceId
      ) {
        sendJson(res, 403, {
          ok: false,
          error: !peerRow
            ? '副机尚未注册，请先发起接入申请'
            : peerRow.status !== 1
              ? '该副机已被主机停用'
              : '该副机尚未经主机管理员审批通过',
        });
        return;
      }

      ctx.db
        .update(schema.posTerminal)
        .set({ lastSeenAt: now, updatedAt: now })
        .where(eq(schema.posTerminal.id, peerRow.id))
        .run();

      // 5. 下发全店共享主数据与实时库存快照
      if (method === 'GET' && urlPath === '/api/lan/bootstrap-snapshot') {
        const snapshot = this.buildBootstrapSnapshot(ctx, cfg);
        sendJson(res, 200, { ok: true, data: snapshot });
        return;
      }

      // 6. 接收副机实时或离线队列补传的销售订单（UUIDv7 严格防重 + 原子扣库存）
      if (method === 'POST' && urlPath === '/api/lan/orders/upload') {
        const parsed = JSON.parse(bodyText) as { orders: LanOrderUploadPayload[] };
        const orders = Array.isArray(parsed.orders) ? parsed.orders : [];
        const results: LanOrderUploadResponseDTO[] = [];
        let anyNewOrder = false;

        for (const ord of orders) {
          const r = this.applyClientOrderAtomically(ctx, peerRow.id, ord);
          if (!r.duplicate) anyNewOrder = true;
          results.push(r);
        }

        if (anyNewOrder) {
          productIndexCache.rebuild(ctx);
          this.broadcastSyncSignal('order_uploaded');
        }

        sendJson(res, 200, { ok: true, results });
        return;
      }

      sendJson(res, 404, { ok: false, error: `未知的局域网同步接口: ${method} ${urlPath}` });
    } catch (err) {
      logger.error('[LanHost] 处理副机请求异常:', err);
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 构建主机权威共享基础数据快照 */
  private buildBootstrapSnapshot(
    ctx: DbContext,
    cfg: LanHostConfig,
  ): LanBootstrapSnapshotDTO {
    const orgRepo = new OrgRepository(ctx.db);
    const settingRepo = new SettingRepository(ctx.db);
    const store = orgRepo.getStore()!;
    const businessSettings = settingRepo.getBusinessSettings();

    const q = (tableSql: string): Array<Record<string, unknown>> =>
      ctx.sqlite.prepare(tableSql).all() as Array<Record<string, unknown>>;

    return {
      snapshotAt: Date.now(),
      store,
      businessSettings,
      allowClientAdmin: cfg.allowClientAdmin,
      roles: q('SELECT * FROM role'),
      rolePermissions: q('SELECT * FROM role_permission'),
      employees: q('SELECT * FROM employee'),
      categories: q('SELECT * FROM category'),
      brands: q('SELECT * FROM brand'),
      units: q('SELECT * FROM unit'),
      suppliers: q('SELECT * FROM supplier'),
      products: q('SELECT * FROM product'),
      productSkus: q('SELECT * FROM product_sku'),
      productBarcodes: q('SELECT * FROM product_barcode'),
      productComboItems: q('SELECT * FROM product_combo_item'),
      inventories: q('SELECT * FROM inventory'),
      quickPanelGroups: q('SELECT * FROM quick_panel_group'),
      quickPanelItems: q('SELECT * FROM quick_panel_item'),
      payMethods: q('SELECT * FROM pay_method'),
      memberLevels: q('SELECT * FROM member_level'),
      members: q('SELECT * FROM member'),
      rechargeRules: q('SELECT * FROM recharge_rule'),
      creditAccounts: q('SELECT * FROM credit_account'),
      promotions: q('SELECT * FROM promotion'),
      promotionRules: q('SELECT * FROM promotion_rule'),
      promotionScopes: q('SELECT * FROM promotion_scope'),
      coupons: q('SELECT * FROM coupon'),
    };
  }

  /**
   * 在主机单一原子事务中合并副机订单：
   * - 按 UUIDv7 `orderId` 100% 幂等防重；
   * - 精确扣减主机权威库存（含整箱拆零与组合套餐）并写 `inventory_ledger`；
   * - 同步更新会员储值/积分、代金券、挂账、班次汇总与 `daily_sales_summary` 报表加速表。
   */
  private applyClientOrderAtomically(
    ctx: DbContext,
    peerTerminalId: number,
    payload: LanOrderUploadPayload,
  ): LanOrderUploadResponseDTO {
    return runInTransaction(
      (txCtx) => {
        // 1. UUIDv7 幂等防重复上传校验
        const existing = txCtx.db
          .select()
          .from(schema.salesOrder)
          .where(eq(schema.salesOrder.id, payload.orderId))
          .get();

        const collectAffectedStocks = (): Array<{
          skuId: number;
          qty: number;
          costAmount: number;
        }> => {
          const skuIds = Array.from(
            new Set(payload.items.map((i) => i.skuId).filter((x): x is number => x !== null)),
          );
          const out: Array<{ skuId: number; qty: number; costAmount: number }> = [];
          for (const sid of skuIds) {
            const inv = txCtx.db
              .select()
              .from(schema.inventory)
              .where(eq(schema.inventory.skuId, sid))
              .get();
            if (inv) {
              out.push({ skuId: sid, qty: inv.qty, costAmount: inv.costAmount });
            }
          }
          return out;
        };

        if (existing) {
          return {
            accepted: true,
            duplicate: true,
            orderId: existing.id,
            orderNo: existing.orderNo,
            updatedStocks: collectAffectedStocks(),
          };
        }

        const now = Date.now();
        const orderTime = payload.createdAt || now;

        // 2. 解析收银员、授权人、会员与副机当班班次记录
        const cashierRow =
          txCtx.db
            .select()
            .from(schema.employee)
            .where(eq(schema.employee.code, payload.cashierCode))
            .get() ?? txCtx.db.select().from(schema.employee).orderBy(schema.employee.id).get()!;

        const authorizerRow = payload.authorizerCode
          ? txCtx.db
              .select()
              .from(schema.employee)
              .where(eq(schema.employee.code, payload.authorizerCode))
              .get()
          : null;

        const memberRow = payload.memberCardNo
          ? txCtx.db
              .select()
              .from(schema.member)
              .where(eq(schema.member.cardNo, payload.memberCardNo))
              .get()
          : null;

        // 为该副机在主机维护一个按营业日聚合的同步班次
        const mirrorShiftId = `SH-LAN-${peerTerminalId}-${payload.bizDate}`;
        const mirrorShiftNo = `JB${payload.bizDate.replace(/-/g, '')}${payload.clientCode}L`;
        const existShift = txCtx.db
          .select()
          .from(schema.shift)
          .where(eq(schema.shift.id, mirrorShiftId))
          .get();

        if (!existShift) {
          txCtx.db
            .insert(schema.shift)
            .values({
              id: mirrorShiftId,
              shiftNo: mirrorShiftNo,
              terminalId: peerTerminalId,
              cashierId: cashierRow.id,
              bizDate: payload.bizDate,
              startAt: orderTime,
              status: 'open',
              openingCash: 0,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }

        // 3. 计算库存扣减与主机真实移动加权平均出库成本（练习单不扣库存）
        const lineCosts: Array<{ unitCost: number; costAmount: number }> = [];
        const pendingLedgers: Array<{
          skuId: number;
          lineIndex: number;
          deductQty: number;
          qtyAfter: number;
          costChange: number;
          costAfter: number;
        }> = [];

        if (!payload.isPractice) {
          for (let idx = 0; idx < payload.items.length; idx++) {
            const item = payload.items[idx]!;
            if (!item.skuId || item.itemType === 'temp' || item.itemType === 'service') {
              lineCosts.push({ unitCost: 0, costAmount: 0 });
              continue;
            }

            const deductUnits: Array<{ targetSkuId: number; deductQtyMilli: number }> = [];
            if (item.itemType === 'combo') {
              const children = txCtx.db
                .select()
                .from(schema.productComboItem)
                .where(eq(schema.productComboItem.comboSkuId, item.skuId))
                .all();
              for (const c of children) {
                deductUnits.push({
                  targetSkuId: c.childSkuId,
                  deductQtyMilli: divRound(c.qty * item.qty, 1000),
                });
              }
            } else {
              const skuRow = txCtx.db
                .select()
                .from(schema.productSku)
                .where(eq(schema.productSku.id, item.skuId))
                .get();
              if (skuRow && skuRow.stockBaseSkuId) {
                deductUnits.push({
                  targetSkuId: skuRow.stockBaseSkuId,
                  deductQtyMilli: item.qty * skuRow.stockRatio,
                });
              } else {
                deductUnits.push({
                  targetSkuId: item.skuId,
                  deductQtyMilli: item.qty,
                });
              }
            }

            let lineCostSum = 0;
            for (const u of deductUnits) {
              const invRow = txCtx.db
                .select()
                .from(schema.inventory)
                .where(eq(schema.inventory.skuId, u.targetSkuId))
                .get();
              const curQty = invRow?.qty ?? 0;
              const curCost = invRow?.costAmount ?? 0;

              let outCost = 0;
              if (curQty > 0 && curCost > 0) {
                outCost =
                  u.deductQtyMilli === curQty
                    ? curCost
                    : divRound(curCost * u.deductQtyMilli, curQty);
              } else {
                const refSku = txCtx.db
                  .select({ refPurchasePrice: schema.productSku.refPurchasePrice })
                  .from(schema.productSku)
                  .where(eq(schema.productSku.id, u.targetSkuId))
                  .get();
                outCost = divRound((refSku?.refPurchasePrice ?? 0) * u.deductQtyMilli, 1000);
              }

              const qtyAfter = curQty - u.deductQtyMilli;
              const costAfter = curCost - outCost;

              txCtx.db
                .insert(schema.inventory)
                .values({
                  skuId: u.targetSkuId,
                  qty: qtyAfter,
                  costAmount: costAfter,
                  frozen: invRow?.frozen ?? 0,
                  lastOutAt: orderTime,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: schema.inventory.skuId,
                  set: {
                    qty: qtyAfter,
                    costAmount: costAfter,
                    lastOutAt: orderTime,
                    updatedAt: now,
                  },
                })
                .run();

              pendingLedgers.push({
                skuId: u.targetSkuId,
                lineIndex: idx,
                deductQty: u.deductQtyMilli,
                qtyAfter,
                costChange: -outCost,
                costAfter,
              });
              lineCostSum += outCost;
            }

            const unitCost = item.qty > 0 ? divRound(lineCostSum * 1000, item.qty) : 0;
            lineCosts.push({ unitCost, costAmount: lineCostSum });
          }
        } else {
          for (let i = 0; i < payload.items.length; i++) {
            lineCosts.push({ unitCost: 0, costAmount: 0 });
          }
        }

        const totalOrderCost = lineCosts.reduce((s, c) => s + c.costAmount, 0);

        // 4. 写入 sales_order 主表
        txCtx.db
          .insert(schema.salesOrder)
          .values({
            id: payload.orderId,
            orderNo: payload.orderNo,
            terminalId: peerTerminalId,
            shiftId: mirrorShiftId,
            cashierId: cashierRow.id,
            memberId: memberRow?.id ?? null,
            memberSnapshot: memberRow ? JSON.stringify({ id: memberRow.id, cardNo: memberRow.cardNo, name: memberRow.name }) : null,
            bizDate: payload.bizDate,
            saleHour: payload.saleHour,
            status: 'completed',
            isPractice: payload.isPractice ? 1 : 0,
            lineCount: payload.lineCount,
            totalQty: payload.totalQty,
            originalAmount: payload.originalAmount,
            promoDiscount: payload.promoDiscount,
            memberDiscount: payload.memberDiscount,
            manualDiscount: payload.manualDiscount,
            couponDiscount: payload.couponDiscount,
            roundingAmount: payload.roundingAmount,
            payableAmount: payload.payableAmount,
            paidAmount: payload.paidAmount,
            changeAmount: payload.changeAmount,
            costAmount: totalOrderCost,
            refundedAmount: 0,
            pointsEarned: payload.pointsEarned,
            authorizerId: authorizerRow?.id ?? null,
            printCount: 1,
            source: payload.isOfflineUpload ? 'offline_upload' : 'local',
            remark: payload.remark,
            createdAt: orderTime,
            updatedAt: now,
          })
          .run();

        // 5. 写入 sales_order_item 与 inventory_ledger
        const insertedItemIds: number[] = [];
        for (let idx = 0; idx < payload.items.length; idx++) {
          const it = payload.items[idx]!;
          const lc = lineCosts[idx]!;
          const row = txCtx.db
            .insert(schema.salesOrderItem)
            .values({
              orderId: payload.orderId,
              lineNo: it.lineNo,
              bizDate: payload.bizDate,
              skuId: it.skuId,
              productId: it.productId,
              categoryId: it.categoryId,
              brandId: it.brandId,
              barcode: it.barcode,
              productName: it.productName,
              specText: it.specText,
              unitName: it.unitName,
              itemType: it.itemType,
              qty: it.qty,
              retailPrice: it.retailPrice,
              salePrice: it.salePrice,
              originalAmount: it.originalAmount,
              lineDiscount: it.lineDiscount,
              allocDiscount: it.allocDiscount,
              amount: it.amount,
              unitCost: lc.unitCost,
              costAmount: lc.costAmount,
              isGift: it.isGift,
              earnPoints: it.earnPoints,
              priceChangedBy: null,
              refundedQty: 0,
              refundedAmount: 0,
            })
            .returning({ id: schema.salesOrderItem.id })
            .get();
          insertedItemIds.push(row.id);
        }

        for (const le of pendingLedgers) {
          txCtx.db
            .insert(schema.inventoryLedger)
            .values({
              skuId: le.skuId,
              bizType: 'sale',
              bizId: payload.orderId,
              bizNo: payload.orderNo,
              bizLineId: insertedItemIds[le.lineIndex] ?? null,
              qtyChange: -le.deductQty,
              qtyAfter: le.qtyAfter,
              costChange: le.costChange,
              costAmountAfter: le.costAfter,
              bizDate: payload.bizDate,
              terminalId: peerTerminalId,
              operatorId: cashierRow.id,
              remark: `副机(${payload.clientCode})同步零售出库`,
              createdAt: orderTime,
            })
            .run();
        }

        // 6. 写入 sales_payment 与优惠明细，并同步核销代金券、会员储值/积分、班次与 daily_sales_summary
        let cashNetIncome = 0;
        let totalBalancePay = 0;
        let totalPointsRedeemed = 0;

        for (const p of payload.payments) {
          if (p.payMethod === 'cash') cashNetIncome += p.amount;
          if (p.payMethod === 'balance') totalBalancePay += p.amount;
          if (p.pointsUsed) totalPointsRedeemed += p.pointsUsed;

          let creditAccId: number | null = null;
          if (p.payMethod === 'credit' && p.creditAccountName) {
            const ca = txCtx.db
              .select()
              .from(schema.creditAccount)
              .where(eq(schema.creditAccount.name, p.creditAccountName))
              .get();
            if (ca) {
              creditAccId = ca.id;
              if (!payload.isPractice) {
                const nextDebt = ca.balance + p.amount;
                txCtx.db
                  .update(schema.creditAccount)
                  .set({ balance: nextDebt, updatedAt: now })
                  .where(eq(schema.creditAccount.id, ca.id))
                  .run();
                txCtx.db
                  .insert(schema.creditLedger)
                  .values({
                    creditAccountId: ca.id,
                    bizType: 'sale',
                    bizId: payload.orderId,
                    bizNo: payload.orderNo,
                    amountChange: p.amount,
                    balanceAfter: nextDebt,
                    shiftId: mirrorShiftId,
                    remark: `副机(${payload.clientCode})挂账消费`,
                    createdBy: cashierRow.id,
                    createdAt: orderTime,
                    updatedAt: now,
                  })
                  .run();
              }
            }
          }

          txCtx.db
            .insert(schema.salesPayment)
            .values({
              orderId: payload.orderId,
              payMethod: p.payMethod,
              amount: p.amount,
              tenderedAmount: p.tenderedAmount,
              refNo: p.refNo,
              memberId: memberRow?.id ?? null,
              pointsUsed: p.pointsUsed,
              creditAccountId: creditAccId,
              bizDate: payload.bizDate,
              createdAt: orderTime,
            })
            .run();
        }

        for (const d of payload.discounts) {
          const insD = txCtx.db
            .insert(schema.salesOrderDiscount)
            .values({
              orderId: payload.orderId,
              sourceType: d.sourceType,
              promotionId: d.promotionId,
              name: d.name,
              amount: d.amount,
              detail: d.detail,
            })
            .returning({ id: schema.salesOrderDiscount.id })
            .get();

          for (const la of d.lineAllocs) {
            if (la.amount > 0) {
              txCtx.db
                .insert(schema.salesOrderDiscountAlloc)
                .values({
                  discountId: insD.id,
                  orderId: payload.orderId,
                  lineNo: la.lineNo,
                  amount: la.amount,
                })
                .run();
            }
          }

          if (!payload.isPractice && d.couponCode) {
            txCtx.db
              .update(schema.coupon)
              .set({
                status: 'used',
                usedOrderId: payload.orderId,
                usedAt: orderTime,
                updatedAt: now,
              })
              .where(eq(schema.coupon.code, d.couponCode))
              .run();
          }
        }

        if (!payload.isPractice) {
          // 同步更新会员余额与积分
          if (memberRow) {
            let principalAfter = memberRow.balancePrincipal;
            let giftAfter = memberRow.balanceGift;
            let pointsAfter = memberRow.points;

            if (totalBalancePay > 0) {
              const availTotal = memberRow.balancePrincipal + memberRow.balanceGift;
              if (availTotal >= totalBalancePay) {
                const split = calcStoredValueConsume({
                  principalFen: memberRow.balancePrincipal,
                  giftFen: memberRow.balanceGift,
                  payAmountFen: totalBalancePay,
                });
                principalAfter = split.principalAfterFen;
                giftAfter = split.giftAfterFen;
              } else {
                principalAfter = memberRow.balancePrincipal - (totalBalancePay - memberRow.balanceGift);
                giftAfter = 0;
              }
              txCtx.db
                .insert(schema.memberBalanceLedger)
                .values({
                  memberId: memberRow.id,
                  bizType: 'consume',
                  bizId: payload.orderId,
                  bizNo: payload.orderNo,
                  principalChange: principalAfter - memberRow.balancePrincipal,
                  giftChange: giftAfter - memberRow.balanceGift,
                  principalAfter,
                  giftAfter,
                  terminalId: peerTerminalId,
                  operatorId: cashierRow.id,
                  remark: `副机(${payload.clientCode})储值消费 ¥${fenToYuanString(totalBalancePay)}`,
                  createdAt: orderTime,
                })
                .run();
            }

            if (totalPointsRedeemed > 0) {
              pointsAfter = Math.max(0, pointsAfter - totalPointsRedeemed);
              txCtx.db
                .insert(schema.memberPointsLedger)
                .values({
                  memberId: memberRow.id,
                  bizType: 'redeem',
                  bizId: payload.orderId,
                  bizNo: payload.orderNo,
                  pointsChange: -totalPointsRedeemed,
                  pointsAfter,
                  remark: `副机(${payload.clientCode})积分抵现`,
                  operatorId: cashierRow.id,
                  createdAt: orderTime,
                })
                .run();
            }

            if (payload.pointsEarned > 0) {
              pointsAfter += payload.pointsEarned;
              txCtx.db
                .insert(schema.memberPointsLedger)
                .values({
                  memberId: memberRow.id,
                  bizType: 'earn',
                  bizId: payload.orderId,
                  bizNo: payload.orderNo,
                  pointsChange: payload.pointsEarned,
                  pointsAfter,
                  remark: `副机(${payload.clientCode})消费积分`,
                  operatorId: cashierRow.id,
                  createdAt: orderTime,
                })
                .run();
            }

            const nextSpent = memberRow.totalSpent + payload.payableAmount;
            const allLevels = txCtx.db
              .select()
              .from(schema.memberLevel)
              .orderBy(asc(schema.memberLevel.sort))
              .all();
            const nextLevelId = resolveUpgradedMemberLevel({
              currentLevelId: memberRow.levelId,
              totalSpentFen: nextSpent,
              points: pointsAfter,
              levels: allLevels.map((l) => ({
                id: l.id,
                sort: l.sort,
                upgradeSpentFen: l.upgradeSpent,
                upgradePoints: l.upgradePoints,
              })),
            });

            txCtx.db
              .update(schema.member)
              .set({
                balancePrincipal: principalAfter,
                balanceGift: giftAfter,
                points: pointsAfter,
                totalSpent: nextSpent,
                totalOrders: memberRow.totalOrders + 1,
                lastVisitAt: orderTime,
                levelId: nextLevelId,
                updatedAt: now,
              })
              .where(eq(schema.member.id, memberRow.id))
              .run();
          }

          // 更新副机镜像班次汇总
          txCtx.db
            .update(schema.shift)
            .set({
              orderCount: sql`${schema.shift.orderCount} + 1`,
              salesAmount: sql`${schema.shift.salesAmount} + ${payload.payableAmount}`,
              cashIncome: sql`${schema.shift.cashIncome} + ${cashNetIncome}`,
              updatedAt: now,
            })
            .where(eq(schema.shift.id, mirrorShiftId))
            .run();

          for (const p of payload.payments) {
            txCtx.db
              .insert(schema.shiftPaymentSummary)
              .values({
                shiftId: mirrorShiftId,
                payMethod: p.payMethod,
                salesAmount: p.amount,
                refundAmount: 0,
                rechargeAmount: 0,
              })
              .onConflictDoUpdate({
                target: [
                  schema.shiftPaymentSummary.shiftId,
                  schema.shiftPaymentSummary.payMethod,
                ],
                set: {
                  salesAmount: sql`${schema.shiftPaymentSummary.salesAmount} + ${p.amount}`,
                },
              })
              .run();
          }

          // 同步累加 daily_sales_summary 按日汇总加速表（确保主机 5 重报表交叉核对 100% 平衡）
          for (let idx = 0; idx < payload.items.length; idx++) {
            const it = payload.items[idx]!;
            const lc = lineCosts[idx]!;
            const summarySkuId = it.skuId ?? 0;
            const disc = it.lineDiscount + it.allocDiscount;

            txCtx.db
              .insert(schema.dailySalesSummary)
              .values({
                bizDate: payload.bizDate,
                skuId: summarySkuId,
                categoryId: it.categoryId,
                brandId: it.brandId,
                saleQty: it.qty,
                saleAmount: it.amount,
                saleCost: lc.costAmount,
                discountAmount: disc,
                refundQty: 0,
                refundAmount: 0,
                refundCost: 0,
                orderCount: 1,
              })
              .onConflictDoUpdate({
                target: [schema.dailySalesSummary.bizDate, schema.dailySalesSummary.skuId],
                set: {
                  saleQty: sql`${schema.dailySalesSummary.saleQty} + ${it.qty}`,
                  saleAmount: sql`${schema.dailySalesSummary.saleAmount} + ${it.amount}`,
                  saleCost: sql`${schema.dailySalesSummary.saleCost} + ${lc.costAmount}`,
                  discountAmount: sql`${schema.dailySalesSummary.discountAmount} + ${disc}`,
                  orderCount: sql`${schema.dailySalesSummary.orderCount} + 1`,
                },
              })
              .run();
          }
        }

        return {
          accepted: true,
          duplicate: false,
          orderId: payload.orderId,
          orderNo: payload.orderNo,
          updatedStocks: collectAffectedStocks(),
        };
      },
      { ctx, fullSync: true },
    );
  }
}

/**
 * 副机通过 UDP 广播自动扫描局域网（及本机 127.0.0.1 回环）内的收银主机
 */
export function discoverLanHostsViaUdp(params: {
  udpDiscoveryPort: number;
  timeoutMs: number;
}): Promise<DiscoveredLanHostDTO[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredLanHostDTO>();
    let sock: dgram.Socket | null = null;

    const finish = (): void => {
      if (sock) {
        const s = sock;
        sock = null;
        try {
          s.close();
        } catch {
          // ignore
        }
      }
      resolve(Array.from(found.values()));
    };

    try {
      sock = dgram.createSocket('udp4');
      sock.on('error', () => finish());
      sock.on('message', (msg, rinfo) => {
        try {
          const data = JSON.parse(msg.toString('utf-8')) as {
            magic?: string;
            storeName?: string;
            hostTerminalCode?: string;
            httpPort?: number;
          };
          if (data.magic !== LAN_DISCOVER_MAGIC_RES || !data.httpPort) return;
          const key = `${rinfo.address}:${data.httpPort}`;
          found.set(key, {
            storeName: data.storeName ?? '智慧收银主机',
            hostTerminalCode: data.hostTerminalCode ?? '01',
            hostIp: rinfo.address,
            httpPort: data.httpPort,
            respondedAt: Date.now(),
          });
        } catch {
          // ignore malformed udp packet
        }
      });

      sock.bind(0, () => {
        if (!sock) return;
        try {
          sock.setBroadcast(true);
        } catch {
          // ignore
        }
        const probe = Buffer.from(LAN_DISCOVER_MAGIC_REQ, 'utf-8');
        // 同时向局域网广播地址与本机回环地址发探测包（单机双实例测试与真局域网均 100% 命中）
        sock.send(probe, params.udpDiscoveryPort, '255.255.255.255');
        sock.send(probe, params.udpDiscoveryPort, '127.0.0.1');
      });

      setTimeout(finish, params.timeoutMs);
    } catch {
      finish();
    }
  });
}
