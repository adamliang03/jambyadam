#!/usr/bin/env bash
# 导出整站静态高清长图（≤10MB）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
mkdir -p export

echo "→ 正在导出静态长图…"
node scripts/export-static-long.mjs "$@"

echo ""
ls -lh export/jam-wechat-long.png export/jam-wechat-long.jpg 2>/dev/null || true
