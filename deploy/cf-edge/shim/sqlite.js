// node:sqlite DatabaseSync 的最小兼容层，底层是 Durable Object 的同步 SQLite（ctx.storage.sql）。
export class DatabaseSync {
  constructor(arg) {
    if (arg && typeof arg === 'object' && arg.sql) { this.storage = arg; this.sql = arg.sql; }
    else { throw new Error('DatabaseSync unavailable in worker'); }
  }
  exec(text) {
    const t = String(text || '').trim();
    if (/^(BEGIN|COMMIT|ROLLBACK|PRAGMA\s+(busy_timeout|journal_mode|synchronous))/i.test(t)) return;
    this.sql.exec(t);
  }
  transactionSync(fn) { return this.storage.transactionSync(fn); }
  prepare(text) {
    const sql = this.sql;
    const norm = (args) => args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
    return {
      get: (...args) => { const rows = sql.exec(text, ...norm(args)).toArray(); return rows[0]; },
      all: (...args) => sql.exec(text, ...norm(args)).toArray(),
      iterate: (...args) => sql.exec(text, ...norm(args)).toArray()[Symbol.iterator](),
      run: (...args) => {
        const cur = sql.exec(text, ...norm(args));
        cur.toArray();
        const last = sql.exec('SELECT last_insert_rowid() AS id').one().id;
        return { changes: cur.rowsWritten, lastInsertRowid: last };
      },
    };
  }
  close() {}
}
