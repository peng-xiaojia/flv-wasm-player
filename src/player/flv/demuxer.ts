// FLV 增量解复用器：字节流 → 视频(AVC) / 音频(AAC) / 元数据
// FLV 结构参考 Adobe Video File Format Specification v10.1
// 带重新同步：seek 后从任意字节偏移恢复时，遇到非法 tag 会逐字节后移找合法边界。

export type FlvVideoPacket = {
  kind: 'video';
  frameType: number;       // 1=关键帧 2=非关键帧
  codecId: number;         // 7=AVC
  avcPacketType: number;   // 0=sequence header 1=NALU 2=end of sequence
  timestamp: number;       // DTS（毫秒）
  compositionTime: number; // CTS 偏移（毫秒）
  data: Uint8Array;        // AVCC 格式 NALU，或 avcC 记录
};

export type FlvAudioPacket = {
  kind: 'audio';
  soundFormat: number;     // 10=AAC
  sampleRateIndex: number; // 0=5.5k 1=11k 2=22k 3=44k
  sampleSizeBits: number;  // 8/16
  channels: number;        // 0=单声道 1=立体声（FLV 标志位）
  aacPacketType: number;   // 0=sequence header(ASC) 1=raw AAC
  timestamp: number;       // 毫秒
  data: Uint8Array;
};

export class FlvDemuxer {
  onVideo: (p: FlvVideoPacket) => void = () => {};
  onAudio: (p: FlvAudioPacket) => void = () => {};
  onMeta: (meta: { durationMs?: number; fileSize?: number }) => void = () => {};

  private buf: Uint8Array = new Uint8Array(1024 * 1024);
  private len = 0;
  private pos = 0;
  private headerDone = false;
  private inTag = false;
  private tagStartPos = 0;
  private tagType = 0;
  private tagDataSize = 0;
  private tagTimestamp = 0;
  private tagData = new Uint8Array(0);
  private tagDataFilled = 0;

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  append(chunk: Uint8Array) {
    this.ensure(chunk.length);
    this.buf.set(chunk, this.len);
    this.len += chunk.length;
    this.parse();
  }

  private parse() {
    if (!this.headerDone) {
      if (this.len - this.pos < 9) return;
      const b = this.buf;
      if (b[0] !== 0x46 || b[1] !== 0x4c || b[2] !== 0x56) {
        throw new Error('不是有效的 FLV 文件（缺少 "FLV" 魔数）');
      }
      const dataOffset = ((b[5] << 24) | (b[6] << 16) | (b[7] << 8) | b[8]) >>> 0;
      if (this.len < dataOffset + 4) return; // 头部 + PreviousTagSize0
      this.pos = dataOffset + 4;
      this.headerDone = true;
    }

    while (true) {
      if (!this.inTag) {
        if (this.len - this.pos < 11) return;
        const b = this.buf, p = this.pos;
        const tagType = b[p];
        const dataSize = ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
        // 合法性校验：类型不对或尺寸异常 → 逐字节后移重新同步
        if ((tagType !== 8 && tagType !== 9 && tagType !== 18) || dataSize <= 0 || dataSize > 64 * 1024 * 1024) {
          this.pos = p + 1;
          continue;
        }
        this.tagType = tagType;
        this.tagDataSize = dataSize;
        const base = (b[p + 4] << 16) | (b[p + 5] << 8) | b[p + 6];
        this.tagTimestamp = (base & 0xffffff) | (b[p + 7] << 24);
        this.tagStartPos = p;
        this.pos += 11;
        this.tagData = new Uint8Array(this.tagDataSize);
        this.tagDataFilled = 0;
        this.inTag = true;
      }

      const need = this.tagDataSize - this.tagDataFilled;
      const avail = this.len - this.pos;
      if (avail < need) {
        this.tagData.set(this.buf.subarray(this.pos, this.pos + avail), this.tagDataFilled);
        this.tagDataFilled += avail;
        this.pos = this.len;
        return;
      }

      this.tagData.set(this.buf.subarray(this.pos, this.pos + need), this.tagDataFilled);
      this.pos += need;
      if (this.len - this.pos < 4) return; // 等 PreviousTagSize
      const prevTagSize =
        ((this.buf[this.pos] << 24) | (this.buf[this.pos + 1] << 16) | (this.buf[this.pos + 2] << 8) | this.buf[this.pos + 3]) >>> 0;
      this.pos += 4;

      // PreviousTagSize 必须等于 11 + dataSize，否则说明当前 tag 是误判，重新同步
      if (prevTagSize !== 11 + this.tagDataSize) {
        this.pos = this.tagStartPos + 1;
        this.inTag = false;
        continue;
      }

      this.dispatchTag();
      this.inTag = false;
    }
  }

  private dispatchTag() {
    const d = this.tagData;
    if (this.tagType === 9) {
      const first = d[0];
      const frameType = first >>> 4;
      const codecId = first & 0x0f;
      if (codecId === 7) {
        const avcPacketType = d[1];
        const ct = (d[2] << 16) | (d[3] << 8) | d[4];
        this.onVideo({
          kind: 'video', frameType, codecId, avcPacketType,
          timestamp: this.tagTimestamp,
          compositionTime: (ct << 8) >> 8, // 24bit 有符号
          data: d.subarray(5),
        });
      }
      // 其它编码（HEVC=12、VP6=4…）本版暂不处理
    } else if (this.tagType === 8) {
      const first = d[0];
      const soundFormat = first >>> 4;
      const sampleRateIndex = (first >> 2) & 0x03;
      const sampleSizeBits = (first >> 1) & 0x01 ? 16 : 8;
      const channels = first & 0x01;
      if (soundFormat === 10) {
        this.onAudio({
          kind: 'audio', soundFormat, sampleRateIndex, sampleSizeBits, channels,
          aacPacketType: d[1],
          timestamp: this.tagTimestamp,
          data: d.subarray(2),
        });
      }
      // MP3 等其它音频暂不处理
    } else if (this.tagType === 18) {
      this.parseScript(d);
    }
  }

  /** 极简 AMF 扫描：在 script data 里找 onMetaData 的 duration/filesize */
  private parseScript(d: Uint8Array) {
    try {
      const findNum = (key: string): number | undefined => {
        const keyBytes: number[] = [0, key.length, ...key.split('').map((c) => c.charCodeAt(0))];
        for (let i = 0; i + keyBytes.length + 9 <= d.length; i++) {
          let match = true;
          for (let k = 0; k < keyBytes.length; k++) {
            if (d[i + k] !== keyBytes[k]) { match = false; break; }
          }
          if (match && d[i + keyBytes.length] === 0x00) {
            const v = new DataView(d.buffer, d.byteOffset + i + keyBytes.length + 1, 8);
            return v.getFloat64(0);
          }
        }
        return undefined;
      };
      const meta: { durationMs?: number; fileSize?: number } = {};
      const dur = findNum('duration');
      if (dur !== undefined && isFinite(dur)) meta.durationMs = dur * 1000;
      const fs = findNum('filesize');
      if (fs !== undefined && isFinite(fs)) meta.fileSize = fs;
      this.onMeta(meta);
    } catch {
      /* 元数据解析失败不影响播放 */
    }
  }

  reset() {
    this.len = 0; this.pos = 0; this.headerDone = false; this.inTag = false;
  }
}
