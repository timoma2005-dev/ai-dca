import { pathToFileURL } from 'node:url';
import { openDb } from '../db.js';
import { getTodayShanghaiDate, isTradingDayShanghai } from './detectionSupport.js';
import { runDetectionCycle } from './detection.js';
import { runHoldingsSummary } from './holdingsSummary.js';
import { buildEveningDigest, writeEveningDigestFile, runEveningDigestForAccount, loadFundHistories, fetchLivePremiums } from './eveningDigest.js';

export async function runDetectionRunner(argv = process.argv.slice(2)) {
  const args = Object.fromEntries(argv.filter(arg => arg.startsWith('--')).map(arg => {
    const index = arg.indexOf('=');
    return index < 0 ? [arg.slice(2), true] : [arg.slice(2,index), arg.slice(index+1)];
  }));
  // --db /path 和 --db=/path 都可使用。
  argv.forEach((arg, index) => { if (arg.startsWith('--') && !arg.includes('=') && argv[index+1] && !argv[index+1].startsWith('--')) args[arg.slice(2)] = argv[index+1]; });
  const mode = args.mode || 'detection';
  const date = args.date || getTodayShanghaiDate();
  const reason = args.reason || (mode === 'summary' ? 'holdings-scheduled' : 'scheduled');
  const report = {mode, date, reason, users:0, detection:{triggered:0, delivered:0}, summary:{delivered:0, skipped:0, skipReasons:{}}, digest:{delivered:0, skipped:0, skipReasons:{}}, errors:[]};
  let db;
  try {
    db = openDb(args.db || process.env.CN_DATA_DB_PATH || '/var/lib/ai-dca-cn-data/cn-data.db');
    const accounts = db.prepare("SELECT owner_user_id, record_id FROM notify_user_records WHERE record_type='client' AND record_id LIKE 'account:%'").all()
      .filter(row => !args.userId || row.owner_user_id === args.userId)
      .map(row => ({userId:row.owner_user_id, clientId:row.record_id}));
    report.users = accounts.length;
    const tradingDay = isTradingDayShanghai(date);
    console.log('[detection-runner]', JSON.stringify({mode, date, users:accounts.length, dryRun:Boolean(args['dry-run']), kind:args.kind || 'all', allowPartial:Boolean(args.partial)}));
    // 同一轮里各账户持仓高度重叠（纳指 ETF），快照共享避免重复拉行情。
    const sharedSnapshots = new Map();
    let digest = null;
    if (mode === 'digest') {
      const live = await fetchLivePremiums(loadFundHistories().map((f) => f.code), date);
      digest = buildEveningDigest({ todayShanghai: date, live });
      if (!digest || digest.date !== date) {
        console.log('[detection-runner] digest skip: no fresh data for ' + date + (digest ? ' (latest ' + digest.date + ')' : ''));
        console.log(JSON.stringify(report));
        return report;
      }
      writeEveningDigestFile(digest);
    }
    for (const account of accounts) {
      try {
        if (args['dry-run']) continue;
        if (mode === 'summary' && !tradingDay) { report.summary.skipped++; report.summary.skipReasons['non-trading-day'] = (report.summary.skipReasons['non-trading-day'] || 0) + 1; continue; }
        if (mode === 'digest') {
          const result = await runEveningDigestForAccount(db, account, digest, {reason});
          if (result.delivered) report.digest.delivered++;
          else {
            report.digest.skipped++;
            const sr = result.skipped || 'unknown';
            report.digest.skipReasons[sr] = (report.digest.skipReasons[sr] || 0) + 1;
          }
        } else if (mode === 'summary') {
          const result = await runHoldingsSummary(db, account, args.kind || 'all', date, {reason, allowPartial:Boolean(args.partial), sharedSnapshots});
          if (result.delivered) report.summary.delivered++;
          else {
            report.summary.skipped++;
            const sr = result.skipped || 'unknown';
            report.summary.skipReasons[sr] = (report.summary.skipReasons[sr] || 0) + 1;
          }
        } else if (mode === 'detection') {
          const result = await runDetectionCycle(db, account, {reason});
          report.detection.triggered += result.summary?.triggeredCount || 0;
          report.detection.delivered += result.summary?.deliveredCount || 0;
        } else throw new Error('invalid-mode');
      } catch { report.errors.push({userId:account.userId, error:'account-run-failed'}); }
    }
    if (mode === 'summary' && !tradingDay) console.log('[detection-runner] skip: non-trading-day');
    console.log(JSON.stringify(report));
    return report;
  } finally { db?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDetectionRunner().catch(() => { console.error('[detection-runner] fatal: unable to open or read database'); process.exitCode = 1; });
}
