// H.264 / AVCC 相关工具

export interface AvcConfig {
  profile: number;
  compat: number;
  level: number;
  sps: Uint8Array[];
  pps: Uint8Array[];
  codec: string;          // 例如 "avc1.64001f"（供 WebCodecs 用）
  description: Uint8Array; // 完整 AVCDecoderConfigurationRecord（供 WebCodecs 用）
  lengthSizeMinusOne: number;
}

/** 拼接若干 Uint8Array */
export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

/**
 * 解析 FLV AVC sequence header（AVCDecoderConfigurationRecord）。
 * 结构见 ISO/IEC 14496-15 5.2.4.1。
 */
export function parseAvcConfig(rec: Uint8Array): AvcConfig {
  let p = 0;
  // 前 5 字节：version / profile / compat / level / 0xFC|lengthSizeMinusOne
  const version = rec[p++];
  const profile = rec[p++];
  const compat = rec[p++];
  const level = rec[p++];
  const lengthSizeMinusOne = rec[p++] & 0x03;
  const numSps = rec[p++] & 0x1f;

  const sps: Uint8Array[] = [];
  for (let i = 0; i < numSps; i++) {
    const len = (rec[p] << 8) | rec[p + 1]; p += 2;
    sps.push(rec.slice(p, p + len)); p += len;
  }

  const numPps = rec[p++];
  const pps: Uint8Array[] = [];
  for (let i = 0; i < numPps; i++) {
    const len = (rec[p] << 8) | rec[p + 1]; p += 2;
    pps.push(rec.slice(p, p + len)); p += len;
  }

  return {
    profile, compat, level, sps, pps,
    codec: `avc1.${hex(profile)}${hex(compat)}${hex(level)}`,
    description: rec.slice(0),
    lengthSizeMinusOne,
  };
}

/**
 * 把 AVCC（4 字节长度前缀）格式的一帧 NALU 转成 Annex-B（00 00 00 01 起始码）。
 * C 解码器 openH264 需要 Annex-B。
 */
export function avccToAnnexB(avcc: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let p = 0;
  while (p + 4 <= avcc.length) {
    const len = (avcc[p] << 24) | (avcc[p + 1] << 16) | (avcc[p + 2] << 8) | avcc[p + 3];
    p += 4;
    if (len <= 0 || p + len > avcc.length) break; // 数据损坏保护
    parts.push(new Uint8Array([0, 0, 0, 1]));
    parts.push(avcc.subarray(p, p + len));
    p += len;
  }
  return concatBytes(parts);
}
