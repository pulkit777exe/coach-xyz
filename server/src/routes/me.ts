import { Elysia } from 'elysia'

import { badRequest, buildError } from '../lib/errors'
import { SESSION_TOKEN_RE } from '../types'
import { getUserByAuth0Id, updateUserProfile, resolveAuth0Id } from '../lib/users'
import { admitAnalysis } from '../lib/admission'
import { decidePlayerAnalysis, resolvePlayerScope, withVerified } from '../lib/playerScope'
import { readJsonBody } from '../lib/capability'
import { serviceGuard } from '../lib/serviceGuard'
import { listMembershipsForUser } from '../lib/orgMembers'
import { mintAttributionToken } from '../lib/attribution'
import { checkLimit } from '../lib/ratelimit'
import { acceptInvite } from '../lib/invites'
import { auditRoute } from '../lib/audit'
import { mePrivacyRoute } from './me/privacy'
import { mePlayerRoute } from './me/player'
import { logEvent } from '../lib/log'
import { envInt } from '../lib/env'
import { evaluateFeatureFlags } from '../lib/featureFlags'

export default new Elysia()
  .use(serviceGuard)
  .use(mePrivacyRoute())
  .use(mePlayerRoute())

  // Org context: which orgs does the verified caller belong to (as owner or
  // member)? The web app uses the primary one to scope every /api/org|email and
  // /api/auth/user call, so invited coaches see the org they belong to instead
  // of an empty org keyed by their own sub.
  .get('/api/me/orgs', async ({ request, set }) => {
    return withVerified(request, set, async (verified) => {
      // Linked accounts: the caller may sign in via a secondary provider, but
      // memberships are keyed by the primary auth0_id.
      const primary = (await resolveAuth0Id(verified)) ?? verified
      const orgs = await listMembershipsForUser(primary)
      set.status = 200
      return { orgs }
    })
  })

  // Own profile: user record + linked student (if any)
  .get('/api/me/profile', async ({ request, set }) => {
    return withVerified(request, set, async (verified) => {
      const { accountAuth0Id, student, coachAuth0Id } = await resolvePlayerScope(
        verified,
        undefined,
        request.headers.get('x-player-org'),
      )
      const user = await getUserByAuth0Id(accountAuth0Id)

      set.status = 200
      return { user, student, coach_auth0_id: coachAuth0Id }
    })
  })

  // Update own profile (name, nickname, picture)
  .put('/api/me/profile', async ({ body, request, set }) => {
    return withVerified(request, set, async (verified) => {
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return badRequest(set, 'Invalid profile request body.')
      const { name, nickname, picture } = body as Record<string, unknown>
      if (
        (name !== undefined && name !== null && typeof name !== 'string') ||
        (nickname !== undefined && nickname !== null && typeof nickname !== 'string') ||
        (picture !== undefined && picture !== null && typeof picture !== 'string')
      ) {
        return badRequest(set, 'name, nickname and picture must be strings or null')
      }
      if (typeof name === 'string' && name.length > 200) {
        return badRequest(set, 'name is too long')
      }
      if (typeof picture === 'string' && picture.length > 2000) {
        return badRequest(set, 'picture URL is too long')
      }

      const user = await updateUserProfile(verified, {
        name: name === undefined ? undefined : (name as string | null),
        nickname: nickname === undefined ? undefined : (nickname as string | null),
        picture: picture === undefined ? undefined : (picture as string | null),
      })
      if (!user) {
        set.status = 404
        return buildError('NOT_FOUND', 'User record not found', false)
      }
      auditRoute(request, verified, 'settings.changed', 'user_profile', verified)
      set.status = 200
      return { user }
    })
  })

  // Self-scoped analysis kickoff: the player uploads/scans a video through the
  // capability endpoints (scan.ts), then starts the analysis here. The job is
  // persisted under the LINKED coach's auth0Id (so it appears in the coach's
  // dashboard history) with requested_by = the player, and is linked to the
  // player's student row so it shows up in /api/me/analyses.
  .post('/api/me/analyze', async ({ request, set, body: rawBody }) => {
    return withVerified(request, set, async (verified) => {
      const parsed = await readJsonBody(request, rawBody)
      if (!parsed.ok) {
        set.status = parsed.status
        return parsed.body
      }
      const body = parsed.body

      const sessionTokenRaw = body.session_token ?? null
      const playerIndexRaw = body.player_index ?? null
      const videoKeyRaw = body.video_key ?? null
      const angleRaw = body.angle ?? null
      if (sessionTokenRaw !== null && typeof sessionTokenRaw !== 'string') {
        return badRequest(set, 'Session token must be a valid UUID.')
      }
      if (sessionTokenRaw !== null && !SESSION_TOKEN_RE.test(sessionTokenRaw)) {
        return badRequest(set, 'Session token must be a valid UUID.')
      }
      if (
        playerIndexRaw !== null &&
        (typeof playerIndexRaw !== 'number' ||
          !Number.isInteger(playerIndexRaw) ||
          playerIndexRaw < 1)
      ) {
        return badRequest(set, 'Invalid player index')
      }
      if (videoKeyRaw !== null && typeof videoKeyRaw !== 'string') {
        return badRequest(set, 'video_key must be null or a string.')
      }
      if (angleRaw !== null && typeof angleRaw !== 'string') {
        return badRequest(set, 'angle must be null or a string.')
      }

      const sessionToken = typeof sessionTokenRaw === 'string' ? sessionTokenRaw : null
      const playerIndex = typeof playerIndexRaw === 'number' ? playerIndexRaw : null
      const videoKey = typeof videoKeyRaw === 'string' ? videoKeyRaw : null
      const angle = typeof angleRaw === 'string' ? angleRaw : null

      const scope = await resolvePlayerScope(
        verified,
        undefined,
        request.headers.get('x-player-org'),
      )
      const decision = decidePlayerAnalysis({
        verifiedAuth0Id: verified,
        playerScope: scope,
      })
      if (!decision.ok) {
        set.status = decision.status
        return decision.error
      }

      // Admission (rate → validate → quota → tier → persist → enqueue → usage)
      // lives in lib/admission; this route maps outcomes to HTTP. The roster
      // scope keeps quota/tier/priority/owners on the owning coach's org.
      try {
        const outcome = await admitAnalysis({
          request,
          body: {
            session_token: sessionToken,
            player_index: playerIndex,
            video_key: videoKey,
            angle,
            sport: body.sport as string | null,
            analysis_role: body.analysis_role as string | null,
          },
          roster: {
            coachAuth0Id: decision.coachAuth0Id,
            requestedBy: decision.requestedBy,
            studentId: decision.studentId,
          },
        })
        if (!outcome.ok) {
          set.status = outcome.status
          return outcome.body
        }
        set.status = 200
        return { job_id: outcome.serverJobId }
      } catch (error) {
        if (error instanceof Error && error.message === 'QUEUE_UNAVAILABLE') {
          set.status = 503
          return buildError('QUEUE_UNAVAILABLE', 'Job queue is not configured.', true)
        }
        logEvent('error', 'me_analyze_enqueue_error', {
          message: (error as Error)?.message,
          timestamp: new Date().toISOString(),
        })
        set.status = 500
        return buildError(
          'INTERNAL_ERROR',
          'Failed to enqueue analysis job. Please try again.',
          true,
        )
      }
    })
  })

  // Accept an organization invitation: the verified caller redeems a
  // single-use token minted for their email. Links their account on success.
  .post('/api/me/invites/accept', async ({ request, set, body: rawBody }) => {
    return withVerified(request, set, async (verified) => {
      const parsed = await readJsonBody(request, rawBody)
      if (!parsed.ok) {
        set.status = parsed.status
        return parsed.body
      }
      const token = parsed.body.token
      if (typeof token !== 'string' || !token) {
        return badRequest(set, 'token is required.')
      }
      const result = await acceptInvite(token, verified)
      if (!result.ok) {
        return badRequest(set, result.error)
      }
      auditRoute(
        request,
        result.orgAuth0Id,
        'member.invite_accepted',
        'org_invite',
        null,
        {
          role: result.role,
        },
        verified,
      )
      set.status = 200
      return { org_auth0_id: result.orgAuth0Id, role: result.role }
    })
  })

  // Server-evaluated feature flags for staged rollouts and kill switches.
  // Flags are bucketed by the verified account id; configuration never comes
  // from the browser.
  .get('/api/me/features', async ({ request, set }) => {
    return withVerified(request, set, async (verified) => {
      set.status = 200
      return { flags: evaluateFeatureFlags(verified) }
    })
  })

  // Mint a short-lived attribution token binding the verified session sub.
  // Browser-direct capability routes (scan/analyze) receive it as `x-attribution`
  // and the server resolves the caller from the signed sub — never from a raw
  // client header. Requires the identity boundary (x-verified-auth0-id), so an
  // attacker cannot mint tokens for a sub they are not signed in as.
  .get('/api/me/attribution/mint', async ({ request, set }) => {
    return withVerified(request, set, async (verified) => {
      // Each mint is a fresh 10-minute bearer: cap mints per session sub so
      // a compromised session cannot hold a persistent exfil channel open.
      // The web caches until expiry, so legitimate use mints rarely.
      const { allowed } = await checkLimit({
        key: `rl:attribution-mint:${verified}`,
        limit: envInt('ATTRIBUTION_MINT_RATE_LIMIT', 60, 1, 100000),
        windowSec: 3600,
      })
      if (!allowed) {
        set.status = 429
        return buildError('RATE_LIMITED', 'Too many token requests. Try again later.', true)
      }
      const minted = mintAttributionToken(verified)
      if (!minted) {
        set.status = 503
        return buildError('SERVICE_NOT_CONFIGURED', 'Attribution signing is not configured.', true)
      }
      set.status = 200
      return minted
    })
  })
