<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { FlvWasmPlayer, type PlayerState, type DecoderEngine } from '../player';

const props = withDefaults(defineProps<{
  src: string;
  wasmUrl?: string;
  engine?: DecoderEngine;
  autoplay?: boolean;
  muted?: boolean;
  controls?: boolean;
}>(), {
  wasmUrl: '/flv-h264-decoder.js',
  engine: 'wasm',
  autoplay: false,
  muted: false,
  controls: true,
});

const emit = defineEmits<{
  (e: 'state', s: PlayerState): void;
  (e: 'time', ms: number): void;
}>();

const wrapRef = ref<HTMLDivElement>();
const glCanvasRef = ref<HTMLCanvasElement>();
const drawCanvasRef = ref<HTMLCanvasElement>();

const state = ref<PlayerState>('idle');
const currentTime = ref(0);
const duration = ref(0);
const volume = ref(1);
const engineName = ref('');
const errorMsg = ref('');

let player: FlvWasmPlayer | null = null;
let raf = 0;

const live = computed(() => duration.value <= 0);

function fmt(ms: number): string {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function tick() {
  if (player) {
    currentTime.value = player.getCurrentTime();
    duration.value = player.getDuration();
  }
  raf = requestAnimationFrame(tick);
}

async function toggle() {
  if (!player) return;
  if (state.value === 'playing') await player.pause();
  else await player.play();
}

function onSeek(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  player?.seek(v);
}

function onVolume(e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  volume.value = v;
  player?.setVolume(v);
}

function toggleFullscreen() {
  const el = wrapRef.value;
  if (!el) return;
  if (document.fullscreenElement) document.exitFullscreen();
  else el.requestFullscreen?.();
}

onMounted(async () => {
  player = new FlvWasmPlayer({
    url: props.src,
    glCanvas: glCanvasRef.value!,
    drawCanvas: drawCanvasRef.value!,
    wasmUrl: props.wasmUrl,
    engine: props.engine,
    autoplay: props.autoplay,
    muted: props.muted,
    onState: (s) => {
      state.value = s;
      engineName.value = player?.getEngineName() ?? '';
      emit('state', s);
    },
    onError: (e) => {
      errorMsg.value = String((e as Error)?.message ?? e);
    },
  });
  ;(window as any).__flvPlayer = player; // 供调试/自动化测试读取 getStats()
  await player.load();
  if (props.autoplay) player.play().catch(() => {});
  tick();
});

onBeforeUnmount(() => {
  cancelAnimationFrame(raf);
  if ((window as any).__flvPlayer === player) (window as any).__flvPlayer = null;
  player?.destroy();
  player = null;
});

watch(() => props.src, async () => {
  if (!player) return;
  await player.load(0, 0);
  if (props.autoplay) player.play().catch(() => {});
});
</script>

<template>
  <div class="flv-player" :class="{ 'is-error': state === 'error' }">
    <div ref="wrapRef" class="flv-video-wrap">
      <canvas ref="glCanvasRef" class="flv-canvas gl"></canvas>
      <canvas ref="drawCanvasRef" class="flv-canvas draw"></canvas>

      <div v-if="state === 'loading'" class="flv-overlay">加载中…</div>
      <div v-else-if="state === 'error'" class="flv-overlay error">
        <div class="flv-err-msg">{{ errorMsg || '播放失败' }}</div>
      </div>
      <div v-else-if="state !== 'playing'" class="flv-overlay click" @click="toggle">
        <button class="flv-big-play">▶</button>
      </div>

      <div class="flv-badge">{{ engineName }}</div>
    </div>

    <div v-if="controls" class="flv-controls">
      <button class="flv-btn" @click="toggle">{{ state === 'playing' ? '⏸' : '▶' }}</button>
      <span class="flv-time">{{ fmt(currentTime) }} / {{ live ? 'LIVE' : fmt(duration) }}</span>
      <input
        class="flv-bar"
        type="range"
        :min="0"
        :max="Math.max(duration, 1)"
        :value="currentTime"
        :disabled="live"
        @input="onSeek"
      />
      <input
        v-if="!muted"
        class="flv-vol"
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="volume"
        @input="onVolume"
        title="音量"
      />
      <button class="flv-btn" title="全屏" @click="toggleFullscreen">⛶</button>
    </div>
  </div>
</template>

<style scoped>
.flv-player {
  background: #000;
  border-radius: 10px;
  overflow: hidden;
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
  color: #eee;
  font-family: -apple-system, "Segoe UI", Roboto, sans-serif;
}
.flv-video-wrap {
  position: relative;
  aspect-ratio: 16 / 9;
  background: #000;
  max-height: 60vh;
}
.flv-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.flv-canvas.draw { display: none; }

.flv-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
  font-size: 14px;
}
.flv-overlay.click { cursor: pointer; }
.flv-overlay.error { background: rgba(40, 0, 0, 0.7); }
.flv-err-msg { max-width: 80%; text-align: center; word-break: break-all; }
.flv-big-play {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
  font-size: 26px;
  cursor: pointer;
}
.flv-badge {
  position: absolute;
  right: 8px;
  top: 8px;
  padding: 2px 8px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.6);
  font-size: 11px;
  color: #9fdcff;
}
.flv-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  background: #141414;
}
.flv-btn {
  border: none;
  background: #2a2a2a;
  color: #fff;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  cursor: pointer;
}
.flv-time { font-size: 12px; min-width: 110px; text-align: center; font-variant-numeric: tabular-nums; }
.flv-bar { flex: 1; accent-color: #4aa3ff; }
.flv-vol { width: 80px; accent-color: #4aa3ff; }
</style>
