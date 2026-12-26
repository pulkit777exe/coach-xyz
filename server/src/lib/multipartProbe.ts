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

  const headerSep = new TextEncoder().encode('\r\n\r\n')

  const processChunk = (chunk: Uint8Array): void => {
    if (state === 'done' || !boundaryNeedle) return

    if (state === 'headers') {
      headerBuf = concat(headerBuf, chunk)
      // Prevent unbounded header buffering.
      if (headerBuf.length > 256 * 1024) {
        state = 'done'
        settle({ fileName, mimeType, sizeBytes })
        return
      }
      const sepIdx = findBytes(headerBuf, headerSep)
      if (sepIdx < 0) return
      const headerText = textDecoder.decode(headerBuf.slice(0, sepIdx))
      // Find the part that has a filename.
      const parts = headerText.split(/\r\n--/)
      let found = false
      for (const part of parts) {
        const fn = parseDispositionFilename(part)
        if (fn) {
          fileName = fn
          mimeType = parsePartContentType(part)
          found = true
          break
        }
      }
      const bodyStart = sepIdx + headerSep.length
      const rest = headerBuf.slice(bodyStart)
      headerBuf = new Uint8Array(0)
      if (!found) {
        // No file part found in the first header block; give up.
        state = 'done'
        settle({ fileName: null, mimeType: null, sizeBytes: 0 })
        return
      }
      state = 'body'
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
