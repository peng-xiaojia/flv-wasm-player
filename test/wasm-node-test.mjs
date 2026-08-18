// 隔离测试：直接用单帧 Annex-B 裸流喂 wasm 解码器（不经过 FLV/浏览器）
import { readFileSync } from 'node:fs';

const dir = new URL('../c-decoder/debug/', import.meta.url);

const glue = await import(new URL('flv-h264-decoder.js', dir).href);
const factory = typeof glue.default === 'function' ? glue.default : glue;
const mod = await factory(); // 让胶水按 import.meta.url 自动定位同目录 .wasm

const data = new Uint8Array(readFileSync(new URL('single.264', dir)));
console.log('input bytes:', data.length, 'head:', Buffer.from(data.slice(0, 8)).toString('hex'));

const handle = mod._wasm_create();
console.log('handle:', handle);
if (!handle) { console.error('wasm_create failed'); process.exit(1); }

const inPtr = mod._malloc(data.length);
mod.HEAPU8.set(data, inPtr);
let state = -99;
try {
  state = mod._wasm_decode(handle, inPtr, data.length);
  console.log('decode state:', state);
} catch (e) {
  console.error('decode THREW:', e);
  process.exit(1);
}
mod._free(inPtr);

if (state === 1) {
  const w = mod._wasm_get_width(handle);
  const h = mod._wasm_get_height(handle);
  console.log('frame:', w, 'x', h);
  const size = (w * h * 3) >> 1;
  const out = mod._malloc(size);
  mod._wasm_get_yuv(handle, out);
  const yuv = new Uint8Array(mod.HEAPU8.subarray(out, out + size));
  let nonzero = 0;
  for (let i = 0; i < w * h; i++) if (yuv[i] !== 0) nonzero++;
  console.log('Y plane nonzero pixels:', nonzero, '/', w * h);
  mod._free(out);
}

mod._wasm_destroy(handle);
console.log('DONE');
