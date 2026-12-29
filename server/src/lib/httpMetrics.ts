import { Elysia, ElysiaCustomStatusResponse, StatusMap } from 'elysia'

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
        : typeof status === 'string' && Object.hasOwn(StatusMap, status)
          ? StatusMap[status as keyof typeof StatusMap]
          : 200
  recordHttpRequest(
    request.method,
    route || '/:unmatched',
    numericStatus,
    performance.now() - started,
  )
}

// Request-level RED metrics. `onRequest` stamps the start time and
// `onAfterHandle` records the final status + duration, including early
// responses and native Response objects. Thrown errors are recorded by the shared global error handler so
// 4xx/5xx throws are still visible in the metrics scrape.
export const metricsPlugin = new Elysia({ name: 'metrics' })
  .onRequest(({ request }) => startRequestMetric(request))
  .onAfterHandle({ as: 'global' }, ({ request, set, route, responseValue }) => {
    const status =
      responseValue instanceof Response
        ? responseValue.status
        : responseValue instanceof ElysiaCustomStatusResponse
          ? responseValue.code
          : set.status
    finishRequestMetric(request, status, route)
  })
