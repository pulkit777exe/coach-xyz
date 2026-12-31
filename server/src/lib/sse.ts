// ── Server-side SSE parser ──────────────────────────────────────────────────
// Incremental parser for `data: <json>` server-sent events. Chunks can split
// anywhere — inside UTF-8 code points, CRLF pairs, the `data:` prefix, or the
// JSON payload — so callers push raw bytes and flush once at EOF.

export type SseJsonParser = {
  push(chunk: Uint8Array): void
  flush(): void
}

const DATA_PREFIX = 'data:'

export const createSseJsonParser = (
  onEvent: (event: unknown) => void,
  onInvalid?: (line: string, error: unknown) => void,
): SseJsonParser => {
  const decoder = new TextDecoder()
  let buffer = ''
  let flushed = false

  const emitLine = (line: string): void => {
    if (!line.startsWith(DATA_PREFIX)) return
    let payload = line.slice(DATA_PREFIX.length)
    if (payload.startsWith(' ')) payload = payload.slice(1)
    try {
      onEvent(JSON.parse(payload))
    } catch (error) {
      onInvalid?.(line, error)
    }
  }

  const drain = (flush: boolean): void => {
    let start = 0
    for (let i = 0; i < buffer.length; i += 1) {
      const char = buffer[i]
      if (char === '\n') {
        emitLine(buffer.slice(start, i))
        start = i + 1
      } else if (char === '\r') {
        // A trailing CR may be the first half of a CRLF split across chunks.
        if (i === buffer.length - 1 && !flush) break
        emitLine(buffer.slice(start, i))
        if (buffer[i + 1] === '\n') i += 1
        start = i + 1
      }
    }
    buffer = buffer.slice(start)
    if (flush && buffer.length > 0) {
      emitLine(buffer)
      buffer = ''
    }
  }

  return {
    push(chunk: Uint8Array): void {
      if (flushed) return
      buffer += decoder.decode(chunk, { stream: true })
      drain(false)
    },
    flush(): void {
      if (flushed) return
      flushed = true
      buffer += decoder.decode()
      drain(true)
    },
  }
}
