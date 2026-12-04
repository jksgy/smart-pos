/**
 * RFC 9562 标准 UUIDv7 生成器（前后端通用，零外部依赖）
 * 特点：高 48 位为 Unix 毫秒时间戳，保证数据库主键按时间单调递增，利于 SQLite 索引局部性与防重幂等
 */

export function generateUuidV7(nowMs: number = Date.now()): string {
  const bytes = new Uint8Array(16);

  // 填充随机字节（兼容浏览器 Web Crypto 与 Node 环境）
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  // 前 48 位写入大端序毫秒时间戳
  const ts = BigInt(nowMs);
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // 版本号 7 (0111xxxx)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  // 变体 RFC 4122 (10xxxxxx)
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
