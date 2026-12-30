// switchMonitorLoop.js — 每秒执行一次的切换策略监控常驻循环。
// 替代原每分钟 cron：DB 连接只打开一次，交易时段判断由 runMonitorTick 内部
// 的 isInTradingSession 完成（工作日 09:30-11:30 / 13:00-15:00），非交易时段
// 的 tick 直接返回 skipped，开销可忽略。
// 日志策略：只记录触发/推送/异常 tick + 每 5 分钟一次心跳，避免 1 秒粒度刷屏。
import { openDb, closeDb } from '../db.js';
import { runMonitorTick } from './switchMonitor.js';

const dbPath = process.env.CN_DATA_DB_PATH || '/var/lib/ai-dca-cn-data/cn-data.db';
const INTERVAL_MS = Number(process.env.SWITCH_MONITOR_INTERVAL_MS || 1000);
const HEARTBEAT_MS = 5 * 60 * 1000;

let db = null;
let shuttingDown = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function handleSignal(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[switch-monitor-loop] received ${signal}, shutting down`);
}

process.on('SIGTERM', () => handleSignal('SIGTERM'));
process.on('SIGINT', () => handleSignal('SIGINT'));

async function main() {
  db = openDb(dbPath);
  console.log(`[switch-monitor-loop] started db=${dbPath} interval=${INTERVAL_MS}ms`);
  let lastHeartbeat = 0;
  while (!shuttingDown) {
    const tickStart = Date.now();
    try {
      const summary = await runMonitorTick(db, { now: new Date() });
      const interesting = (summary.triggered || 0) > 0 || (summary.pushed || 0) > 0;
      const abnormalSkip = summary.skipped && summary.skipped !== 'outside-trading-session';
      if (interesting || abnormalSkip || summary.error) {
        console.log('[switch-monitor] ' + JSON.stringify(summary));
      } else if (tickStart - lastHeartbeat >= HEARTBEAT_MS) {
        console.log('[switch-monitor] heartbeat ' + JSON.stringify({ at: new Date().toISOString(), skipped: summary.skipped || null }));
        lastHeartbeat = tickStart;
      }
    } catch (error) {
      console.error('[switch-monitor] tick failed', error && error.message ? error.message : error);
    }
    const elapsed = Date.now() - tickStart;
    const wait = Math.max(0, INTERVAL_MS - elapsed);
    if (wait > 0) await sleep(wait);
    // tick 超过 1 秒时不补跑，直接进入下一轮，避免雪崩。
  }
  closeDb(db);
  console.log('[switch-monitor-loop] stopped');
}

main().catch((error) => {
  console.error('[switch-monitor-loop] fatal', error);
  closeDb(db);
  process.exitCode = 1;
});
