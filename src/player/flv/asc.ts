// AAC AudioSpecificConfig 解析（供 WebCodecs AudioDecoder 用）

const SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000,
  24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

export interface AudioConfig {
  sampleRate: number;
  channels: number;
  objectType: number;
}

/**
 * 解析 AudioSpecificConfig（FLV 音频 sequence header 就是 ASC）。
 * 仅支持最常见 AAC-LC 情况；HE-AAC / PCE 等会回退到 fallback。
 */
export function parseAudioSpecificConfig(
  asc: Uint8Array,
  fallbackSampleRate = 44100,
  fallbackChannels = 2,
): AudioConfig {
  let sampleRate = fallbackSampleRate;
  let channels = fallbackChannels;
  let objectType = 2;

  if (asc.length >= 2) {
    objectType = asc[0] >>> 3;
    const sfIndex = ((asc[0] & 0x07) << 1) | (asc[1] >>> 7);
    const chanCfg = (asc[1] >>> 3) & 0x0f;

    if (sfIndex < SAMPLE_RATES.length) sampleRate = SAMPLE_RATES[sfIndex];
    // channelConfiguration: 1..6 => 1..6 声道；7 => 8 声道；0 => PCE(少见，回退)
    if (chanCfg >= 1 && chanCfg <= 6) channels = chanCfg;
    else if (chanCfg === 7) channels = 8;
  }
  return { sampleRate, channels, objectType };
}
