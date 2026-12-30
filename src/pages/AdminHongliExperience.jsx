// 红利低波年线看板由同源 Cloudflare edge Worker 校验 api:hongli 后提供。
export default function AdminHongliExperience() {
  return (
    <iframe
      title="红利低波年线看板"
      src="/api/hongli/embed"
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
