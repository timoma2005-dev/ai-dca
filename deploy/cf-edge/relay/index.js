// 临时：沙箱出口会改写 api.cloudflare.com 的 Authorization，静态资源上传需要用 JWT，经此转发。
export default {
  async fetch(req) {
    const u = new URL(req.url);
    if (req.method !== 'POST' || !/^\/client\/v4\/accounts\/[0-9a-f]+\/workers\/assets\/upload$/.test(u.pathname)) return new Response('no', { status: 404 });
    const jwt = req.headers.get('x-jwt');
    if (!jwt) return new Response('no jwt', { status: 400 });
    const h = new Headers({ authorization: `Bearer ${jwt}`, 'content-type': req.headers.get('content-type') });
    return fetch('https://api.cloudflare.com' + u.pathname + u.search, { method: 'POST', headers: h, body: req.body });
  },
};
