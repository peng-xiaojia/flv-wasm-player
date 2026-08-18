// FlvWasmPlayer：把「拉流 → 解复用 → 解码(C/WASM 或 WebCodecs) → 渲染/出声」串起来的门面。
import { FlvDemuxer, FlvVideoPacket, FlvAudioPacket } from './flv/demuxer';
import { OpenH264WasmDecoder } from './decoder/OpenH264Decoder';
import {
  WebCodecsVideoDecoder, WebCodecsAudioDecoder,
  webCodecsVideoSupported, webCodecsAudioSupported,
} from './decoder/WebCodecsEngine';
import type { VideoDecoderEngine, VideoDecodedFrame } from './decoder/types';
import { Renderer } from './render/renderer';
import { AudioSink } from './audio/audioSink';
import { openFlvStream } from './stream/fetchStream';

export type DecoderEngine = 'auto' | 'wasm' | 'webcodecs';
export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export interface FlvWasmPlayerOptions {
  url: string;
  glCanvas: HTMLCanvasElement;
  drawCanvas: HTMLCanvasElement;
  /** emcc 胶水 js 的 URL（例如 '/flv-h264-decoder.js'），.wasm 需放在同目录 */
  wasmUrl?: string;
  /** auto=优先 WebCodecs；wasm=强制 C 解码器（加载失败自动回退 WebCodecs） */
  engine?: DecoderEngine;
  autoplay?: boolean;
  muted?: boolean;
  onState?: (s: PlayerState) => void;
  onError?: (e: unknown) => void;
}

interface BufferedVideo { data: Uint8Array; ptsMs: number; key: boolean }
interface BufferedAudio { data: Uint8Array; ptsMs: number }

const FLV_SAMPLE_RATES = [5500, 11000, 22050, 44100];

export class FlvWasmPlayer {
  private url: string;
  private wasmUrl?: string;
  private enginePref: DecoderEngine;
  private muted: boolean;
  private onStateCb?: (s: PlayerState) => void;
  private onErrorCb?: (e: unknown) => void;

  private renderer: Renderer;
  private demuxer = new FlvDemuxer();
  private audioSink = new AudioSink();
  private videoEngine: VideoDecoderEngine | null = null;
  private audioDecoder: WebCodecsAudioDecoder | null = null;

  private state: PlayerState = 'idle';
  private cancelStream: (() => void) | null = null;
  private videoQueue: VideoDecodedFrame[] = [];
  private rafId = 0;
  private decodedFrames = 0;
  private renderedFrames = 0;

  // 流信息
  private durationMs = 0;
  private fileSize = 0;
  private supportsRange = false;
  private headerCaptured = false;
  private headerAccum = new Uint8Array(0);
  private headerBytes = new Uint8Array(0);
  private savedHeader: Uint8Array | null = null; // 首次加载捕获，跨 seek 持久
  private injectHeader = false;

  // 缓存最近一次 sequence header（seek 到文件中段时可能不再重复下发）
  private cachedAvcC: Uint8Array | null = null;
  private cachedAsc: Uint8Array | null = null;
  private cachedAscRate = 44100;
  private cachedAscChannels = 2;

  // 时钟（墙钟，毫秒）
  private baseTimeMs = 0;
  private wallStartMs = 0;

  // 配置门控缓冲：帧先于 sequence header 到达时暂存
  private videoPacketBuf: BufferedVideo[] = [];
  private audioPacketBuf: BufferedAudio[] = [];
  private videoEngineReady = false;
  private audioEngineReady = false;
  private usingWasm = false;

  constructor(opts: FlvWasmPlayerOptions) {
    this.url = opts.url;
    this.wasmUrl = opts.wasmUrl;
    this.enginePref = opts.engine ?? 'auto';
    this.muted = opts.muted ?? false;
    this.onStateCb = opts.onState;
    this.onErrorCb = opts.onError;
    this.renderer = new Renderer(opts.glCanvas, opts.drawCanvas);

    this.demuxer.onVideo = (p) => this.handleVideoPacket(p);
    this.demuxer.onAudio = (p) => this.handleAudioPacket(p);
    this.demuxer.onMeta = (m) => {
      if (m.durationMs) this.durationMs = m.durationMs;
      if (m.fileSize) this.fileSize = m.fileSize;
    };
  }

  getState(): PlayerState { return this.state; }
  getDuration(): number { return this.durationMs; }
  isLive(): boolean { return this.durationMs <= 0; }
  getEngineName(): string { return this.usingWasm ? 'WASM (C/openH264)' : 'WebCodecs (原生)'; }
  getStats() {
    return {
      state: this.state,
      engine: this.getEngineName(),
      decodedFrames: this.decodedFrames,
      renderedFrames: this.renderedFrames,
      queuedFrames: this.videoQueue.length,
      durationMs: this.durationMs,
      fileSize: this.fileSize,
      supportsRange: this.supportsRange,
    };
  }
  getCurrentTime(): number {
    if (this.state === 'playing') return this.baseTimeMs + (performance.now() - this.wallStartMs);
    return this.baseTimeMs;
  }

  private setState(s: PlayerState) { this.state = s; this.onStateCb?.(s); }
  private fail(e: unknown) { console.error('[FlvWasmPlayer error]', e); this.setState('error'); this.onErrorCb?.(e); }

  // ---------------- 生命周期 ----------------

  /** 开始（或重新）加载流。startOffset 用于 seek 的字节偏移。 */
  async load(startOffset = 0, resumeAtMs = 0) {
    this.teardownStream();
    this.audioSink.close();
    try { this.audioDecoder?.close(); } catch { /* 忽略 */ }
    this.audioDecoder = null;
    this.setState('loading');
    this.baseTimeMs = resumeAtMs;
    this.wallStartMs = performance.now();
    // seek 重载时把原始 FLV 头注回，否则 Range 返回的中段数据无法被解复用器识别
    this.injectHeader = startOffset > 0 && !!this.savedHeader;

    try {
      await this.initVideoEngine();

      if (!this.muted && webCodecsAudioSupported()) {
        this.audioDecoder = new WebCodecsAudioDecoder(this.audioSink, (e) => console.warn('[webcodecs audio] 解码器错误:', e));
      }

      // seek 到中段时，用缓存的 sequence header 提前配置解码器（避免等下一次下发）
      if (startOffset > 0 && this.cachedAvcC && this.videoEngine && !this.videoEngineReady) {
        this.videoEngine.configure(this.cachedAvcC);
        this.videoEngineReady = true;
      }
      if (startOffset > 0 && this.cachedAsc && this.audioDecoder && !this.audioEngineReady) {
        this.audioDecoder.configure(this.cachedAsc, this.cachedAscRate, this.cachedAscChannels);
        this.audioEngineReady = true;
      }

      const { cancel, info } = await openFlvStream(this.url, (chunk) => this.onChunk(chunk), {
        startOffset: startOffset || undefined,
        // 网络 EOF 不直接结束：结束由播放时钟 t>=duration 决定（见 pump），
        // 否则本地/快速点播会在下载完瞬间就误判 ended，导致已解码帧永不渲染。
        onEnd: () => {},
        onError: (e) => this.fail(e),
      });
      this.cancelStream = cancel;
      this.supportsRange = info.supportsRange;
      if (!this.fileSize && info.contentLength) this.fileSize = info.contentLength;
    } catch (e) {
      this.fail(e);
    }
  }

  async play() {
    if (!this.videoEngine) {
      await this.load(0, 0);
      if (this.state === 'error') return;
    }
    if (this.state === 'ended') {
      await this.seek(0);
      return;
    }
    if (this.state === 'playing') return;
    this.wallStartMs = performance.now();
    this.audioSink.play().catch(() => {}); // 不阻塞视频：音频 resume 受自动播放策略影响
    this.setState('playing');
    this.schedulePump();
  }

  async pause() {
    if (this.state !== 'playing') return;
    this.baseTimeMs = this.getCurrentTime();
    this.setState('paused');
    cancelAnimationFrame(this.rafId);
    await this.audioSink.pause();
  }

  async seek(ms: number) {
    const wasPlaying = this.state === 'playing';
    if (!this.isLive() && this.supportsRange && this.fileSize > 0 && this.durationMs > 0) {
      const target = Math.max(0, Math.min(ms, this.durationMs));
      const byteOffset = Math.floor((target / this.durationMs) * this.fileSize);
      await this.load(byteOffset, target);
    } else {
      // 直播 / 不支持 Range：退化重载
      await this.load(0, 0);
    }
    if (wasPlaying && this.state !== 'error') await this.play();
  }

  setVolume(v: number) { this.audioSink.setVolume(v); }

  destroy() {
    this.teardownStream();
    try { this.videoEngine?.close(); } catch { /* 忽略 */ }
    try { this.audioDecoder?.close(); } catch { /* 忽略 */ }
    this.audioSink.close();
    this.renderer.destroy();
    this.setState('idle');
  }

  private teardownStream() {
    this.cancelStream?.();
    this.cancelStream = null;
    this.headerCaptured = false;
    this.headerAccum = new Uint8Array(0);
    this.headerBytes = new Uint8Array(0);
    this.injectHeader = false;
    this.demuxer.reset();
    this.videoQueue = [];
    this.videoPacketBuf = [];
    this.audioPacketBuf = [];
    this.videoEngineReady = false;
    this.audioEngineReady = false;
    cancelAnimationFrame(this.rafId);
  }

  // ---------------- 引擎初始化 ----------------

  private async initVideoEngine() {
    this.videoEngineReady = false;
    try { this.videoEngine?.close(); } catch { /* 忽略 */ }
    this.videoEngine = null;

    let useWasm = false;
    if (this.enginePref === 'wasm') useWasm = true;
    else if (this.enginePref === 'webcodecs') useWasm = false;
    else useWasm = !webCodecsVideoSupported() && !!this.wasmUrl;

    if (useWasm) {
      if (!this.wasmUrl) throw new Error('选择了 WASM 引擎但没有提供 wasmUrl');
      try {
        const d = new OpenH264WasmDecoder(this.wasmUrl);
        await d.init();
        this.videoEngine = d;
        this.usingWasm = true;
      } catch (e) {
        if (webCodecsVideoSupported()) {
          console.warn('WASM(C) 解码器加载失败，自动回退到 WebCodecs：', e);
          this.videoEngine = new WebCodecsVideoDecoder((err) => console.warn('[webcodecs] 解码器错误:', err));
          this.usingWasm = false;
        } else {
          throw new Error('WASM(C) 解码器加载失败，且当前浏览器不支持 WebCodecs');
        }
      }
    } else {
      if (!webCodecsVideoSupported()) {
        throw new Error('浏览器不支持 WebCodecs，请设置 engine="wasm" 并提供 wasmUrl 使用 C 解码器');
      }
      this.videoEngine = new WebCodecsVideoDecoder((err) => console.warn('[webcodecs] 解码器错误:', err));
      this.usingWasm = false;
    }

    this.videoEngine.onFrame = (f) => this.pushDecodedFrame(f);
  }

  // ---------------- 数据入口 ----------------

  private onChunk(chunk: Uint8Array) {
    // seek 重载：先注回原始 FLV 头，再喂 Range 返回的中段数据
    if (this.injectHeader) {
      this.injectHeader = false;
      if (this.savedHeader) this.demuxer.append(this.savedHeader);
      this.demuxer.append(chunk);
      return;
    }

    // 首次加载：把前 13 字节复制一份存下（供 seek 复用），但完整字节流仍要喂给 demuxer
    if (!this.headerCaptured) {
      const needed = 13 - this.headerAccum.length;
      if (needed > 0) {
        const take = Math.min(needed, chunk.length);
        const next = new Uint8Array(this.headerAccum.length + take);
        next.set(this.headerAccum);
        next.set(chunk.subarray(0, take), this.headerAccum.length);
        this.headerAccum = next;
      }
      if (this.headerAccum.length >= 13) {
        this.savedHeader = this.headerAccum.slice(0, 13);
        this.headerCaptured = true;
        this.headerAccum = new Uint8Array(0);
      }
    }
    this.demuxer.append(chunk);
  }

  private handleVideoPacket(p: FlvVideoPacket) {
    if (p.avcPacketType === 0) {
      this.cachedAvcC = p.data;
      if (!this.videoEngineReady) {
        this.videoEngine?.configure(p.data);
        this.videoEngineReady = true;
        const buf = this.videoPacketBuf; this.videoPacketBuf = [];
        for (const f of buf) this.videoEngine?.decode(f.data, f.ptsMs, f.key);
      }
    } else if (p.avcPacketType === 1) {
      const pts = p.timestamp + p.compositionTime;
      const key = p.frameType === 1;
      if (this.videoEngineReady && this.videoEngine) {
        this.videoEngine.decode(p.data, pts, key);
      } else {
        this.videoPacketBuf.push({ data: p.data, ptsMs: pts, key });
      }
    }
  }

  private handleAudioPacket(p: FlvAudioPacket) {
    const rate = FLV_SAMPLE_RATES[p.sampleRateIndex] ?? 44100;
    const channels = p.channels === 1 ? 2 : 1;
    if (p.aacPacketType === 0) {
      this.cachedAsc = p.data;
      this.cachedAscRate = rate;
      this.cachedAscChannels = channels;
      if (!this.audioEngineReady) {
        this.audioDecoder?.configure(p.data, rate, channels);
        this.audioEngineReady = true;
        const buf = this.audioPacketBuf; this.audioPacketBuf = [];
        for (const f of buf) this.audioDecoder?.decode(f.data, f.ptsMs);
      }
    } else if (p.aacPacketType === 1) {
      if (this.audioEngineReady && this.audioDecoder) {
        this.audioDecoder.decode(p.data, p.timestamp);
      } else {
        this.audioPacketBuf.push({ data: p.data, ptsMs: p.timestamp });
      }
    }
  }

  // ---------------- 渲染调度 ----------------

  private pushDecodedFrame(f: VideoDecodedFrame) {
    this.decodedFrames++;
    let lo = 0, hi = this.videoQueue.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.videoQueue[mid].ptsMs < f.ptsMs) lo = mid + 1; else hi = mid; }
    this.videoQueue.splice(lo, 0, f);
  }

  private schedulePump() {
    cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame(this.pump);
  }

  private pump = () => {
    if (this.state !== 'playing') return;
    const t = this.getCurrentTime();
    const threshold = t + 80; // 允许略微提前渲染

    while (this.videoQueue.length > 0) {
      const f = this.videoQueue[0];
      if (f.ptsMs <= threshold) {
        this.videoQueue.shift();
        if (t - f.ptsMs > 1000) { this.closeFrame(f); continue; } // 落后太多，丢弃
        this.renderFrame(f);
      } else {
        break;
      }
    }

    if (this.durationMs > 0 && t >= this.durationMs && this.videoQueue.length === 0) {
      this.baseTimeMs = this.durationMs;
      this.setState('ended');
      return;
    }
    this.rafId = requestAnimationFrame(this.pump);
  };

  private renderFrame(f: VideoDecodedFrame) {
    this.renderedFrames++;
    if (f.videoFrame) {
      this.renderer.drawVideoFrame(f.videoFrame);
      try { f.videoFrame.close(); } catch { /* 忽略 */ }
    } else if (f.yuv) {
      this.renderer.drawYuv(f.yuv.y, f.yuv.u, f.yuv.v, f.width, f.height);
    }
  }

  private closeFrame(f: VideoDecodedFrame) {
    if (f.videoFrame) { try { f.videoFrame.close(); } catch { /* 忽略 */ } }
  }
}
