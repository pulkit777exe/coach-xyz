// ── Capability route kernel ──────────────────────────────────────────────────
// One home for the chain every browser-direct capability route repeats:
// rate-limit gate → job lookup + access check → engine error mapping. Routes
// keep their validation + engine calls; this owns the uniform HTTP mapping
// around them. Same adapter shape as withUserJob (C5 leverage): the kernel
// writes `set.status` and returns bodies the route returns verbatim.

import { buildError, isCoachAIError, type CoachAIError } from './errors'
import { getJob, type ServerJob } from './jobs'
import { resolveJobCaller, verifyJobAccess, type CallerOpts } from './jobAccess'
import { getAnalysisOwner } from './analyses'
import { resolvePlayerScope } from './playerScope'
import { resolveCaller } from './caller'
import { getStudent } from './orgRoster'
import { SERVICE_HEADERS } from './serviceGuard'
import { getIP } from './ratelimit'

export type CapabilitySet = {
  status?: number | string
  headers: Record<string, string | number | undefined>
}

export type RateLimitVerdict = {
  allowed: boolean
  remaining: number
  reset: number
}

/** Verified-sub-first rate-limit key: per-account buckets, IP fallback. */
export const capabilityLimitKey = (request: Request, opts?: CallerOpts): string =>
  resolveJobCaller(request, opts) ?? getIP(request)

export type RateLimitGate = { proceed: true } | { proceed: false; status: 429; body: unknown }

/**
 * Rate-limit gate. Always emits X-RateLimit-Remaining (scan parity); chat
 * never sent it, so routes that did not opt out the header keep prior wire
 * behavior via `emitRemaining: false`.
 */
export const gateRateLimit = async (
  _request: Request,
  set: CapabilitySet,
  opts: {
    check: () => Promise<RateLimitVerdict>
    deniedMessage: string
    emitRemaining?: boolean
  },
): Promise<RateLimitGate> => {
  const { allowed, remaining, reset } = await opts.check()
  if (opts.emitRemaining !== false) {
    set.headers['X-RateLimit-Remaining'] = String(remaining)
  }
  if (allowed) return { proceed: true }
  set.status = 429
  return {
    proceed: false,
    status: 429,
    body: {
      ...buildError('RATE_LIMITED', opts.deniedMessage, true),
      retry_after: Math.ceil((reset - Date.now()) / 1000),
    },
  }
}

export type JobRoute =
  | { ok: true; serverJob: ServerJob; callerSub: string | null }
  | { ok: false; status: number; body: unknown }

export type JobRouteDeps = {
  getJob?: typeof getJob
  getAnalysisOwner?: typeof getAnalysisOwner
  resolvePlayerScope?: typeof resolvePlayerScope
  resolveCaller?: typeof resolveCaller
  getStudent?: typeof getStudent
}

/** Verified current roster links and staff team access for delegated status/media reads. */
export const resolveDelegatedJobReader = async (
  serverJobId: string,
  request: Request,
  deps?: JobRouteDeps,
  opts?: CallerOpts,
): Promise<string | null> => {
  const caller = resolveJobCaller(request, opts)
  if (!caller) return null
  const owner = await (deps?.getAnalysisOwner ?? getAnalysisOwner)(serverJobId).catch(() => null)
  if (!owner?.student_id || !owner.auth0_id) return null
  const scope = await (deps?.resolvePlayerScope ?? resolvePlayerScope)(
    caller,
    undefined,
    owner.auth0_id,
  ).catch(() => null)
  if (scope?.student?.id === owner.student_id && scope.coachAuth0Id === owner.auth0_id)
    return caller
  const [staff, student] = await Promise.all([
    (deps?.resolveCaller ?? resolveCaller)(
      owner.auth0_id,
      new Request(request.url, {
        headers: { [SERVICE_HEADERS.verifiedAuth0Id]: caller },
      }),
    ),
    (deps?.getStudent ?? getStudent)(owner.auth0_id, owner.student_id),
  ]).catch(() => [null, null] as const)
  if (
    staff?.role !== 'player' &&
    staff?.can('analysis.read') &&
    student?.team_id &&
    staff.canSeeTeam(student.team_id)
  )
    return caller
  return null
}

/** A linked job's original requester must still have current roster access. */
export const resolveCurrentJobAccess = async (
  serverJobId: string,
  request: Request,
  job: Parameters<typeof verifyJobAccess>[1],
  persisted: Parameters<typeof verifyJobAccess>[2] = null,
  deps?: JobRouteDeps,
  opts?: CallerOpts,
): Promise<ReturnType<typeof verifyJobAccess>> => {
  const access = verifyJobAccess(request, job, persisted, opts)
  const ownerId = persisted?.auth0_id ?? job?.owner_ids?.[0]
  if (access.ok && (!access.callerSub || access.callerSub === ownerId)) return access
  const caller = await resolveDelegatedJobReader(serverJobId, request, deps, opts)
  return caller
    ? { ok: true, callerSub: caller }
    : {
        ok: false,
        status: 403,
        body: buildError(
          'FORBIDDEN',
          'This analysis is outside your current workspace or team access.',
          false,
        ),
      }
}

/** Job lookup + access check shared by download/chat/conversation routes. */
export const resolveJobRoute = async (
  serverJobId: string,
  request: Request,
  set: { status?: number | string },
  deps?: JobRouteDeps,
  opts?: CallerOpts,
): Promise<JobRoute> => {
  const serverJob = await (deps?.getJob ?? getJob)(serverJobId)
  if (!serverJob) {
    set.status = 404
    return {
      ok: false,
      status: 404,
      body: buildError('JOB_NOT_FOUND', 'Analysis session not found.', false),
    }
  }
  const access = await resolveCurrentJobAccess(serverJobId, request, serverJob, null, deps, opts)
  if (!access.ok) {
    set.status = access.status
    return { ok: false, status: access.status, body: access.body }
  }
  return { ok: true, serverJob, callerSub: access.callerSub }
}

/** Scan-style engine error map: structured errors pass through by code. */
export const capabilityErrorStatus = (code: string): number => {
  switch (code) {
    case 'NO_PLAYERS_DETECTED':
      return 422
    case 'VIDEO_DECODE_FAILED':
      return 422
    case 'ENGINE_UNAVAILABLE':
      return 503
    case 'MEDIAPIPE_UNAVAILABLE':
      return 503
    case 'INVALID_REQUEST':
      return 400
    default:
      return 500
  }
}

/**
 * Maps a caught engine-call failure to its HTTP body. Structured
 * CoachAIErrors pass through by code; anything else is logged under
 * `logType` and normalized to a safe 500 (never raw Bun/OS messages).
 */
export const mapEngineError = (
  set: { status?: number | string },
  error: unknown,
  opts: { logType: string; unknownMessage: string; unknownRetryable?: boolean },
): unknown => {
  if (isCoachAIError(error)) {
    set.status = capabilityErrorStatus(error.code)
    return error
  }
  const routeError = error as { code?: string; message?: string }
  console.error(
    JSON.stringify({
      type: opts.logType,
      code: String(routeError?.code ?? 'UNKNOWN'),
      message: String(routeError?.message ?? 'unknown'),
      timestamp: new Date().toISOString(),
    }),
  )
  set.status = 500
  return buildError('INTERNAL_ERROR', opts.unknownMessage, opts.unknownRetryable ?? true)
}

export type JsonBody =
  { ok: true; body: Record<string, unknown> } | { ok: false; status: number; body: CoachAIError }

/** Lenient JSON body parse: non-objects (incl. literal `null`) are 400s. */
export const MAX_JSON_BODY_BYTES = 1024 * 1024

/**
 * Elysia 1.4+ auto-parses `Content-Type: application/json` bodies before the
 * route handler runs, exhausting the Request stream. Routes must pass the
 * already-parsed `body` context parameter as the second argument; `request.json()`
 * is only used as a fallback for contexts where Elysia didn't pre-parse.
 */
export const readJsonBody = async (request: Request, preparsed?: unknown): Promise<JsonBody> => {
  // Fast path: Elysia already parsed the JSON — validate shape only.
  if (preparsed !== undefined) {
    const body = preparsed
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return {
        ok: false,
        status: 400,
        body: buildError('INVALID_REQUEST', 'Invalid JSON request body.', false),
      }
    }
    return { ok: true, body: body as Record<string, unknown> }
  }

  // Slow path: body wasn't pre-parsed. Guard size first so a 500MB blob
  // posted to a JSON route is never fully parsed into memory.
  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > MAX_JSON_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      body: buildError('FILE_TOO_LARGE', 'Request body is too large.', false),
    }
  }
  try {
    const body = (await request.json()) as Record<string, unknown>
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('non-object JSON body')
    }
    return { ok: true, body }
  } catch {
    return {
      ok: false,
      status: 400,
      body: buildError('INVALID_REQUEST', 'Invalid JSON request body.', false),
    }
  }
}
