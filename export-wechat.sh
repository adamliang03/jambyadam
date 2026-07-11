#!/usr/bin/env bash
# 生成微信公众号长图：静态 PNG 切片 + 5 段 GIF 动效，总大小 ≤10MB
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
mkdir -p export/wechat

echo "→ 正在导出微信长图（PNG + GIF 拼接）…"
echo "   项目目录: $ROOT"
node scripts/export-wechat-long.mjs "$@"

echo ""
echo "✓ 导出目录：export/wechat/"
echo "  · pieces/     — 按顺序上传到公众号的 PNG/GIF 切片"
echo "  · gifs/       — 5 个独立 GIF 素材"
echo "  · preview.html — 浏览器预览拼接效果"
