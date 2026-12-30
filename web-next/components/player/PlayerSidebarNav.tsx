'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  CalendarDays,
  ClipboardCheck,
  ClipboardList,
  FileText,
  House,
  Settings,
  Sparkles,
  TrendingUp,
  Video,
} from 'lucide-react'

const sections = [
  { href: '#objectives', label: 'Training objectives', icon: ClipboardList },
  { href: '#schedule', label: 'Schedule', icon: CalendarDays },
  { href: '#attendance', label: 'Attendance', icon: ClipboardCheck },
  { href: '#analyses', label: 'My analyses', icon: Video },
  { href: '#performance', label: 'Performance', icon: TrendingUp },
  { href: '#reports', label: 'Reports', icon: FileText },
]

export default function PlayerSidebarNav({ linked = false }: { linked?: boolean } = {}) {
  const pathname = usePathname()
  const homeActive = pathname === '/player'
  const settingsActive = pathname === '/player/settings'

  return (
    <nav className="workspace-sidebar-nav" aria-label="Player Hub pages">
      <div className="workspace-sidebar-group">
        {linked ? (
          <Link
            href="/player#analyze"
            aria-label="New analysis"
            title="New analysis"
            className="workspace-sidebar-row workspace-sidebar-primary"
          >
            <Sparkles className="size-[18px] shrink-0" aria-hidden="true" />
            <span className="workspace-sidebar-label min-w-0 flex-1 truncate">New analysis</span>
          </Link>
        ) : null}
        <Link
          href="/player"
          aria-label="My Hub"
          title="My Hub"
          aria-current={homeActive ? 'page' : undefined}
          className={`workspace-sidebar-row ${homeActive ? 'workspace-sidebar-active' : ''}`}
        >
          <House className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="workspace-sidebar-label min-w-0 flex-1 truncate">My Hub</span>
        </Link>
      </div>
      {linked ? (
        <div className="workspace-sidebar-group">
          <p className="workspace-sidebar-section-label font-mono">Your training</p>
          {sections.map(({ href, label, icon: Icon }) => (
            <Link
              key={href}
              href={`/player${href}`}
              title={label}
              aria-label={label}
              className="workspace-sidebar-row"
            >
              <Icon className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="workspace-sidebar-label min-w-0 flex-1 truncate">{label}</span>
            </Link>
          ))}
        </div>
      ) : null}
      <div className="workspace-sidebar-group">
        <p className="workspace-sidebar-section-label font-mono">Account</p>
        <Link
          href="/player/settings"
          title="Settings"
          aria-label="Settings"
          aria-current={settingsActive ? 'page' : undefined}
          className={`workspace-sidebar-row ${settingsActive ? 'workspace-sidebar-active' : ''}`}
        >
          <Settings className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="workspace-sidebar-label min-w-0 flex-1 truncate">Settings</span>
        </Link>
      </div>
    </nav>
  )
}
