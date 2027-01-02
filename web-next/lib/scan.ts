import type { ScanResult, JobStatus, UploadProgress } from '@/types'

import { getAttributionToken } from './data/attribution'
import { isCoachAIError } from './errors'
import {
  mutateJson,
  postJob,
  postPresigned,
  queryJson,
  streamJson,
  uploadXhr,
  withTimeout,
} from './data/client'
import { capabilityBase, capabilityUrl, downloadPath } from './data/transport'

if (!capabilityBase()) {
  console.error('Missing NEXT_PUBLIC_API_URL environment variable. API calls will fail.')
}

// ── Scan + analysis client ─────────────────────────────────────────────────
// Entity facade over the data core for the scan → analyze → poll → download
// flow (both coach and player surfaces drive it through usePipeline).

export async function scanVideoWithProgress(
  file: File,
  onProgress: (progress: UploadProgress) => void,
  auth0Id?: string | null,
  opts: { sessionToken?: string | null; angle?: string | null; signal?: AbortSignal } = {},
): Promise<ScanResult> {
  // Best-effort attribution: only set the header when a signed token is
  // available. The token method returns a GET through the identity proxy so it
  // is never blocked by upload size limits; the server ignores it otherwise.
  const token = auth0Id ? await getAttributionToken() : null
  const headers: Record<string, string> = token ? { 'x-attribution': token } : {}

  // Intent-first (§8): validate metadata + mint a namespaced key before any
  // bytes move. On the S3 backend the browser uploads straight to storage
  // (presigned POST) and finishes with scan-from-key; on local the intent
  // carries the session/angle into the existing multipart path.
  const intent = await requestScanIntent(file, auth0Id, opts, headers, opts.signal)
  if (intent.upload.mode === 'presigned' || intent.upload.mode === 'presigned_put') {
    await postPresigned(
      file,
      intent.upload.url,
      intent.upload.mode === 'presigned' ? intent.upload.fields : intent.upload.headers,
      onProgress,
      undefined,
      opts.signal,
      intent.upload.mode === 'presigned_put' ? 'PUT' : 'POST',
    )
    onProgress({ phase: 'scanning', percent: 0 })
    return scanFromKey(intent, auth0Id, headers, opts.signal)
  }

  // Multi-angle flow: append to an existing session under a labeled angle.
  const formFields: Record<string, string> = {}
  if (opts.sessionToken) formFields.session_token = opts.sessionToken
  if (opts.angle) formFields.angle = opts.angle
  return uploadXhr<ScanResult>({
    url: (() => {
      const base = capabilityUrl('/api/scan-video')
      // Carry the intent key so the server can keep the real file name/size
      // for history while streaming the multipart body without parsing it.
      const query = new URLSearchParams({ video_key: intent.key }).toString()
      return `${base}${base.includes('?') ? '&' : '?'}${query}`
    })(),
    file,
    fieldName: 'video',
    formFields,
    headers,
    onProgress,
    signal: opts.signal,
  })
}

export type UploadIntent =
  | {
      key: string
      session_token: string
      angle: string
      upload: { mode: 'multipart'; scan_url: string }
    }
  | {
      key: string
      session_token: string
      angle: string
      upload:
        | { mode: 'presigned'; url: string; fields: Record<string, string> }
        | { mode: 'presigned_put'; url: string; headers: Record<string, string> }
    }

export async function requestScanIntent(
  file: File,
  auth0Id?: string | null,
  opts: { sessionToken?: string | null; angle?: string | null } = {},
  extraHeaders: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<UploadIntent> {
  return mutateJson<UploadIntent>(
    capabilityUrl('/api/scan-intent'),
    'POST',
    {
      filename: file.name || 'video.mp4',
      mime_type: file.type,
      size_bytes: file.size,
      session_token: opts.sessionToken ?? null,
      angle: opts.angle ?? null,
    },
    { headers: extraHeaders, signal },
  )
}

// A busy scan slot is rejected by the server before it consumes the upload
// intent. Reuse the uploaded object for bounded retries rather than sending the
// video again. Never replay ambiguous network or engine failures.
const SCAN_SLOT_RETRY_MS = [750, 1_500, 3_000, 6_000] as const

function waitForScanSlot(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function scanFromKey(
  intent: UploadIntent,
  auth0Id?: string | null,
  extraHeaders: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<ScanResult> {
  void auth0Id
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try {
      return await mutateJson<ScanResult>(
        capabilityUrl('/api/scan-from-key'),
        'POST',
        {
          storage_key: intent.key,
          session_token: intent.session_token,
          angle: intent.angle,
        },
        { headers: extraHeaders, signal },
      )
    } catch (error) {
      const delay = SCAN_SLOT_RETRY_MS[attempt]
      if (
        !delay ||
        !isCoachAIError(error) ||
        error.code !== 'QUEUE_UNAVAILABLE' ||
        !error.retryable
      )
        throw error
      await waitForScanSlot(delay, signal)
    }
  }
}

export type ScanProgressEvent = {
  session_token: string
  angle?: string
  current: number
  total: number
  complete: boolean
  error: string | null
}

/**
 * Stream scan progress via SSE. Yields ScanProgressEvents as they arrive.
 * Pass an AbortSignal to cancel the stream on unmount.
 */
export async function* streamScanProgress(
  sessionToken: string,
  signal?: AbortSignal,
  angle?: string | null,
): AsyncGenerator<ScanProgressEvent> {
  const url = angle
    ? capabilityUrl(`/api/scan-progress/${sessionToken}?angle=${encodeURIComponent(angle)}`)
    : capabilityUrl(`/api/scan-progress/${sessionToken}`)
  yield* streamJson<ScanProgressEvent>(
    url,
    { signal },
    {
      failureCode: 'SCAN_PROGRESS_FAILED',
      failureMessage: 'Failed to get scan progress.',
      idleMs: 120_000,
    },
  )
}

export async function startAnalysis(params: {
  session_token: string | null
  player_index: number | null
  video_key?: string | null
  angle?: string | null
  sport?: string
  analysis_role?: string
  auth0Id?: string | null
  idempotencyKey?: string
}): Promise<{ job_id: string }> {
  const { auth0Id, idempotencyKey, ...rest } = params
  const attribution = auth0Id ? await getAttributionToken() : null
  return postJob(
    capabilityUrl('/api/analyze-video'),
    {
      ...rest,
      model: 'gemini-3.8-flash',
    },
    {
      timeoutMs: 30_000, // 30s for enqueue
      idempotencyKey,
      headers: attribution ? { 'x-attribution': attribution } : {},
    },
  )
}

export async function getJobStatus(jobId: string): Promise<JobStatus> {
  return withTimeout(15_000, async (signal) => {
    // Owned jobs require the caller's signed sub — attach best-effort
    // attribution so status polls keep working after the ownership binding.
    // Anonymous jobs stay readable without it.
    const attribution = await getAttributionToken().catch(() => null)
    return queryJson<JobStatus>(capabilityUrl(`/api/job-status/${jobId}`), {
      signal,
      headers: attribution ? { 'x-attribution': attribution } : {},
    })
  })
}

export function getDownloadUrl(jobId: string): string {
  return downloadPath(jobId)
}

/** Compatibility helper. Media routes authorize via the same-origin session. */
export async function getAuthorizedDownloadUrl(jobId: string): Promise<string> {
  return getDownloadUrl(jobId)
}

/** Cancel an anonymous bearer job. Owned jobs must use their authenticated route. */
export async function cancelGuestAnalysis(jobId: string): Promise<{ cancelled: boolean }> {
  return mutateJson<{ cancelled: boolean }>(
    capabilityUrl(`/api/job-status/${encodeURIComponent(jobId)}/cancel`),
    'POST',
  )
}
