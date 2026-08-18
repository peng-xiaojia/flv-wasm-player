// 渐进式拉流：fetch 读 body，逐块喂给解复用器

export interface StreamInfo {
  contentLength: number | null; // 字节数（VOD 才有）
  supportsRange: boolean;
}

export async function openFlvStream(
  url: string,
  onChunk: (c: Uint8Array) => void,
  opts: {
    onEnd?: () => void;
    onError?: (e: unknown) => void;
    startOffset?: number; // seek 用字节偏移
    signal?: AbortSignal;
  } = {},
): Promise<{ cancel: () => void; info: StreamInfo }> {
  const headers: Record<string, string> = {};
  if (opts.startOffset && opts.startOffset > 0) {
    headers['Range'] = `bytes=${opts.startOffset}-`;
  }
  const resp = await fetch(url, { signal: opts.signal, headers });
  if (!resp.ok && resp.status !== 206) throw new Error(`HTTP ${resp.status}：无法加载 ${url}`);

  const supportsRange = resp.headers.get('Accept-Ranges') === 'bytes' || resp.status === 206;
  const contentLengthHeader = resp.headers.get('Content-Length');
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : null;
  const info: StreamInfo = { contentLength, supportsRange };

  if (!resp.body) throw new Error('响应没有 body，无法流式读取');

  const reader = resp.body.getReader();
  (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) onChunk(value);
      }
      opts.onEnd?.();
    } catch (e: any) {
      if (e?.name !== 'AbortError') opts.onError?.(e);
    }
  })();

  return { cancel: () => reader.cancel(), info };
}
