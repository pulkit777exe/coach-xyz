// Reproducible HTTP load smoke for capacity baselines (Architecture V2 Phase 11).
//
// Usage (from server/):
//   bun run load-smoke
//   LOAD_URL=http://127.0.0.1:8000 LOAD_CONCURRENCY=20 LOAD_REQUESTS=500 \
//     LOAD_MAX_P95_MS=250 LOAD_MAX_ERROR_RATE=0.01 bun run load-smoke
//
// Hits a single cheap endpoint (default /health) with a bounded worker pool and
// prints a JSON summary. Exits non-zero when p95 or error-rate gates fail.
// This is a transport/readiness probe; analysis throughput is dominated by the
// engine (see docs/runbooks/capacity.md for the queue ladder).

import { evaluateLoad, summarizeLoad, type LoadSample } from '../src/lib/loadMetrics'

const numberFromEnv = (name: string, fallback: number): number => {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

const baseUrl = (process.env.LOAD_URL ?? 'http://127.0.0.1:8000').replace(/\/+$/, '')
const path = process.env.LOAD_PATH ?? '/health'
const concurrency = Math.max(1, Math.floor(numberFromEnv('LOAD_CONCURRENCY', 10)))
const requests = Math.max(1, Math.floor(numberFromEnv('LOAD_REQUESTS', 200)))
const timeoutMs = Math.max(100, numberFromEnv('LOAD_TIMEOUT_MS', 5000))
const maxP95Ms = numberFromEnv('LOAD_MAX_P95_MS', 500)
const maxErrorRate = numberFromEnv('LOAD_MAX_ERROR_RATE', 0.01)
const serviceToken = process.env.SERVICE_TOKEN ?? ''
const auth0Id = process.env.LOAD_AUTH0_ID?.trim()
if (auth0Id && !serviceToken) throw new Error('LOAD_AUTH0_ID requires SERVICE_TOKEN')
const url = `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`

const headers: Record<string, string> = {}
if (serviceToken) headers['x-service-token'] = serviceToken
if (auth0Id) headers['x-verified-auth0-id'] = auth0Id

const samples: LoadSample[] = []
let nextRequest = 0

async function worker(): Promise<void> {
  while (true) {
    const index = nextRequest
    nextRequest += 1
    if (index >= requests) return
    const started = performance.now()
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
      await response.arrayBuffer()
      samples.push({
        latencyMs: performance.now() - started,
        ok: response.ok,
        status: response.status,
      })
    } catch {
      samples.push({ latencyMs: performance.now() - started, ok: false })
    }
  }
}

const startedAt = performance.now()
await Promise.all(Array.from({ length: concurrency }, () => worker()))
const elapsedMs = performance.now() - startedAt

const summary = summarizeLoad(samples, elapsedMs)
const gate = evaluateLoad(summary, { maxP95Ms, maxErrorRate })
const report = {
  target: url,
  concurrency,
  plannedRequests: requests,
  gates: { maxP95Ms, maxErrorRate },
  ...summary,
  ...gate,
}
console.log(JSON.stringify(report, null, 2))
if (!gate.ok) {
  console.error(`load smoke failed: ${gate.violations.join('; ')}`)
  process.exit(1)
}
