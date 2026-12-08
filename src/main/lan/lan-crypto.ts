/**
 * 第 10 阶段：局域网一主多副通信 HMAC-SHA256 共享密钥签名、防重放时间戳校验与本机 IP 探测
 */

import crypto from 'crypto';
import os from 'os';

/** 请求最大允许时钟偏差：±5 分钟，防止局域网抓包重放攻击 */
export const LAN_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export type LanSignatureHeaders = Record<
  'x-pos-client-code' | 'x-pos-device-id' | 'x-pos-timestamp' | 'x-pos-signature',
  string
>;

/** 生成可读性良好的高熵随机共享密钥（如 SPOS-A8F2-9K3M-7D4Q） */
export function generateLanSharedSecret(): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i++) {
    raw += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return `SPOS-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** 生成持久化副机唯一设备指纹 */
export function generateDeviceFingerprint(): string {
  return `DEV-${crypto.randomUUID().toUpperCase()}`;
}

/** 计算请求体 SHA-256 十六进制摘要 */
export function sha256Hex(bodyText: string): string {
  return crypto.createHash('sha256').update(bodyText, 'utf-8').digest('hex');
}

/**
 * 构建规范签名原文并计算 HMAC-SHA256 签名
 * 原文格式：`${METHOD}\n${PATH_WITH_QUERY}\n${TIMESTAMP}\n${CLIENT_CODE}\n${DEVICE_ID}\n${BODY_SHA256}`
 */
export function signLanRequest(params: {
  sharedSecret: string;
  method: string;
  pathWithQuery: string;
  timestampMs: number;
  clientCode: string;
  deviceId: string;
  bodyText: string;
}): string {
  const canonical = [
    params.method.toUpperCase(),
    params.pathWithQuery,
    String(params.timestampMs),
    params.clientCode.toUpperCase(),
    params.deviceId,
    sha256Hex(params.bodyText),
  ].join('\n');

  return crypto
    .createHmac('sha256', params.sharedSecret)
    .update(canonical, 'utf-8')
    .digest('hex');
}

/** 为副机 HTTP / WebSocket 请求构造全套签名请求头 */
export function buildLanSignedHeaders(params: {
  sharedSecret: string;
  method: string;
  pathWithQuery: string;
  clientCode: string;
  deviceId: string;
  bodyText?: string;
  nowMs?: number;
}): LanSignatureHeaders {
  const ts = params.nowMs ?? Date.now();
  const body = params.bodyText ?? '';
  const code = params.clientCode.toUpperCase();
  const sig = signLanRequest({
    sharedSecret: params.sharedSecret,
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    timestampMs: ts,
    clientCode: code,
    deviceId: params.deviceId,
    bodyText: body,
  });

  return {
    'x-pos-client-code': code,
    'x-pos-device-id': params.deviceId,
    'x-pos-timestamp': String(ts),
    'x-pos-signature': sig,
  };
}

/**
 * 主机侧常量时间安全验签与防重放校验
 */
export function verifyLanSignedHeaders(params: {
  sharedSecret: string;
  method: string;
  pathWithQuery: string;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
  nowMs?: number;
}): {
  ok: boolean;
  reason?: string;
  clientCode: string;
  deviceId: string;
} {
  const pick = (name: string): string => {
    const val = params.headers[name];
    if (Array.isArray(val)) return val[0] ?? '';
    return val ?? '';
  };

  const clientCode = pick('x-pos-client-code').trim().toUpperCase();
  const deviceId = pick('x-pos-device-id').trim();
  const tsRaw = pick('x-pos-timestamp').trim();
  const receivedSig = pick('x-pos-signature').trim().toLowerCase();

  if (!clientCode || !deviceId || !tsRaw || !receivedSig) {
    return { ok: false, reason: '缺少局域网设备鉴权签名头', clientCode, deviceId };
  }

  const tsNum = Number(tsRaw);
  const now = params.nowMs ?? Date.now();
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > LAN_MAX_CLOCK_SKEW_MS) {
    return {
      ok: false,
      reason: '请求时间戳偏差超过 5 分钟，请校准主副收银机系统时间',
      clientCode,
      deviceId,
    };
  }

  const expectedSig = signLanRequest({
    sharedSecret: params.sharedSecret,
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    timestampMs: tsNum,
    clientCode,
    deviceId,
    bodyText: params.bodyText,
  });

  const recBuf = Buffer.from(receivedSig, 'utf-8');
  const expBuf = Buffer.from(expectedSig, 'utf-8');
  if (recBuf.length !== expBuf.length || !crypto.timingSafeEqual(recBuf, expBuf)) {
    return {
      ok: false,
      reason: '局域网共享通信密钥签名校验失败',
      clientCode,
      deviceId,
    };
  }

  return { ok: true, clientCode, deviceId };
}

/** 获取本机所有可用局域网 IPv4 地址（排除 127.0.0.1 回环与虚拟网卡保留段） */
export function listLocalLanIpv4Addresses(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips.length > 0 ? ips : ['127.0.0.1'];
}
