// C ABI 包装 openH264（Cisco 开源 H.264 解码器，BSD 协议），供 Emscripten 编译为 wasm。
// 前端 JS 侧适配层见 src/player/decoder/OpenH264Decoder.ts，二者 ABI 一一对应：
//
//   int  wasm_create()                                            -> 句柄（0 表示失败）
//   int  wasm_decode(int h, const unsigned char* data, int len)   -> 0 无输出 / 1 有一帧 / -1 出错
//   int  wasm_get_width(int h)
//   int  wasm_get_height(int h)
//   void wasm_get_yuv(int h, unsigned char* out)                  -> 拷贝 I420，共 w*h*3/2 字节
//   void wasm_destroy(int h)

#include "wels/codec_api.h"
#include <emscripten.h>
#include <limits.h>
#include <stdint.h>
#include <string.h>
#include <semaphore.h>
#include <time.h>
#include <errno.h>

// Emscripten 无 pthread 构建下 musl 不提供 sem_timedwait。
// openH264 解码器默认 m_iThreadCount=0（单线程、不创建线程池），不会真正等待信号量；
// 这里立即返回超时，仅用于满足链接并避免任何可能的阻塞。
extern "C" int sem_timedwait(sem_t* /*sem*/, const struct timespec* /*abs_timeout*/) {
  errno = ETIMEDOUT;
  return -1;
}

struct DecoderHandle {
  ISVCDecoder* dec = nullptr;
  SBufferInfo info;
  unsigned char* pData[3] = {nullptr, nullptr, nullptr};
  int width = 0;
  int height = 0;
  int strideY = 0;
  int strideU = 0;
  int strideV = 0;
};

extern "C" {

EMSCRIPTEN_KEEPALIVE
int wasm_create() {
  auto* h = new DecoderHandle();
  if (WelsCreateDecoder(&h->dec) != 0) { delete h; return 0; }

  SDecodingParam param;
  memset(&param, 0, sizeof(param));
  param.uiTargetDqLayer = UCHAR_MAX;
  param.eEcActiveIdc = ERROR_CON_SLICE_COPY;
  param.sVideoProperty.eVideoBsType = VIDEO_BITSTREAM_AVC;

  if (h->dec->Initialize(&param) != 0) {
    h->dec->Uninitialize();
    WelsDestroyDecoder(h->dec);
    delete h;
    return 0;
  }

  return (int)(intptr_t)h;
}

EMSCRIPTEN_KEEPALIVE
int wasm_decode(int handle, const unsigned char* data, int len) {
  auto* h = (DecoderHandle*)(intptr_t)handle;
  if (!h || !data || len <= 0) return -1;

  memset(&h->info, 0, sizeof(h->info));
  h->info.uiInBsTimeStamp = 0;

  // 输入是 Annex-B（00 00 00 01 起始码）的一个完整 access unit
  DECODING_STATE st = h->dec->DecodeFrameNoDelay(data, len, h->pData, &h->info);
  if (st != dsErrorFree) return -1;

  if (h->info.iBufferStatus == 1) {
    h->width  = h->info.UsrData.sSystemBuffer.iWidth;
    h->height = h->info.UsrData.sSystemBuffer.iHeight;
    h->strideY = h->info.UsrData.sSystemBuffer.iStride[0];
    h->strideU = h->info.UsrData.sSystemBuffer.iStride[1];
    h->strideV = h->info.UsrData.sSystemBuffer.iStride[1]; // I420：V 平面与 U 平面 stride 相同
    return 1;
  }
  return 0;
}

EMSCRIPTEN_KEEPALIVE
int wasm_get_width(int handle)  { return ((DecoderHandle*)(intptr_t)handle)->width; }
EMSCRIPTEN_KEEPALIVE
int wasm_get_height(int handle) { return ((DecoderHandle*)(intptr_t)handle)->height; }

// 把带 stride 的 I420 按紧凑 I420（w*h*3/2 字节）拷到 out
EMSCRIPTEN_KEEPALIVE
void wasm_get_yuv(int handle, unsigned char* out) {
  auto* h = (DecoderHandle*)(intptr_t)handle;
  if (!h || !out || h->width <= 0 || h->height <= 0) return;

  const int w = h->width;
  const int ht = h->height;
  const int cw = w >> 1;
  const int ch = ht >> 1;
  unsigned char* y = h->pData[0];
  unsigned char* u = h->pData[1];
  unsigned char* v = h->pData[2];
  unsigned char* p = out;

  for (int r = 0; r < ht; r++) { memcpy(p, y, w); p += w; y += h->strideY; }
  for (int r = 0; r < ch; r++) { memcpy(p, u, cw); p += cw; u += h->strideU; }
  for (int r = 0; r < ch; r++) { memcpy(p, v, cw); p += cw; v += h->strideV; }
}

EMSCRIPTEN_KEEPALIVE
void wasm_destroy(int handle) {
  auto* h = (DecoderHandle*)(intptr_t)handle;
  if (!h) return;
  h->dec->Uninitialize();
  WelsDestroyDecoder(h->dec);
  delete h;
}

} // extern "C"
