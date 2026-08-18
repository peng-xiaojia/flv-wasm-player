// AudioWorklet 播放器：接收平面 Float32 PCM，队列化播放

const WORKLET_CODE = `
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = (e) => {
      if (e.data && e.data.flush) { this.queue = []; this.offset = 0; return; }
      this.queue.push(e.data);
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out) return true;
    const ch0 = out[0];
    const ch1 = out.length > 1 ? out[1] : null;
    const n = ch0.length;
    let written = 0;

    while (written < n) {
      if (this.queue.length === 0) {
        ch0.fill(0, written);
        if (ch1) ch1.fill(0, written);
        break;
      }
      const frame = this.queue[0]; // [Float32Array, Float32Array?]
      const src0 = frame[0];
      const src1 = frame.length > 1 ? frame[1] : null;
      const avail = src0.length - this.offset;
      const take = Math.min(avail, n - written);
      for (let i = 0; i < take; i++) {
        const s = this.offset + i;
        ch0[written + i] = src0[s];
        if (ch1) ch1[written + i] = src1 ? src1[s] : src0[s];
      }
      this.offset += take;
      written += take;
      if (this.offset >= src0.length) {
        this.queue.shift();
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-player', PcmPlayer);
`;

export class AudioSink {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private ready: Promise<void> | null = null;
  private wantPlay = false;
  sampleRate = 0;
  channels = 0;

  async init(sampleRate: number, channels: number) {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.sampleRate = sampleRate;
      this.channels = channels;
      // AudioContext 采样率上限 48k；大多数 FLV 是 44.1k/48k
      this.ctx = new AudioContext({ sampleRate: Math.min(sampleRate, 48000) });
      const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      this.node = new AudioWorkletNode(this.ctx, 'pcm-player', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [channels],
      });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 1;
      this.node.connect(this.gain);
      this.gain.connect(this.ctx.destination);
      // 若用户已点过播放，则补一次 resume（受浏览器自动播放策略约束）
      if (this.wantPlay) this.ctx.resume().catch(() => {});
    })();
    return this.ready;
  }

  /** 推入一帧平面 PCM（[左, 右] 或 [单声道]） */
  push(planar: Float32Array[]) {
    if (!this.node) return;
    const copies = planar.map((p) => p.slice());
    this.node.port.postMessage(copies, copies.map((c) => c.buffer));
  }

  setVolume(v: number) {
    if (this.gain) this.gain.gain.value = Math.max(0, Math.min(1, v));
  }

  flush() {
    this.node?.port.postMessage({ flush: true });
  }

  get currentTime(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  async play() {
    this.wantPlay = true;
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  async pause() {
    this.wantPlay = false;
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  close() {
    try { this.node?.disconnect(); } catch { /* 忽略 */ }
    try { this.ctx?.close(); } catch { /* 忽略 */ }
    this.node = null;
    this.gain = null;
    this.ctx = null;
    this.ready = null;
    this.wantPlay = false;
  }
}
