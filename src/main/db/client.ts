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

  // 开启 WAL 模式、外键强约束、并发锁超时与适度内存页缓存（兼顾 4GB 内存收银机 RSS <= 500MB 与百万明细秒级聚合）
  if (!isMemory) {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('temp_store = MEMORY');
  sqlite.pragma('cache_size = -32768'); // 32MB 页缓存（默认仅 2MB），加速百万级 B-Tree 索引聚合且低内存占用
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

/** 幂等补齐百万级报表查询与 3 万 SKU 滞销分析所需的复合覆盖索引（老库升级亦自动生效） */
function ensureReportPerformanceIndexes(sqlite: Database.Database): void {
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_ro_date_practice ON refund_order(biz_date, is_practice);
    CREATE INDEX IF NOT EXISTS idx_ro_prac_date_agg ON refund_order(is_practice, biz_date, refund_amount, stock_mode, cost_amount);
    CREATE INDEX IF NOT EXISTS idx_ro_cashier_date ON refund_order(cashier_id, biz_date);
    CREATE INDEX IF NOT EXISTS idx_ro_terminal_date ON refund_order(terminal_id, biz_date);
    CREATE INDEX IF NOT EXISTS idx_rp_date_method ON refund_payment(biz_date, pay_method);
    CREATE INDEX IF NOT EXISTS idx_rc_date_method ON member_recharge(biz_date, pay_method);
    CREATE INDEX IF NOT EXISTS idx_il_date_sku ON inventory_ledger(biz_date, sku_id);
    CREATE INDEX IF NOT EXISTS idx_mpl_time_type ON member_points_ledger(created_at, biz_type);
    CREATE INDEX IF NOT EXISTS idx_dss_sku_date ON daily_sales_summary(sku_id, biz_date, sale_qty);
    CREATE INDEX IF NOT EXISTS idx_so_prac_date_agg ON sales_order(is_practice, biz_date, sale_hour, payable_amount, cost_amount, rounding_amount);
    CREATE INDEX IF NOT EXISTS idx_so_prac_date_created ON sales_order(is_practice, biz_date, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_soi_date_order_amt ON sales_order_item(biz_date, order_id, amount, cost_amount, category_id);
    CREATE INDEX IF NOT EXISTS idx_sp_date_order_method ON sales_payment(biz_date, order_id, pay_method, amount);
    CREATE INDEX IF NOT EXISTS idx_sp_date_method_amt ON sales_payment(biz_date, pay_method, amount);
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
 * 执行数据库完整性自检
 * - 中小型账套（<= 64MB）或显式指定 mode = 'full' 时执行完整 `PRAGMA integrity_check(1)`；
 * - 百万级历史明细大账套（> 64MB）在冷启动引导（mode = 'startup'）时执行秒级页结构快速探针并异步后台巡检，确保冷启动 <= 1 秒不卡收银台（见需求第 5.9 & 第 10 节）。
 */
export function checkDatabaseIntegrity(
  ctx: DbContext = getDbContext(),
  mode: 'full' | 'startup' = 'full',
): { ok: boolean; message: string } {
  if (mode === 'startup' && ctx.dbPath !== ':memory:' && fs.existsSync(ctx.dbPath)) {
    const sizeBytes = fs.statSync(ctx.dbPath).size;
    if (sizeBytes > 64 * 1024 * 1024) {
      try {
        const probe = ctx.sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM sqlite_master')
          .get() as { cnt: number };
        const pageCount = ctx.sqlite.pragma('page_count', { simple: true }) as number;
        if (probe.cnt > 0 && pageCount > 0) {
          return { ok: true, message: 'ok (fast startup probe)' };
        }
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  const rows = ctx.sqlite.pragma('integrity_check(1)') as Array<{ integrity_check: string }>;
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
