// 旧站硬切 301：freebacktrack.tech/* -> fast.freebacktrack.tech（保留路径与查询）。
// 2026-12-15 迁移终审确认 D1 无独占数据后由 banner 软跳转为永久重定向。
// from=old-site&auto=301 供新站 site_move 埋点识别来源。
export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = new URL('https://fast.freebacktrack.tech' + url.pathname + url.search);
    if (!target.searchParams.has('from')) target.searchParams.set('from', 'old-site');
    if (!target.searchParams.has('auto')) target.searchParams.set('auto', '301');
    return Response.redirect(target.toString(), 301);
  }
};
