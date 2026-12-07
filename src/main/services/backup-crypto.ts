/**
 * 第 9 阶段：数据库备份文件 Gzip 压缩与 AES-256-GCM 认证加密编解码器
 *
 * 二进制信封格式（当开启 AES-256 加密时）：
 * - [0..7]   8 字节魔数 "SPOSBK01"
 * - [8]      1 字节标志位：bit0 (0x01) = Gzip 压缩，bit1 (0x02) = AES-256-GCM 加密
 * - [9..24]  16 字节随机 Salt（用于 scrypt 密钥派生）
 * - [25..36] 12 字节随机 IV（GCM 标准 96-bit Nonce）
 * - [37..52] 16 字节 GCM AuthTag（防篡改与密码正确性秒级校验）
 * - [53..]   密文负载
 *
 * 同时 100% 兼容未加密的标准 .db.gz (Gzip) 与原生 .db ("SQLite format 3\0") 文件！
 */

import crypto from 'crypto';
import zlib from 'zlib';
import { AppError } from '@shared/errors';

const MAGIC_HEADER = Buffer.from('SPOSBK01', 'ascii'); // 8 bytes
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii'); // 16 bytes
const FLAG_COMPRESSED = 0x01;
const FLAG_ENCRYPTED = 0x02;

export interface EncodeBackupOptions {
  compress: boolean;
  encrypt: boolean;
  password?: string;
}

/**
 * 将原始 SQLite 数据库字节编码为备份文件 Buffer，并返回推荐扩展名与 SHA-256 哈希
 */
export function encodeBackupPayload(
  rawSqliteBuf: Buffer,
  options: EncodeBackupOptions,
): {
  outputBuffer: Buffer;
  extension: '.db' | '.db.gz' | '.db.enc' | '.db.gz.enc';
  sha256: string;
} {
  let payload = rawSqliteBuf;
  if (options.compress) {
    payload = zlib.gzipSync(payload, { level: zlib.constants.Z_BEST_SPEED });
  }

  let outputBuffer: Buffer;
  let extension: '.db' | '.db.gz' | '.db.enc' | '.db.gz.enc';

  if (options.encrypt) {
    const pwd = options.password?.trim() ?? '';
    if (!pwd) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '已开启备份文件 AES-256 加密，请先设置备份加密密码',
      });
    }
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync(pwd, salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const flags = (options.compress ? FLAG_COMPRESSED : 0) | FLAG_ENCRYPTED;
    const flagBuf = Buffer.from([flags]);

    outputBuffer = Buffer.concat([MAGIC_HEADER, flagBuf, salt, iv, authTag, encrypted]);
    extension = options.compress ? '.db.gz.enc' : '.db.enc';
  } else {
    outputBuffer = payload;
    extension = options.compress ? '.db.gz' : '.db';
  }

  const sha256 = crypto.createHash('sha256').update(outputBuffer).digest('hex');
  return { outputBuffer, extension, sha256 };
}

/**
 * 检测备份文件 Buffer 是否为加密信封格式
 */
export function isBackupBufferEncrypted(fileBuf: Buffer): boolean {
  if (fileBuf.length < 53) return false;
  if (!fileBuf.subarray(0, 8).equals(MAGIC_HEADER)) return false;
  const flags = fileBuf[8] ?? 0;
  return (flags & FLAG_ENCRYPTED) !== 0;
}

/**
 * 解密并解压备份文件字节，还原并验证标准 SQLite3 数据库头
 */
export function decodeBackupPayload(fileBuf: Buffer, password?: string): Buffer {
  if (fileBuf.length < 16) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      message: '备份文件长度异常或已损坏，无法恢复',
    });
  }

  let working = fileBuf;

  // 1. 识别 SPOSBK01 加密信封
  if (working.length >= 53 && working.subarray(0, 8).equals(MAGIC_HEADER)) {
    const flags = working[8] ?? 0;
    const isEncrypted = (flags & FLAG_ENCRYPTED) !== 0;
    const isCompressed = (flags & FLAG_COMPRESSED) !== 0;

    if (isEncrypted) {
      const pwd = password?.trim() ?? '';
      if (!pwd) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          message: '该备份文件受 AES-256 密码保护，请输入备份密码后再执行恢复',
        });
      }
      const salt = working.subarray(9, 25);
      const iv = working.subarray(25, 37);
      const authTag = working.subarray(37, 53);
      const ciphertext = working.subarray(53);

      try {
        const key = crypto.scryptSync(pwd, salt, 32);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(authTag);
        working = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw new AppError({
          code: 'BUSINESS_RULE_VIOLATION',
          message: '备份解密失败：密码不正确，或备份文件已被损坏篡改',
          suggestion: '请核对备份时设置的加密密码后重试。',
        });
      }
    } else {
      working = working.subarray(53);
    }

    if (isCompressed) {
      try {
        working = zlib.gunzipSync(working);
      } catch {
        throw new AppError({
          code: 'BUSINESS_RULE_VIOLATION',
          message: '备份压缩包解压失败，文件可能已损坏',
        });
      }
    }
  } else if (working[0] === 0x1f && working[1] === 0x8b) {
    // 2. 识别标准 Gzip (.db.gz)
    try {
      working = zlib.gunzipSync(working);
    } catch {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: 'Gzip 备份文件解压失败，文件可能已损坏',
      });
    }
  }

  // 3. 校验最终还原出的字节流必须具备合法的 SQLite3 16 字节文件头
  if (working.length < 100 || !working.subarray(0, 16).equals(SQLITE_MAGIC)) {
    throw new AppError({
      code: 'BUSINESS_RULE_VIOLATION',
      message: '目标文件不是有效的智慧收银 SQLite 数据库备份',
    });
  }

  return working;
}
