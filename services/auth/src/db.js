import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(here, '..', 'migrations');

export function resolveDbPath() {
  return process.env.AUTH_DB_PATH || '/var/lib/ai-dca-auth/auth.sqlite';
}

function applyMigrations(db) {
  // Simple forward-only migration runner keyed by filename.
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name)
  );
  // 004–010 是线上手动执行的增量权限调整，不在自动列表里；011 兼容两种库（按现有 vip / svip 权限下放）。
  const files = ['001-init.sql', '002-rbac.sql', '003-outbox-lease.sql', '011-open-all.sql'];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    // 每个迁移文件与 schema_migrations 记录在同一事务内，失败整体回滚。
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
  }
}

export function openDb(dbPath = resolveDbPath()) {
  if (dbPath !== ':memory:') {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  // Set busy timeout FIRST, before any other pragma that might block on a lock.
  // WAL for concurrent readers; busy timeout so writers wait instead of failing fast.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA synchronous = NORMAL');
  applyMigrations(db);
  return db;
}

export function closeDb(db) {
  db?.close();
}
