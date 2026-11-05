#!/usr/bin/env bash
# macOS / Linux 一键启动：切到脚本所在目录后启动服务，参数透传（如 ./start.sh 8080）
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 Node.js，请先安装 22.13 及以上版本：https://nodejs.org" >&2
  exit 1
fi

exec node server/index.js "$@"
