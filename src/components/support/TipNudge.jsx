import { useEffect, useRef, useState } from 'react';
import { Heart, X } from 'lucide-react';
import { openTipDialog } from '../../app/accountAuthEvents.js';
import { trackFeatureEvent } from '../../app/analytics.js';
import { TIP_NUDGE_DWELL_MS, canShowTipNudge, snoozeTipNudge } from '../../app/tipNudge.js';

const TICK_MS = 5000;

/** 同一页面可见停留满 TIP_NUDGE_DWELL_MS 后出现的打赏轻提示（非模态，不挡操作）。 */
export function TipNudge({ activeTab = '', enabled = true, dwellMs = TIP_NUDGE_DWELL_MS }) {
  const [visible, setVisible] = useState(false);
  const dwellRef = useRef(0);

  useEffect(() => {
    dwellRef.current = 0;
    if (!enabled || visible || !canShowTipNudge()) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      dwellRef.current += TICK_MS;
      if (dwellRef.current < dwellMs) return;
      window.clearInterval(timer);
      if (!canShowTipNudge()) return;
      setVisible(true);
      trackFeatureEvent('tip', 'nudge_show', { tab: activeTab });
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [activeTab, enabled, visible, dwellMs]);

  if (!visible || !enabled) return null;
  const finish = (reason) => {
    snoozeTipNudge(reason);
    setVisible(false);
    trackFeatureEvent('tip', `nudge_${reason}`, { tab: activeTab });
    if (reason === 'click') openTipDialog({ source: 'nudge' });
  };
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[90] flex justify-center px-3 sm:bottom-6" data-testid="tip-nudge">
      <div className="pointer-events-auto flex w-full max-w-sm items-center gap-1 rounded-2xl border border-rose-100 bg-white py-1.5 pl-1.5 pr-1 shadow-[0_8px_30px_rgba(15,23,42,0.16)]">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-rose-50/60" onClick={() => finish('click')} data-testid="tip-nudge-open">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-500"><Heart className="h-4 w-4" fill="currentColor" aria-hidden="true" /></span>
          <span className="min-w-0">
            <span className="block text-[13px] font-bold text-slate-900">觉得网站好用？</span>
            <span className="block text-xs text-slate-500">欢迎随意打赏，支持网站继续运行</span>
          </span>
        </button>
        <button type="button" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600" onClick={() => finish('dismiss')} aria-label="关闭" data-testid="tip-nudge-close">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
