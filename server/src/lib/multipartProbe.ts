// ── Streaming multipart file probe ────────────────────────────────────────────
// Reads a multipart body stream once, passes bytes through unchanged, and
// extracts the first file part's filename, MIME type, and byte count. Used so
// scan uploads can persist real file metadata without buffering the whole body.

export type MultipartFileMeta = {
  fileName: string | null
  mimeType: string | null
  sizeBytes: number
}

const textDecoder = new TextDecoder()

function parseBoundary(contentType: string): string | null {
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
  const value = (m?.[1] ?? m?.[2] ?? '').trim()
  return value || null
}

function parseDispositionFilename(headerBlock: string): string | null {
  // filename*=UTF-8''... or filename="..."
  const star = headerBlock.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i)
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''))
    } catch {
      return star[1].trim()
    }
  }
  const plain = headerBlock.match(/filename\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i)
  const value = (plain?.[1] ?? plain?.[2] ?? '').trim()
  return value || null
}

function parsePartContentType(headerBlock: string): string | null {
  const m = headerBlock.match(/^content-type\s*:\s*([^\r\n;]+)/im)
  return m?.[1]?.trim() || null
}

function findBytes(haystack: Uint8Array, needle: Uint8Array, start = 0): number {
  outer: for (let i = start; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b
  if (b.length === 0) return a
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

const MAX_PREFIX_BYTES = 256 * 1024
const HEADER_SEPARATOR = new TextEncoder().encode('\r\n\r\n')

type VideoHeader =
  | { status: 'incomplete' | 'invalid' }
  | { status: 'valid'; fileName: string; mimeType: string; bodyStart: number }

/** Find the named video part through bounded leading form metadata. */
function videoHeader(prefix: Uint8Array, boundary: string): VideoHeader {
  const encoder = new TextEncoder()
  const first = encoder.encode(`--${boundary}\r\n`)
  const following = encoder.encode(`\r\n--${boundary}`)
  if (prefix.length < first.length) return { status: 'incomplete' }
  if (findBytes(prefix, first) !== 0) return { status: 'invalid' }
  let start = first.length
  while (start < prefix.length) {
    const end = findBytes(prefix, HEADER_SEPARATOR, start)
    if (end < 0) return { status: 'incomplete' }
    const headers = textDecoder.decode(prefix.subarray(start, end))
    const bodyStart = end + HEADER_SEPARATOR.length
    const name = /(?:^|;)\s*name\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/im.exec(headers)
    if ((name?.[1] ?? name?.[2]?.trim()) === 'video') {
      const fileName = parseDispositionFilename(headers)
      const mimeType = parsePartContentType(headers)?.toLowerCase()
      const unknownVideoType =
        mimeType === 'application/octet-stream' &&
        /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(fileName ?? '')
      if (!fileName || !mimeType || !(mimeType.startsWith('video/') || unknownVideoType)) {
        return { status: 'invalid' }
      }
      return { status: 'valid', fileName, mimeType, bodyStart }
    }
    const boundaryAt = findBytes(prefix, following, bodyStart)
    if (boundaryAt < 0) return { status: 'incomplete' }
    const next = boundaryAt + following.length
    if (prefix.length < next + 2) return { status: 'incomplete' }
    if (prefix[next] !== 13 || prefix[next + 1] !== 10) return { status: 'invalid' }
    start = next + 2
  }
  return { status: 'incomplete' }
}

/** Validate the multipart headers before opening an engine request. Replay
 * the original chunks byte-for-byte; the upload remains a streaming body. */
export async function prepareMultipartVideo(
  source: ReadableStream<Uint8Array>,
  contentType: string,
): Promise<ReadableStream<Uint8Array> | null> {
  const boundary = parseBoundary(contentType)
  const reader = source.getReader()
  const buffered: Uint8Array[] = []
  let prefix: Uint8Array = new Uint8Array(0)
  let accepted = false
  try {
    if (!boundary || boundary.length > 70) return null
    while (prefix.length < MAX_PREFIX_BYTES) {
      const { value, done } = await reader.read()
      if (done) return null
      buffered.push(value)
      prefix = concat(prefix, value.subarray(0, MAX_PREFIX_BYTES - prefix.length))
      const header = videoHeader(prefix, boundary)
      if (header.status === 'invalid') return null
      if (header.status === 'valid') {
        accepted = true
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            const chunk = buffered.shift()
            if (chunk) {
              controller.enqueue(chunk)
              return
            }
            try {
              const next = await reader.read()
              if (next.done) {
                reader.releaseLock()
                controller.close()
              } else controller.enqueue(next.value)
            } catch (error) {
              reader.releaseLock()
              controller.error(error)
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason)
            } finally {
              reader.releaseLock()
            }
          },
        })
      }
    }
    return null
  } finally {
    if (!accepted) {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
}

export function probeMultipartFile(
  source: ReadableStream<Uint8Array>,
  contentType: string,
): { stream: ReadableStream<Uint8Array>; metadata: Promise<MultipartFileMeta> } {
  const boundary = parseBoundary(contentType)
  const boundaryNeedle = boundary ? new TextEncoder().encode(`\r\n--${boundary}`) : null

  let resolveMeta!: (value: MultipartFileMeta) => void
  const metadata = new Promise<MultipartFileMeta>((resolve) => {
    resolveMeta = resolve
  })

  let settled = false
  const settle = (meta: MultipartFileMeta) => {
    if (settled) return
    settled = true
    resolveMeta(meta)
  }

  let state: 'headers' | 'body' | 'done' = 'headers'
  let headerBuf: Uint8Array = new Uint8Array(0)
  let fileName: string | null = null
  let mimeType: string | null = null
  let sizeBytes = 0
  let tail: Uint8Array = new Uint8Array(0)

  const processChunk = (chunk: Uint8Array): void => {
    if (state === 'done' || !boundaryNeedle) return

    if (state === 'headers') {
      const combined = concat(headerBuf, chunk)
      const inspected = combined.subarray(0, MAX_PREFIX_BYTES)
      const header = videoHeader(inspected, boundary ?? '')
      if (header.status !== 'valid') {
        if (header.status === 'invalid' || inspected.length === MAX_PREFIX_BYTES) {
          state = 'done'
          settle({ fileName, mimeType, sizeBytes })
        } else {
          headerBuf = inspected
        }
        return
      }
      fileName = header.fileName
      mimeType = header.mimeType
      headerBuf = new Uint8Array(0)
      state = 'body'
      const rest = combined.subarray(header.bodyStart)
      if (rest.length > 0) processChunk(rest)
      return
    }

    if (state === 'body') {
      // Append to tail to detect boundary split across chunks.
      const buf = concat(tail, chunk)
      const idx = findBytes(buf, boundaryNeedle)
      if (idx >= 0) {
        sizeBytes += idx
        state = 'done'
        tail = new Uint8Array(0)
        settle({ fileName, mimeType, sizeBytes })
        return
      }
      // Keep a tail that could contain a partial boundary.
      const keep = Math.max(0, boundaryNeedle.length - 1)
      if (buf.length > keep) {
        sizeBytes += buf.length - keep
        tail = buf.slice(buf.length - keep)
      } else {
        tail = buf
      }
    }
  }

  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk)
      try {
        processChunk(chunk)
      } catch {
        settle({ fileName, mimeType, sizeBytes })
        state = 'done'
      }
    },
    flush() {
      if (state === 'body' && tail.length > 0) {
        // No boundary found; count remaining tail as file bytes.
        sizeBytes += tail.length
        tail = new Uint8Array(0)
      }
      settle({ fileName, mimeType, sizeBytes })
    },
  })

  if (!boundaryNeedle) {
    settle({ fileName: null, mimeType: null, sizeBytes: 0 })
  }

  return { stream: source.pipeThrough(transform), metadata }
}
