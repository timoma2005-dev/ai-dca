import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../app/apiBase.js';

// 回调助手（adminPullback，仅超级管理员）：美股回调看板（CNN 恐贪、VIX/VXN、RSI、PE 分位、宏观、分批加仓与信号验证）。
// 页面本体由后端 /opt/ai-dca-pullback/api.py（127.0.0.1:18093）以 iframe 提供（embed.html），
// 权限由 nginx auth_request（api:pullback）校验；数据由 collector.py 常驻采集。
// iframe 不自己滚动：embed 通过 postMessage 报告内容高度，这里把 iframe 撑满，只保留外层一个滚动条，
// 避免上下滑动时内外两层滚动不同步；外层滚动时把可见区域回传给 embed，用于定位弹窗。
export default function AdminPullbackExperience() {
  const frameRef = useRef(null);
  const [height, setHeight] = useState(1200);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const post = (msg) => {
      try { frame.contentWindow?.postMessage(msg, '*'); } catch { /* frame gone */ }
    };
    const sendView = () => {
      const rect = frame.getBoundingClientRect();
      post({ pb: 'view', top: Math.max(0, -rect.top), vh: window.innerHeight });
    };
    const onMessage = (e) => {
      if (e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
      if (e.data.pb === 'height' && Number.isFinite(e.data.h)) {
        setHeight(Math.max(400, Math.ceil(e.data.h)));
        sendView();
      } else if (e.data.pb === 'toTop') {
        const rect = frame.getBoundingClientRect();
        if (rect.top < 0) frame.scrollIntoView({ block: 'start' });
      } else if (e.data.pb === 'needView') {
        sendView();
      }
    };
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; sendView(); });
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <iframe
      ref={frameRef}
      title="回调助手"
      src={apiUrl('/api/pullback/embed')}
      sandbox="allow-scripts allow-same-origin allow-popups"
      scrolling="no"
      style={{
        display: 'block',
        width: '100%',
        height,
        border: 0,
        borderRadius: 16,
        overflow: 'hidden',
        background: '#0a0a0a',
      }}
    />
  );
}
