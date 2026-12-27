import { Elysia } from 'elysia'

import { recordHttpRequest } from './metrics'

const requestStartedAt = new WeakMap<Request, number>()

export const startRequestMetric = (request: Request): void => {
  requestStartedAt.set(request, performance.now())
}

export const finishRequestMetric = (
  request: Request,
  status: number | string | undefined,
  route?: string,
): void => {
  const started = requestStartedAt.get(request)
  requestStartedAt.delete(request)
  if (started === undefined) return
  const numericStatus =
    typeof status === 'number'
      ? status
      : typeof status === 'string' && /^\d+$/.test(status)
        ? Number(status)
        : 200
  recordHttpRequest(
    request.method,
    route || '/:unmatched',
    numericStatus,
    performance.now() - started,
  )
}

// Request-level RED metrics. `onRequest` stamps the start time and
// `onAfterHandle` records the final status + duration after every handler
// response. Thrown errors are recorded by the shared global error handler so
// 4xx/5xx throws are still visible in the metrics scrape.
export const metricsPlugin = new Elysia({ name: 'metrics' })
  .onRequest(({ request }) => startRequestMetric(request))
  .onAfterHandle({ as: 'global' }, ({ request, set, route }) =>
    finishRequestMetric(request, set.status, route),
  )
