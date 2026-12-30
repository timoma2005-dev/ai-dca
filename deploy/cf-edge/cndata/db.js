// worker 版：数据库由 Durable Object 提供（与 auth 共用一个 SQLite）。
export const nowIso = () => new Date().toISOString();
export function withTransaction(db, fn) {
  if (db.transactionSync) return db.transactionSync(fn);
  return fn();
}
export function openDb() { if (globalThis.__aidcaDb) return globalThis.__aidcaDb; throw new Error('db not ready'); }
export function closeDb() {}
