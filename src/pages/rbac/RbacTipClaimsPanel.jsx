import { useCallback, useEffect, useState } from 'react';
import { rbacAdminApi } from '../../app/rbac/rbacAdminApi.js';
import { ErrorNote, Panel, buttonClass, formatTime, subtleButtonClass } from './rbacUi.jsx';

const STATUS_TEXT = { pending: '待核对', approved: '已发徽章', rejected: '已忽略' };
const FILTERS = [['pending', '待核对'], ['', '全部']];

/** 打赏申请：用户打赏后留下付款昵称，这里核对到账后发放永久「支持者」徽章（角色 svip）。 */
export function RbacTipClaimsPanel({ onLoaded, onChanged }) {
  const [status, setStatus] = useState('pending');
  const [claims, setClaims] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(0);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await rbacAdminApi.listTipClaims(status);
      setClaims(Array.isArray(data.claims) ? data.claims : []);
      onLoaded?.(Number(data.pending) || 0);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [status, onLoaded]);

  useEffect(() => { load(); }, [load]);

  async function resolve(claim, action) {
    setBusyId(claim.id);
    try {
      await rbacAdminApi.resolveTipClaim(claim.id, action);
      await load();
      if (action === 'approve') onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(0);
    }
  }

  return (
    <Panel
      title="打赏申请"
      description="在微信 / 支付宝账单里按付款昵称核对到账后点「发徽章」，对方会收到站内信，徽章永久有效。没查到就点「忽略」，对方可以重新申请。"
      actions={FILTERS.map(([key, label]) => (
        <button key={label} type="button" className={status === key ? buttonClass : subtleButtonClass} onClick={() => setStatus(key)} aria-pressed={status === key}>{label}</button>
      ))}
    >
      <ErrorNote error={error} />
      <ul className="mt-3 divide-y divide-slate-100" aria-label="打赏申请">
        {claims.map((claim) => (
          <li key={claim.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3" data-testid="tip-claim-row">
            <div className="min-w-0 flex-1 text-sm">
              <div className="font-semibold text-slate-900">
                <span className="break-all">{claim.username || claim.userId}</span>
                <span className="ml-2 text-xs font-normal text-slate-400">{formatTime(claim.createdAt)}</span>
              </div>
              <div className="mt-0.5 break-words text-slate-600">付款昵称：<span className="font-semibold text-slate-900">{claim.payerName}</span></div>
              {claim.note ? <div className="mt-0.5 break-words text-xs text-slate-500">{claim.note}</div> : null}
            </div>
            {claim.status === 'pending' ? (
              <div className="flex shrink-0 gap-2">
                <button type="button" className={subtleButtonClass} disabled={busyId === claim.id} onClick={() => resolve(claim, 'reject')}>忽略</button>
                <button type="button" className={buttonClass} disabled={busyId === claim.id} onClick={() => resolve(claim, 'approve')} data-testid="tip-claim-approve">发徽章</button>
              </div>
            ) : (
              <span className={`shrink-0 text-xs font-semibold ${claim.status === 'approved' ? 'text-emerald-600' : 'text-slate-400'}`}>
                {STATUS_TEXT[claim.status] || claim.status}{claim.handledBy ? ` · ${claim.handledBy}` : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
      {loading ? <p className="mt-3 text-xs text-slate-400">正在加载…</p> : null}
      {!loading && !claims.length ? <p className="mt-3 text-xs text-slate-400">{status === 'pending' ? '没有待核对的申请。' : '还没有人申请。'}</p> : null}
    </Panel>
  );
}
