import { readRequestMeta } from './requestMeta'
import { envInt, envString } from './env'
import { withHistoryStore } from './historyStore'
import { retainRows } from './retention'

// Rate limiting with a bounded in-memory backend by default and an optional
// Postgres-backed shared window selected with RATE_LIMIT_BACKEND=postgres.
// The shared backend makes limits hold across multiple instances. If it is
// unavailable, requests are denied until the shared counter is available.

interface RateLimitResult {
  allowed: boolean
  remaining: number
  reset: number
}

// Simple in-memory rate limit with eviction
const memoryLimits = new Map<string, { count: number; resetAt: number }>()
const MEMORY_LIMIT_MAX_ENTRIES = 10000

function evictExpiredMemoryLimits(): void {
  const now = Date.now()
  for (const [key, entry] of memoryLimits) {
    if (now > entry.resetAt) memoryLimits.delete(key)
  }
  if (memoryLimits.size > MEMORY_LIMIT_MAX_ENTRIES) {
    const entries = [...memoryLimits.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt)
    const toRemove = entries.slice(0, entries.length - MEMORY_LIMIT_MAX_ENTRIES / 2)
    for (const [key] of toRemove) memoryLimits.delete(key)
  }
}

function memoryLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  evictExpiredMemoryLimits()
  const now = Date.now()
  const entry = memoryLimits.get(key)
  if (!entry || now > entry.resetAt) {
    memoryLimits.set(key, { count: 1, resetAt: now + windowMs })
    return { allowed: true, remaining: limit - 1, reset: now + windowMs }
  }
  entry.count++
  if (entry.count > limit) {
    return { allowed: false, remaining: 0, reset: entry.resetAt }
  }
  return {
    allowed: true,
    remaining: limit - entry.count,
    reset: entry.resetAt,
  }
}

interface RateLimitBackend {
  rateLimitIncrement(
    key: string,
    limit: number,
    windowSec: number,
  ): Promise<{ allowed: boolean; current: number; reset: number }>
}

const inMemoryBackend: RateLimitBackend = {
  async rateLimitIncrement(key, limit, windowSec) {
    // Deterministic mapping onto the shared memory limiter; evictions keep the
    // map bounded even under hostile key churn.
    const result = memoryLimit(key, limit, windowSec * 1000)
    const current = limit - result.remaining
    return { allowed: result.allowed, current, reset: result.reset }
  },
}

const postgresBackend: RateLimitBackend = {
  async rateLimitIncrement(key, limit, windowSec) {
    const seconds = Math.max(1, Math.floor(windowSec))
    const rows = await withHistoryStore(
      (db) =>
        db<{ count: number; reset_ms: number }[]>`
          insert into rate_limit_buckets (key, count, window_starts_at, reset_at, updated_at)
          values (${key}, 1, now(), now() + (${seconds} * interval '1 second'), now())
          on conflict (key) do update set
            count = case when rate_limit_buckets.reset_at <= now()
                           then 1 else rate_limit_buckets.count + 1 end,
            window_starts_at = case when rate_limit_buckets.reset_at <= now()
                                     then now() else rate_limit_buckets.window_starts_at end,
            reset_at = case when rate_limit_buckets.reset_at <= now()
                             then now() + (${seconds} * interval '1 second')
                             else rate_limit_buckets.reset_at end,
            updated_at = now()
          returning count, (extract(epoch from reset_at) * 1000)::double precision as reset_ms;
        `,
    )
    const row = rows?.[0]
    if (!row) throw new Error('RATE_LIMIT_STORE_UNAVAILABLE')
    const current = Number(row.count)
    const reset = Math.floor(Number(row.reset_ms))
    return { allowed: current <= limit, current, reset }
  },
}

const usesPostgresBackend = (): boolean =>
  envString('RATE_LIMIT_BACKEND').toLowerCase() === 'postgres'

/** Delete expired shared buckets (called from the retention sweep). */
export const pruneRateLimitBuckets = async (): Promise<number> => retainRows('rate_limit_buckets')

interface RateLimitConfig {
  key: string
  limit: number
  windowSec: number
}

/** Test seam: substitute the counting backend (e.g. a throwing stub for the
 * backend-failure path). Pass null to restore the in-memory backend. */
let backendOverride: RateLimitBackend | null = null
export const __setLimitBackendForTests = (client: RateLimitBackend | null): void => {
  backendOverride = client
}

export async function checkLimit(config: RateLimitConfig): Promise<RateLimitResult> {
  const { key, windowSec } = config
  // Defence in depth: a caller-supplied NaN/0 limit would make every
  // comparison below false and silently disable the bucket.
  const limit = Number.isFinite(config.limit) && config.limit > 0 ? Math.floor(config.limit) : 1
  try {
    const backend = backendOverride ?? (usesPostgresBackend() ? postgresBackend : inMemoryBackend)
    const result = await backend.rateLimitIncrement(key, limit, windowSec)
    return {
      allowed: result.allowed,
      remaining: Math.max(0, limit - result.current),
      reset: result.reset,
    }
  } catch {
    if (usesPostgresBackend()) {
      return { allowed: false, remaining: 0, reset: Date.now() + windowSec * 1000 }
    }
    return memoryLimit(key, limit, windowSec * 1000)
  }
}

export async function checkScanLimit(ip: string): Promise<RateLimitResult> {
  const limit = envInt('SCAN_RATE_LIMIT', 10, 1, 100000)
  return checkLimit({ key: `rl:scan:${ip}`, limit, windowSec: 60 })
}

// Fixed global buckets are separate from per-client LRU entries so IP churn
// cannot evict the shared anonymous capacity limit.
const anonymousWindows = new Map<'scan' | 'intent', { count: number; resetAt: number }>()
export async function checkAnonymousScanCapacity(
  kind: 'scan' | 'intent',
): Promise<RateLimitResult> {
  const limit =
    kind === 'scan'
      ? envInt('ANON_GLOBAL_SCAN_RATE_LIMIT', 20, 1, 100000)
      : envInt('ANON_GLOBAL_INTENT_RATE_LIMIT', 60, 1, 100000)
  if (usesPostgresBackend()) {
    return checkLimit({ key: `rl:anonymous-global:${kind}`, limit, windowSec: 60 })
  }
  const now = Date.now()
  let window = anonymousWindows.get(kind)
  if (!window || now >= window.resetAt) {
    window = { count: 0, resetAt: now + 60_000 }
    anonymousWindows.set(kind, window)
  }
  window.count++
  return {
    allowed: window.count <= limit,
    remaining: Math.max(0, limit - window.count),
    reset: window.resetAt,
  }
}

/** Per-IP cap on cheap scan intent creation. Separate from scan limit so
 *  presigned uploads are not double-counted, but intent spam is bounded. */
export async function checkScanIntentLimit(ip: string): Promise<RateLimitResult> {
  const limit = envInt('SCAN_INTENT_RATE_LIMIT', 30, 1, 100000)
  return checkLimit({ key: `rl:scanintent:${ip}`, limit, windowSec: 60 })
}

export async function checkAnalysisLimit(ip: string): Promise<RateLimitResult> {
  const limit = envInt('ANALYSIS_RATE_LIMIT', 5, 1, 100000)
  return checkLimit({ key: `rl:analysis:${ip}`, limit, windowSec: 3600 })
}

/** Per-IP+identity hourly cap on AI chat (paid Gemini calls). */
export async function checkChatLimit(key: string): Promise<RateLimitResult> {
  const limit = envInt('CHAT_RATE_LIMIT', 30, 1, 100000)
  return checkLimit({ key: `rl:chat:${key}`, limit, windowSec: 3600 })
}

/** Per-IP+identity hourly cap on video downloads. */
export async function checkDownloadLimit(key: string): Promise<RateLimitResult> {
  const limit = envInt('DOWNLOAD_RATE_LIMIT', 60, 1, 100000)
  return checkLimit({ key: `rl:download:${key}`, limit, windowSec: 3600 })
}

/** Per-session per-minute cap on scan-progress SSE opens. Keyed on the
 *  unguessable session token (not the IP): one session's progress stream
 *  cannot be used to amplify, and header-rotated clients gain nothing. */
export async function checkScanProgressLimit(sessionToken: string): Promise<RateLimitResult> {
  const limit = envInt('SCAN_PROGRESS_RATE_LIMIT', 30, 1, 100000)
  return checkLimit({ key: `rl:scanprogress:${sessionToken}`, limit, windowSec: 60 })
}

/** Per-org daily cap on outbound email (invites + reports + attendance). */
export async function checkEmailLimit(orgId: string): Promise<RateLimitResult> {
  const limit = envInt('EMAIL_RATE_LIMIT', 20, 1, 100000)
  return checkLimit({ key: `rl:email:${orgId}`, limit, windowSec: 86400 })
}

/** Per-org hourly cap on AI report generation (paid Gemini calls). */
export async function checkAiReportLimit(orgId: string): Promise<RateLimitResult> {
  const limit = envInt('AI_REPORT_RATE_LIMIT', 10, 1, 100000)
  return checkLimit({ key: `rl:aireport:${orgId}`, limit, windowSec: 3600 })
}

/** Per-caller hourly cap on clip writes (cheap rows, but unbounded spam). */
export async function checkClipLimit(key: string): Promise<RateLimitResult> {
  const limit = envInt('CLIP_RATE_LIMIT', 60, 1, 100000)
  return checkLimit({ key: `rl:clip:${key}`, limit, windowSec: 3600 })
}

export function getIP(request: Request): string {
  const meta = readRequestMeta(request)
  return meta.clientIp ?? 'anonymous'
}
