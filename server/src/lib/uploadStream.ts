// ── Capped upload stream ────────────────────────────────────────────────────
// Forward a request body without buffering it while enforcing a hard byte cap.
// The cap error aborts the outgoing request, so the engine sees a truncated
// multipart body and cleans up; the route reports 413 from `exceeded()`.

export const UPLOAD_LIMIT_ERROR = 'UPLOAD_LIMIT_EXCEEDED'

export type CappedStream = {
  stream: ReadableStream<Uint8Array>
  /** True once the cap was hit (the stream then errors). */
  exceeded: () => boolean
  /** Bytes seen so far, including the chunk that exceeded the cap. */
  bytes: () => number
}

export const capStream = (
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): CappedStream => {
  let total = 0
  let exceeded = false
  const stream = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength
        if (total > maxBytes) {
          exceeded = true
          controller.error(new Error(UPLOAD_LIMIT_ERROR))
          return
        }
        controller.enqueue(chunk)
      },
    }),
  )
  return { stream, exceeded: () => exceeded, bytes: () => total }
}
