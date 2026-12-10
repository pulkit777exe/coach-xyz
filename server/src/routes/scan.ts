import { Elysia } from 'elysia'

import {
  scanVideo as defaultScanVideo,
  getScanProgressStream as defaultGetScanProgressStream,
  requestUploadIntent as defaultRequestUploadIntent,
  scanFromKey as defaultScanFromKey,
  requestIdFrom as defaultRequestIdFrom,
} from '../lib/engine'
import { badRequest, buildError, isCoachAIError } from '../lib/errors'
import { readRequestMeta } from '../lib/requestMeta'
import {
  checkScanIntentLimit as defaultCheckScanIntentLimit,
  checkScanLimit as defaultCheckScanLimit,
  checkScanProgressLimit as defaultCheckScanProgressLimit,
} from '../lib/ratelimit'
import { capabilityLimitKey, gateRateLimit, mapEngineError, readJsonBody } from '../lib/capability'
import { verifyAttributionToken as defaultVerifyAttributionToken } from '../lib/attribution'
import { persistVideoConversation as defaultPersistVideoConversation } from '../lib/analyses'
import {
  getVideoByStorageKey as defaultGetVideoByStorageKey,
  registerVideo as defaultRegisterVideo,
  updateVideoProbe as defaultUpdateVideoProbe,
} from '../lib/registry'
import { listMembershipsForUser as defaultListMembershipsForUser } from '../lib/orgMembers'
import { MAX_FILE_SIZE_BYTES } from '../types'
import type { ScanResult } from '../types'
import { verifyJobAccess as defaultVerifyJobAccess } from '../lib/jobAccess'
import { getJobBySessionToken as defaultGetJobBySessionToken } from '../lib/jobs'

/** Bound on simultaneous /scan-video uploads (see acquireUploadSlot). */
export const MAX_CONCURRENT_UPLOADS = parseInt(process.env.SCAN_MAX_CONCURRENT_UPLOADS ?? '2', 10)
let activeUploads = 0

/**
 * Bound simultaneous /scan-video uploads. request.formData() buffers each
 * upload fully in server RAM, so unbounded concurrency × 500MB files = OOM
 * (the per-IP rate limit is header-rotatable). When full, uploads fail fast
 * with retryable 503 instead of piling up. Exported for tests.
 */
export const acquireUploadSlot = (): boolean => {
  if (activeUploads >= MAX_CONCURRENT_UPLOADS) return false
  activeUploads++
  return true
}

export const releaseUploadSlot = (): void => {
  activeUploads = Math.max(0, activeUploads - 1)
}

/** Test seam: reset the upload counter between tests. */
export const __resetUploadSlotsForTests = (): void => {
  activeUploads = 0
}

export type ScanRouteDeps = {
  scanVideo?: typeof defaultScanVideo
  getScanProgressStream?: typeof defaultGetScanProgressStream
  requestUploadIntent?: typeof defaultRequestUploadIntent
  scanFromKey?: typeof defaultScanFromKey
  requestIdFrom?: typeof defaultRequestIdFrom
  checkScanIntentLimit?: typeof defaultCheckScanIntentLimit
  checkScanLimit?: typeof defaultCheckScanLimit
  checkScanProgressLimit?: typeof defaultCheckScanProgressLimit
  verifyAttributionToken?: typeof defaultVerifyAttributionToken
  persistVideoConversation?: typeof defaultPersistVideoConversation
  getVideoByStorageKey?: typeof defaultGetVideoByStorageKey
  registerVideo?: typeof defaultRegisterVideo
  updateVideoProbe?: typeof defaultUpdateVideoProbe
  listMembershipsForUser?: typeof defaultListMembershipsForUser
  verifyJobAccess?: typeof defaultVerifyJobAccess
  getJobBySessionToken?: typeof defaultGetJobBySessionToken
}

export const scanRoute = (deps: ScanRouteDeps = {}) => {
  const scanVideo = deps.scanVideo ?? defaultScanVideo
  const getScanProgressStream = deps.getScanProgressStream ?? defaultGetScanProgressStream
  const requestUploadIntent = deps.requestUploadIntent ?? defaultRequestUploadIntent
  const scanFromKey = deps.scanFromKey ?? defaultScanFromKey
  const requestIdFrom = deps.requestIdFrom ?? defaultRequestIdFrom
  const checkScanIntentLimit = deps.checkScanIntentLimit ?? defaultCheckScanIntentLimit
  const checkScanLimit = deps.checkScanLimit ?? defaultCheckScanLimit
  const checkScanProgressLimit = deps.checkScanProgressLimit ?? defaultCheckScanProgressLimit
  const verifyAttributionToken = deps.verifyAttributionToken ?? defaultVerifyAttributionToken
  const persistVideoConversation = deps.persistVideoConversation ?? defaultPersistVideoConversation
  const getVideoByStorageKey = deps.getVideoByStorageKey ?? defaultGetVideoByStorageKey
  const registerVideo = deps.registerVideo ?? defaultRegisterVideo
  const updateVideoProbe = deps.updateVideoProbe ?? defaultUpdateVideoProbe
  const listMembershipsForUser = deps.listMembershipsForUser ?? defaultListMembershipsForUser
  const verifyJobAccess = deps.verifyJobAccess ?? defaultVerifyJobAccess
  const getJobBySessionToken = deps.getJobBySessionToken ?? defaultGetJobBySessionToken

  /** Best-effort org attribution for uploads (primary membership, else the sub). */
  const resolveUploadOrg = async (request: Request): Promise<string | null> => {
    const owner = verifyAttributionToken(request.headers.get('x-attribution'))
    if (!owner) return null
    const memberships = await listMembershipsForUser(owner).catch(() => [])
    return memberships?.[0]?.org_auth0_id ?? owner
  }

  // ── Shared scan-result persistence ───────────────────────────────────────
  // Both upload paths (multipart + direct key) land here: history row plus
  // the video registry probe update.
  const persistScanResult = async (
    request: Request,
    result: ScanResult,
    file: { name: string; type: string; size: number },
  ) => {
    const auth0Id = verifyAttributionToken(request.headers.get('x-attribution'))
    await persistVideoConversation({
      ...readRequestMeta(request),
      sessionToken: result.session_token,
      fileName: file.name,
      fileMimeType: file.type,
      fileSizeBytes: file.size,
      playerCount: result.player_count,
      players: result.players,
      scanResponse: result as Record<string, unknown>,
      auth0Id,
    })
    await updateVideoProbe(result.video_key, {
      status: 'ready',
      duration_s: result.media?.duration ?? null,
      width: result.media?.width ?? null,
      height: result.media?.height ?? null,
      has_audio: result.media?.has_audio ?? null,
    }).catch(() => null)
  }

  return (
    new Elysia()
      .post('/api/scan-video', async ({ request, set, body: rawBody }) => {
        // ── Rate Limiting ──────────────────────────────────────────────────────
        // Key by verified sub when the caller sent a signed attribution token —
        // unlike X-Forwarded-For, the sub cannot be spoofed, so logged-in callers
        // get a per-account bucket and cannot rotate IPs to evade the limit.
        const gate = await gateRateLimit(request, set, {
          check: () => checkScanLimit(capabilityLimitKey(request)),
          deniedMessage: 'Too many scan requests. Wait a minute before trying again.',
        })
        if (!gate.proceed) {
          set.status = gate.status
          return gate.body
        }

        // ── Reject oversized uploads before buffering into memory ─────────────
        const contentLength = Number(request.headers.get('content-length') || 0)
        if (contentLength > MAX_FILE_SIZE_BYTES) {
          set.status = 413
          return buildError('FILE_TOO_LARGE', 'File must be under 500MB.', false)
        }

        // ── Concurrency cap ────────────────────────────────────────────────────
        // formData() below buffers the whole upload in RAM: cap simultaneous
        // uploads so parallel 500MB posts cannot OOM the server. Fail fast
        // (retryable) instead of piling up.
        if (!acquireUploadSlot()) {
          set.status = 503
          return buildError(
            'QUEUE_UNAVAILABLE',
            'Server is busy processing uploads. Try again shortly.',
            true,
          )
        }
        try {
          // ── Validate Request ─────────────────────────────────────────────────
          let value: unknown = (rawBody as Record<string, unknown> | null)?.video
          let appendSessionToken: string | null =
            typeof (rawBody as Record<string, unknown> | null)?.session_token === 'string'
              ? ((rawBody as Record<string, unknown>).session_token as string)
              : null
          let angleLabel: string | null =
            typeof (rawBody as Record<string, unknown> | null)?.angle === 'string'
              ? ((rawBody as Record<string, unknown>).angle as string)
              : null

          if (!value) {
            try {
              const form = await request.formData()
              value = form.get('video')
              appendSessionToken =
                typeof form.get('session_token') === 'string'
                  ? (form.get('session_token') as string)
                  : null
              angleLabel =
                typeof form.get('angle') === 'string' ? (form.get('angle') as string) : null
            } catch {
              // Stream already consumed or non-multipart
            }
          }

          if (!(value instanceof File)) {
            return badRequest(set, 'No video file provided.')
          }

          if (!value.type.startsWith('video/')) {
            return badRequest(set, 'Please upload a video file.')
          }

          if (value.size > MAX_FILE_SIZE_BYTES) {
            set.status = 413
            return buildError('FILE_TOO_LARGE', 'File must be under 500MB.', false)
          }

          // ── Call Engine ──────────────────────────────────────────────────────
          try {
            const result = await scanVideo(
              value,
              {
                sessionToken: appendSessionToken,
                angle: angleLabel,
              },
              requestIdFrom(request),
            )

            await persistScanResult(request, result, {
              name: value.name || 'unknown',
              type: value.type || 'application/octet-stream',
              size: value.size,
            })

            set.status = 200
            return result
          } catch (error) {
            return mapEngineError(set, error, {
              logType: 'scan_unknown_error',
              unknownMessage: 'Video scan failed. Please try again.',
            })
          }
        } finally {
          releaseUploadSlot()
        }
      })
      // ── Direct-to-storage upload intents (§8) ──────────────────────────────
      // Validates metadata + rate limit up front, then mints a namespaced key.
      // The browser uploads straight to storage (presigned POST on S3, or the
      // local multipart /scan-video path) and finishes with /api/scan-from-key.
      .post('/api/scan-intent', async ({ request, set, body: rawBody }) => {
        // Intent creation is cheap; the expensive scan is rate-limited at
        // /api/scan-from-key (and /api/scan-video for multipart). Avoid
        // double-counting presigned scans, but still bound intent spam.
        const gate = await gateRateLimit(request, set, {
          check: () => checkScanIntentLimit(capabilityLimitKey(request)),
          deniedMessage: 'Too many upload requests. Wait a minute before trying again.',
        })
        if (!gate.proceed) {
          set.status = gate.status
          return gate.body
        }
        const parsed = await readJsonBody(request, rawBody)
        if (!parsed.ok) {
          set.status = parsed.status
          return parsed.body
        }
        const body = parsed.body

        const filename = body.filename
        const mimeType = body.mime_type ?? body.mimeType
        const sizeBytes = body.size_bytes ?? body.sizeBytes
        if (typeof filename !== 'string' || !filename.trim()) {
          return badRequest(set, 'filename is required.')
        }
        if (typeof mimeType !== 'string' || !mimeType.startsWith('video/')) {
          return badRequest(set, 'Please upload a video file.')
        }
        if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
          return badRequest(set, 'size_bytes must be a positive number.')
        }
        if (sizeBytes > MAX_FILE_SIZE_BYTES) {
          set.status = 413
          return buildError('FILE_TOO_LARGE', 'File must be under 500MB.', false)
        }

        const sessionToken = typeof body.session_token === 'string' ? body.session_token : null
        const angle = typeof body.angle === 'string' ? body.angle : null

        try {
          const intent = await requestUploadIntent(
            {
              filename,
              mime_type: mimeType,
              size_bytes: sizeBytes,
              session_token: sessionToken,
              angle,
            },
            requestIdFrom(request),
          )
          await registerVideo({
            orgAuth0Id: await resolveUploadOrg(request),
            storageKey: intent.key,
            sessionToken: intent.session_token,
            fileName: filename.trim(),
            mimeType,
            sizeBytes,
            uploadedBy: verifyAttributionToken(request.headers.get('x-attribution')),
          }).catch(() => null)
          set.status = 200
          return intent
        } catch (error) {
          return mapEngineError(set, error, {
            logType: 'scan_intent_error',
            unknownMessage: 'Could not create an upload slot. Please try again.',
          })
        }
      })
      // ── Scan an already-uploaded key (§8) ──────────────────────────────────
      // Completes the direct-upload flow: the key must match an intent-minted
      // shape (raw/…) so result keys and arbitrary paths are rejected.
      .post('/api/scan-from-key', async ({ request, set, body: rawBody }) => {
        const gate = await gateRateLimit(request, set, {
          check: () => checkScanLimit(capabilityLimitKey(request)),
          deniedMessage: 'Too many scan requests. Wait a minute before trying again.',
        })
        if (!gate.proceed) {
          set.status = gate.status
          return gate.body
        }

        const parsed = await readJsonBody(request, rawBody)
        if (!parsed.ok) {
          set.status = parsed.status
          return parsed.body
        }
        const body = parsed.body

        const storageKey = body.storage_key
        if (
          typeof storageKey !== 'string' ||
          !/^raw\/[A-Za-z0-9_@.|-]+\/[a-z0-9_-]+\/[a-f0-9]{32}\.mp4$/.test(storageKey)
        ) {
          return badRequest(set, 'storage_key must be an upload-intent key.')
        }
        const sessionToken = typeof body.session_token === 'string' ? body.session_token : null
        const angle = typeof body.angle === 'string' ? body.angle : null

        try {
          const result = await scanFromKey(
            { storage_key: storageKey, session_token: sessionToken, angle },
            requestIdFrom(request),
          )
          const registered = await getVideoByStorageKey(storageKey).catch(() => null)
          await persistScanResult(request, result, {
            name: registered?.file_name || 'direct-upload',
            type: registered?.mime_type || 'video/mp4',
            size: typeof registered?.size_bytes === 'number' ? registered.size_bytes : 0,
          })
          set.status = 200
          return result
        } catch (error) {
          return mapEngineError(set, error, {
            logType: 'scan_from_key_error',
            unknownMessage: 'Video scan failed. Please try again.',
          })
        }
      })
      .get('/api/scan-progress/:sessionToken', async ({ params, request, set }) => {
        const { sessionToken } = params
        if (!sessionToken) {
          return badRequest(set, 'sessionToken required.')
        }

        // Keyed on the session token, not the client IP (see checkScanProgressLimit).
        const { allowed, reset } = await checkScanProgressLimit(sessionToken)
        if (!allowed) {
          const retryAfter = Math.ceil((reset - Date.now()) / 1000)
          set.status = 429
          return {
            ...buildError(
              'RATE_LIMITED',
              'Too many scan-progress requests. Try again later.',
              true,
            ),
            retry_after: retryAfter,
          }
        }

        const job = await getJobBySessionToken(sessionToken)
        if (job && Array.isArray(job.owner_ids) && job.owner_ids.length > 0) {
          const access = verifyJobAccess(request, job)
          if (!access.ok) {
            set.status = access.status
            return access.body
          }
        }

        // Multi-angle sessions track each perspective separately — forward the
        // requested angle so parallel scans don't share one progress slot.
        const angle = new URL(request.url).searchParams.get('angle')
        try {
          const engineRes = await getScanProgressStream(sessionToken, angle, requestIdFrom(request))

          // Proxy the SSE stream from the engine
          return new Response(engineRes.body, {
            headers: {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
              'X-Accel-Buffering': 'no',
            },
          })
        } catch (error) {
          if (isCoachAIError(error)) {
            set.status = error.retryable ? 503 : 500
            return error
          }

          set.status = 500
          return buildError('INTERNAL_ERROR', 'Failed to get scan progress.')
        }
      })
  )
}

export default scanRoute()
