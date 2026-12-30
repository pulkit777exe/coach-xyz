import { describe, expect, test } from 'bun:test'
import { prepareMultipartVideo, probeMultipartFile } from '../src/lib/multipartProbe'

const makeMultipart = (opts: {
  boundary: string
  name: string
  filename: string
  type: string
  content: Uint8Array
}) => {
  const head = `--${opts.boundary}\r\nContent-Disposition: form-data; name="${opts.name}"; filename="${opts.filename}"\r\nContent-Type: ${opts.type}\r\n\r\n`
  const tail = `\r\n--${opts.boundary}--\r\n`
  const enc = new TextEncoder()
  const a = enc.encode(head)
  const b = opts.content
  const c = enc.encode(tail)
  const out = new Uint8Array(a.length + b.length + c.length)
  out.set(a, 0)
  out.set(b, a.length)
  out.set(c, a.length + b.length)
  return out
}

describe('probeMultipartFile', () => {
  test('extracts filename, mime type and byte count from the file part', async () => {
    const content = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const body = makeMultipart({
      boundary: 'BOUNDARY',
      name: 'video',
      filename: 'clip.mp4',
      type: 'video/mp4',
      content,
    })
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(body)
        c.close()
      },
    })

    const probed = probeMultipartFile(stream, 'multipart/form-data; boundary=BOUNDARY')
    const chunks: Uint8Array[] = []
    for await (const chunk of probed.stream) chunks.push(chunk)
    const total = chunks.reduce((n, c) => n + c.length, 0)
    expect(total).toBe(body.length)

    const meta = await probed.metadata
    expect(meta).toEqual({ fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 10 })
  })
})

test('prevalidates metadata-first uploads and preserves large first chunks', async () => {
  const header = new TextEncoder().encode(
    '--x\r\nContent-Disposition: form-data; name="angle"\r\n\r\nprimary\r\n--x\r\nContent-Disposition: form-data; name="video"; filename="clip.mp4"\r\nContent-Type: video/mp4\r\n\r\n',
  )
  const tail = new TextEncoder().encode('\r\n--x--\r\n')
  const body = new Uint8Array(header.length + 512 * 1024 + tail.length)
  body.set(header)
  body.set(tail, body.length - tail.length)
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(body)
      controller.close()
    },
  })
  const validated = await prepareMultipartVideo(source, 'multipart/form-data; boundary=x')
  expect(validated).not.toBeNull()
  if (!validated) throw new Error('Valid upload was rejected')
  const probed = probeMultipartFile(validated, 'multipart/form-data; boundary=x')
  expect(new Uint8Array(await new Response(probed.stream).arrayBuffer())).toEqual(body)
  expect(await probed.metadata).toEqual({
    fileName: 'clip.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 512 * 1024,
  })
})
