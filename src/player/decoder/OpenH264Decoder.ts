// C 解码器（openH264 编译为 wasm）适配层。
// 期望的 C ABI 见 c-decoder/openh264_wrapper.cpp。
import { loadWasmModule, WasmModule } from './wasmLoader';
import { avccToAnnexB, concatBytes, parseAvcConfig } from '../flv/avc';
import type { VideoDecoderEngine, VideoDecodedFrame } from './types';

export class OpenH264WasmDecoder implements VideoDecoderEngine {
  onFrame: (f: VideoDecodedFrame) => void = () => {};

  private mod: WasmModule | null = null;
  private handle = 0;
  private spsPps: Uint8Array | null = null; // Annex-B 形式的 SPS+PPS

  constructor(private jsUrl: string) {}

  /** 预加载并初始化 wasm 实例，必须在 decode 前调用 */
  async init() {
    this.mod = await loadWasmModule(this.jsUrl);
    this.handle = this.mod._wasm_create();
  }

  configure(avcC: Uint8Array) {
    const cfg = parseAvcConfig(avcC);
    const parts: Uint8Array[] = [];
    for (const s of cfg.sps) { parts.push(new Uint8Array([0, 0, 0, 1]), s); }
    for (const p of cfg.pps) { parts.push(new Uint8Array([0, 0, 0, 1]), p); }
    this.spsPps = concatBytes(parts);
  }

  decode(avcc: Uint8Array, ptsMs: number, keyFrame: boolean) {
    const mod = this.mod;
    if (!mod || !this.spsPps) return;

    const annexB = avccToAnnexB(avcc);
    // 关键帧带上 SPS/PPS，保证 seek 后能立即恢复解码
    const input = keyFrame ? concatBytes([this.spsPps, annexB]) : annexB;

    // 解码器会略微越界预读，末尾留零填充防止 wasm OOB
    const PAD = 64;
    const inPtr = mod._malloc(input.length + PAD);
    mod.HEAPU8.fill(0, inPtr, inPtr + input.length + PAD);
    mod.HEAPU8.set(input, inPtr);
    const state = mod._wasm_decode(this.handle, inPtr, input.length);
    mod._free(inPtr);

    if (state === 1) {
      const w = mod._wasm_get_width(this.handle);
      const h = mod._wasm_get_height(this.handle);
      if (w <= 0 || h <= 0) return;
      const size = (w * h * 3) >> 1; // I420
      const outPtr = mod._malloc(size);
      mod._wasm_get_yuv(this.handle, outPtr);
      const yuv = new Uint8Array(size);
      yuv.set(mod.HEAPU8.subarray(outPtr, outPtr + size));
      mod._free(outPtr);

      const yLen = w * h;
      const uvLen = yLen >> 2;
      this.onFrame({
        width: w, height: h, ptsMs, keyFrame,
        yuv: {
          y: yuv.subarray(0, yLen),
          u: yuv.subarray(yLen, yLen + uvLen),
          v: yuv.subarray(yLen + uvLen, yLen + uvLen * 2),
        },
      });
    }
  }

  flush() {}
  close() {
    if (this.mod && this.handle) this.mod._wasm_destroy(this.handle);
    this.handle = 0;
  }
}
