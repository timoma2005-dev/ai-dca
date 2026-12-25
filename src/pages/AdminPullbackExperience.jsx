import { apiUrl } from '../app/apiBase.js';

// 回调助手（adminPullback，仅超级管理员）：美股回调看板（CNN 恐贪、VIX/VXN、RSI、PE 分位、宏观、分批加仓与信号验证）。
// 页面本体由后端 /opt/ai-dca-pullback/api.py（127.0.0.1:18093）以 iframe 提供（embed.html），
// 权限由 nginx auth_request（api:pullback）校验；数据由 collector.py 常驻采集（腾讯美股、Cboe、CNN、蛋卷、FRED、财政部、CDES）。
export default function AdminPullbackExperience() {
  return (
    <iframe
      title="回调助手"
      src={apiUrl('/api/pullback/embed')}
      sandbox="allow-scripts allow-same-origin"
      style={{
        width: '100%',
        height: 'calc(100vh - 150px)',
        minHeight: 760,
        border: '1px solid var(--border-color, #e2e8f0)',
        borderRadius: 12,
        background: '#f4f5f7',
      }}
    />
  );
}
