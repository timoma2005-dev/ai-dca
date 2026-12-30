// worker 版：数据库由 Durable Object 提供，这里只保留接口。
export function resolveDbPath() { return ''; }
export function openDb() { throw new Error('openDb not available in worker'); }
export function closeDb() {}
