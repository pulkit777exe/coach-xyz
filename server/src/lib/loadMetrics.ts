// ── Load-test summaries (dependency-free) ────────────────────────────────────
// Pure aggregation used by scripts/loadSmoke.ts and unit tests. Keeping the
// statistics here (rather than in the script) makes percentile/gate behavior
// testable without running a server or opening sockets.

export type LoadSample = {
  latencyMs: number
  ok: boolean
  status?: number
}

export type LoadSummary = {
  requests: number
  ok: number
  failed: number
  errorRate: number
  elapsedMs: number
  throughputRps: number
  latencyMs: {
    min: number
    mean: number
    p50: number
    p95: number
    p99: number
    max: number
  }
  statuses: Record<string, number>
}

export type LoadThresholds = {
  /** Upper bound for p95 latency in milliseconds. */
  maxP95Ms?: number
  /** Upper bound for failed-request share (0..1). */
  maxErrorRate?: number
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const clamped = Math.max(0, Math.min(100, p))
  const index = Math.ceil((clamped / 100) * sorted.length) - 1
  return sorted[Math.max(0, Math.min(sorted.length - 1, index))]!
}

export function summarizeLoad(samples: LoadSample[], elapsedMs: number): LoadSummary {
  const latencies = samples.map((sample) => sample.latencyMs).sort((a, b) => a - b)
  const statuses: Record<string, number> = {}
  let ok = 0
  let totalLatency = 0
  for (const sample of samples) {
    if (sample.ok) ok += 1
    totalLatency += sample.latencyMs
    const key = sample.status === undefined ? 'error' : String(sample.status)
    statuses[key] = (statuses[key] ?? 0) + 1
  }
  const requests = samples.length
  const failed = requests - ok
  const elapsed = Math.max(1, elapsedMs)
  return {
    requests,
    ok,
    failed,
    errorRate: requests === 0 ? 0 : failed / requests,
    elapsedMs: elapsed,
    throughputRps: requests / (elapsed / 1000),
    latencyMs: {
      min: latencies[0] ?? 0,
      mean: requests === 0 ? 0 : totalLatency / requests,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: latencies[latencies.length - 1] ?? 0,
    },
    statuses,
  }
}

export function evaluateLoad(
  summary: LoadSummary,
  thresholds: LoadThresholds,
): { ok: boolean; violations: string[] } {
  const violations: string[] = []
  if (summary.requests === 0) violations.push('no requests completed')
  if (thresholds.maxP95Ms !== undefined && summary.latencyMs.p95 > thresholds.maxP95Ms) {
    violations.push(`p95 ${summary.latencyMs.p95.toFixed(1)}ms exceeds ${thresholds.maxP95Ms}ms`)
  }
  if (thresholds.maxErrorRate !== undefined && summary.errorRate > thresholds.maxErrorRate) {
    violations.push(
      `error rate ${(summary.errorRate * 100).toFixed(2)}% exceeds ${(
        thresholds.maxErrorRate * 100
      ).toFixed(2)}%`,
    )
  }
  return { ok: violations.length === 0, violations }
}
