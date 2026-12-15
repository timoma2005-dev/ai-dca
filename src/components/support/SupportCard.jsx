import { ChevronRight, Gem, Heart } from 'lucide-react';
import { openTipDialog } from '../../app/accountAuthEvents.js';

/** 账号菜单里的打赏入口：普通用户说明全部功能已开放；支持者显示徽章永久有效。 */
export function SupportCard({ supporter = false, onOpened }) {
  const open = () => { onOpened?.(); openTipDialog({ source: 'account-menu' }); };
  return (
    <button
      type="button"
      className={`block w-full rounded-xl border px-3 py-2.5 text-left transition-colors ${supporter ? 'border-violet-200 bg-violet-50/60 hover:bg-violet-50' : 'border-rose-200 bg-rose-50/60 hover:bg-rose-50'}`}
      onClick={open}
      data-testid="support-card"
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 text-xs font-bold ${supporter ? 'text-violet-900' : 'text-rose-900'}`}>
          {supporter ? <Gem className="h-3.5 w-3.5" aria-hidden="true" /> : <Heart className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true" />}
          {supporter ? '支持者徽章 · 永久有效' : '全部功能已对你开放'}
        </span>
        <span className={`inline-flex shrink-0 items-center text-[11px] font-semibold ${supporter ? 'text-violet-700' : 'text-rose-600'}`}>
          {supporter ? '再次打赏' : '打赏支持'}<ChevronRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </div>
      <p className={`mt-1 text-[11px] leading-4 ${supporter ? 'text-violet-700' : 'text-rose-700'}`}>
        {supporter ? '谢谢你的支持，徽章显示在头像和昵称旁。' : '不再有 VIP / SVIP 和活跃天数要求。觉得好用，可以打赏支持服务器开销。'}
      </p>
    </button>
  );
}
