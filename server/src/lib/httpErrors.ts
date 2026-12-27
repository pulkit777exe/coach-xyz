import { Elysia } from 'elysia'

import { buildError, isCoachAIError } from './errors'
import { finishRequestMetric } from './httpMetrics'

// ── Global error handler (shared) ───────────────────────────────────────────
// Mounted on the production app (src/index.ts) AND the live smoke harness
// (scripts/smokeOrgHttp.ts) so escaping throws surface as JSON 500s with a
// logged stack in both — never as Elysia's empty-body default.
export const globalErrorHandler = new Elysia({ name: 'globalErrorHandler' }).onError(
  ({ error, set, request, route }) => {
    // If it's already a CoachAIError shape, pass it through
    if (isCoachAIError(error)) {
      set.status = error.retryable ? 503 : 500
      finishRequestMetric(request, set.status, route)
      return error
    }
    // Routine 404s (unknown paths, scanners probing /v1/*) are not
    // application errors — skip the stack-trace log for them.
    const errStatus = (error as { status?: unknown; statusCode?: unknown }) ?? {}
    const httpStatus =
      typeof errStatus.status === 'number'
        ? errStatus.status
        : typeof errStatus.statusCode === 'number'
          ? errStatus.statusCode
          : 500
    if (httpStatus === 404) {
      set.status = 404
      finishRequestMetric(request, set.status)
      return buildError('NOT_FOUND', undefined, false)
    }
    const e = error as { message?: string; stack?: string }
    console.error(
      JSON.stringify({
        type: 'unhandled_error',
        message: e?.message,
        stack: e?.stack,
        path: new URL(request.url).pathname,
        timestamp: new Date().toISOString(),
      }),
    )
    set.status = 500
    finishRequestMetric(request, set.status, route)
    return buildError('INTERNAL_ERROR', undefined, true)
  },
)
