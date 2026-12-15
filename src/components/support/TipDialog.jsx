import { useCallback, useEffect, useRef, useState } from 'react';
import { Gem, Heart, Loader2, X } from 'lucide-react';
import { useClickOutside } from '../../hooks/useClickOutside.js';
import { fetchTipClaim, submitTipClaim } from '../../app/authClient.js';
import { trackFeatureEvent } from '../../app/analytics.js';
import wechatQr from '../../assets/tip/tip-wechat.png';
import alipayQr from '../../assets/tip/tip-alipay.png';

const CHANNELS = [
  { key: 'wechat', label: '微信', dot: '#07c160', qr: wechatQr, hint: '微信扫一扫，金额随意' },
  { key: 'alipay', label: '支付宝', dot: '#1677ff', qr: alipayQr, hint: '支付宝扫一扫，金额随意' },
];
const primaryBtn = 'inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-500 px-4 text-sm font-bold text-white hover:bg-rose-600 disabled:opacity-60';
const ghostBtn = 'inline-flex h-11 flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-600 hover:bg-slate-50';
const fieldClass = 'mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-100';

/**
 * 打赏支持：收款码 →「我已打赏」→ 留付款昵称申请支持者徽章 → 管理员核对到账后发放。
 * 收款码是静态的，无法自动确认到账；打赏不对应任何功能。手机上是底部抽屉，桌面居中。
 */
export function TipDialog({ open, onClose, loggedIn = false, supporter = false, onLogin }) {
  const panelRef = useRef(null);
  const [step, setStep] = useState('pay');
  const [channel, setChannel] = useState('wechat');
  const [payerName, setPayerName] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const close = useCallback(() => onClose?.(), [onClose]);
  useClickOutside(panelRef, close, open);

  useEffect(() => {
    if (!open) return undefined;
    setStep('pay');
    setError('');
    trackFeatureEvent('tip', 'open', { loggedIn, supporter });
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close, loggedIn, supporter]);

  useEffect(() => {
    if (!open || !loggedIn || supporter) return undefined;
    let cancelled = false;
    fetchTipClaim().then((res) => { if (!cancelled) setPending(res?.claim?.status === 'pending'); }).catch(() => {});
    return () => { cancelled = true; };
  }, [open, loggedIn, supporter]);

  if (!open) return null;
  const active = CHANNELS.find((item) => item.key === channel) || CHANNELS[0];

  function handlePaid() {
    trackFeatureEvent('tip', 'paid_click', { channel, loggedIn, supporter });
    setStep(supporter ? 'sent' : 'claim');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (!payerName.trim()) { setError('请填写付款时的昵称'); return; }
    setBusy(true);
    setError('');
    try {
      await submitTipClaim({ payerName, note: [active.label, note.trim()].filter(Boolean).join(' · ') });
      trackFeatureEvent('tip', 'claim_submit', { channel });
      setPending(true);
      setStep('sent');
    } catch (err) {
      setError(err?.message || '提交失败，请稍后再试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[140] flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4" data-testid="tip-dialog">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="打赏支持"
        className="relative max-h-[92dvh] w-full overflow-y-auto overscroll-contain rounded-t-3xl bg-white px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-6 shadow-2xl sm:max-w-sm sm:rounded-3xl sm:pb-6"
      >
        <button type="button" aria-label="关闭" className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={close}>
          <X className="h-4 w-4" />
        </button>

        {step === 'pay' ? (
          <div className="text-center" data-testid="tip-step-pay">
            <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-rose-50 text-rose-500"><Heart className="h-5 w-5" fill="currentColor" aria-hidden="true" /></span>
            <h3 className="mt-3 text-lg font-bold text-slate-900">觉得好用？请作者喝杯咖啡</h3>
            <p className="mt-1.5 text-sm leading-6 text-slate-500 [text-wrap:balance]">网站全部功能免费开放，服务器和行情数据都是自费。打赏完全自愿，不影响任何功能。</p>
            <div className="mx-auto mt-4 grid w-full max-w-[15rem] grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="收款方式">
              {CHANNELS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={item.key === channel}
                  className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition-colors ${item.key === channel ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}
                  onClick={() => setChannel(item.key)}
                  data-testid={`tip-channel-${item.key}`}
                >
                  <span className="h-2 w-2 rounded-full" style={{ background: item.dot }} aria-hidden="true" />
                  {item.label}
                </button>
              ))}
            </div>
            <div className="mx-auto mt-3 w-52 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm">
              <img src={active.qr} alt={`${active.label}收款码`} width="480" height="480" className="block h-auto w-full rounded-lg" data-testid="tip-qr" />
            </div>
            <p className="mt-2 text-xs text-slate-500">{active.hint}。手机上可长按图片保存后在{active.label}里识别。</p>
            <div className="mt-4 flex gap-2">
              <button type="button" className={ghostBtn} onClick={close}>下次再说</button>
              <button type="button" className={primaryBtn} onClick={handlePaid} data-testid="tip-paid">我已打赏</button>
            </div>
            <p className="mt-3 text-[11px] leading-4 text-slate-400">打赏为自愿赠与，不对应任何功能权益或投资建议，不支持退款。</p>
          </div>
        ) : null}

        {step === 'claim' ? (
          <form className="text-center" onSubmit={handleSubmit} data-testid="tip-step-claim">
            <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-violet-50 text-violet-500"><Gem className="h-5 w-5" aria-hidden="true" /></span>
            <h3 className="mt-3 text-lg font-bold text-slate-900">谢谢！领一枚支持者徽章</h3>
            {loggedIn ? (
              <>
                <p className="mt-1.5 text-sm leading-6 text-slate-500 [text-wrap:balance]">
                  {pending ? '你已提交过申请，正在核对中；再次提交会更新之前填写的内容。' : '留下付款时的昵称，核对到账后会给你的账号点亮永久的「支持者」徽章。'}
                </p>
                <div className="mt-4 text-left">
                  <label className="block text-xs font-semibold text-slate-600" htmlFor="tip-payer-name">付款时的{active.label}昵称（方便核对）</label>
                  <input id="tip-payer-name" className={fieldClass} value={payerName} maxLength={40} onChange={(event) => setPayerName(event.target.value)} placeholder="例如：小马" autoComplete="off" />
                  <label className="mt-3 block text-xs font-semibold text-slate-600" htmlFor="tip-note">想说的话（选填）</label>
                  <textarea id="tip-note" className={fieldClass} rows={2} value={note} maxLength={100} onChange={(event) => setNote(event.target.value)} placeholder="付款时间、金额、功能建议都可以" />
                </div>
                {error ? <p className="mt-2 text-left text-xs font-medium text-rose-600" role="alert">{error}</p> : null}
                <div className="mt-4 flex gap-2">
                  <button type="button" className={ghostBtn} onClick={close}>不用了</button>
                  <button type="submit" className={primaryBtn} disabled={busy} data-testid="tip-claim-submit">
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}提交
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="mt-1.5 text-sm leading-6 text-slate-500 [text-wrap:balance]">徽章要挂在账号上。登录或注册后，在账号菜单的「打赏支持」里再点一次「我已打赏」即可申请。</p>
                <div className="mt-4 flex gap-2">
                  <button type="button" className={ghostBtn} onClick={close}>不用了</button>
                  <button type="button" className={primaryBtn} onClick={() => { close(); onLogin?.(); }} data-testid="tip-login">去登录</button>
                </div>
              </>
            )}
          </form>
        ) : null}

        {step === 'sent' ? (
          <div className="text-center" data-testid="tip-step-sent">
            <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-500"><Heart className="h-5 w-5" fill="currentColor" aria-hidden="true" /></span>
            <h3 className="mt-3 text-lg font-bold text-slate-900">{supporter ? '再次感谢' : '已收到'}</h3>
            <p className="mt-1.5 text-sm leading-6 text-slate-500 [text-wrap:balance]">
              {supporter ? '你的支持者徽章一直有效。' : '核对到账后会点亮「支持者」徽章，一般在 24 小时内，到时会有站内信通知。'}
            </p>
            <button type="button" className={`${primaryBtn} mt-4 w-full`} onClick={close}>好的</button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
