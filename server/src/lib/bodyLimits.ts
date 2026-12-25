// ── Declared body limits ────────────────────────────────────────────────────
// Pure check used by the HTTP edge before parsing. Declared sizes are rejected
// early (413); missing/invalid lengths are allowed through because the server
// enforces maxRequestBodySize and the scan route counts streamed bytes.

export type BodyLimitVerdict =
  | { ok: true }
  | {
      ok: false
      status: 400 | 413
      code: 'INVALID_REQUEST' | 'FILE_TOO_LARGE'
      message: string
    }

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

  return { ok: true }
}
