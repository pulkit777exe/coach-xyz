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

  test('rejects a body-bearing request with no Content-Length (chunked bypass)', () => {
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

  test('allows multipart without a length (the route counts bytes)', () => {
    expect(
      checkDeclaredBody({
        ...base,
        contentType: 'multipart/form-data; boundary=x',
        contentLength: null,
      }),
    ).toEqual({ ok: true })
  })

  test('rejects multipart over the envelope cap', () => {
    expect(
      checkDeclaredBody({
        ...base,
        contentType: 'multipart/form-data; boundary=x',
        contentLength: '5000',
      }),
    ).toMatchObject({ ok: false, status: 413 })
  })

  test('bodyless methods are not forced to send a length', () => {
    expect(checkDeclaredBody({ ...base, method: 'GET', contentLength: null })).toEqual({ ok: true })
    expect(checkDeclaredBody({ ...base, method: 'DELETE', contentLength: null })).toEqual({
      ok: true,
    })
  })
})
