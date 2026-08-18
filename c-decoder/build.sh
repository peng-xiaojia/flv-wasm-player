#!/usr/bin/env bash
# 在装有 Emscripten 的环境里执行，把 openH264（C++）编译成浏览器可加载的 wasm 胶水模块。
# 产物：flv-h264-decoder.js + flv-h264-decoder.wasm
# 用法：./c-decoder/build.sh    （产物在 c-decoder/ 目录下）

set -euo pipefail
cd "$(dirname "$0")"

OPENH264_DIR="${OPENH264_DIR:-./openh264}"
LIB="$OPENH264_DIR/libopenh264.a"
API="$OPENH264_DIR/codec/api"

if [ ! -f "$LIB" ]; then
  echo "未找到 $LIB，先构建 openH264 静态库..."
  echo "提示：不同版本的 openh264 构建参数可能略有差异，以仓库官方 README 为准。"
  (cd "$OPENH264_DIR" && emmake make ENABLE64BIT=Yes BUILDTYPE=Release)
fi

em++ -O3 \
  -I"$API" \
  openh264_wrapper.cpp "$LIB" \
  -s WASM=1 \
  -s MODULARIZE=1 \
  -s EXPORT_ES6=1 \
  -s ENVIRONMENT=web,worker \
  -s ALLOW_MEMORY_GROWTH=1 \
  -s FILESYSTEM=0 \
  -s ASSERTIONS=0 \
  -s STACK_SIZE=5242880 \
  -s "EXPORTED_FUNCTIONS=[\"_wasm_create\",\"_wasm_decode\",\"_wasm_get_width\",\"_wasm_get_height\",\"_wasm_get_yuv\",\"_wasm_destroy\",\"_malloc\",\"_free\"]" \
  -s "EXPORTED_RUNTIME_METHODS=[\"HEAPU8\"]" \
  -o flv-h264-decoder.js

echo ""
echo "✅ 完成：flv-h264-decoder.js / flv-h264-decoder.wasm"
echo "👉 把这两个文件复制到 Vue 项目的 public/ 目录，组件里 wasm-url=\"/flv-h264-decoder.js\" 即可。"
