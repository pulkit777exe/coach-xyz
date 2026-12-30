// ── SSE Parser ──────────────────────────────────────────────────────────────
// One implementation for consuming `data: <json>` SSE streams. The scan
// progress feed and the chat stream both emit newline-delimited JSON events
// prefixed with `data: ` — share the chunk/line/parse loop instead of
// duplicating it per stream.

const DATA_PREFIX = 'data: '

export type ParseEventStreamOptions = {
  /** Abort when no chunk arrives within this many ms. Resets on every chunk. */
  idleMs?: number
  /** External abort signal; aborts the read and throws AbortError/TimeoutError. */
  signal?: AbortSignal
}

/**
 * Parse a fetch Response as a stream of JSON events. Partial chunks are
 * buffered and split on newlines; non-`data:` lines and unparseable JSON are
 * skipped. The reader lock is always released.
 */
export async function* parseEventStream<T>(
  res: Response,
  options: ParseEventStreamOptions = {},
): AsyncGenerator<T, void, unknown> {
  // A null body (204, HEAD, mocked Response) throws a bare TypeError at
  // getReader() — fail here with a message that names the actual problem.
  if (!res.body) throw new Error('Event stream has no response body.')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const idleMs = options.idleMs
  const signal = options.signal

  try {
    const emitLine = function* (line: string): Generator<T> {
      if (!line.startsWith(DATA_PREFIX)) return
      try {
        yield JSON.parse(line.slice(DATA_PREFIX.length)) as T
      } catch {
        // Malformed JSON — skip this event rather than killing the stream.
      }
    }

    const readWithIdle = async () => {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')

      let timer: ReturnType<typeof setTimeout> | undefined
      let onAbort: (() => void) | undefined
      const abortPromise = signal
        ? new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
            signal.addEventListener('abort', onAbort, { once: true })
          })
        : null

      try {
        const races: Array<Promise<ReadableStreamReadResult<Uint8Array>>> = [reader.read()]
        if (idleMs && idleMs > 0) {
          races.push(
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                const err = new DOMException('SSE idle timeout', 'TimeoutError')
                reject(err)
                void reader.cancel(err).catch(() => {})
              }, idleMs)
            }),
          )
        }
        if (abortPromise) races.push(abortPromise)
        return await Promise.race(races)
      } finally {
        if (timer) clearTimeout(timer)
        if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      }
    }

    while (true) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      }
      const { done, value } = await readWithIdle()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) yield* emitLine(line.endsWith('\r') ? line.slice(0, -1) : line)
    }

    // Flush a final data line that arrived without its terminating newline.
    buffer += decoder.decode()
    if (buffer) yield* emitLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer)
  } finally {
    // Consumers may stop after a terminal event or abort during a pending read.
    // Cancel the body as well as releasing its reader lock.
    const cancelled = reader.cancel().catch(() => {})
    reader.releaseLock()
    void cancelled
  }
}
