// 解码器引擎统一接口

export interface VideoDecodedFrame {
  width: number;
  height: number;
  /** I420 平面（WASM/C 解码器输出） */
  yuv?: { y: Uint8Array; u: Uint8Array; v: Uint8Array };
  /** VideoFrame（WebCodecs 输出） */
  videoFrame?: VideoFrame;
  ptsMs: number;   // 显示时间戳（DTS + compositionTime）
  keyFrame: boolean;
}

export interface VideoDecoderEngine {
  onFrame: (f: VideoDecodedFrame) => void;
  /** 传入 AVC sequence header（AVCDecoderConfigurationRecord） */
  configure(avcC: Uint8Array): void;
  /** 传入一帧（AVCC 格式 NALU，一个完整 access unit） */
  decode(avcc: Uint8Array, ptsMs: number, keyFrame: boolean): void;
  flush(): void;
  close(): void;
}
