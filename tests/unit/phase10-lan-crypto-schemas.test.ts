import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAN_CLIENT_CONFIG,
  DEFAULT_LAN_HOST_CONFIG,
} from '@shared/types/lan';
import {
  approveLanPeerSchema,
  discoverLanHostsSchema,
  switchTerminalModeSchema,
  updateLanClientConfigSchema,
  updateLanHostConfigSchema,
} from '@shared/validation/lan-schemas';
import {
  buildLanSignedHeaders,
  generateDeviceFingerprint,
  generateLanSharedSecret,
  LAN_MAX_CLOCK_SKEW_MS,
  listLocalLanIpv4Addresses,
  verifyLanSignedHeaders,
} from '@main/lan/lan-crypto';

describe('第 10 阶段单元测试：局域网多机 HMAC-SHA256 共享密钥签名、防重放校验与 Zod Schema', () => {
  it('生成高熵共享密钥、唯一设备指纹与本机 IPv4 列表', () => {
    const s1 = generateLanSharedSecret();
    const s2 = generateLanSharedSecret();
    expect(s1).toMatch(/^SPOS-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(s1).not.toBe(s2);

    const fp = generateDeviceFingerprint();
    expect(fp).toMatch(/^DEV-[0-9A-F-]{36}$/);

    const ips = listLocalLanIpv4Addresses();
    expect(ips.length).toBeGreaterThanOrEqual(1);
  });

  it('HMAC-SHA256 签名校验通过合法请求，并严密拦截篡改报文、错误密钥、缺失头与超时重放请求', () => {
    const secret = 'SPOS-TEST-KEY9-8888';
    const now = 1_760_000_000_000;
    const body = JSON.stringify({ orders: [{ orderId: 'uuid-1', amount: 1500 }] });

    const headers = buildLanSignedHeaders({
      sharedSecret: secret,
      method: 'POST',
      pathWithQuery: '/api/lan/orders/upload',
      clientCode: '02',
      deviceId: 'DEV-CLIENT-02',
      bodyText: body,
      nowMs: now,
    });

    // 1. 合法签名与时间窗口内通过
    const okRes = verifyLanSignedHeaders({
      sharedSecret: secret,
      method: 'POST',
      pathWithQuery: '/api/lan/orders/upload',
      headers,
      bodyText: body,
      nowMs: now + 3000,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.clientCode).toBe('02');
    expect(okRes.deviceId).toBe('DEV-CLIENT-02');

    // 2. 错误共享密钥拦截
    const wrongKeyRes = verifyLanSignedHeaders({
      sharedSecret: 'WRONG-SECRET',
      method: 'POST',
      pathWithQuery: '/api/lan/orders/upload',
      headers,
      bodyText: body,
      nowMs: now,
    });
    expect(wrongKeyRes.ok).toBe(false);
    expect(wrongKeyRes.reason).toContain('签名校验失败');

    // 3. 篡改请求体任意字符拦截
    const tamperedBodyRes = verifyLanSignedHeaders({
      sharedSecret: secret,
      method: 'POST',
      pathWithQuery: '/api/lan/orders/upload',
      headers,
      bodyText: JSON.stringify({ orders: [{ orderId: 'uuid-1', amount: 100 }] }),
      nowMs: now,
    });
    expect(tamperedBodyRes.ok).toBe(false);

    // 4. 超过 ±5 分钟重放攻击拦截
    const replayRes = verifyLanSignedHeaders({
      sharedSecret: secret,
      method: 'POST',
      pathWithQuery: '/api/lan/orders/upload',
      headers,
      bodyText: body,
      nowMs: now + LAN_MAX_CLOCK_SKEW_MS + 1000,
    });
    expect(replayRes.ok).toBe(false);
    expect(replayRes.reason).toContain('5 分钟');

    // 5. 缺失签名头拦截
    const missingRes = verifyLanSignedHeaders({
      sharedSecret: secret,
      method: 'GET',
      pathWithQuery: '/api/lan/ping',
      headers: {},
      bodyText: '',
      nowMs: now,
    });
    expect(missingRes.ok).toBe(false);
  });

  it('校验第 10 阶段全部局域网多机 Zod Schema 默认值与边界约束', () => {
    expect(DEFAULT_LAN_HOST_CONFIG.httpPort).toBe(18900);
    expect(DEFAULT_LAN_CLIENT_CONFIG.clientCode).toBe('02');

    expect(
      switchTerminalModeSchema.parse({
        mode: 'host',
        terminalCode: '01',
        terminalName: '01号主机',
      }).mode,
    ).toBe('host');

    expect(() =>
      switchTerminalModeSchema.parse({
        mode: 'client',
        terminalCode: '002', // 超过2位
        terminalName: '副机',
      }),
    ).toThrow();

    expect(
      updateLanHostConfigSchema.parse({
        sharedSecret: 'SPOS-1234-5678',
      }).httpPort,
    ).toBe(18900);

    expect(
      approveLanPeerSchema.parse({
        terminalId: 2,
        approved: true,
      }).enabled,
    ).toBe(true);

    expect(
      updateLanClientConfigSchema.parse({
        hostIp: '192.168.1.100',
        sharedSecret: 'SPOS-1234-5678',
        clientCode: '02',
        clientName: '2号收银机',
      }).syncIntervalSec,
    ).toBe(15);

    expect(discoverLanHostsSchema.parse({}).timeoutMs).toBe(1200);
  });
});
