import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, X } from 'lucide-react';
import { trackFeatureEvent } from '../../app/analytics.js';
import { ALIPAY_RED_PACKET_DELAY_MS, canShowAlipayRedPacket, markAlipayRedPacketShown } from '../../app/alipayRedPacket.js';
import redPacketImg from '../../assets/tip/alipay-redpacket.jpg';

const TICK_MS = 1000;

/** 页面可见停留满 delayMs 后弹出支付宝红包码，每台设备每天最多一次。 */
export function AlipayRedPacketPopup({ activeTab = '', enabled = true, delayMs = ALIPAY_RED_PACKET_DELAY_MS }) {
  const [visible, setVisible] = useState(false);
  const elapsedRef = useRef(0);

  useEffect(() => {
    if (!enabled || visible || !canShowAlipayRedPacket()) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      elapsedRef.current += TICK_MS;
      if (elapsedRef.current < delayMs) return;
      window.clearInterval(timer);
      if (!canShowAlipayRedPacket()) return;
      markAlipayRedPacketShown('show');
      setVisible(true);
      trackFeatureEvent('redpacket', 'show', { tab: activeTab });
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [activeTab, enabled, visible, delayMs]);

  const close = useCallback((reason = 'dismiss') => {
    setVisible(false);
    trackFeatureEvent('redpacket', reason, { tab: activeTab });
  }, [activeTab]);

  useEffect(() => {
    if (!visible) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') close('dismiss'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, close]);

  if (!visible) return null;
  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-900/60 p-4" onClick={() => close('dismiss')} data-testid="redpacket-popup">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="支付宝扫码领红包"
        className="relative max-h-[92dvh] w-full max-w-[20rem] overflow-y-auto overscroll-contain rounded-3xl bg-white p-4 text-center shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <button type="button" aria-label="关闭" className="absolute right-2 top-2 z-10 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-slate-500 shadow-sm hover:bg-white hover:text-slate-800" onClick={() => close('dismiss')} data-testid="redpacket-close">
          <X className="h-4 w-4" />
        </button>
        <img src={redPacketImg} alt="支付宝红包码" width="640" height="925" className="block h-auto w-full rounded-2xl" data-testid="redpacket-img" />
        <h3 className="mt-3 text-base font-bold text-slate-900">支付宝扫码，免费领红包</h3>
        <p className="mt-1 text-xs leading-5 text-slate-500 [text-wrap:balance]">领红包不花你一分钱，还能帮作者分担一点服务器费用。手机上可保存图片，在支付宝「扫一扫」里从相册识别。</p>
        <div className="mt-3 flex gap-2">
          <button type="button" className="inline-flex h-10 flex-1 items-center justify-center rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-600 hover:bg-slate-50" onClick={() => close('dismiss')}>今天不再提示</button>
          <a href={redPacketImg} download="支付宝红包码.jpg" className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#1677ff] text-sm font-bold text-white hover:bg-[#0f63d9]" onClick={() => trackFeatureEvent('redpacket', 'save', { tab: activeTab })} data-testid="redpacket-save">
            <Download className="h-4 w-4" aria-hidden="true" />保存图片
          </a>
        </div>
      </div>
    </div>
  );
}
