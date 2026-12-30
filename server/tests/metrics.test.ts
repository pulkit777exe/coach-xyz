import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { Elysia } from 'elysia'

import { metricsPlugin } from '../src/lib/httpMetrics'
import { globalErrorHandler } from '../src/lib/httpErrors'
import { requestIdFrom } from '../src/lib/requestMeta'
import {
  incCounter,
  observeHistogram,
  recordHttpRequest,
  recordJobDuration,
  recordJobOutcome,
  recordOutboxDrain,
  renderMetrics,
  resetMetricsForTests,
  setGauge,
} from '../src/lib/metrics'
import { metricsRoute } from '../src/routes/health'

afterEach(() => {
  resetMetricsForTests()
  delete (process.env as Record<string, string | undefined>).SERVICE_TOKEN
})

describe('metrics registry', () => {
  test('renders counters, gauges and histograms in Prometheus text format', () => {
    incCounter('coachxyz_test_total', { outcome: 'ok' }, 2, 'Test counter')
    setGauge('coachxyz_test_gauge', 7, { kind: 'analysis' }, 'Test gauge')
    observeHistogram(
      'coachxyz_test_seconds',
      0.02,
      { kind: 'analysis' },
      [0.01, 0.1],
      'Test histogram',
    )
    const output = renderMetrics()
    expect(output).toContain('# TYPE coachxyz_test_total counter')
    expect(output).toContain('coachxyz_test_total{outcome="ok"} 2')
    expect(output).toContain('# TYPE coachxyz_test_gauge gauge')
    expect(output).toContain('coachxyz_test_gauge{kind="analysis"} 7')
    expect(output).toContain('# TYPE coachxyz_test_seconds histogram')
    expect(output).toContain('coachxyz_test_seconds_bucket{kind="analysis",le="0.01"} 0')
    expect(output).toContain('coachxyz_test_seconds_bucket{kind="analysis",le="0.1"} 1')
    expect(output).toContain('coachxyz_test_seconds_bucket{kind="analysis",le="+Inf"} 1')
    expect(output).toContain('coachxyz_test_seconds_sum{kind="analysis"} 0.02')
    expect(output).toContain('coachxyz_test_seconds_count{kind="analysis"} 1')
    expect(output).toContain('coachxyz_process_uptime_seconds')
  })

  test('escapes label values and sanitises metric names', () => {
    incCounter('bad-name', { route: '/api/"quoted"\nline' }, 1)
    const output = renderMetrics()
    expect(output).toContain('bad_name{route="/api/\\"quoted\\"\\nline"} 1')
  })

  test('records outbox drain outcomes', () => {
    recordOutboxDrain({ delivered: 2, failed: 1, retried: 3 })
    const output = renderMetrics()
    expect(output).toContain('coachxyz_outbox_deliveries_total{result="delivered"} 2')
    expect(output).toContain('coachxyz_outbox_deliveries_total{result="failed"} 1')
    expect(output).toContain('coachxyz_outbox_deliveries_total{result="retried"} 3')
  })

  test('records job outcome and duration metrics', () => {
    recordJobOutcome('analysis', 'completed')
    recordJobOutcome('analysis', 'failed')
    recordJobDuration('analysis', 1500)
    const output = renderMetrics()
    expect(output).toContain('coachxyz_job_outcomes_total{kind="analysis",outcome="completed"} 1')
    expect(output).toContain('coachxyz_job_outcomes_total{kind="analysis",outcome="failed"} 1')
    expect(output).toContain('coachxyz_job_duration_seconds_count{kind="analysis"} 1')
  })
})

describe('metrics HTTP instrumentation', () => {
  test('records method, normalized route, status and duration after responses', async () => {
    const app = new Elysia()
      .use(metricsPlugin)
      .get('/api/items/:id', () => ({ ok: true }))
      .get('/api/fail', ({ set }) => {
        set.status = 403
        return { error: 'forbidden' }
      })
    await app.handle(new Request('http://localhost/api/items/123e4567-e89b-12d3-a456-426614174000'))
    await app.handle(new Request('http://localhost/api/items/private-user-email%40example.invalid'))
    await app.handle(new Request('http://localhost/api/fail'))
    const output = renderMetrics()
    expect(output).toContain(
      'coachxyz_http_requests_total{method="GET",route="/api/items/:id",status="200"} 2',
    )
    expect(output).not.toContain('private-user-email')
    expect(output).toContain(
      'coachxyz_http_requests_total{method="GET",route="/api/fail",status="403"} 1',
    )
    expect(output).toContain('coachxyz_http_request_duration_seconds_count')
  })

  test('records native response, named status and early-denial status codes', async () => {
    const app = new Elysia()
      .use(metricsPlugin)
      .get('/partial', () => new Response('fixture', { status: 206 }))
      .get('/named', ({ set }) => {
        set.status = 'Forbidden'
        return {}
      })
      .get('/early', () => 'not reached', { beforeHandle: ({ status }) => status(429, 'denied') })
    for (const path of ['partial', 'named', 'early'])
      await app.handle(new Request(`http://localhost/${path}`))
    const output = renderMetrics()
    expect(output).toContain(
      'coachxyz_http_requests_total{method="GET",route="/partial",status="206"} 1',
    )
    expect(output).toContain(
      'coachxyz_http_requests_total{method="GET",route="/named",status="403"} 1',
    )
    expect(output).toContain(
      'coachxyz_http_requests_total{method="GET",route="/early",status="429"} 1',
    )
  })

  test('recordHttpRequest handles numeric status and method casing', () => {
    recordHttpRequest('post', '/api/org/:auth0Id/students', 201, 25)
    expect(renderMetrics()).toContain(
      'coachxyz_http_requests_total{method="POST",route="/api/org/:auth0Id/students",status="201"} 1',
    )
  })

  test('metrics endpoint requires service credentials when configured', async () => {
    process.env.SERVICE_TOKEN = 'metrics-secret'
    const app = new Elysia().use(metricsRoute)
    const denied = await app.handle(new Request('http://localhost/metrics'))
    expect(denied.status).toBe(403)
    const allowed = await app.handle(
      new Request('http://localhost/metrics', {
        headers: { 'x-service-token': 'metrics-secret' },
      }),
    )
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-type')).toContain('text/plain')
    expect(await allowed.text()).toContain('coachxyz_process_uptime_seconds')
  })
})

test('request correlation is stable, bounded and excluded raw paths from error logs', async () => {
  const noId = new Request('http://localhost/')
  expect(requestIdFrom(noId)).toBe(requestIdFrom(noId))
  const invalidId = new Request('http://localhost/', {
    headers: { 'x-request-id': 'invalid value' },
  })
  expect(requestIdFrom(invalidId)).not.toBe('invalid value')
  const logger = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const app = new Elysia().use(globalErrorHandler).get('/private/:token', () => {
      throw new Error('private payload value')
    })
    const response = await app.handle(
      new Request('http://localhost/private/capability-secret', {
        headers: { 'x-request-id': 'trace-fixture' },
      }),
    )
    expect(response.status).toBe(500)
    const log = logger.mock.calls.flat().join(' ')
    expect(log).toContain('/private/:token')
    expect(log).toContain('trace-fixture')
    expect(log).not.toContain('capability-secret')
    expect(log).not.toContain('private payload value')
  } finally {
    logger.mockRestore()
  }
})
