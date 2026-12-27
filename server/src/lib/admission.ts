import { validAnalysisSelection } from './analysisRoles'
import { findAnalysisByIdempotencyKey, idempotencyScope } from './analyses'
// ── Analysis admission (Card 3) ──────────────────────────────────────────────
// Single entry point for analysis admission: per-IP/per-account rate check,
// request validation, org quota + tier priority, then persist → enqueue →
// usage tail.
//
// Rate/queue/store are internal injectable seams grouped as { rate, queue,
// store }. Production uses the live adapters wired below; tests inject
// in-memory fakes. No other public ports: one job kind, one function.
//
// Caller derivation stays on resolveJobCaller (jobAccess); owner binding
// stays owner_ids [owner] (empty = anonymous bearer job). No audit writes
// here — auditRoute remains the only audit writer.

import { buildError } from './errors'
import { DEFAULT_MODEL, type CoachAIError } from '../types'
import { checkAnalysisLimit, getIP } from './ratelimit'
import { resolveJobCaller } from './jobAccess'
import { verifyAttributionToken } from './attribution'
import { readRequestMeta, type RequestMeta } from './requestMeta'
import { enqueueAnalysis, type AnalysisPayload } from './workerLifecycle'
import {
  AnalysisAdmissionError,
  checkOrgDailyQuota,
  getOrgTier,
  getRecentReanalysisJobId,
  type OrgTier,
} from './analysisPolicy'
import { listMembershipsForUser } from './orgMembers'

// ── Entry, seams, outcome ───────────────────────────────────────────────────

export type AnalysisAdmission = {
  request: Request
  /** Pre-parsed + route-validated body. When present, JSON parsing is skipped. */
  body?: {
    session_token: string | null
    player_index: number | null
    video_key?: string | null
    angle?: string | null
    sport?: string | null
    analysis_role?: string | null
  } | null
  /**
   * Signed-in roster scope (POST /api/me/analyze). Overrides the
   * attribution-derived org/priority/owners: quota + tier resolve on the
   * owning coach's org, priority bases at 10, owners bind coach + requester.
   */
  roster?: {
    coachAuth0Id: string
    requestedBy: string
    studentId: string | null
  } | null
}

export type AdmissionRate = {
  check(key: string): Promise<{ allowed: boolean; reset: number }>
}

export type AdmissionPersistRecord = RequestMeta & {
  serverJobId: string
  engineJobId: string
  sessionToken: string | null
  playerIndex: number | null
  model: string
  auth0Id?: string | null
  requestedBy?: string | null
  studentId?: string | null
  videoKey?: string | null
  reanalyzedFromJobId?: string | null
  analysisKind?: 'standard' | 'reanalyze'
  idempotencyKey?: string | null
}

/**
 * Optional client retry key (`Idempotency-Key` header). Bounded and
 * character-restricted so it can never become an unbounded index entry or a
 * log-injection vector; an invalid value is ignored (the request is still
 * admitted, just without dedupe).
 */
export const readIdempotencyKey = (request: Request): string | null => {
  const raw = request.headers.get('idempotency-key')?.trim()
  if (!raw || raw.length > 200) return null
  return /^[A-Za-z0-9._:-]+$/.test(raw) ? raw : null
}

export type AdmissionStore = {
  memberships(owner: string): Promise<Array<{ org_auth0_id: string }>>
  quota(orgAuth0Id: string): Promise<{ allowed: boolean; retryAfterSec: number }>
  tier(orgAuth0Id: string): Promise<OrgTier>
  persistStart?(record: AdmissionPersistRecord): Promise<void>
  recordUsage?(orgAuth0Id: string, kind: string): Promise<void>
  /** Cooldown lookup for reanalysis (source job id -> recent reanalysis job id). */
  recentReanalysis?: (sourceJobId: string) => Promise<string | null>
  findRetry?: typeof findAnalysisByIdempotencyKey
}

export type AdmissionQueue = {
  /** Returns the effective job id; `duplicate` means a retry key matched. */
  enqueue(
    job: AnalysisPayload,
    record: AdmissionPersistRecord,
    orgAuth0Id: string | null,
  ): Promise<{ serverJobId: string; duplicate?: boolean } | void>
}

export type AdmissionSeams = {
  rate: AdmissionRate
  queue: AdmissionQueue
  store: AdmissionStore
}

export type AdmittedAnalysis = { ok: true; serverJobId: string }
export type RejectedAnalysis = {
  ok: false
  status: 400 | 409 | 429
  body: CoachAIError & { retry_after?: number }
}
export type AdmissionResult = AdmittedAnalysis | RejectedAnalysis

// Live adapters — module-private. Tests inject fakes via the seams param.
const liveSeams: AdmissionSeams = {
  rate: { check: checkAnalysisLimit },
  queue: { enqueue: enqueueAnalysis },
  store: {
    memberships: listMembershipsForUser,
    quota: checkOrgDailyQuota,
    tier: getOrgTier,
    recentReanalysis: getRecentReanalysisJobId,
    findRetry: findAnalysisByIdempotencyKey,
  },
}

type AnalyzeBody = {
  session_token: string | null
  player_index: number | null
  video_key?: string | null
  angle?: string | null
  sport?: string | null
  analysis_role?: string | null
}

const UUID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

export type ReanalysisAdmission = {
  request: Request
  source: {
    jobId: string
    engineJobId: string
    auth0Id: string
    requestedBy: string | null
    sessionToken: string | null
    playerIndex: number | null
    model: string
    studentId: string | null
    videoKey: string | null
  }
}

type CommitPlan = {
  request: Request
  sourceEngineJobId?: string
  sessionToken: string | null
  playerIndex: number | null
  videoKey: string | null
  angle: string | null
  sport?: string | null
  analysisRole?: string | null
  model: string
  persistAuth0Id: string | null
  requestedBy: string | null
  studentId: string | null
  ownerIds: string[]
  /** Base priority before tier bonus (5 = normal attributed, 10 = roster/reanalysis). */
  priorityBase: number
  /**
   * Org used for quota + tier + usage. When `resolveOrgFromMemberships` is true,
   * this is the owner identity whose primary membership is resolved first.
   */
  orgOwner: string | null
  resolveOrgFromMemberships: boolean
  usageKind: string
  reanalyzedFromJobId?: string | null
  analysisKind?: 'standard' | 'reanalyze'
}

const quotaDenied = (retryAfterSec: number): RejectedAnalysis => ({
  ok: false,
  status: 429,
  body: {
    ...buildError(
      'RATE_LIMITED',
      'Organization daily analysis limit reached. Try again tomorrow.',
      true,
    ),
    retry_after: retryAfterSec,
  },
})

const reanalysisCooldown = (): RejectedAnalysis => ({
  ok: false,
  status: 429,
  body: buildError('RATE_LIMITED', 'This analysis was recently reanalyzed. Try again later.', true),
})

const resolveOrgAuth0Id = async (seams: AdmissionSeams, owner: string): Promise<string> => {
  const memberships = await seams.store.memberships(owner).catch(() => [])
  return memberships[0]?.org_auth0_id ?? owner
}

const commitAdmission = async (
  plan: CommitPlan,
  seams: AdmissionSeams,
): Promise<AdmissionResult> => {
  const requestMeta = readRequestMeta(plan.request)
  const idempotencyKey = readIdempotencyKey(plan.request)
  const serverJobId = crypto.randomUUID()
  const engineJobId = crypto.randomUUID()

  let priority = 0
  let orgAuth0Id: string | null = null
  if (plan.orgOwner) {
    orgAuth0Id = plan.resolveOrgFromMemberships
      ? await resolveOrgAuth0Id(seams, plan.orgOwner)
      : plan.orgOwner
    const quota = await seams.store.quota(orgAuth0Id)
    if (!quota.allowed) {
      if (idempotencyKey && seams.store.findRetry) {
        const existing = await seams.store.findRetry(
          idempotencyKey,
          idempotencyScope({
            auth0Id: plan.persistAuth0Id,
            requestedBy: plan.requestedBy,
            clientIp: requestMeta.clientIp,
          }),
        )
        if (existing) return { ok: true, serverJobId: existing }
      }
      return quotaDenied(quota.retryAfterSec)
    }
    const tier = await seams.store.tier(orgAuth0Id).catch(() => 'free' as const)
    priority = plan.priorityBase + (tier === 'elite' ? 10 : tier === 'pro' ? 5 : 0)
  }

  const record: AdmissionPersistRecord = {
    ...requestMeta,
    serverJobId,
    engineJobId,
    sessionToken: plan.sessionToken,
    playerIndex: plan.playerIndex,
    model: plan.model,
    auth0Id: plan.persistAuth0Id,
    requestedBy: plan.requestedBy,
    studentId: plan.studentId,
    videoKey: plan.videoKey,
    ...(plan.reanalyzedFromJobId !== undefined
      ? { reanalyzedFromJobId: plan.reanalyzedFromJobId }
      : {}),
    ...(plan.analysisKind !== undefined ? { analysisKind: plan.analysisKind } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  }

  await seams.store.persistStart?.(record)
  const payload: AnalysisPayload = {
    server_job_id: serverJobId,
    engine_job_id: engineJobId,
    ...(plan.sourceEngineJobId ? { source_job_id: plan.sourceEngineJobId } : {}),
    session_token: plan.sessionToken,
    player_index: plan.playerIndex,
    video_key: plan.videoKey,
    angle: plan.angle,
    ...(plan.sport ? { sport: plan.sport } : {}),
    ...(plan.analysisRole ? { analysis_role: plan.analysisRole } : {}),
    priority,
    owner_ids: plan.ownerIds,
  }
  let queued: { serverJobId: string; duplicate?: boolean } | void
  try {
    queued = await seams.queue.enqueue(payload, record, orgAuth0Id)
  } catch (error) {
    if (!(error instanceof AnalysisAdmissionError)) throw error
    if (error.reason === 'quota') return quotaDenied(error.retryAfterSec)
    if (error.reason === 'anonymous_quota')
      return {
        ok: false,
        status: 429,
        body: {
          ...buildError(
            'RATE_LIMITED',
            'Daily anonymous analysis capacity reached. Sign in or try tomorrow.',
            true,
          ),
          retry_after: error.retryAfterSec,
        },
      }
    if (error.reason === 'cooldown') return reanalysisCooldown()
    return {
      ok: false,
      status: 409,
      body: buildError(
        'SOURCE_VIDEO_UNAVAILABLE',
        'The original analysis is no longer available.',
        false,
      ),
    }
  }

  // A retry that resolved to the existing job must not charge the org twice.
  if (orgAuth0Id && !queued?.duplicate) {
    await seams.store.recordUsage?.(orgAuth0Id, plan.usageKind).catch(() => {})
  }

  return { ok: true, serverJobId: queued?.serverJobId ?? serverJobId }
}

/**
 * Admit one analysis job: rate-limit → validate → org quota → tier priority
 * → persist → enqueue → usage tail. Returns a rejection (status + error
 * body) or the admitted server job id. Queue/store failures throw for the
 * route to map (QUEUE_UNAVAILABLE → 503, else 500).
 */
export async function admitAnalysis(
  entry: AnalysisAdmission,
  seams: AdmissionSeams = liveSeams,
): Promise<AdmissionResult> {
  const { request } = entry
  const owner =
    verifyAttributionToken(request.headers.get('x-attribution')) ?? resolveJobCaller(request)
  const key = readIdempotencyKey(request)
  if (key && seams.store.findRetry) {
    const existing = await seams.store.findRetry(
      key,
      idempotencyScope({
        auth0Id: entry.roster?.coachAuth0Id ?? owner,
        requestedBy: entry.roster?.requestedBy,
        clientIp: readRequestMeta(request).clientIp,
      }),
    )
    if (existing) return { ok: true, serverJobId: existing }
  }

  // ── Rate Limiting (per-IP, per-account when attributed) ────────────────
  const ip = getIP(request)
  const { allowed, reset } = await seams.rate.check(resolveJobCaller(request) ?? ip)
  if (!allowed) {
    const retryAfter = Math.ceil((reset - Date.now()) / 1000)
    return {
      ok: false,
      status: 429,
      body: {
        ...buildError('RATE_LIMITED', 'Analysis limit reached. Try again later.', true),
        retry_after: retryAfter,
      },
    }
  }

  // ── Validate Request ───────────────────────────────────────────────────
  let body: AnalyzeBody
  const providedBody = entry.body ?? null
  if (providedBody) {
    body = {
      session_token: providedBody.session_token,
      player_index: providedBody.player_index,
      video_key: providedBody.video_key ?? null,
      angle: providedBody.angle ?? null,
      sport: providedBody.sport ?? null,
      analysis_role: providedBody.analysis_role ?? null,
    }
  } else {
    try {
      body = (await request.json()) as AnalyzeBody
    } catch {
      return {
        ok: false,
        status: 400,
        body: buildError('INVALID_REQUEST', 'Invalid JSON request body.', false),
      }
    }
  }

  const sessionToken = body.session_token
  const playerIndex = body.player_index
  const videoKey = body.video_key ?? null
  const angle = typeof body.angle === 'string' ? body.angle : null
  if (!validAnalysisSelection(body.sport, body.analysis_role)) {
    return {
      ok: false,
      status: 400,
      body: buildError('INVALID_REQUEST', 'Choose a valid sport and analysis role.', false),
    }
  }
  const sport = body.sport ?? null
  const analysisRole = body.analysis_role ?? null

  // Validate session_token format (must be UUID if provided)
  if (sessionToken !== null && (typeof sessionToken !== 'string' || !UUID_RE.test(sessionToken))) {
    return {
      ok: false,
      status: 400,
      body: buildError('INVALID_SESSION_TOKEN', 'Session token must be a valid UUID.', false),
    }
  }

  if (playerIndex !== null && (!Number.isInteger(playerIndex) || playerIndex < 1)) {
    return {
      ok: false,
      status: 400,
      body: buildError('INVALID_PLAYER_INDEX', undefined, false),
    }
  }

  // ── Admit, persist, enqueue ────────────────────────────────────────────
  // Prefer signed attribution (browser-direct), fall back to service-verified
  // identity so server-mediated calls bind ownership like other capability routes.
  // Per-org daily quota (§17): signed-in roster scope resolves on the owning
  // coach's org; otherwise the caller's primary org when attributed;
  // anonymous callers share a durable daily capacity budget.
  const roster = entry.roster ?? null
  if (roster) {
    return commitAdmission(
      {
        request,
        sessionToken,
        playerIndex,
        videoKey,
        angle,
        sport,
        analysisRole,
        model: DEFAULT_MODEL,
        persistAuth0Id: roster.coachAuth0Id,
        requestedBy: roster.requestedBy,
        studentId: roster.studentId,
        ownerIds: [roster.coachAuth0Id, roster.requestedBy].filter(
          (id, i, arr) => id && arr.indexOf(id) === i,
        ),
        priorityBase: 10,
        orgOwner: roster.coachAuth0Id,
        resolveOrgFromMemberships: false,
        usageKind: 'analysis',
      },
      seams,
    )
  }

  if (owner) {
    return commitAdmission(
      {
        request,
        sessionToken,
        playerIndex,
        videoKey,
        angle,
        sport,
        analysisRole,
        model: DEFAULT_MODEL,
        persistAuth0Id: owner,
        requestedBy: null,
        studentId: null,
        ownerIds: [owner],
        priorityBase: 5,
        orgOwner: owner,
        resolveOrgFromMemberships: true,
        usageKind: 'analysis',
      },
      seams,
    )
  }

  return commitAdmission(
    {
      request,
      sessionToken,
      playerIndex,
      videoKey,
      angle,
      sport,
      analysisRole,
      model: DEFAULT_MODEL,
      persistAuth0Id: null,
      requestedBy: null,
      studentId: null,
      ownerIds: [],
      priorityBase: 0,
      orgOwner: null,
      resolveOrgFromMemberships: false,
      usageKind: 'analysis',
    },
    seams,
  )
}

/**
 * Admit one reanalysis job for an existing completed analysis. Shares the
 * same quota/tier/priority/owner-binding/persist/enqueue/usage internals as
 * admitAnalysis, but uses a separate rate-limit bucket, enforces the
 * per-source cooldown, and records the reanalysis lineage on the new row.
 */
export async function admitReanalysis(
  entry: ReanalysisAdmission,
  seams: AdmissionSeams = liveSeams,
): Promise<AdmissionResult> {
  const { request, source } = entry
  const ip = getIP(request)
  const callerId = resolveJobCaller(request) ?? ip
  const { allowed, reset } = await seams.rate.check(`reanalyze:${callerId}`)
  if (!allowed) {
    const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000))
    return {
      ok: false,
      status: 429,
      body: {
        ...buildError('RATE_LIMITED', 'Reanalysis limit reached. Try again later.', true),
        retry_after: retryAfter,
      },
    }
  }

  // Cooldown: one reanalysis per source job per 24 hours.
  const recentReanalysis = seams.store.recentReanalysis ?? getRecentReanalysisJobId
  const recent = await recentReanalysis(source.jobId)
  if (recent) return reanalysisCooldown()

  return commitAdmission(
    {
      request,
      sourceEngineJobId: source.engineJobId,
      sessionToken: source.sessionToken,
      playerIndex: source.playerIndex,
      videoKey: source.videoKey,
      angle: null,
      model: source.model || DEFAULT_MODEL,
      persistAuth0Id: source.auth0Id,
      requestedBy: source.requestedBy,
      studentId: source.studentId,
      ownerIds: [source.auth0Id, source.requestedBy].filter(
        (id, i, arr): id is string => Boolean(id) && arr.indexOf(id) === i,
      ),
      priorityBase: 10,
      orgOwner: source.auth0Id,
      resolveOrgFromMemberships: false,
      usageKind: 'analysis_reanalyze',
      reanalyzedFromJobId: source.jobId,
      analysisKind: 'reanalyze',
    },
    seams,
  )
}
