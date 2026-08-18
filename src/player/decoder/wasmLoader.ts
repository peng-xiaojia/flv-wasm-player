// 加载 Emscripten 生成的 ES6 胶水模块（MODULARIZE + EXPORT_ES6）

export interface WasmModule {
  _wasm_create(): number;
  _wasm_decode(handle: number, ptr: number, len: number): number;
  _wasm_get_width(handle: number): number;
  _wasm_get_height(handle: number): number;
  _wasm_get_yuv(handle: number, outPtr: number): void;
  _wasm_destroy(handle: number): void;
  _malloc(n: number): number;
  _free(p: number): void;
  HEAPU8: Uint8Array;
}

/**
 * jsUrl 指向 emcc 产物「胶水 js」，例如 '/flv-h264-decoder.js'，
 * 同目录下需要存在 'flv-h264-decoder.wasm'（emcc 默认相对定位）。
 *
 * 用 new Function 发起原生动态 import，绕过 Vite 的 import 分析（否则会被
 * 改写成带 ?import 的请求，而 public/ 文件不允许被当模块导入）。
 */
export async function loadWasmModule(jsUrl: string): Promise<WasmModule> {
  const dynamicImport = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
  const ns: any = await dynamicImport(jsUrl);
  const factory = typeof ns.default === 'function' ? ns.default : ns;
  const mod: any = await factory();
  return mod as WasmModule;
}
