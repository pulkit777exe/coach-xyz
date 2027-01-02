import type { CoachAIError, JobStatus, ScanResult } from '../types'
import { envString } from './env'

const engineAddress = envString('ENGINE_URL', 'http://localhost:8001')
export const ENGINE_URL = (
  /^https?:\/\//i.test(engineAddress) ? engineAddress : `http://${engineAddress}`
).replace(/\/+$/, '')

/**
 * Raw engine status payload. Same wire shape as JobStatus (the response type)
 * plus created_at, which Batch 3 of the engine job payload carries.
 */
export type EngineJobStatus = JobStatus & { created_at: string | null }

/** Shared-secret header the engine enforces when SERVICE_TOKEN is set. */
export const engineServiceHeaders = (requestId?: string | null): Record<string, string> => ({
  ...(envString('SERVICE_TOKEN') ? { 'x-service-token': envString('SERVICE_TOKEN') } : {}),
  ...(requestId ? { 'x-request-id': requestId } : {}),
})

/** Correlation id for one client request: forwarded when the web sent one,
 * generated otherwise so every engine call is traceable end to end. */
export { requestIdFrom } from './requestMeta'

function engineError(code: string, message: string, retryable = true): CoachAIError {
  return { code, message, layer: 'engine', retryable }
}

export const withTimeout = async (
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  try {
    return await fetch(input, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
    })
  } finally {
    clearTimeout(timeoutId)
  }
}

const throwNonOk = async (res: Response): Promise<never> => {
  const body = (await res.json().catch(() => ({}))) as Partial<CoachAIError>
  throw engineError(
    body.code ?? 'UNKNOWN',
    body.message ?? 'Something went wrong.',
    body.retryable ?? true,
  )
}

export type EngineRequestOpts<T> = {
  method?: string
  /** Plain objects serialize as JSON (plus content-type); FormData and byte
   *  streams pass through (a stream needs `contentType`). */
  body?: Record<string, unknown> | FormData | string | ReadableStream<Uint8Array> | null
  /** Required for stream bodies (e.g. the inbound multipart content type). */
  contentType?: string
  requestId?: string | null
  /** Omitted for held-open streams (scan-progress): plain fetch, no abort. */
  timeoutMs?: number
  accept?: string
  range?: string | null
  signal?: AbortSignal
  redirect?: RequestInit['redirect']
  /** Non-ok mapping (default: structured errors pass through). */
  mapNotOk?: (res: Response) => Promise<T>
  /** Connectivity mapping (default: throw ENGINE_UNAVAILABLE). */
  mapConnectivity?: () => T
  /** Success mapping (default: parse JSON). */
  parse?: (res: Response) => Promise<T>
}

/**
 * Single transport for every engine call: service headers + optional
 * attribution id, timeout, non-ok mapping, connectivity mapping, parse.
 * Endpoint wrappers keep only their path/method/body/timeout and any
 * non-default mapping.
 */
export const engineRequest = async <T>(path: string, opts: EngineRequestOpts<T>): Promise<T> => {
  const headers: Record<string, string> = { ...engineServiceHeaders(opts.requestId) }
  let body: FormData | string | ReadableStream<Uint8Array> | undefined
  if (opts.body !== undefined && opts.body !== null) {
    if (opts.body instanceof FormData) {
      body = opts.body
    } else if (opts.body instanceof ReadableStream) {
      body = opts.body
      if (opts.contentType) headers['Content-Type'] = opts.contentType
    } else if (typeof opts.body === 'object') {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(opts.body)
    } else {
      body = opts.body
    }
  }
  if (opts.accept) headers['Accept'] = opts.accept
  if (opts.range) headers.Range = opts.range

  try {
    const init: RequestInit & { duplex?: 'half' } = {
      method: opts.method ?? 'GET',
      headers,
      body,
      redirect: opts.redirect,
      signal: opts.signal,
      // Required by the fetch spec when streaming a request body.
      ...(body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
    }
    const res =
      opts.timeoutMs === undefined
        ? await fetch(`${ENGINE_URL}${path}`, init)
        : await withTimeout(`${ENGINE_URL}${path}`, init, opts.timeoutMs)

    if (!res.ok) {
      return await (opts.mapNotOk ?? throwNonOk)(res)
    }

    return await (opts.parse ?? ((r: Response) => r.json() as Promise<T>))(res)
  } catch (error) {
    if (isConnectivityError(error)) {
      if (opts.mapConnectivity) return opts.mapConnectivity()
      throw engineError('ENGINE_UNAVAILABLE', 'Analysis engine is temporarily unavailable.')
    }

    throw error
  }
}

export const isConnectivityError = (error: unknown): boolean =>
  error instanceof TypeError ||
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof Error &&
    /ECONNREFUSED|ECONNRESET|EPIPE|ENOTFOUND|fetch failed/i.test(
      `${error.message} ${error.cause ?? ''}`,
    )) ||
  (typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    /^(ECONNREFUSED|ECONNRESET|EPIPE|ENOTFOUND|UND_ERR)$/i.test(
      String((error as Record<string, unknown>).code),
    ))

export const scanVideo = async (
  videoFile: File,
  opts: { sessionToken?: string | null; angle?: string | null } = {},
  requestId?: string | null,
): Promise<ScanResult> => {
  const form = new FormData()
  form.append('video', videoFile, videoFile.name || 'video.mp4')
  // Multi-angle flow: appending to an existing session reuses its token and
  // labels the new perspective. The engine defaults both when omitted.
  if (opts.sessionToken) form.append('session_token', opts.sessionToken)
  if (opts.angle) form.append('angle', opts.angle)

  return engineRequest<ScanResult>('/scan', {
    method: 'POST',
    body: form,
    requestId,
    timeoutMs: 180_000,
  })
}

/**
 * Forward a raw multipart upload to the engine without buffering it in the
 * server. The caller owns the byte cap (see capStream) and the content type
 * (boundary included). Upload time counts against the timeout, so it is
 * longer than the buffered path's post-upload scan budget.
 */
export const scanUploadStream = async (
  body: ReadableStream<Uint8Array>,
  contentType: string,
  requestId?: string | null,
  timeoutMs = 10 * 60 * 1000,
  maxUploadBytes?: number,
  signal?: AbortSignal,
): Promise<ScanResult> =>
  engineRequest<ScanResult>(maxUploadBytes ? `/scan?max_upload_bytes=${maxUploadBytes}` : '/scan', {
    method: 'POST',
    body,
    contentType,
    requestId,
    timeoutMs,
    signal,
  })

export type UploadIntent = {
  key: string
  session_token: string
  angle: string
  upload:
    | { mode: 'multipart'; scan_url: string }
    | { mode: 'presigned'; url: string; fields: Record<string, string> }
    | { mode: 'presigned_put'; url: string; headers: Record<string, string> }
}

export const requestUploadIntent = async (
  payload: {
    filename: string
    mime_type: string
    size_bytes: number
    max_upload_bytes?: number
    session_token?: string | null
    angle?: string | null
  },
  requestId?: string | null,
): Promise<UploadIntent> => {
  return engineRequest<UploadIntent>('/upload-intent', {
    method: 'POST',
    body: payload,
    requestId,
    timeoutMs: 15_000,
  })
}

export const scanFromKey = async (
  payload: {
    storage_key: string
    session_token?: string | null
    angle?: string | null
    max_upload_bytes?: number
  },
  requestId?: string | null,
  signal?: AbortSignal,
): Promise<ScanResult> => {
  return engineRequest<ScanResult>('/scan-from-key', {
    method: 'POST',
    body: payload,
    requestId,
    timeoutMs: 180_000,
    signal,
  })
}

export const getDownloadStream = async (
  engineJobId: string,
  requestId?: string | null,
  range?: string | null,
  signal?: AbortSignal,
  options: { view?: 'source' | 'annotated'; direct?: boolean } = {},
): Promise<Response> => {
  const timeoutMs = 60_000
  const origins = new Set(
    envString('MEDIA_DIRECT_ORIGINS')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  const direct = options.direct === true && origins.size > 0
  const query = new URLSearchParams()
  if (options.view === 'source') query.set('view', 'source')
  if (direct) query.set('delivery', 'direct')
  const suffix = query.size ? `?${query}` : ''
  return engineRequest<Response>(`/download/${encodeURIComponent(engineJobId)}${suffix}`, {
    method: 'GET',
    requestId,
    timeoutMs,
    range,
    signal,
    redirect: 'manual',
    mapNotOk: async (res) => {
      // Follow the engine's signed object URL with a clean set of headers.
      // Service credentials and diagnostic headers are scoped to the engine.
      const location = res.headers.get('location')
      if (res.status === 302 && location) {
        const signedUrl = new URL(location)
        if (!['http:', 'https:'].includes(signedUrl.protocol)) {
          throw engineError('ENGINE_UNAVAILABLE', 'Invalid media URL.')
        }
        if (direct && origins.has(signedUrl.origin) && !signedUrl.username && !signedUrl.password) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: signedUrl.toString(),
              'Cache-Control': 'private, no-store',
              'Referrer-Policy': 'no-referrer',
            },
          })
        }
        const media = await withTimeout(
          signedUrl.toString(),
          { headers: range ? { Range: range } : {}, redirect: 'error', signal },
          timeoutMs,
        )
        if (media.ok || media.status === 416) return media
        if (media.status === 404) throw engineError('JOB_NOT_FOUND', 'Video not found or expired.')
        throw engineError('ENGINE_UNAVAILABLE', 'Video storage is temporarily unavailable.')
      }
      if (res.status === 416) return res
      if (res.status === 404) throw engineError('JOB_NOT_FOUND', 'Job not found or expired.')
      return throwNonOk(res)
    },
    parse: async (res) => res,
  })
}

export const checkEngineAnalysisSource = async (
  engineJobId: string,
  requestId?: string | null,
): Promise<boolean> =>
  engineRequest<boolean>(`/jobs/${encodeURIComponent(engineJobId)}/source`, {
    method: 'GET',
    requestId,
    timeoutMs: 10_000,
    mapNotOk: async (res) => {
      if (res.status === 409) return false
      return throwNonOk(res)
    },
    parse: async (res) => {
      const body = (await res.json()) as { available?: boolean }
      return body.available === true
    },
  })

export type AnalyzePayload = {
  engine_job_id: string
  source_job_id?: string
  session_token: string | null
  player_index: number | null
  video_key: string | null
  angle?: string | null
  sport?: string | null
  analysis_role?: string | null
}

export const analyzeVideo = async (
  payload: AnalyzePayload,
  requestId?: string | null,
): Promise<void> => {
  const { engine_job_id, ...params } = payload
  const job = await engineRequest<{ state: string; error?: Partial<CoachAIError> | null }>(
    '/jobs',
    {
      method: 'POST',
      body: { ...params, job_id: engine_job_id },
      requestId,
      timeoutMs: 30_000,
    },
  )
  if (job.state === 'cancelled') {
    throw engineError('ANALYSIS_CANCELLED', 'Analysis was cancelled.', false)
  }
  if (job.state === 'failed') {
    if (job.error?.retryable !== true) {
      throw engineError(
        job.error?.code ?? 'ANALYSIS_FAILED',
        job.error?.message ?? 'Analysis failed.',
        false,
      )
    }
    await engineRequest<void>(`/jobs/${encodeURIComponent(engine_job_id)}/retry`, {
      method: 'POST',
      requestId,
      timeoutMs: 30_000,
      parse: async () => undefined,
    })
  }
}

export type EngineStatusResult =
  | { status: 'found'; data: EngineJobStatus }
  | { status: 'not_found' }
  | { status: 'transient_error' }

export const getEngineJobStatus = async (
  engineJobId: string,
  requestId?: string | null,
): Promise<EngineStatusResult> => {
  return engineRequest<EngineStatusResult>(`/status/${engineJobId}`, {
    method: 'GET',
    requestId,
    timeoutMs: 15_000, // 15s — free-tier Render instances can take 10–30s to respond after spin-up
    mapNotOk: async (res): Promise<EngineStatusResult> => {
      if (res.status === 404) return { status: 'not_found' } as const
      return throwNonOk(res)
    },
    mapConnectivity: () => ({ status: 'transient_error' }) as const,
    parse: async (res) =>
      ({ status: 'found', data: (await res.json()) as EngineJobStatus }) as const,
  })
}

export const cancelEngineAnalysis = async (
  engineJobId: string,
  requestId?: string | null,
): Promise<void> =>
  engineRequest<void>(`/jobs/${encodeURIComponent(engineJobId)}/cancel?reserve_missing=true`, {
    method: 'POST',
    requestId,
    timeoutMs: 10_000,
    parse: async () => undefined,
  })

export const deleteEngineAnalysis = async (
  engineJobId: string,
  requestId?: string | null,
): Promise<void> =>
  engineRequest<void>(`/jobs/${encodeURIComponent(engineJobId)}?preserve_cancellation=true`, {
    method: 'DELETE',
    requestId,
    timeoutMs: 20_000,
    parse: async () => undefined,
  })

/** Stop engine work after the server has persisted terminal failure. */
export const markEngineJobFailed = async (
  engineJobId: string,
  _message: string,
  _code: string,
  _retryable: boolean,
  requestId?: string | null,
): Promise<void> => {
  await engineRequest<void>(`/jobs/${encodeURIComponent(engineJobId)}/cancel`, {
    method: 'POST',
    requestId,
    timeoutMs: 10_000,
    mapNotOk: async (res) => {
      if (res.status === 404) return undefined
      await throwNonOk(res)
    },
    mapConnectivity: () => undefined,
    parse: async () => undefined,
  })
}

export const getScanProgressStream = async (
  sessionToken: string,
  angle?: string | null,
  requestId?: string | null,
): Promise<Response> => {
  const path = angle
    ? `/scan-progress/${sessionToken}?angle=${encodeURIComponent(angle)}`
    : `/scan-progress/${sessionToken}`
  // Held-open SSE stream: no timeout (an abort would cut the stream mid-flow).
  return engineRequest<Response>(path, {
    method: 'GET',
    requestId,
    accept: 'text/event-stream',
    parse: async (res) => res,
  })
}

export type VideoExportState = {
  state: 'idle' | 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'unavailable'
  available: boolean
  progress?: number
}

export function engineVideoExport(engineJobId: string, start: boolean, requestId?: string | null) {
  return engineRequest<VideoExportState>(`/jobs/${encodeURIComponent(engineJobId)}/export`, {
    method: start ? 'POST' : 'GET',
    timeoutMs: 15_000,
    requestId,
  })
}
