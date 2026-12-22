'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  BarChart3,
  Bell,
  Building2,
  Gauge,
  LockKeyhole,
  Shield,
  SlidersHorizontal,
  User,
  Users,
  X,
} from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * Section icons are plain string keys, not component references — server
 * pages must not pass lucide components across the RSC boundary into this
 * client shell. The keys resolve to icons imported here.
 */
export type SettingsSectionIcon =
  | 'account'
  | 'security'
  | 'preferences'
  | 'notifications'
  | 'organization'
  | 'privacy'
  | 'members'
  | 'plan'
  | 'records'

const SECTION_ICONS: Record<SettingsSectionIcon, React.ElementType> = {
  account: User,
  security: Shield,
  preferences: SlidersHorizontal,
  notifications: Bell,
  organization: Building2,
  privacy: LockKeyhole,
  members: Users,
  plan: Gauge,
  records: BarChart3,
}

/** One left-nav entry plus the right-pane content it anchors to. */
export type SettingsSection = {
  /** Anchor id — the `#fragment` target for the nav link. */
  id: string
  label: string
  icon: SettingsSectionIcon
  content: React.ReactNode
}

/**
 * 28px ghost affordances (hover / press / focus ring) — the sidebar
 * SIDEBAR_ICON_BUTTON row previously duplicated in both layouts, reused here
 * for the panel's close button and echoed by the profile menu trigger.
 */
const CLOSE_BUTTON_CLASS =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground outline-none transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]'

const NAV_ITEM_CLASS =
  'flex h-7 shrink-0 items-center gap-2 rounded-[4px] px-2 text-body leading-5 outline-none transition-[background-color,color,transform] duration-150 focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]'
const NAV_ITEM_ACTIVE_CLASS = 'bg-accent font-medium text-foreground'
const NAV_ITEM_IDLE_CLASS = 'text-foreground/90 hover:bg-accent'

/**
 * Dedicated workspace settings page with a section navigator and scrollable
 * content. Anchors and scroll-spy keep the current section visible.
 */
export default function SettingsPanel({
  title,
  description,
  sections,
  closeHref,
  notice,
}: {
  title: string
  description?: string
  sections: SettingsSection[]
  /** Where the close button returns to. */
  closeHref: string
  /** Optional banner rendered above the sections (e.g. a load error). */
  notice?: React.ReactNode
}) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState(sections[0]?.id ?? '')

  // Scroll-spy: keep the left nav highlight in sync with the right pane.
  // Deferred through rAF so the first paint never does synchronous setState.
  useEffect(() => {
    const pane = contentRef.current
    if (!pane || sections.length === 0) return
    const ids = sections.map((section) => section.id)
    let frame = 0

    const syncActive = () => {
      const paneTop = pane.getBoundingClientRect().top
      const scrolledToBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2
      let next = ids[0]
      if (scrolledToBottom) {
        next = ids[ids.length - 1]
      } else {
        for (const id of ids) {
          const el = document.getElementById(id)
          if (el && el.getBoundingClientRect().top - paneTop <= 48) next = id
        }
      }
      if (next) setActiveId(next)
    }
    const scheduleSync = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        syncActive()
      })
    }

    // Initial sync also covers deep links (#records) scrolled before hydration.
    scheduleSync()
    pane.addEventListener('scroll', scheduleSync, { passive: true })
    return () => {
      pane.removeEventListener('scroll', scheduleSync)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [sections])

  return (
    <div className="settings-workspace flex h-[calc(100dvh-6.25rem)] flex-col bg-background md:h-[calc(100dvh-3.5rem)] lg:flex-row">
          {/* Left nav — gray sidebar tone; chip row on mobile, column from md. */}
          <nav
            aria-label="Settings sections"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-sidebar-border bg-sidebar px-2 py-2 lg:w-[210px] lg:flex-col lg:gap-0.5 lg:overflow-x-hidden lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-3 lg:py-5"
          >
            <p className="hidden px-2 pb-3 text-caption font-medium text-muted-foreground lg:block">Settings</p>
            {sections.map((section) => {
              const isActive = section.id === activeId
              const Icon = SECTION_ICONS[section.icon]
              return (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={() => setActiveId(section.id)}
                  className={cn(
                    NAV_ITEM_CLASS,
                    isActive ? NAV_ITEM_ACTIVE_CLASS : NAV_ITEM_IDLE_CLASS,
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate whitespace-nowrap">{section.label}</span>
                </a>
              )
            })}
          </nav>

          {/* Right side — header with close affordance over scrollable content. */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 md:px-6">
              <div className="min-w-0">
                <h1 className="truncate text-lead font-semibold leading-[1.4] tracking-[-0.01em] text-foreground">
                  {title}
                </h1>
                {description ? (
                  <p className="mt-0.5 text-meta leading-[1.5] text-muted-foreground">
                    {description}
                  </p>
                ) : null}
              </div>
              <Link href={closeHref} aria-label="Close settings" className={CLOSE_BUTTON_CLASS}>
                <X className="size-4" aria-hidden="true" />
              </Link>
            </header>

            <div
              ref={contentRef}
              className="min-h-0 flex-1 overflow-y-auto px-5 py-8 md:px-8 md:py-12"
            >
              {notice ? <div className="mx-auto mb-8 max-w-[700px]">{notice}</div> : null}
              <div className="mx-auto max-w-[680px] space-y-11">
                {sections.map((section) => (
                  <section key={section.id} id={section.id}>
                    {section.content}
                  </section>
                ))}
              </div>
            </div>
          </div>
    </div>
  )
}
