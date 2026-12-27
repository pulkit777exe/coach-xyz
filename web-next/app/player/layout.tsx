import { getSession } from '@/lib/session'
import { getMyProfileCached, getMyOrgsCached } from '@/lib/serverData'
import { redirect } from 'next/navigation'
import SidebarProfileMenu from '@/components/SidebarProfileMenu'
import MobileNavDrawer from '@/components/MobileNavDrawer'
import WorkspaceSidebar from '@/components/WorkspaceSidebar'
import PlayerSidebarNav from '@/components/player/PlayerSidebarNav'
import OrgSwitcher from '@/components/org/OrgSwitcher'

export default async function PlayerLayout({ children }: { children: React.ReactNode }) {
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

  // Sidebar body — one source rendered twice: desktop aside + mobile drawer.
  // Nav-only: the app brand lives in the topbar; the mobile bar shows the
  // player's own name (personal workspace), never an app name.
  const [profile, membership] = await Promise.all([
    getMyProfileCached().catch(() => null),
    getMyOrgsCached().catch(() => null),
  ])
  const playerOrgs = membership?.orgs.filter((org) => org.role === 'player') ?? []
  const sidebarTop = (
    <>
      {playerOrgs.length > 1 ? (
        <OrgSwitcher orgs={playerOrgs} currentAuth0Id={profile?.coach_auth0_id ?? ''} />
      ) : null}
      <PlayerSidebarNav linked={Boolean(profile?.student)} />
    </>
  )

  // Footer block — account menu (Notion opens it upward from here)
  const sidebarFooter = (
    <SidebarProfileMenu
      name={session.user.name}
      email={session.user.email}
      picture={session.user.picture}
      settingsHref="/player/settings"
      variant="player"
    />
  )

  return (
    <div className="flex min-h-screen bg-background">
      <WorkspaceSidebar label={session.user.name ?? 'My hub'} footer={sidebarFooter}>
        {sidebarTop}
      </WorkspaceSidebar>

      {/* Main column — below md the sidebar collapses into the drawer bar. */}
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileNavDrawer label={session.user.name ?? 'My hub'} footer={sidebarFooter}>
          {sidebarTop}
        </MobileNavDrawer>
        <main
          key={profile?.coach_auth0_id ?? 'unlinked'}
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
