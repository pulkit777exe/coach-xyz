'use client'

import { useEffect, useId, useState } from 'react'
import Link from 'next/link'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import BrandMark from '@/components/BrandMark'

const PREFERENCE = 'coachxyz-sidebar-collapsed'

export default function WorkspaceSidebar({
  label,
  children,
  footer,
  search,
}: {
  label: string
  children: React.ReactNode
  footer: React.ReactNode
  search?: React.ReactNode
}) {
  const [collapsed, setCollapsed] = useState(false)
  const contentId = useId()

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        setCollapsed(localStorage.getItem(PREFERENCE) === 'true')
      } catch {
        // Storage may be disabled, so the sidebar remains usable in memory.
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [])

  function toggle() {
    const next = !collapsed
    setCollapsed(next)
    try {
      localStorage.setItem(PREFERENCE, String(next))
    } catch {
      // The current session still retains the preference.
    }
  }

  return (
    <aside
      className="workspace-sidebar"
      data-collapsed={collapsed}
      aria-label={label + ' navigation'}
    >
      <div className="workspace-sidebar-header">
        <Link href="/" aria-label="CoachXYZ home" className="workspace-sidebar-brand">
          <BrandMark className="size-8 shrink-0" />
          <span className="workspace-sidebar-label text-[20px] font-medium tracking-tight">
            Coach<span className="font-pixel-circle">XYZ</span>
          </span>
        </Link>
        {search ? <div className="workspace-sidebar-header-search">{search}</div> : null}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={!collapsed}
          aria-controls={contentId}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="workspace-sidebar-toggle"
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          ) : (
            <PanelLeftClose className="size-4" aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="workspace-sidebar-scroll" id={contentId}>
        {children}
      </div>
      <div className="workspace-sidebar-footer">{footer}</div>
    </aside>
  )
}
