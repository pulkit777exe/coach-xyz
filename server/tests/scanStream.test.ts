import { afterEach, describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'

import { scanRoute } from '../src/routes/scan'
import type { ScanResult } from '../src/types'

const RESULT: ScanResult = {
  session_token: 'sess-1',
  video_key: 'raw/sess-1/primary/0123456789abcdef0123456789abcdef.mp4',
  angle: 'primary',
  angles: ['primary'],
  player_count: 1,
  media: { duration: 1, width: 10, height: 10, has_audio: false },
  players: [],
} as ScanResult

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<number> => {
  const reader = stream.getReader()
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return total
    total += value.byteLength
  }
}

const buildApp = (overrides: Parameters<typeof scanRoute>[0] = {}) => {
  const forwarded: number[] = []
  const persisted: Array<{ fileName: string; fileSizeBytes: number }> = []
  const app = new Elysia().use(
    scanRoute({
      checkScanLimit: async () => ({ allowed: true, remaining: 9, reset: Date.now() + 60_000 }),
      verifyAttributionToken: () => null,
      scanUploadStream: async (stream) => {
        forwarded.push(await readAll(stream))
        return RESULT
      },
      persistVideoConversation: async (record) => {
        persisted.push({ fileName: record.fileName, fileSizeBytes: record.fileSizeBytes })
      },
      updateVideoProbe: async () => undefined,
      getVideoByStorageKey: async () =>
        ({
          storage_key: 'raw/sess-1/primary/0123456789abcdef0123456789abcdef.mp4',
          file_name: 'clip.mp4',
          session_token: 'sess-1',
          uploaded_by: null,
          mime_type: 'video/mp4',
          size_bytes: 1234,
        }) as never,
      ...overrides,
    }),
  )
  return { app, forwarded, persisted }
}

const multipartHeader = new TextEncoder().encode(
  '--x\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n',
)
const multipartTail = new TextEncoder().encode('\r\n--x--\r\n')
const multipart = (bytes: number) => {
  const body = new Uint8Array(bytes)
  body.set(multipartHeader)
  body.set(multipartTail, bytes - multipartTail.length)
  return body
}
const upload = (bytes: number, path = '/api/scan-video'): Request =>
  new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=x' },
    body: multipart(bytes),
  })

afterEach(() => {
  delete process.env.SERVICE_TOKEN
  delete process.env.ANON_SCAN_UPLOAD_MAX_MB
  delete process.env.SCAN_UPLOAD_MAX_MB
})

describe('POST /api/scan-video (streamed)', () => {
  test('streams the body through and keeps intent metadata for history', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    const { app, forwarded, persisted } = buildApp()

    const res = await app.handle(
      upload(64 * 1024, '/api/scan-video?video_key=raw%2Fsess-1%2Fprimary%2Fabc.mp4'),
    )

    expect(res.status).toBe(200)
    expect(forwarded).toEqual([64 * 1024])
    expect(persisted).toEqual([
      {
        fileName: 'clip.mp4',
        fileSizeBytes: 64 * 1024 - multipartHeader.length - multipartTail.length,
      },
    ])
  })

  test('rejects malformed or non-video multipart before forwarding to the engine', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    const { app, forwarded } = buildApp()
    for (const body of [
      'bad multipart',
      '--x\r\nContent-Disposition: form-data; name="video"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--x--\r\n',
    ]) {
      const response = await app.handle(
        new Request('http://localhost/api/scan-video', {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=x' },
          body,
        }),
      )
      expect(response.status).toBe(400)
    }
    expect(forwarded).toEqual([])
  })

  test('anonymous uploads are capped tightly (declared length)', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    process.env.ANON_SCAN_UPLOAD_MAX_MB = '1' // + 1MB multipart overhead
    const { app, forwarded } = buildApp()

    const res = await app.handle(upload(3 * 1024 * 1024))

    expect(res.status).toBe(413)
    expect(forwarded).toEqual([])
  })

  test('the stream cap also stops uploads without Content-Length', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    process.env.ANON_SCAN_UPLOAD_MAX_MB = '1'
    const { app } = buildApp()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(multipart(1024 * 1024))
        controller.enqueue(new Uint8Array(2 * 1024 * 1024))
        controller.close()
      },
    })
    const request = new Request('http://localhost/api/scan-video', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' })

    const res = await app.handle(request)

    expect(res.status).toBe(413)
  })

  test('saves real filename, mime type and byte count when no video is registered', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    const persisted: Array<{ fileName: string; fileMimeType: string; fileSizeBytes: number }> = []
    const app = new Elysia().use(
      scanRoute({
        checkScanLimit: async () => ({ allowed: true, remaining: 9, reset: Date.now() + 60_000 }),
        verifyAttributionToken: () => null,
        scanUploadStream: async (stream) => {
          await readAll(stream)
          return RESULT
        },
        persistVideoConversation: async (record) => {
          persisted.push({
            fileName: record.fileName,
            fileMimeType: record.fileMimeType,
            fileSizeBytes: record.fileSizeBytes,
          })
        },
        updateVideoProbe: async () => undefined,
        getVideoByStorageKey: async () => null as never,
      }),
    )

    const boundary = 'BOUNDARY'
    const file = new Uint8Array([1, 2, 3, 4, 5, 6, 7])
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="video"; filename="swing.mp4"\r\nContent-Type: video/mp4\r\n\r\n`
    const tail = `\r\n--${boundary}--\r\n`
    const enc = new TextEncoder()
    const body = new Uint8Array([...enc.encode(head), ...file, ...enc.encode(tail)])

    const res = await app.handle(
      new Request('http://localhost/api/scan-video', {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body,
      }),
    )

    expect(res.status).toBe(200)
    expect(persisted).toEqual([
      { fileName: 'swing.mp4', fileMimeType: 'video/mp4', fileSizeBytes: 7 },
    ])
  })

  test('an attributed caller gets the larger cap', async () => {
    process.env.SERVICE_TOKEN = 'test-token'
    process.env.SCAN_UPLOAD_MAX_MB = '2' // 2MB + 1MB overhead
    const { app, forwarded } = buildApp({
      verifyAttributionToken: () => 'auth0|coach-1',
    })

    const res = await app.handle(upload(2 * 1024 * 1024))

    expect(res.status).toBe(200)
    expect(forwarded).toEqual([2 * 1024 * 1024])
  })
})
