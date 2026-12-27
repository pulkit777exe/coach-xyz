'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  House,
  Users,
  UserCheck,
  Shield,
  ShieldCheck,
  ClipboardCheck,
  CalendarDays,
  Trophy,
  FileText,
  History,
  Newspaper,
  Sparkles,
  Settings,
  User,
} from 'lucide-react'

import {
  ALL_NON_PLAYER_ROLES,
  ANALYZE_NAV_ROLES,
  AUDIT_NAV_ROLES,
  HISTORY_NAV_ROLES,
  MEMBERS_NAV_ROLES,
  visibleNavGroups,
  type NavRole,
} from '@/lib/nav'
import { cn } from '@/lib/utils'

type NavItem = {
  href: string
  label: string
  icon: React.ElementType
  exact?: boolean
  badge?: string
  /** Roles allowed to see this item; undefined = every dashboard role. */
  roles?: readonly NavRole[]
}
type NavGroup = { label: string | null; items: NavItem[] }

const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
    items: [
      {
        href: '/dashboard/new-analysis',
        label: 'New analysis',
        icon: Sparkles,
        exact: true,
        roles: ANALYZE_NAV_ROLES,
      },
      { href: '/dashboard', label: 'Home', icon: House, exact: true },
    ],
  },
  {
    label: 'Roster',
    items: [
      { href: '/dashboard/students', label: 'Students', icon: Users, roles: ALL_NON_PLAYER_ROLES },
      { href: '/dashboard/teams', label: 'Teams', icon: Shield, roles: ALL_NON_PLAYER_ROLES },
      {
        href: '/dashboard/members',
        label: 'Members',
        icon: UserCheck,
        roles: MEMBERS_NAV_ROLES,
      },
      {
        href: '/dashboard/attendance',
        label: 'Attendance',
        icon: ClipboardCheck,
        roles: ALL_NON_PLAYER_ROLES,
      },
    ],
  },
  {
    label: 'Planning',
    items: [
      {
        href: '/dashboard/schedule',
        label: 'Schedule',
        icon: CalendarDays,
        roles: ALL_NON_PLAYER_ROLES,
      },
      { href: '/dashboard/reports', label: 'Reports', icon: FileText, roles: ALL_NON_PLAYER_ROLES },
    ],
  },
  {
    label: 'Analysis',
    items: [
      { href: '/dashboard/news', label: 'News', icon: Newspaper, roles: ALL_NON_PLAYER_ROLES },
      {
        href: '/dashboard/matches',
        label: 'Match Center',
        icon: Trophy,
        roles: ALL_NON_PLAYER_ROLES,
      },
      { href: '/dashboard/history', label: 'History', icon: History, roles: HISTORY_NAV_ROLES },
    ],
  },
  {
    label: 'Account',
    items: [
      { href: '/account', label: 'Profile', icon: User, exact: true },
      { href: '/dashboard/settings', label: 'Settings', icon: Settings, exact: true },
    ],
  },
  {
    label: 'Security & Monitoring',
    items: [
      {
        href: '/dashboard/audit',
        label: 'Audit Log',
        icon: ShieldCheck,
        roles: AUDIT_NAV_ROLES,
      },
    ],
  },
]

const NAV_ROW_CLASS = 'workspace-sidebar-row'
const NAV_ACTIVE_CLASS = 'workspace-sidebar-active'
const NAV_IDLE_CLASS = 'workspace-sidebar-idle'

export default function DashboardNav({ role = null }: { role?: NavRole | null }) {
  const pathname = usePathname()
  const groups = visibleNavGroups(NAV_GROUPS, role)

  return (
    <nav aria-label="Workspace pages" className="workspace-sidebar-nav">
      {groups.map((group) => (
        <div key={group.label ?? 'home'} className="workspace-sidebar-group">
          {group.label && (
            <p className="workspace-sidebar-section-label font-mono">{group.label}</p>
          )}
          <div className="flex flex-col">
            {group.items.map(({ href, label, icon: Icon, exact, badge }) => {
              const isActive = exact
                ? pathname === href
                : pathname === href || pathname.startsWith(href + '/')
              const isPrimary = href === '/dashboard/new-analysis'
              return (
                <Link
                  key={href + label}
                  href={href}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={label}
                  title={label}
                  className={cn(
                    NAV_ROW_CLASS,
                    isPrimary ? 'workspace-sidebar-primary' : '',
                    isActive ? NAV_ACTIVE_CLASS : NAV_IDLE_CLASS,
                  )}
                >
                  <Icon
                    className={cn(
                      'size-[18px] shrink-0',
                      isPrimary
                        ? 'text-current'
                        : isActive
                          ? 'text-foreground'
                          : 'text-muted-foreground',
                    )}
                  />
                  <span className="workspace-sidebar-label min-w-0 flex-1 truncate">{label}</span>
                  {badge ? (
                    <span className="workspace-sidebar-label shrink-0 rounded-[3px] bg-accent px-1.5 text-[9px] font-semibold leading-4 tracking-wider text-muted-foreground">
                      {badge}
                    </span>
                  ) : null}
                </Link>
              )
            })}
          </div>
        </div>
      ))}
    </nav>
  )
}
