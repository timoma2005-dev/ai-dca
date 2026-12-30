# 红利低波年线看板（adminHongli）

`embed.html` 是仅供超级管理员使用的看板，随 `deploy/cf-edge/src/hongli.js` 打包进 Worker 模块，不放进 `public/` 或 Workers Static Assets。公开的 `public/hongli/static/vendor/echarts.min.js` 仅为图表库，不含看板及行情数据。

- `GET /api/hongli/embed`：返回受 `api:hongli` 权限保护的 HTML，首页 iframe 从同源加载。
- `GET /api/hongli/data.json`：返回 KV `/__data/hongli/data.json`，首次采集前使用本目录的历史种子 `data.json`。
- `POST /api/hongli/refresh`：同源校验、鉴权后从中证指数接口更新三个指数，完整成功才写 KV。
- 北京时间工作日 19:05（UTC 11:05）由 Worker cron 运行同一采集逻辑；接口和看板响应均为 `private, no-store`。

原看板来自宕机服务器的备份；历史样本 `data.json` 是 2026-12-23 的快照，不代表当前交易日。发布后应由超级管理员手动刷新一次，并检查最新日期。
