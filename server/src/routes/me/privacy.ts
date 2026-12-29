import { Elysia } from 'elysia'

import { auditRoute } from '../../lib/audit'
import { badRequest, buildError } from '../../lib/errors'
import { checkLimit } from '../../lib/ratelimit'
import { serviceGuard } from '../../lib/serviceGuard'
import { withVerified } from '../../lib/playerScope'
import { resolveAuth0Id, getUserByAuth0Id } from '../../lib/users'
import {
  exportPersonalData,
  listPrivacyRequests,
  submitPrivacyRequest,
  PRIVACY_REQUEST_KINDS,
  type PrivacyRequestKind,
} from '../../lib/privacy'

// Self-scoped privacy request/export endpoints, extracted from routes/me.ts so
// the player hub module stays focused on roster/report/analysis reads.
export const mePrivacyRoute = () =>
  new Elysia()
    .use(serviceGuard)
    .get('/api/me/privacy/requests', async ({ request, set }) =>
      withVerified(request, set, async (verified) => {
        const account = await getUserByAuth0Id(verified)
        if (!account) {
          set.status = 404
          return buildError('NOT_FOUND', 'Account unavailable', false)
        }
        return { requests: await listPrivacyRequests(account.auth0_id) }
      }),
    )
    .post('/api/me/privacy/requests', async ({ request, body, set }) =>
      withVerified(request, set, async (verified) => {
        const account = await getUserByAuth0Id(verified)
        if (!account) {
          set.status = 404
          return buildError('NOT_FOUND', 'Account unavailable', false)
        }
        const kind = (body as { kind?: unknown } | null)?.kind
        if (!PRIVACY_REQUEST_KINDS.includes(kind as PrivacyRequestKind))
          return badRequest(set, 'Unknown privacy request type')
        const limit = await checkLimit({
          key: `rl:privacy-request:${account.auth0_id}`,
          limit: 10,
          windowSec: 3600,
        })
        if (!limit.allowed) {
          set.status = 429
          return buildError('RATE_LIMITED', 'Too many privacy requests. Try again later.', true)
        }
        const result = await submitPrivacyRequest(account.auth0_id, kind as PrivacyRequestKind)
        if (!result) {
          set.status = 409
          return buildError(
            'REQUEST_FAILED',
            'Request could not be recorded. Please try again.',
            true,
          )
        }
        if (result.created) {
          auditRoute(
            request,
            account.auth0_id,
            'settings.changed',
            'privacy_request',
            result.request.id,
            { kind },
          )
        }
        set.status = result.created ? 201 : 200
        return { request: result.request }
      }),
    )
    .get('/api/me/privacy/export', async ({ request, set }) =>
      withVerified(request, set, async (verified) => {
        const primary = await resolveAuth0Id(verified)
        if (!primary) {
          set.status = 404
          return buildError('NOT_FOUND', 'Account unavailable', false)
        }
        const limit = await checkLimit({
          key: `rl:privacy-export:${primary}`,
          limit: 3,
          windowSec: 3600,
        })
        if (!limit.allowed) {
          set.status = 429
          return buildError('RATE_LIMITED', 'Too many export requests. Try again later.', true)
        }
        const data = await exportPersonalData(verified)
        if (!data) {
          set.status = 404
          return buildError('NOT_FOUND', 'Account unavailable', false)
        }
        auditRoute(request, primary, 'settings.changed', 'privacy_export', null)
        return new Response(JSON.stringify(data, null, 2), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="coachxyz-personal-records.json"',
            'Cache-Control': 'private, no-store',
          },
        })
      }),
    )
