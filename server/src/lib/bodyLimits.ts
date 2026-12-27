// ── Declared body limits ────────────────────────────────────────────────────
// Pure check used by the HTTP edge before parsing. Declared sizes are rejected
// early (413). Non-multipart body-bearing requests must declare a length so a
// chunked body cannot bypass the JSON/body cap (scan counts streamed bytes).

export type BodyLimitVerdict =
  | { ok: true }
  | {
      ok: false
      status: 400 | 411 | 413
      code: 'INVALID_REQUEST' | 'LENGTH_REQUIRED' | 'FILE_TOO_LARGE'
      message: string
    }

const METHODS_WITH_BODY = new Set(['POST', 'PUT', 'PATCH'])

export const checkDeclaredBody = (input: {
  method: string
  contentType: string
  contentLength: string | null
  /** Cap for JSON/metadata bodies. */
  maxBytes: number
  hasBody?: boolean
  /** Cap for a multipart upload envelope. */
  multipartMaxBytes: number
  /** Allow multipart bodies without Content-Length (scan route counts bytes). */
  allowChunkedMultipart?: boolean
}): BodyLimitVerdict => {
  const multipart = input.contentType.toLowerCase().startsWith('multipart/form-data')
  const declared = input.contentLength === null ? null : Number(input.contentLength)

  if (
    input.contentLength !== null &&
    (!/^\d+$/.test(input.contentLength) || !Number.isSafeInteger(declared))
  ) {
    return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'Invalid Content-Length.' }
  }

  if (multipart) {
    const cap = input.allowChunkedMultipart ? input.multipartMaxBytes : input.maxBytes
    if (declared !== null && declared > cap) {
      return {
        ok: false,
        status: 413,
        code: 'FILE_TOO_LARGE',
        message: 'Upload is too large.',
      }
    }
    if (declared === null && !input.allowChunkedMultipart) {
      return {
        ok: false,
        status: 411,
        code: 'LENGTH_REQUIRED',
        message: 'Content-Length is required for this request.',
      }
    }
    return { ok: true }
  }

  if (declared !== null && (declared as number) > input.maxBytes) {
    return { ok: false, status: 413, code: 'FILE_TOO_LARGE', message: 'Request body is too large.' }
  }

  if ((input.hasBody || METHODS_WITH_BODY.has(input.method.toUpperCase())) && declared === null) {
    return {
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
      message: 'Content-Length is required for this request.',
    }
  }

  return { ok: true }
}
