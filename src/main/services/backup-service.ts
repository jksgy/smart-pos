/**
 * 第 9 阶段：SQLite 在线不锁库热备份、AES-256-GCM 加密、多目录镜像、自动轮转清理、一键安全恢复与系统数据管理 Service
 *
 * 严格落实需求第 5.8 & 5.9 节全部规范：
 * 1. 使用 SQLite Online Backup API (`sqlite.backup()`) 在线热备份，收银高峰期亦绝不锁库；
 * 2. 标准备份文件命名：`backup_店铺名_yyyyMMdd_HHmmss.db(.gz)(.enc)`；
 * 3. 支持本机默认目录（优先 D:\SmartPOS_Backups，无 D 盘时回退应用数据 backups 目录）+ 第二镜像目录（U盘/移动硬盘/局域网共享）；
 * 4. 自动保留最近 N 份（默认 30 份）并清理超额历史备份；
 * 5. 四大触发时机：每日定时（默认 23:30）+ 每次营业日结后 + 软件关闭退出时 + 店长手动立即备份；
 * 6. 五步零风险一键恢复：解密解压 -> 只读完整性自检 (`PRAGMA integrity_check`) -> 恢复前自动先备份当前库 (`pre_restore`) -> 原子替换并重连 -> 刷新缓存；
 * 7. 非业务日志清理（仅清理打印日志与登录日志）与超级管理员三重验证高危数据初始化（需输入“确认清空”）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import bcrypt from 'bcryptjs';
import Database from 'better-sqlite3';
import { and, desc, eq, lt } from 'drizzle-orm';
import { AppError } from '@shared/errors';
import type {
  BackupPolicyConfig,
  BackupRecordDTO,
  BackupTriggerType,
  RestoreBackupResultDTO,
} from '@shared/types/backup-hardware';
import { getShanghaiParts } from '@shared/utils/biz-date';
import type {
  CleanNonBusinessLogsInput,
  CreateManualBackupInput,
  RestoreBackupInput,
  SystemDataReinitInput,
  UpdateBackupPolicyInput,
  VerifyBackupFileInput,
} from '@shared/validation/backup-hardware-schemas';
import { sessionManager } from '../app/session-manager';
import { closeDatabase, DbContext, getDbContext, initDatabase } from '../db/client';
import { AuditRepository } from '../db/repositories/audit-repo';
import * as schema from '../db/schema';
import { ensureBaseDictionaries } from '../db/seed';
import { logger } from '../utils/logger';
import { getAppPaths } from '../utils/paths';
import {
  decodeBackupPayload,
  encodeBackupPayload,
  isBackupBufferEncrypted,
} from './backup-crypto';
import { productIndexCache } from './product-index-cache';

const BACKUP_POLICY_SETTING_KEY = 'system.backup_policy';

interface StoredBackupPolicy extends Omit<BackupPolicyConfig, 'hasPassword'> {
  /** 仅保存在本地 SQLite system_setting 中的备份加密口令（从不向前端明文回传） */
  savedPassword: string;
}

/** 计算默认首选备份目录：若本机存在 D:\ 盘且可写，优先使用 D:\SmartPOS_Backups；否则使用 userData/backups */
function resolveDefaultPrimaryBackupDir(): string {
  const appPaths = getAppPaths();
  // 测试环境下（临时目录包含 smartpos- 或 .tmp-userdata）始终隔离在各自临时目录内，避免污染宿主机 D 盘
  if (
    appPaths.userDataDir.includes('smartpos-') ||
    appPaths.userDataDir.includes('.tmp-userdata')
  ) {
    return appPaths.backupDir;
  }
  if (process.platform === 'win32' && fs.existsSync('D:\\')) {
    try {
      const dBackup = 'D:\\SmartPOS_Backups';
      fs.mkdirSync(dBackup, { recursive: true });
      return dBackup;
    } catch {
      return appPaths.backupDir;
    }
  }
  return appPaths.backupDir;
}

/** 清洗店铺名称用于安全文件名 */
function sanitizeStoreNameForFile(rawName: string): string {
  const cleaned = rawName.trim().replace(/[\\/:*?"<>|\s]+/g, '_');
  return cleaned || '智慧收银门店';
}

/** 生成 yyyyMMdd_HHmmss 时间戳（上海时区） */
function formatBackupTimestamp(nowMs: number): { stamp: string; ymd: string; hhmm: string } {
  const p = getShanghaiParts(nowMs);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const ymd = `${p.year}${pad(p.month)}${pad(p.day)}`;
  const hhmm = `${pad(p.hour)}:${pad(p.minute)}`;
  const hms = `${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
  return { stamp: `${ymd}_${hms}`, ymd: `${p.year}-${pad(p.month)}-${pad(p.day)}`, hhmm };
}

/** 对候选 SQLite 数据库文件做只读完整性与核心表结构校验 */
function verifySqliteCandidateFile(candidateDbPath: string): {
  integrityCheck: string;
  orderCount: number;
  productCount: number;
} {
  const roDb = new Database(candidateDbPath, { readonly: true });
  try {
    const rows = roDb.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const first = rows[0]?.integrity_check ?? 'unknown';
    if (rows.length !== 1 || first !== 'ok') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: `备份文件数据库完整性校验未通过：${rows.map((r) => r.integrity_check).join('; ')}`,
      });
    }

    // 验证关键业务表存在且可读
    const orderRow = roDb
      .prepare('SELECT COUNT(*) AS cnt FROM sales_order')
      .get() as { cnt: number };
    const prodRow = roDb
      .prepare('SELECT COUNT(*) AS cnt FROM product WHERE deleted_at IS NULL')
      .get() as { cnt: number };

    return {
      integrityCheck: 'ok',
      orderCount: Number(orderRow?.cnt ?? 0),
      productCount: Number(prodRow?.cnt ?? 0),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError({
      code: 'BUSINESS_RULE_VIOLATION',
      message: `备份数据库表结构不匹配或已损坏：${err instanceof Error ? err.message : String(err)}`,
    });
  } finally {
    roDb.close();
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let lastScheduledYmd = '';

export class BackupService {
  constructor(private readonly ctx: DbContext = getDbContext()) {}

  private readStoredPolicy(): StoredBackupPolicy {
    const defaultDir = resolveDefaultPrimaryBackupDir();
    const row = this.ctx.db
      .select()
      .from(schema.systemSetting)
      .where(
        and(
          eq(schema.systemSetting.key, BACKUP_POLICY_SETTING_KEY),
          eq(schema.systemSetting.scopeTerminalId, 0),
        ),
      )
      .get();

    const fallback: StoredBackupPolicy = {
      primaryDir: defaultDir,
      secondaryDir: '',
      dailyAutoEnabled: true,
      dailyAutoTime: '23:30',
      backupOnSettlement: true,
      backupOnShutdown: true,
      retainCount: 30,
      compress: true,
      encrypt: false,
      savedPassword: '',
    };

    if (!row) return fallback;
    try {
      const parsed = JSON.parse(row.value) as Partial<StoredBackupPolicy>;
      return {
        primaryDir: parsed.primaryDir || defaultDir,
        secondaryDir: parsed.secondaryDir ?? '',
        dailyAutoEnabled: parsed.dailyAutoEnabled ?? true,
        dailyAutoTime: parsed.dailyAutoTime || '23:30',
        backupOnSettlement: parsed.backupOnSettlement ?? true,
        backupOnShutdown: parsed.backupOnShutdown ?? true,
        retainCount: parsed.retainCount ?? 30,
        compress: parsed.compress ?? true,
        encrypt: parsed.encrypt ?? false,
        savedPassword: parsed.savedPassword ?? '',
      };
    } catch {
      return fallback;
    }
  }

  /** 读取当前备份策略（自动脱敏密码字段） */
  getPolicy(skipAuth = false): BackupPolicyConfig {
    if (!skipAuth) {
      sessionManager.requirePermission('admin.access');
    }
    const stored = this.readStoredPolicy();
    return {
      primaryDir: stored.primaryDir,
      secondaryDir: stored.secondaryDir,
      dailyAutoEnabled: stored.dailyAutoEnabled,
      dailyAutoTime: stored.dailyAutoTime,
      backupOnSettlement: stored.backupOnSettlement,
      backupOnShutdown: stored.backupOnShutdown,
      retainCount: stored.retainCount,
      compress: stored.compress,
      encrypt: stored.encrypt,
      hasPassword: stored.savedPassword.length > 0,
    };
  }

  /** 更新备份策略配置 */
  updatePolicy(input: UpdateBackupPolicyInput): BackupPolicyConfig {
    const { session } = sessionManager.requirePermission('system.backup.create');
    const prev = this.readStoredPolicy();

    const nextPassword =
      input.newPassword !== undefined && input.newPassword.trim() !== ''
        ? input.newPassword.trim()
        : prev.savedPassword;

    if (input.encrypt && !nextPassword) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '开启 AES-256 备份加密时，必须设置加密密码',
      });
    }

    fs.mkdirSync(input.primaryDir, { recursive: true });

    const nextStored: StoredBackupPolicy = {
      primaryDir: input.primaryDir,
      secondaryDir: input.secondaryDir.trim(),
      dailyAutoEnabled: input.dailyAutoEnabled,
      dailyAutoTime: input.dailyAutoTime,
      backupOnSettlement: input.backupOnSettlement,
      backupOnShutdown: input.backupOnShutdown,
      retainCount: input.retainCount,
      compress: input.compress,
      encrypt: input.encrypt,
      savedPassword: nextPassword,
    };

    const now = Date.now();
    this.ctx.db
      .insert(schema.systemSetting)
      .values({
        key: BACKUP_POLICY_SETTING_KEY,
        scopeTerminalId: 0,
        value: JSON.stringify(nextStored),
        updatedBy: session.employee.id,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [schema.systemSetting.key, schema.systemSetting.scopeTerminalId],
        set: {
          value: JSON.stringify(nextStored),
          updatedBy: session.employee.id,
          updatedAt: now,
        },
      })
      .run();

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'system.backup.policy_update',
      module: 'system',
      targetType: 'backup_policy',
      targetId: 'global',
      afterValue: {
        primaryDir: nextStored.primaryDir,
        secondaryDir: nextStored.secondaryDir,
        dailyAutoEnabled: nextStored.dailyAutoEnabled,
        dailyAutoTime: nextStored.dailyAutoTime,
        retainCount: nextStored.retainCount,
        compress: nextStored.compress,
        encrypt: nextStored.encrypt,
      },
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return this.getPolicy(true);
  }

  /** 查询历史备份记录列表（最多返回最近 100 条并实时检测磁盘文件是否存在） */
  listRecords(): BackupRecordDTO[] {
    sessionManager.requirePermission('admin.access');
    const rows = this.ctx.db
      .select()
      .from(schema.backupRecord)
      .orderBy(desc(schema.backupRecord.id))
      .limit(100)
      .all();

    return rows.map((r) => ({
      id: r.id,
      filePath: r.filePath,
      fileName: path.basename(r.filePath),
      fileExists: Boolean(r.filePath && fs.existsSync(r.filePath)),
      fileSizeBytes: r.fileSize ?? 0,
      trigger: r.trigger as BackupTriggerType,
      compressed: r.compressed === 1,
      encrypted: r.encrypted === 1,
      sha256: r.sha256 ?? '',
      status: (r.status === 'success' ? 'success' : 'failed') as 'success' | 'failed',
      error: r.error,
      createdAt: r.createdAt,
    }));
  }

  /**
   * 执行 SQLite 在线不锁库热备份（Online Backup API）
   */
  async createBackup(params?: {
    trigger?: BackupTriggerType;
    input?: CreateManualBackupInput;
    skipAuth?: boolean;
  }): Promise<BackupRecordDTO> {
    const trigger = params?.trigger ?? 'manual';
    let operatorId: number | null = null;

    if (!params?.skipAuth) {
      const { session } = sessionManager.requirePermission('system.backup.create');
      operatorId = session.employee.id;
    } else {
      operatorId = sessionManager.getSession()?.employee.id ?? null;
    }

    const policy = this.readStoredPolicy();
    const effectivePwd =
      params?.input?.passwordOverride?.trim() || policy.savedPassword;
    const useEncrypt = Boolean(
      params?.input?.passwordOverride?.trim() ? true : policy.encrypt,
    );

    const storeRow = this.ctx.db.select().from(schema.store).where(eq(schema.store.id, 1)).get();
    const safeStoreName = sanitizeStoreNameForFile(
      storeRow?.shortName || storeRow?.name || '智慧收银',
    );

    const now = Date.now();
    const { stamp } = formatBackupTimestamp(now);
    const tempSnapshotPath = path.join(
      os.tmpdir(),
      `spos_online_snap_${now}_${process.pid}.db`,
    );

    fs.mkdirSync(policy.primaryDir, { recursive: true });

    try {
      // 1. 调用 SQLite Online Backup API 热拷贝一致快照，全程不阻塞主业务库读写！
      await this.ctx.sqlite.backup(tempSnapshotPath);

      const rawSqliteBuf = fs.readFileSync(tempSnapshotPath);
      const encoded = encodeBackupPayload(rawSqliteBuf, {
        compress: policy.compress,
        encrypt: useEncrypt,
        password: effectivePwd,
      });

      let baseFileName = `backup_${safeStoreName}_${stamp}${encoded.extension}`;
      let targetPath = path.join(policy.primaryDir, baseFileName);
      // 防止同一秒内连续触发两次备份产生同名覆盖（如恢复前自动快照 + 手动备份）
      if (fs.existsSync(targetPath)) {
        baseFileName = `backup_${safeStoreName}_${stamp}_${now % 1000}${encoded.extension}`;
        targetPath = path.join(policy.primaryDir, baseFileName);
      }

      fs.writeFileSync(targetPath, encoded.outputBuffer);

      // 2. 若配置了第二镜像目录（如 U 盘或共享目录），容错同步复制一份
      if (policy.secondaryDir) {
        try {
          fs.mkdirSync(policy.secondaryDir, { recursive: true });
          fs.copyFileSync(targetPath, path.join(policy.secondaryDir, baseFileName));
        } catch (mirrorErr) {
          logger.warn(
            `[Backup] 第二镜像目录 (${policy.secondaryDir}) 写入跳过:`,
            mirrorErr,
          );
        }
      }

      // 3. 自动按 retainCount 清理主备份目录中超额的历史旧备份
      this.pruneOldBackupFiles(policy.primaryDir, policy.retainCount);

      // 4. 写入 backup_record 表
      const inserted = this.ctx.db
        .insert(schema.backupRecord)
        .values({
          filePath: targetPath,
          fileSize: encoded.outputBuffer.length,
          trigger,
          compressed: policy.compress ? 1 : 0,
          encrypted: useEncrypt ? 1 : 0,
          sha256: encoded.sha256,
          status: 'success',
          error: null,
          createdBy: operatorId,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      return {
        id: inserted.id,
        filePath: inserted.filePath,
        fileName: path.basename(inserted.filePath),
        fileExists: true,
        fileSizeBytes: inserted.fileSize ?? 0,
        trigger,
        compressed: inserted.compressed === 1,
        encrypted: inserted.encrypted === 1,
        sha256: inserted.sha256 ?? '',
        status: 'success',
        error: null,
        createdAt: inserted.createdAt,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.ctx.sqlite.open) {
        logger.error('[Backup] 创建备份失败:', err);
        this.ctx.db
          .insert(schema.backupRecord)
          .values({
            filePath: '',
            fileSize: 0,
            trigger,
            compressed: policy.compress ? 1 : 0,
            encrypted: useEncrypt ? 1 : 0,
            sha256: null,
            status: 'failed',
            error: errMsg,
            createdBy: operatorId,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }
      throw err;
    } finally {
      if (fs.existsSync(tempSnapshotPath)) {
        fs.rmSync(tempSnapshotPath, { force: true });
      }
    }
  }

  private pruneOldBackupFiles(dirPath: string, retainCount: number): void {
    try {
      const entries = fs
        .readdirSync(dirPath)
        .filter((name) => name.startsWith('backup_') && /\.(db|gz|enc)$/i.test(name))
        .map((name) => {
          const full = path.join(dirPath, name);
          const stat = fs.statSync(full);
          return { full, mtimeMs: stat.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);

      if (entries.length > retainCount) {
        const toDelete = entries.slice(retainCount);
        for (const item of toDelete) {
          fs.rmSync(item.full, { force: true });
        }
      }
    } catch (err) {
      logger.warn('[Backup] 清理超额旧备份文件时出现警告:', err);
    }
  }

  /** 仅校验备份文件是否加密、密码是否正确及数据库完整性（不覆盖生产库） */
  verifyBackupFile(input: VerifyBackupFileInput): {
    encrypted: boolean;
    integrityCheck: string;
    orderCount: number;
    productCount: number;
  } {
    sessionManager.requirePermission('system.backup.restore');
    if (!fs.existsSync(input.filePath)) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: `未找到指定的备份文件：${input.filePath}`,
      });
    }

    const fileBuf = fs.readFileSync(input.filePath);
    const encrypted = isBackupBufferEncrypted(fileBuf);
    const effectivePwd = input.password?.trim() || this.readStoredPolicy().savedPassword;
    const rawSqlite = decodeBackupPayload(fileBuf, effectivePwd);

    const tempVerifyPath = path.join(
      os.tmpdir(),
      `spos_verify_${Date.now()}_${process.pid}.db`,
    );
    try {
      fs.writeFileSync(tempVerifyPath, rawSqlite);
      const checked = verifySqliteCandidateFile(tempVerifyPath);
      return {
        encrypted,
        ...checked,
      };
    } finally {
      if (fs.existsSync(tempVerifyPath)) {
        fs.rmSync(tempVerifyPath, { force: true });
      }
    }
  }

  /**
   * 五步零风险一键恢复：
   * 1. 解密并解压目标备份文件 -> 2. 只读完整性自检 -> 3. 自动先热备份当前生产库 ->
   * 4. 安全关闭连接、清理旧 WAL/SHM 并原子覆盖生产库 -> 5. 热重连新库并刷新内存缓存
   */
  async restoreFromBackup(input: RestoreBackupInput): Promise<RestoreBackupResultDTO> {
    sessionManager.requirePermission('system.backup.restore');

    let sourcePath = input.filePath?.trim() ?? '';
    if (!sourcePath && input.backupId) {
      const rec = this.ctx.db
        .select()
        .from(schema.backupRecord)
        .where(eq(schema.backupRecord.id, input.backupId))
        .get();
      if (!rec || !rec.filePath) {
        throw new AppError({ code: 'NOT_FOUND', message: '未找到对应的备份记录' });
      }
      sourcePath = rec.filePath;
    }

    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new AppError({
        code: 'NOT_FOUND',
        message: '备份文件不存在或已被移动删除',
        suggestion: '请选择磁盘上真实存在的备份文件后再恢复。',
      });
    }

    if (this.ctx.dbPath === ':memory:') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '内存数据库模式不支持磁盘文件覆盖恢复，请使用文件数据库测试',
      });
    }

    const targetDbPath = this.ctx.dbPath;
    const storedPolicy = this.readStoredPolicy();
    const effectivePwd = input.password?.trim() || storedPolicy.savedPassword;

    // 第 1 步 & 第 2 步：在不动当前库的前提下先完成解密、解压与完整性自检！
    const rawFileBuf = fs.readFileSync(sourcePath);
    const decodedSqliteBuf = decodeBackupPayload(rawFileBuf, effectivePwd);

    const tempVerifyDb = path.join(
      os.tmpdir(),
      `spos_restore_stage_${Date.now()}_${process.pid}.db`,
    );

    try {
      fs.writeFileSync(tempVerifyDb, decodedSqliteBuf);
      const checkInfo = verifySqliteCandidateFile(tempVerifyDb);

      // 第 3 步：恢复前自动先对当前库执行一次 pre_restore 保护备份
      let safetyPreBackupPath = '';
      try {
        const preRec = await this.createBackup({
          trigger: 'pre_restore',
          skipAuth: true,
        });
        safetyPreBackupPath = preRec.filePath;
      } catch (preErr) {
        // 极端情况（如当前生产库恰因断电严重损坏已无法热备）：退化为直接拷贝原文件兜底
        logger.warn('[Backup] 当前库热备失败，退化为原始文件拷贝保护:', preErr);
        const rawFallbackPath = path.join(
          storedPolicy.primaryDir,
          `corrupted_before_restore_${Date.now()}.db.bak`,
        );
        if (fs.existsSync(targetDbPath)) {
          fs.mkdirSync(storedPolicy.primaryDir, { recursive: true });
          fs.copyFileSync(targetDbPath, rawFallbackPath);
          safetyPreBackupPath = rawFallbackPath;
        }
      }

      // 第 4 步：关闭当前数据库连接，清理旧 WAL / SHM，原子替换数据库文件
      const appPaths = getAppPaths();
      closeDatabase();
      for (const suffix of ['-wal', '-shm']) {
        const walFile = `${targetDbPath}${suffix}`;
        if (fs.existsSync(walFile)) {
          fs.rmSync(walFile, { force: true });
        }
      }
      fs.copyFileSync(tempVerifyDb, targetDbPath);

      // 第 5 步：重新初始化数据库连接（自动执行迁移兼容老版本备份 + 挂载防删触发器）并刷新缓存
      initDatabase({
        dbPath: targetDbPath,
        backupDir: appPaths.backupDir,
      });
      productIndexCache.rebuild();
      sessionManager.clear();

      logger.info(`[Backup] 数据库成功从 ${sourcePath} 恢复，保护快照: ${safetyPreBackupPath}`);
      return {
        restoredFromPath: sourcePath,
        safetyPreBackupPath,
        integrityCheck: checkInfo.integrityCheck,
        restoredOrderCount: checkInfo.orderCount,
        restoredProductCount: checkInfo.productCount,
      };
    } finally {
      if (fs.existsSync(tempVerifyDb)) {
        fs.rmSync(tempVerifyDb, { force: true });
      }
    }
  }

  // ==================== 非业务日志清理 & 超级管理员数据初始化 ====================

  /** 清理非业务运行日志（仅清理超期打印日志与员工登录记录，绝不触碰财务单据与审计日志） */
  cleanNonBusinessLogs(input: CleanNonBusinessLogsInput): {
    deletedPrintLogs: number;
    deletedLoginLogs: number;
  } {
    const { session } = sessionManager.requirePermission('setting.business.manage');
    const cutoffMs = Date.now() - input.keepDays * 86_400_000;

    const pRes = this.ctx.db
      .delete(schema.printLog)
      .where(lt(schema.printLog.createdAt, cutoffMs))
      .run();
    const lRes = this.ctx.db
      .delete(schema.employeeLoginLog)
      .where(lt(schema.employeeLoginLog.createdAt, cutoffMs))
      .run();

    const auditRepo = new AuditRepository(this.ctx.db);
    auditRepo.insert({
      action: 'system.logs.clean',
      module: 'system',
      targetType: 'logs',
      targetId: `keep_${input.keepDays}d`,
      afterValue: {
        deletedPrintLogs: pRes.changes,
        deletedLoginLogs: lRes.changes,
      },
      operatorId: session.employee.id,
      terminalId: session.terminal.id,
    });

    return {
      deletedPrintLogs: pRes.changes,
      deletedLoginLogs: lRes.changes,
    };
  }

  /**
   * 超级管理员高危操作：系统数据初始化（重置为全新待初始化向导状态）
   * 严格要求：超级管理员 owner + 登录密码验证 + 精确输入“确认清空” + 清空前强制先自动备份！
   */
  async reinitializeSystemData(
    input: SystemDataReinitInput,
  ): Promise<{ safetyBackupPath: string; reinitialized: true }> {
    const { session } = sessionManager.requirePermission('system.data.init');
    if (!session.isOwner) {
      throw new AppError({
        code: 'PERMISSION_DENIED',
        message: '仅限超级管理员（店主）账号可执行系统数据初始化',
      });
    }
    if (input.confirmPhrase !== '确认清空') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        message: '二次确认口令不匹配，请准确输入“确认清空”四个字',
      });
    }

    const empRow = this.ctx.db
      .select()
      .from(schema.employee)
      .where(eq(schema.employee.id, session.employee.id))
      .get();
    if (!empRow || !bcrypt.compareSync(input.adminPassword, empRow.passwordHash)) {
      throw new AppError({
        code: 'INVALID_CREDENTIALS',
        message: '超级管理员密码验证未通过，已取消清空操作',
      });
    }

    if (this.ctx.dbPath === ':memory:') {
      throw new AppError({
        code: 'BUSINESS_RULE_VIOLATION',
        message: '内存数据库模式不支持文件重建初始化',
      });
    }

    // 清空前强制备份当前全量数据！
    const safetyRec = await this.createBackup({
      trigger: 'pre_init',
      skipAuth: true,
    });

    const targetDbPath = this.ctx.dbPath;
    const appPaths = getAppPaths();

    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = `${targetDbPath}${suffix}`;
      if (fs.existsSync(f)) {
        fs.rmSync(f, { force: true });
      }
    }

    const freshCtx = initDatabase({
      dbPath: targetDbPath,
      backupDir: appPaths.backupDir,
    });
    ensureBaseDictionaries(freshCtx);
    productIndexCache.rebuild(freshCtx);
    sessionManager.clear();

    logger.warn(`[Backup] 店主已执行系统数据初始化，原库已安全备份至: ${safetyRec.filePath}`);
    return {
      safetyBackupPath: safetyRec.filePath,
      reinitialized: true,
    };
  }
}

/** 启动主进程每日定时自动备份轮询调度器（每 45 秒轻量检查一次） */
export function startAutoBackupScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    try {
      const ctx = getDbContext();
      if (ctx.dbPath === ':memory:') return;
      const svc = new BackupService(ctx);
      const policy = svc.getPolicy(true);
      if (!policy.dailyAutoEnabled) return;

      const { ymd, hhmm } = formatBackupTimestamp(Date.now());
      if (hhmm === policy.dailyAutoTime && lastScheduledYmd !== ymd) {
        lastScheduledYmd = ymd;
        void svc
          .createBackup({ trigger: 'schedule', skipAuth: true })
          .then((rec) => logger.info(`[Backup] 每日定时自动备份完成: ${rec.filePath}`))
          .catch((e) => logger.error('[Backup] 每日定时自动备份异常:', e));
      }
    } catch {
      // 数据库未就绪或正在切换时忽略
    }
  }, 45_000);
}

export function stopAutoBackupScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

/** 营业日结成功后触发自动备份（若策略开启且非内存测试库） */
export function triggerAutoBackupAfterSettlement(ctx: DbContext): void {
  if (ctx.dbPath === ':memory:') return;
  try {
    const svc = new BackupService(ctx);
    const policy = svc.getPolicy(true);
    if (!policy.backupOnSettlement) return;
    void svc
      .createBackup({ trigger: 'settlement', skipAuth: true })
      .then((rec) => logger.info(`[Backup] 营业日结后自动热备完成: ${rec.filePath}`))
      .catch((e) => {
        if (ctx.sqlite.open) {
          logger.warn('[Backup] 营业日结后自动热备跳过:', e);
        }
      });
  } catch (err) {
    logger.warn('[Backup] 检查日结自动备份策略跳过:', err);
  }
}
