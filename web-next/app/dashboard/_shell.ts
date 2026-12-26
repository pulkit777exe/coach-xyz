import { unstable_noStore as noStore } from 'next/cache'
import { redirect } from 'next/navigation'

import { getSession } from '@/lib/session'
import { getOrgContext, getUserProfile, type OrgRole } from '@/lib/serverData'

export type PageGate = 'org' | 'player' | 'public'

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>

/** Resolved context for `gate: 'org'` — org id + org role, plus the session. */
export type OrgShellCtx = {
  session: Session
  /** Org id to scope every fetcher against. Never `session.user.sub`. */
  auth0Id: string
  role: OrgRole
}

/** Resolved context for `gate: 'player'` — profile role, plus the session. */
export type PlayerShellCtx = {
  session: Session
  /** Profile role (`null` when the lookup fails, exactly as before). */
  role: 'coach' | 'player' | null
}

/** Resolved context for `gate: 'public'` — no session, no org. */
export type PublicShellCtx = {
  session: null
}

export type GateCtx<G extends PageGate> = G extends 'org'
  ? OrgShellCtx
  : G extends 'player'
    ? PlayerShellCtx
    : PublicShellCtx

async function resolveGate<G extends PageGate>(gate: G): Promise<GateCtx<G>> {
  noStore()

  if (gate === 'org') {
    const session = await getSession()
    if (!session) redirect('/auth/login')
    const { auth0Id, role } = await getOrgContext()
    if (role === 'player') redirect('/dashboard')
    return { session, auth0Id, role } as GateCtx<G>
  }

  if (gate === 'player') {
    const session = await getSession()
    if (!session) redirect('/auth/login')

    let role: PlayerShellCtx['role'] = null
    try {
      const { user } = await getUserProfile(session.user.sub)
      role = user?.role ?? null
    } catch (error) {
      console.error('Failed to resolve player role:', error)
    }

    // The other half of the face decision (see app/player/page.tsx,
    // lib/appFace.ts): account-`coach` viewers belong on the dashboard.
    // Deliberately stays on the account field — the dashboard layout uses the
    // full appFace() rule in the opposite direction, so the two redirects can
    // never both fire for the same request. Do not replace with a different rule.
    if (role === 'coach') redirect('/dashboard')
    return { session, role } as GateCtx<G>
  }

  return { session: null } as GateCtx<G>
}

type FetchersFor<G extends PageGate> = Record<string, (ctx: GateCtx<G>) => Promise<unknown>>
type FallbackFor<F extends FetchersFor<PageGate>> = Partial<{
  [K in keyof F]: Awaited<ReturnType<F[K]>>
}>
type DataFor<F extends FetchersFor<PageGate>> = { [K in keyof F]: Awaited<ReturnType<F[K]>> }

/**
 * Route data loader: gate the request, then (optionally) run a route-local
 * fetcher map in parallel. Fetchers receive the resolved gate context and are
 * fanned out with Promise.all. Pass `fallback` entries for per-fetcher
 * resilience (rejection resolves to the fallback); omit them to let rejections
 * throw.
 */
export async function loadPage<G extends PageGate>(gate: G): Promise<GateCtx<G>>
export async function loadPage<G extends PageGate, F extends FetchersFor<G>>(
  gate: G,
  fetchers: F,
  fallback?: FallbackFor<F>,
): Promise<GateCtx<G> & { data: DataFor<F> }>
export async function loadPage<G extends PageGate, F extends FetchersFor<G>>(
  gate: G,
  fetchers?: F,
  fallback?: FallbackFor<F>,
): Promise<GateCtx<G> | (GateCtx<G> & { data: DataFor<F> })> {
  const ctx = await resolveGate(gate)

  if (!fetchers) return ctx

  const keys = Object.keys(fetchers) as (keyof F & string)[]
  const entries = await Promise.all(
    keys.map(async (key) => {
      const promise = fetchers[key](ctx)
      if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) {
        const fb = fallback[key]
        return [key, await promise.catch(() => fb)] as const
      }
      return [key, await promise] as const
    }),
  )

  const data = Object.fromEntries(entries) as DataFor<F>
  return { ...ctx, data }
}
