// WebCodecs 引擎：作为「无需自己编译 .wasm 也能立刻跑」的原生回退。
// 视频走 VideoDecoder（可用硬件加速），音频走 AudioDecoder + AudioSink。
import { parseAvcConfig } from '../flv/avc';
import { parseAudioSpecificConfig } from '../flv/asc';
import type { VideoDecoderEngine, VideoDecodedFrame } from './types';
import type { AudioSink } from '../audio/audioSink';

export function webCodecsVideoSupported(): boolean {
  return typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
}
export function webCodecsAudioSupported(): boolean {
  return typeof AudioDecoder !== 'undefined' && typeof EncodedAudioChunk !== 'undefined';
}

export class WebCodecsVideoDecoder implements VideoDecoderEngine {
  onFrame: (f: VideoDecodedFrame) => void = () => {};
  private decoder: VideoDecoder | null = null;
  private keyByTs = new Map<number, boolean>(); // VideoFrame 上没有 type 字段，用时间戳回查

  constructor(private onError: (e: unknown) => void) {}

  configure(avcC: Uint8Array) {
    const cfg = parseAvcConfig(avcC);
    this.decoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        const ts = frame.timestamp ?? 0;
        const keyFrame = this.keyByTs.get(ts) ?? false;
        this.keyByTs.delete(ts);
        this.onFrame({
          width: frame.displayWidth,
          height: frame.displayHeight,
          videoFrame: frame,
          ptsMs: ts / 1000,
          keyFrame,
        });
      },
      error: (e) => this.onError(e),
    });
    this.decoder.configure({ codec: cfg.codec, description: cfg.description });
  }

  decode(avcc: Uint8Array, ptsMs: number, keyFrame: boolean) {
    if (!this.decoder || this.decoder.state !== 'configured') return;
    try {
      const ts = ptsMs * 1000; // 微秒
      this.keyByTs.set(ts, keyFrame);
      this.decoder.decode(new EncodedVideoChunk({
        type: keyFrame ? 'key' : 'delta',
        timestamp: ts,
        duration: 0,
        data: avcc,
      }));
    } catch (e) {
      // 例如 seek 后关键帧之前的 delta 帧，属可恢复情况，不当作致命错误
      console.warn('[webcodecs video] 跳过一帧:', e);
    }
  }

  async flush() {
    try { await this.decoder?.flush(); } catch { /* 忽略 */ }
  }

  close() {
    try { this.decoder?.close(); } catch { /* 忽略 */ }
    this.decoder = null;
  }
}

export class WebCodecsAudioDecoder {
  private decoder: AudioDecoder | null = null;
  private onError: (e: unknown) => void;

  constructor(private sink: AudioSink, onError: (e: unknown) => void) {
    this.onError = onError;
  }

  configure(asc: Uint8Array, fallbackRate: number, fallbackChannels: number) {
    const cfg = parseAudioSpecificConfig(asc, fallbackRate, fallbackChannels);
    this.sink.init(cfg.sampleRate, cfg.channels).catch((e) => this.onError(e));

    this.decoder = new AudioDecoder({
      output: (data: AudioData) => {
        const ch = data.numberOfChannels;
        const n = data.numberOfFrames;
        const planar: Float32Array[] = [];
        for (let c = 0; c < ch; c++) {
          const p = new Float32Array(n);
          data.copyTo(p, { planeIndex: c, format: 'f32-planar' });
          planar.push(p);
        }
        this.sink.push(planar);
        data.close();
      },
      error: (e) => this.onError(e),
    });

    this.decoder.configure({
      codec: 'mp4a.40.2', // AAC-LC
      sampleRate: cfg.sampleRate,
      numberOfChannels: cfg.channels,
      description: asc.slice(0),
    });
  }

  decode(aac: Uint8Array, ptsMs: number) {
    if (!this.decoder || this.decoder.state !== 'configured') return;
    try {
      this.decoder.decode(new EncodedAudioChunk({
        type: 'key', // AAC 每帧都是 key
        timestamp: ptsMs * 1000,
        data: aac,
      }));
    } catch (e) {
      console.warn('[webcodecs audio] 跳过一帧:', e);
    }
  }

  close() {
    try { this.decoder?.close(); } catch { /* 忽略 */ }
    this.decoder = null;
  }
}
