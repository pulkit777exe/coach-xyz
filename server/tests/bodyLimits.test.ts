import { describe, expect, test } from 'bun:test'

import { checkDeclaredBody } from '../src/lib/bodyLimits'

const base = {
  method: 'POST',
  contentType: 'application/json',
  contentLength: '100',
  maxBytes: 1024,
  multipartMaxBytes: 4096,
}

describe('checkDeclaredBody', () => {
  test('accepts a small JSON body', () => {
    expect(checkDeclaredBody(base)).toEqual({ ok: true })
  })

  test('rejects a JSON body over the cap', () => {
    expect(checkDeclaredBody({ ...base, contentLength: '2048' })).toMatchObject({
      ok: false,
      status: 413,
      code: 'FILE_TOO_LARGE',
    })
  })

  test('rejects a non-multipart body-bearing request with no Content-Length', () => {
    expect(checkDeclaredBody({ ...base, contentLength: null })).toMatchObject({
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
    })
  })

  test('rejects a malformed Content-Length instead of treating it as zero', () => {
    expect(checkDeclaredBody({ ...base, contentLength: 'abc' })).toMatchObject({
      ok: false,
      status: 400,
    })
  })

  test('rejects multipart without a length on non-upload routes', () => {
    expect(
      checkDeclaredBody({
        ...base,
        contentType: 'multipart/form-data; boundary=x',
        contentLength: null,
      }),
    ).toMatchObject({ ok: false, status: 411, code: 'LENGTH_REQUIRED' })
  })

  test('allows multipart without a length on upload routes (route counts bytes)', () => {
    expect(
      checkDeclaredBody({
        ...base,
        contentType: 'multipart/form-data; boundary=x',
        contentLength: null,
        allowChunkedMultipart: true,
      }),
    ).toEqual({ ok: true })
  })

  test('rejects multipart over the metadata cap on non-upload routes', () => {
    expect(
      checkDeclaredBody({
        ...base,
        contentType: 'multipart/form-data; boundary=x',
        contentLength: '5000',
      }),
    ).toMatchObject({ ok: false, status: 413 })
  })

  test('rejects chunked DELETE bodies and non-integer declared lengths', () => {
    expect(
      checkDeclaredBody({ ...base, method: 'DELETE', contentLength: null, hasBody: true }),
    ).toMatchObject({ status: 411 })
    for (const contentLength of ['1.5', '1e2', '9007199254740992']) {
      expect(checkDeclaredBody({ ...base, contentLength })).toMatchObject({ status: 400 })
    }
  })

  test('bodyless methods are not forced to send a length', () => {
    expect(checkDeclaredBody({ ...base, method: 'GET', contentLength: null })).toEqual({ ok: true })
    expect(checkDeclaredBody({ ...base, method: 'DELETE', contentLength: null })).toEqual({
      ok: true,
    })
  })
})

describe('checkDeclaredBody (chunked multipart over HTTP)', () => {
  test('rejects oversized chunked multipart on a non-upload route', async () => {
    const { Elysia } = await import('elysia')
    const { buildError } = await import('../src/lib/errors')
    const app = new Elysia()
      .onRequest(({ request, set }) => {
        const pathname = new URL(request.url).pathname
        const allowChunkedMultipart = request.method === 'POST' && pathname === '/api/scan-video'
        const verdict = checkDeclaredBody({
          method: request.method,
          contentType: request.headers.get('content-type') ?? '',
          contentLength: request.headers.get('content-length'),
          maxBytes: 2 * 1024 * 1024,
          multipartMaxBytes: 200 * 1024 * 1024,
          allowChunkedMultipart,
        })
        if (!verdict.ok) {
          set.status = verdict.status
          return buildError(verdict.code, verdict.message, false)
        }
      })
      .post('/api/not-upload', () => ({ ok: true }))
      .post('/api/scan-video', () => ({ ok: true }))

    const big = 'x'.repeat(3 * 1024 * 1024)
    const boundary = '----boundary'
    const payload = new TextEncoder().encode(
      `------boundary\r\nContent-Disposition: form-data; name="data"\r\n\r\n${big}\r\n------boundary--\r\n`,
    )
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(payload)
        c.close()
      },
    })

    const rejected = await app.handle(
      new Request('http://localhost/api/not-upload', {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: stream,
        duplex: 'half',
      } as RequestInit),
    )
    expect(rejected.status).toBe(411)
    expect(await rejected.json()).toMatchObject({ code: 'LENGTH_REQUIRED' })

    const uploadStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(payload)
        c.close()
      },
    })
    const allowed = await app.handle(
      new Request('http://localhost/api/scan-video', {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: uploadStream,
        duplex: 'half',
      } as RequestInit),
    )
    expect(allowed.status).toBe(200)
  })
})
