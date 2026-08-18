<script setup lang="ts">
import { ref, onMounted } from 'vue';
import FlvPlayer from './components/FlvPlayer.vue';

const url = ref('');
const activeUrl = ref('');
const engine = ref<'auto' | 'wasm' | 'webcodecs'>('wasm');
const wasmUrl = ref('/flv-h264-decoder.js');
const autoplay = ref(false);

function apply() {
  const v = url.value.trim();
  if (!v) return;
  activeUrl.value = v;
}

onMounted(() => {
  // 支持 ?src=/test.flv&engine=wasm&wasm=/flv-h264-decoder.js&autoplay=1
  const q = new URLSearchParams(location.search);
  const src = q.get('src');
  if (src) {
    url.value = src;
    activeUrl.value = src;
  }
  if (q.get('engine')) engine.value = q.get('engine') as typeof engine.value;
  if (q.get('wasm')) wasmUrl.value = q.get('wasm') as string;
  if (q.get('autoplay') === '1') autoplay.value = true;
});
</script>

<template>
  <div class="page">
    <h1>FLV WASM Player <span class="sub">C 解码器版（openH264 → .wasm）</span></h1>

    <p class="hint">
      视频默认用 <code>openH264</code>（C 编译成 .wasm）解码；<code>flv-h264-decoder.js/.wasm</code>
      放到 <code>public/</code> 后即可启用。加载失败会自动回退 <code>WebCodecs</code>。
    </p>

    <div class="toolbar">
      <input
        v-model="url"
        class="url"
        placeholder="粘贴 .flv 文件地址 或 HTTP-FLV 直播地址，回车加载"
        @keyup.enter="apply"
      />
      <button @click="apply">加载</button>
    </div>

    <div v-if="activeUrl" class="player-box">
      <FlvPlayer
        :key="activeUrl"
        :src="activeUrl"
        :engine="engine"
        :wasm-url="wasmUrl"
        :autoplay="autoplay"
      />
    </div>
    <div v-else class="empty">先在上方输入一个 FLV 地址（支持点播 .flv 与 HTTP-FLV 直播流）</div>

    <p class="note">
      没有编译 .wasm 时也能跑：组件会自动回退到 WebCodecs（Chrome / Edge）。
      也可以把 <code>engine</code> 显式改为 <code>"webcodecs"</code>。
    </p>
  </div>
</template>

<style scoped>
.page { max-width: 1000px; margin: 24px auto; padding: 0 16px; }
h1 { font-size: 22px; margin: 0 0 8px; }
.sub { font-size: 13px; color: #8ab4f8; font-weight: normal; }
.hint { font-size: 13px; color: #999; line-height: 1.7; }
.hint code, .note code { background: #222; padding: 1px 6px; border-radius: 4px; color: #9fdcff; }
.toolbar { display: flex; gap: 8px; margin: 16px 0; }
.url { flex: 1; padding: 10px 12px; border-radius: 8px; border: 1px solid #333; background: #1a1a1a; color: #eee; }
.toolbar button { padding: 10px 18px; border-radius: 8px; border: none; background: #2f7cf6; color: #fff; cursor: pointer; }
.player-box { margin-top: 16px; }
.empty { padding: 60px 0; text-align: center; color: #666; }
.note { font-size: 12px; color: #777; margin-top: 16px; }
</style>
