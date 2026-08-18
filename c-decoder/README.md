# C 解码器（openH264 → wasm）

这里是把 **C/C++ 解码器编译成浏览器可加载 .wasm** 的部分。前端只需预加载
`flv-h264-decoder.js`（Emscripten 胶水，它内部会再加载 `flv-h264-decoder.wasm`）。

## 1. 准备 Emscripten

```bash
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh
```

## 2. 拉取 openH264（Cisco 开源 H.264 解码器）

```bash
cd c-decoder
git clone https://github.com/cisco/openh264.git
```

## 3. 编译

```bash
./build.sh
```

脚本会：
1. 用 `emmake make` 编译 openH264 静态库 `libopenh264.a`；
2. 用 `em++` 把 `openh264_wrapper.cpp`（我们定义的 C ABI）与静态库链接，
   以 `MODULARIZE + EXPORT_ES6` 方式导出为 ES 模块。

产物：
- `flv-h264-decoder.js`
- `flv-h264-decoder.wasm`

把这两个文件放进 Vue 项目的 `public/` 目录即可。

> ⚠️ openH264 不同版本的 Emscripten 构建参数可能有差异，若 `make` 参数不识别，
> 以 openH264 仓库官方 README 的 emscripten 章节为准。

## 4. 自定义其它 C 解码器

只要 C 代码导出与 `openh264_wrapper.cpp` 相同的 6 个函数
（`wasm_create / wasm_decode / wasm_get_width / wasm_get_height / wasm_get_yuv / wasm_destroy`），
前端适配层 `src/player/decoder/OpenH264Decoder.ts` 无需改动即可使用。
