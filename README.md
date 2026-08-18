# FLV WASM Player（C 解码器版）

一个可直接嵌入 **Vue 3 项目**的 FLV 播放器：

- **解复用**：纯 TypeScript 手写的 FLV 增量解析器（AVC + AAC，带 Range seek 重新同步）
- **视频解码**：默认走 **openH264（C/C++ 编译成 .wasm）**，加载失败自动回退 WebCodecs
- **音频解码**：WebCodecs AudioDecoder（AAC-LC）→ AudioWorklet 播放
- **渲染**：WebGL 把 I420(YUV) 转 RGB；WebCodecs 的 VideoFrame 走 2D canvas
- **预加载的就是 .wasm**（以及它的 Emscripten 胶水 .js），不是 .asme

## 原理

```
FLV 字节流 ──fetch──▶ FlvDemuxer ──▶ AVC NALU ──▶ openH264(.wasm) ──▶ I420 ──▶ WebGL ──▶ 画面
                              └────────▶ AAC frame ──▶ AudioDecoder ──▶ AudioWorklet ──▶ 声音
```

## 快速开始（本目录自带的 demo）

```bash
npm install
npm run dev
```

浏览器打开后粘贴一个 `.flv` 点播地址或 HTTP-FLV 直播地址即可。

> ✅ 本目录已附带**编译好并通过验证**的 `flv-h264-decoder.js / .wasm`（在 `public/` 下）。
> 直接 `npm run dev` 后，在输入框粘贴 `/test.flv`（或本机地址
> `http://127.0.0.1:5173/test.flv`）即可看到 C 解码器（openH264→wasm）解码出的画面。
>
> 没编译 .wasm 也能跑：组件会自动回退到 WebCodecs（Chrome / Edge）。
> 想自己重新编译 C 解码器，见下方「编译 C 解码器」。

## 嵌入你自己的 Vue 项目

复制这些文件到你的项目：

```text
src/player/**            ← 整个目录（解复用/解码/渲染/拉流，无外部运行时依赖）
src/components/FlvPlayer.vue
```

然后在你的页面里：

```vue
<script setup lang="ts">
import FlvPlayer from './components/FlvPlayer.vue'
</script>

<template>
  <FlvPlayer
    src="https://example.com/live.flv"
    engine="wasm"
    wasm-url="/flv-h264-decoder.js"
    autoplay
  />
</template>
```

### Props

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `src` | `string` | — | FLV 地址（点播 .flv 或 HTTP-FLV） |
| `wasm-url` | `string` | `/flv-h264-decoder.js` | C 解码器胶水 js 地址，.wasm 放同目录 |
| `engine` | `'auto' \| 'wasm' \| 'webcodecs'` | `'wasm'` | wasm 失败自动回退 WebCodecs |
| `autoplay` | `boolean` | `false` | 自动播放（受浏览器策略约束） |
| `muted` | `boolean` | `false` | 静音 |
| `controls` | `boolean` | `true` | 显示控制条 |

事件：`@state`（idle/loading/playing/paused/ended/error）、`@time`。

## 编译 C 解码器为 .wasm

需要 Emscripten。完整步骤见 [c-decoder/README.md](./c-decoder/README.md)，大致：

```bash
cd c-decoder
git clone https://github.com/cisco/openh264.git
./build.sh        # 产出 flv-h264-decoder.js + flv-h264-decoder.wasm
```

把两个产物放进你 Vue 项目的 `public/` 目录即可，组件会 `fetch + instantiateStreaming` 预加载。

## 引擎选择

| engine | 解码器 | 说明 |
| --- | --- | --- |
| `wasm` | openH264（C） | 你要求的方式；软解，全浏览器可跑（需 .wasm） |
| `webcodecs` | VideoDecoder（原生） | 更快/可能硬件加速，但依赖浏览器支持 |
| `auto` | 有 WebCodecs 用 WebCodecs，否则 wasm | 均衡 |

## 目录结构

```text
src/
  components/FlvPlayer.vue      Vue 播放器组件（控制条/全屏/音量）
  player/
    index.ts                    门面 FlvWasmPlayer（时钟/调度/seek）
    flv/demuxer.ts              FLV 增量解复用
    flv/avc.ts                  AVCC/Annex-B/SPS/PPS 解析
    flv/asc.ts                  AAC AudioSpecificConfig 解析
    decoder/OpenH264Decoder.ts  C 解码器 wasm 适配层
    decoder/WebCodecsEngine.ts  WebCodecs 视频+音频回退引擎
    decoder/wasmLoader.ts       加载 .wasm 胶水模块
    render/renderer.ts          WebGL YUV→RGB
    audio/audioSink.ts          AudioWorklet PCM 播放
    stream/fetchStream.ts       fetch 渐进拉流
c-decoder/                      C 源码 + Emscripten 构建脚本
```

## 已知限制 / 下一步

- 视频：H.264（AVC）；音频：AAC-LC。HEVC/VP6/MP3 暂未接入（demuxer 已留位）。
- 点播 seek 依赖服务端支持 Range，画面会等到下一个关键帧；直播流不支持 seek。
- A/V 同步用墙钟做基准，长时播放可能有轻微漂移（可改为 AudioContext 主时钟）。
- 音频走 WebCodecs；若想把 AAC 也编译成 C 解码器，可在 `c-decoder` 加 FDK-AAC 并用同样 ABI。
```
