# 红利低波年线看板（adminHongli）

原在服务器 /opt/ai-dca-hongli（hongli_api.py :18092，未进 git，12-29 随服务器丢失）。这里是备份：
- embed.html：12-20 版看板本体，前端算偏离度/赔率/回测；fetch('data.json')、POST 'refresh'（相对 /api/hongli/）。
- data.json：12-24 数据快照（csindex H20269/H20955/931446）。

不放 public/，因为该 tab 仅超级管理员可见（权限码 api:hongli），要由 Worker 鉴权后提供：
GET /api/hongli/embed、GET /api/hongli/data.json、POST /api/hongli/refresh；每日 19:05（北京）采集写 KV /__data/hongli/。
前端入口 src/pages/AdminHongliExperience.jsx（iframe → /api/hongli/embed）。
