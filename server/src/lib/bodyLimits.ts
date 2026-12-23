// ── Declared body limits ────────────────────────────────────────────────────
// Pure check used by the HTTP edge before Elysia parses a body. It relies on
// Content-Length only, so callers with a body but no length are rejected
// (411) instead of being buffered up to the server-wide maximum. Multipart
// uploads may omit the length: the scan route forwards them as a capped
// stream and counts real bytes there.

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
  /** Cap for a multipart upload envelope. */
  multipartMaxBytes: number
}): BodyLimitVerdict => {
  const multipart = input.contentType.toLowerCase().startsWith('multipart/form-data')
  const declared = input.contentLength === null ? null : Number(input.contentLength)

  if (input.contentLength !== null && (!Number.isFinite(declared) || (declared as number) < 0)) {
    return { ok: false, status: 400, code: 'INVALID_REQUEST', message: 'Invalid Content-Length.' }
  }

  if (multipart) {
    if (declared !== null && (declared as number) > input.multipartMaxBytes) {
      return {
        ok: false,
        status: 413,
        code: 'FILE_TOO_LARGE',
        message: 'Upload is too large.',
      }
    }
    return { ok: true }
  }

  if (declared !== null && (declared as number) > input.maxBytes) {
    return { ok: false, status: 413, code: 'FILE_TOO_LARGE', message: 'Request body is too large.' }
  }

  if (METHODS_WITH_BODY.has(input.method.toUpperCase()) && declared === null) {
    return {
      ok: false,
      status: 411,
      code: 'LENGTH_REQUIRED',
      message: 'Content-Length is required for this request.',
    }
  }

  return { ok: true }
}
