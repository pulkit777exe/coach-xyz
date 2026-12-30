import { describe, expect, test } from 'bun:test'

import { evaluateLoad, percentile, summarizeLoad, type LoadSample } from '../src/lib/loadMetrics'

describe('load metrics', () => {
  test('percentile interpolates to nearest-rank and clamps bounds', () => {
    const sorted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    expect(percentile(sorted, 50)).toBe(5)
    expect(percentile(sorted, 95)).toBe(10)
    expect(percentile(sorted, 100)).toBe(10)
    expect(percentile(sorted, 0)).toBe(1)
    expect(percentile([], 95)).toBe(0)
  })

  test('summarizes latency, error rate, throughput and status buckets', () => {
    const samples: LoadSample[] = [
      { latencyMs: 10, ok: true, status: 200 },
      { latencyMs: 30, ok: true, status: 200 },
      { latencyMs: 20, ok: false, status: 503 },
      { latencyMs: 40, ok: false },
    ]
    const summary = summarizeLoad(samples, 2000)
    expect(summary.requests).toBe(4)
    expect(summary.ok).toBe(2)
    expect(summary.failed).toBe(2)
    expect(summary.errorRate).toBe(0.5)
    expect(summary.throughputRps).toBe(2)
    expect(summary.latencyMs.min).toBe(10)
    expect(summary.latencyMs.max).toBe(40)
    expect(summary.latencyMs.mean).toBe(25)
    expect(summary.latencyMs.p50).toBe(20)
    expect(summary.statuses).toEqual({ '200': 2, '503': 1, error: 1 })
  })

  test('gates p95 latency and error rate', () => {
    const summary = summarizeLoad(
      [
        { latencyMs: 10, ok: true, status: 200 },
        { latencyMs: 500, ok: false, status: 500 },
      ],
      1000,
    )
    expect(evaluateLoad(summary, { maxP95Ms: 600, maxErrorRate: 0.6 }).ok).toBe(true)
    const failed = evaluateLoad(summary, { maxP95Ms: 100, maxErrorRate: 0.1 })
    expect(failed.ok).toBe(false)
    expect(failed.violations).toHaveLength(2)
    const empty = evaluateLoad(summarizeLoad([], 1000), {})
    expect(empty.ok).toBe(false)
  })
})
