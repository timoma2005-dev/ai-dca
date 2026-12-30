# ai-dca-cn-edge（Cloudflare Worker）

2026-12-29 原服务器宕机后，fast.freebacktrack.tech / cn.freebacktrack.tech 都由这个 Worker 提供。

- `src/index.js`：路由入口。/api/* 分发（service binding 到各云端 Worker）、cn-data/登录走 AuthDO、/api/rotator → RotatorDO、/api/etf-history（鉴权后读 KV）、其余为前端静态文件（Workers Static Assets，绑定 STATIC，目录 `./static`）。
- `src/authDo.js`：登录、RBAC、通知（原 /opt/ai-dca-auth + cn-data 的 SQLite 搬进 Durable Object）。鉴权：内部请求 `/api/sync/auth/check?perm=<权限码>`，带用户 authorization/cookie。
- `src/rotatorDo.js`：日内轮动。`src/etfHistory.js`：份额历史 cron。`src/hongli.js`：红利低波鉴权、KV 行情与采集，私有看板见 `../hongli/`。
- KV 绑定 `ASSETS`：只放数据，key 前缀 `/__data/`（外部访问 404）。
- 定时：`wrangler.toml` 的 `[triggers]`（UTC）。

发布：`tools/release.sh`（在仓库根同级的 pages/dist 构建后合并进 static/，上传资源，再 `wrangler deploy`）。
`static/` 不进 git（构建产物 + 旧哈希 chunk）。令牌只放环境变量 `CLOUDFLARE_API_TOKEN`，不要提交。
`relay/` 与 `tools/upload_assets.py` 只在出口会改写 api.cloudflare.com Authorization 的环境（Hark 沙箱）需要；普通环境直接 `npx wrangler deploy` 即可。
