import { Elysia } from 'elysia'
import { ENGINE_URL, engineServiceHeaders } from '../lib/engine'
import { getAnalysisQueueStats, hasRecentQueuePoll } from '../lib/workerLifecycle'
import { withHistoryStore } from '../lib/historyStore'
import { SERVICE_HEADERS, serviceTokenMatches } from '../lib/serviceGuard'
import { buildError } from '../lib/errors'

export const healthRoute = new Elysia({ prefix: '/health' })
  // Shallow — used by Render health check probe
  // Must always return 200 quickly
  .get('/', ({ set }) => {
    // Liveness is dynamic (uptime/timestamp) and must never be cached.
    set.headers['Cache-Control'] = 'no-store'
    return {
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    }
  })
  // Deep — monitoring only. It reveals dependency state and queue depth, so
  // it requires the service secret whenever the identity boundary is enabled.
  .get('/deep', async ({ request, set }) => {
    set.headers['Cache-Control'] = 'no-store'
    if (!serviceTokenMatches(request.headers.get(SERVICE_HEADERS.token))) {
      set.status = 403
      return buildError('FORBIDDEN', 'Invalid service credentials', false)
    }

    // Check the history store (Postgres) — the app's only durable dependency
    let dbOk = false
    let dbLatency = 0
    try {
      const t = Date.now()
      const result = await withHistoryStore(async (db) => {
        const [schema] = await db<{ ready: boolean }[]>`
          select to_regclass('server_jobs') is not null
             and to_regclass('analysis_history') is not null
             and to_regclass('coach_users') is not null as ready;
        `
        return schema?.ready ?? false
      })
      dbOk = result === true
      dbLatency = Date.now() - t
    } catch (err) {
      console.warn(
        JSON.stringify({
          type: 'health_check_degraded',
          component: 'database',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      )
    }

    // Check engine
    let engineOk = false
    let engineLatency = 0
    let modelReviewConfigured = false
    try {
      const t = Date.now()
      const res = await fetch(`${ENGINE_URL}/health/deep`, {
        headers: engineServiceHeaders(),
        signal: AbortSignal.timeout(5000),
      })
      const engine = (await res.json()) as {
        pose_model?: boolean
        workspace_ready?: boolean
        gemini_key?: boolean
      }
      engineOk = res.ok && engine.pose_model === true && engine.workspace_ready === true
      modelReviewConfigured = engine.gemini_key === true
      engineLatency = Date.now() - t
    } catch (err) {
      console.warn(
        JSON.stringify({
          type: 'health_check_degraded',
          component: 'engine',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      )
    }

    // Check queue depth (observer — no raw queue handle needed)
    let waiting = 0
    let failed = 0
    try {
      const stats = await getAnalysisQueueStats()
      waiting = stats.waiting
      failed = stats.failed
    } catch (err) {
      console.warn(
        JSON.stringify({
          type: 'health_check_degraded',
          component: 'queue',
          error: err instanceof Error ? err.message : 'unknown',
        }),
      )
    }

    const workerOk = hasRecentQueuePoll()
    const ready = dbOk && engineOk && workerOk
    const status = !ready ? 'unhealthy' : failed > 10 ? 'degraded' : 'healthy'

    set.status = status === 'unhealthy' ? 503 : 200

    return {
      status,
      checks: {
        database: { ok: dbOk, latency_ms: dbLatency },
        engine: {
          ok: engineOk,
          latency_ms: engineLatency,
          model_review_configured: modelReviewConfigured,
        },
        queue: { ok: dbOk && workerOk, waiting, failed },
      },
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    }
  })
