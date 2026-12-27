import { getOrgOverview, searchOrg } from '../../lib/orgReports'
import { serviceGuard } from '../../lib/serviceGuard'
import { auditOrg, authorizeOrg } from '../../lib/orgRoute'
import { badRequest } from '../../lib/errors'
import { renameOrg } from '../../lib/registry'
import { Elysia } from 'elysia'

export default new Elysia()
  .use(serviceGuard)
  .patch('/api/org/:auth0Id/settings', async ({ params, request, set, body }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'org.settings')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const rawName = (body as { name?: unknown } | null)?.name
    if (typeof rawName !== 'string' || !rawName.trim() || rawName.trim().length > 120) {
      return badRequest(set, 'Workspace name must contain 1 to 120 characters.')
    }
    const organization = await renameOrg(auth0Id, rawName.trim())
    auditOrg(request, auth0Id)('settings.changed', 'organization', auth0Id)
    return { organization }
  })
  // ── Overview ───────────────────────────────────────────────────────────────
  .get('/api/org/:auth0Id/overview', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const overview = await getOrgOverview(auth0Id, auth.caller.studentScope)
    set.status = 200
    return { overview }
  })
  // ── Global search (students, schedule, reports, analyses) ──────────────────
  .get('/api/org/:auth0Id/search', async ({ params, request, set }) => {
    const { auth0Id } = params
    const auth = await authorizeOrg(request, auth0Id, 'player.read')
    if (!auth.ok) {
      set.status = auth.status
      return auth.body
    }
    const url = new URL(request.url)
    const query = url.searchParams.get('q') ?? ''
    const results = await searchOrg(auth0Id, query, auth.caller.studentScope)
    set.status = 200
    return results
  })
