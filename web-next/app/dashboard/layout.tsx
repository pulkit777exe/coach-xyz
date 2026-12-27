import { getSession } from '@/lib/session'
import { getUserProfile, getMyOrgsCached, getOrgContext } from '@/lib/serverData'
import { appFace } from '@/lib/appFace'
import { toCoachAIError } from '@/lib/errors'
import { redirect } from 'next/navigation'
import DashboardNav from '@/components/DashboardNav'
import MobileNavDrawer from '@/components/MobileNavDrawer'
import WorkspaceSidebar from '@/components/WorkspaceSidebar'
import SidebarProfileMenu from '@/components/SidebarProfileMenu'
import SidebarSearch from '@/components/SidebarSearch'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  let session
  try {
    session = await getSession()
  } catch (error) {
    console.error('Failed to get auth session:', error)
    redirect('/auth/login')
  }

  if (!session) {
    redirect('/auth/login')
  }

  // Player accounts belong on /player, not the coach dashboard — but "player
  // account" is decided by ONE rule shared with the topbar (`lib/appFace`),
  // not by `users.role` alone: that column is written once, at account
  // creation (`linkPlayerToStudent`), and nothing ever writes `'coach'` back,
  // so gating on it alone bounced a head_coach whose account was born from a
  // student link out of their own club. A live staff membership anywhere
  // resolves the face to `dashboard`; every other case is exactly the old
  // account-only answer, so the redirect only ever stops firing for the
  // defect.
  //
  // Profile + org context resolve in parallel: neither depends on the
  // other's result (getOrgContext reads the session through its own cached
  // call), so serializing them costs a full round trip on every dashboard
  // navigation — and the face rule needs BOTH, so they are awaited together.
  // Redirect order is unchanged (session → face → render); only the PROFILE
  // rejection is caught as a value: redirect() throws a NEXT_REDIRECT digest
  // that a surrounding try/catch would swallow (logging it as a failure and
  // rendering the coach shell for players instead of redirecting).
  const profilePromise = getUserProfile(session.user.sub).then(
    ({ user }) => user?.role ?? null,
    (error: unknown) => {
      console.error('Failed to resolve dashboard role:', toCoachAIError(error).code)
      return null
    },
  )
  const orgPromise = Promise.all([getOrgContext(), getMyOrgsCached()]).then(
    ([ctx, myOrgs]) => ({ ctx, myOrgs }),
    (error: unknown) => {
      console.error('Failed to resolve org context:', toCoachAIError(error).code)
      return null
    },
  )
  const [profileRole, orgData] = await Promise.all([profilePromise, orgPromise])
  if (!orgData || !profileRole) {
    return (
      <main id="main" className="grid min-h-[70vh] place-items-center p-6" tabIndex={-1}>
        <div
          role="alert"
          className="max-w-sm space-y-3 rounded-lg border border-border bg-card p-6"
        >
          <h1 className="text-lead font-semibold">Your workspace is temporarily unavailable</h1>
          <p className="text-body text-muted-foreground">
            We could not load your organization memberships. Try again before continuing.
          </p>
          <a
            href="/dashboard"
            className="inline-flex rounded-md px-3 py-2 bg-primary text-primary-foreground font-medium"
          >
            Retry workspace
          </a>
        </div>
      </main>
    )
  }
  if (
    appFace({
      accountRole: profileRole,
      orgs: orgData?.myOrgs.orgs ?? [],
      ownSub: session.user.sub,
    }) === 'player'
  ) {
    redirect('/player')
  }

  // Org context is per-request cached and shared with the topbar.
  const { ctx, myOrgs } = orgData
  const switcherCurrent = ctx.auth0Id
  const navRole = ctx.role
  const orgLabel = myOrgs.orgs.find((o) => o.org_auth0_id === ctx.auth0Id)?.display_name ?? null

  // Mobile drawer bar — workspace context (org name), never the app name
  // (the brand lives in the topbar only).
  const drawerLabel = orgLabel ?? session.user.name ?? 'CoachXYZ'

  const sidebarTop = <DashboardNav role={navRole} />

  // Footer block — account menu (Notion opens it upward from here)
  const sidebarFooter = (
    <SidebarProfileMenu
      name={session.user.name}
      email={session.user.email}
      picture={session.user.picture}
      settingsHref="/dashboard/settings"
      variant="dashboard"
    />
  )

  return (
    <div className="dashboard-shell flex min-h-screen bg-background">
      <WorkspaceSidebar
        label={drawerLabel}
        footer={sidebarFooter}
        search={<SidebarSearch auth0Id={switcherCurrent} role={navRole} shortcut="desktop" />}
      >
        {sidebarTop}
      </WorkspaceSidebar>

      {/* Main column — below md the sidebar collapses into the drawer bar. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileNavDrawer label={drawerLabel} footer={sidebarFooter}>
          <SidebarSearch auth0Id={switcherCurrent} role={navRole} shortcut="mobile" />
          <DashboardNav role={navRole} />
        </MobileNavDrawer>
        <main
          id="main"
          tabIndex={-1}
          className="workspace-content flex-1 min-w-0 overflow-auto bg-background"
        >
          {children}
        </main>
      </div>
    </div>
  )
}
