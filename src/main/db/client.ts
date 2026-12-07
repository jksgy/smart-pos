/**
 * SQLite + Drizzle 数据库连接、WAL 配置、版本化自动迁移、完整性自检与同步事务封装
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { drizzle, BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema';
import { ensureImmutableTriggers } from './triggers';

export type DrizzleDb = BetterSQLite3Database<typeof schema>;

export interface DbContext {
  sqlite: Database.Database;
  db: DrizzleDb;
  dbPath: string;
}

let activeContext: DbContext | null = null;

/** 解析迁移脚本目录（兼容开发环境、Vitest 测试环境与打包后的 extraResources） */
export function resolveMigrationsFolder(): string {
  const prodCandidate = process.resourcesPath
    ? path.join(process.resourcesPath, 'migrations')
    : '';
  if (prodCandidate && fs.existsSync(prodCandidate)) {
    return prodCandidate;
  }
  // 开发环境或测试环境
  const devCandidate = path.resolve(__dirname, '../../src/main/db/migrations');
  if (fs.existsSync(devCandidate)) {
    return devCandidate;
  }
  const cwdCandidate = path.resolve(process.cwd(), 'src/main/db/migrations');
  if (fs.existsSync(cwdCandidate)) {
    return cwdCandidate;
  }
  throw new Error('未找到数据库迁移脚本目录 migrations');
}

export interface InitDatabaseOptions {
  /** 数据库文件路径，测试可传 ":memory:" */
  dbPath: string;
  /** 迁移前自动备份目录（内存库忽略） */
  backupDir?: string;
  /** 自定义迁移目录（可选） */
  migrationsFolder?: string;
}

/**
 * 初始化数据库连接、设置 PRAGMA、执行迁移并安装防删触发器
 */
export function initDatabase(options: InitDatabaseOptions): DbContext {
  const { dbPath, backupDir } = options;
  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    // 若数据库已存在且非空，在执行迁移前做一次快速文件拷贝保护
    if (backupDir && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
      fs.mkdirSync(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const preMigrateCopy = path.join(backupDir, `pre_check_${stamp}.db`);
      // 仅在尚未创建 __drizzle_migrations 表或有新迁移时留存备份
      const tempCheck = new Database(dbPath, { readonly: true });
      let appliedCount = 0;
      try {
        const row = tempCheck
          .prepare(
            "SELECT count(*) as cnt FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
          )
          .get() as { cnt: number };
        if (row.cnt > 0) {
          const cntRow = tempCheck
            .prepare('SELECT count(*) as cnt FROM __drizzle_migrations')
            .get() as { cnt: number };
          appliedCount = cntRow.cnt;
        }
      } finally {
        tempCheck.close();
      }

      const folder = options.migrationsFolder ?? resolveMigrationsFolder();
      const journalPath = path.join(folder, 'meta', '_journal.json');
      let totalMigrations = 0;
      if (fs.existsSync(journalPath)) {
        const journal = JSON.parse(fs.readFileSync(journalPath, 'utf-8')) as {
          entries?: unknown[];
        };
        totalMigrations = journal.entries?.length ?? 0;
      }
      if (appliedCount > 0 && appliedCount < totalMigrations) {
        fs.copyFileSync(dbPath, preMigrateCopy);
      }
    }
  }

  const sqlite = new Database(dbPath);

  // 开启 WAL 模式、外键强约束与并发锁超时（见需求第 2 节与设计方案）
  if (!isMemory) {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });
  const migrationsFolder = options.migrationsFolder ?? resolveMigrationsFolder();

  migrate(db, { migrationsFolder });
  ensureImmutableTriggers(sqlite);
  ensureReportPerformanceIndexes(sqlite);

  const ctx: DbContext = { sqlite, db, dbPath };
  activeContext = ctx;
  return ctx;
}

/** 幂等补齐百万级报表查询所需的复合覆盖索引（老库升级亦自动生效） */
function ensureReportPerformanceIndexes(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_ro_date_practice ON refund_order(biz_date, is_practice);
    CREATE INDEX IF NOT EXISTS idx_ro_cashier_date ON refund_order(cashier_id, biz_date);
    CREATE INDEX IF NOT EXISTS idx_ro_terminal_date ON refund_order(terminal_id, biz_date);
    CREATE INDEX IF NOT EXISTS idx_rp_date_method ON refund_payment(biz_date, pay_method);
    CREATE INDEX IF NOT EXISTS idx_rc_date_method ON member_recharge(biz_date, pay_method);
    CREATE INDEX IF NOT EXISTS idx_il_date_sku ON inventory_ledger(biz_date, sku_id);
    CREATE INDEX IF NOT EXISTS idx_mpl_time_type ON member_points_ledger(created_at, biz_type);
  `);
}

/** 获取当前已初始化的数据库上下文 */
export function getDbContext(): DbContext {
  if (!activeContext) {
    throw new Error('数据库尚未初始化');
  }
  return activeContext;
}

/** 关闭当前数据库连接 */
export function closeDatabase(): void {
  if (activeContext) {
    activeContext.sqlite.close();
    activeContext = null;
  }
}

/**
 * 执行数据库完整性自检（PRAGMA integrity_check）
 */
export function checkDatabaseIntegrity(
  ctx: DbContext = getDbContext(),
): { ok: boolean; message: string } {
  const rows = ctx.sqlite.pragma('integrity_check') as Array<{ integrity_check: string }>;
  const first = rows[0]?.integrity_check ?? 'unknown';
  if (rows.length === 1 && first === 'ok') {
    return { ok: true, message: 'ok' };
  }
  const msg = rows.map((r) => r.integrity_check).join('; ');
  return { ok: false, message: msg };
}

/**
 * 在单一 SQLite 同步事务中执行业务逻辑，任一步骤抛出异常自动全部回滚
 * @param fn 事务体回调
 * @param options.fullSync 结账等关键金融事务可开启临时 FULL 同步级别防断电丢单
 */
export function runInTransaction<T>(
  fn: (ctx: DbContext) => T,
  options?: { ctx?: DbContext; fullSync?: boolean },
): T {
  const ctx = options?.ctx ?? getDbContext();
  const needFullSync = Boolean(options?.fullSync && ctx.dbPath !== ':memory:');

  if (needFullSync) {
    ctx.sqlite.pragma('synchronous = FULL');
  }

  try {
    const wrapped = ctx.sqlite.transaction(() => fn(ctx));
    return wrapped.immediate();
  } finally {
    if (needFullSync) {
      ctx.sqlite.pragma('synchronous = NORMAL');
    }
  }
}
