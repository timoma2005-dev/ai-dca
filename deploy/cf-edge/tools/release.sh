#!/bin/sh
# 前端发布（Workers Static Assets）：repo 构建 → 合并进 static/（保留旧哈希文件）→ 经 relay 上传资源 → wrangler deploy
set -e
cd "$(dirname "$0")/.."
( cd ../repo && VITE_OUT_DIR=../pages/dist npx vite build )
cp -r ../pages/dist/. static/ && rm -f static/_headers static/_redirects
python3 tools/upload_assets.py
npx wrangler deploy
