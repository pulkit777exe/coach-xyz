import './instrument'

import { Elysia } from 'elysia'
import { cors } from '@elysiajs/cors'
import { openapi } from '@elysiajs/openapi'

import { bootWorkers } from './lib/workerLifecycle'
import { logEvent } from './lib/log'

import scanRoute from './routes/scan'
import blobRoute from './routes/blob'
import analyzeRoute from './routes/analyze'
import statusRoute from './routes/status'
import downloadRoute from './routes/download'
import chatRoute from './routes/chat'
import authRoute from './routes/auth'
import orgRoute from './routes/org'
import meRoute from './routes/me'
import emailRoute from './routes/email'
import authEmailWebhookRoute from './routes/authEmailWebhook'
import membersRoute from './routes/members'
import teamsRoute from './routes/teams'
import notificationsRoute from './routes/notifications'
import aiReportsRoute from './routes/aiReports'
import shareRoute from './routes/share'
import { healthRoute, metricsRoute } from './routes/health'
import { sportPositionsRoute } from './routes/sports'
import {
  historyStoreEnabled,
  initializeHistoryStore,
  schemaVerifyOnly,
  SchemaTooNewError,
} from './lib/historyStore'
import { MigrationChecksumMismatchError, MigrationLedgerError } from './lib/migrations'
import { globalErrorHandler } from './lib/httpErrors'
import { buildError } from './lib/errors'
import { assertServiceGuardConfigured, orgRoleGuard } from './lib/serviceGuard'
import { ORG_MEMBER_ROLES } from './lib/orgMembers'
import { checkDeclaredBody } from './lib/bodyLimits'
import { maxNonUploadBodyBytes, maxRequestBodyBytes } from './lib/limits'
import { envInt, envString, validateEnv } from './lib/env'
import { metricsPlugin } from './lib/httpMetrics'

// Refuse to boot a production-configured instance without the identity
// boundary (S6) — before wiring any routes.
assertServiceGuardConfigured()

// ── Global Crash Prevention ─────────────────────────────────────────────────
process.on('unhandledRejection', (reason) => {
  logEvent('error', 'unhandled_rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
    timestamp: new Date().toISOString(),
  })
})

process.on('uncaughtException', (error) => {
  logEvent('error', 'uncaught_exception', {
    message: error.message,
    stack: error.stack,
    timestamp: new Date().toISOString(),
  })
  // Give in-flight requests time to drain, then exit
  setTimeout(() => process.exit(1), 1000)
})

// ── Validate Required Environment Variables ────────────────────────────────
const envIssues = validateEnv()
if (envIssues.length > 0) {
  logEvent('error', 'invalid_environment', { issues: envIssues })
  process.exit(1)
}

const maxRequestBodySize = maxRequestBodyBytes()

// Only the scan route legitimately accepts a large body (multipart video).
// Everything else is JSON metadata; cap it at the request edge so an
// authenticated caller cannot make the process buffer hundreds of megabytes.

try {
  await initializeHistoryStore()
} catch (err) {
  logEvent('error', 'history_store_init_failed', {
    error: err instanceof Error ? err.message : 'unknown',
    timestamp: new Date().toISOString(),
  })
  // A newer database means this build is older than the schema (a rollback).
  // Running would corrupt data, so fail the deploy instead of serving errors.
  if (
    schemaVerifyOnly() ||
    err instanceof SchemaTooNewError ||
    err instanceof MigrationChecksumMismatchError ||
    err instanceof MigrationLedgerError
  )
    process.exit(1)
  // Continue — history is non-critical
}

// One explicit boot: the Postgres drain loop, sweeps, and signal handlers.
// (Replaces the former BullMQ side-effect import; enqueue works pre-boot.)
await bootWorkers()

// API docs are dev-only — don't expose the route surface in production.
const isProduction = envString('NODE_ENV') === 'production'
const swaggerPlugin = isProduction
  ? new Elysia({ name: 'swagger-disabled' })
  : openapi({
      path: '/swagger',
      documentation: {
        info: {
          title: 'CoachAI Middleware API',
          version: '2.0.0',
        },
      },
    })

const app = new Elysia({
  serve: {
    // Required for large multipart uploads; keep higher than route-level file cap.
    maxRequestBodySize,
  },
})
  .use(
    cors({
      origin: envString('FRONTEND_URL', 'http://localhost:3000'),
      credentials: true,
    }),
  )
  // Reject oversized or unmeasurable bodies before route parsing. Multipart
  // uploads are counted by the scan route; everything else must declare a
  // Content-Length so a chunked body cannot bypass the cap.
  .onRequest(({ request, set }) => {
    const pathname = new URL(request.url).pathname
    const allowChunkedMultipart = request.method === 'POST' && pathname === '/api/scan-video'
    const verdict = checkDeclaredBody({
      method: request.method,
      contentType: request.headers.get('content-type') ?? '',
      contentLength: request.headers.get('content-length'),
      hasBody: request.body !== null,
      maxBytes: maxNonUploadBodyBytes(),
      multipartMaxBytes: maxRequestBodySize,
      allowChunkedMultipart,
    })
    if (!verdict.ok) {
      set.status = verdict.status
      return buildError(verdict.code, verdict.message, false)
    }
  })
  // ── Security Headers ───────────────────────────────────────────
  .onAfterHandle(({ set, request }) => {
    set.headers['X-Content-Type-Options'] = 'nosniff'
    set.headers['X-Frame-Options'] = 'DENY'
    set.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
    set.headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=()'
    set.headers['X-DNS-Prefetch-Control'] = 'off'
    set.headers['X-Permitted-Cross-Domain-Policies'] = 'none'

    // Only set HSTS over HTTPS to avoid pinning localhost during development
    const isHttps = request.url.startsWith('https')
    if (isHttps) {
      set.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains; preload'
    }

    // This process serves JSON and video bytes, not HTML. Production gets a
    // deny-everything policy; the dev docs UI needs the looser one.
    const isDev = !isProduction
    set.headers['Content-Security-Policy'] = isDev
      ? [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://browser.sentry-cdn.com https://js.sentry-cdn.com",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com",
          "img-src 'self' data: blob: https://*.auth0.com https://s.gravatar.com https://*.googleusercontent.com https://*.githubusercontent.com",
          "connect-src 'self' https://*.sentry.io http://localhost:*",
          "worker-src 'self' blob:",
          "frame-ancestors 'none'",
        ].join('; ')
      : "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  })
  .use(swaggerPlugin)
  .use(metricsPlugin)
  .use(healthRoute)
  .use(metricsRoute)
  .use(sportPositionsRoute)
  .use(blobRoute)
  .use(scanRoute)
  .use(analyzeRoute)
  .use(statusRoute)
  .use(downloadRoute)
  .use(chatRoute)
  // This provider-signed endpoint has its own identity boundary. Mount it
  // before the global service-token guard used by authenticated web routes.
  .use(authEmailWebhookRoute)
  .use(authRoute)
  .use(orgRoute.use(orgRoleGuard(ORG_MEMBER_ROLES)))
  .use(meRoute)
  .use(emailRoute)
  .use(membersRoute)
  .use(teamsRoute)
  .use(notificationsRoute)
  .use(aiReportsRoute)
  .use(shareRoute)

  // ── Global Error Handler ─────────────────────────────────────────────────
  .use(globalErrorHandler)
  .listen({
    port: envInt('PORT', 8000, 1, 65535),
    maxRequestBodySize,
  })

logEvent('info', 'server_started', {
  port: app.server?.port,
  maxRequestBodySize,
})
logEvent('info', 'history_store_status', { enabled: historyStoreEnabled() })
logEvent('info', 'worker_started', {})
