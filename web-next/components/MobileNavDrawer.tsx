'use client'

import { useEffect, useRef, useState } from 'react'
import { Menu, X } from 'lucide-react'
import BrandMark from '@/components/BrandMark'
import { focusInitial, inertOutside } from '@/components/interior/overlay-a11y'

/**
 * 28/32px ghost affordances (hover / press / focus ring), same family as
 * SettingsPanel's close button. Size is applied at each call site.
 */
const GHOST =
  'inline-flex shrink-0 items-center justify-center rounded-[4px] text-muted-foreground outline-none transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 active:scale-[0.98]'

/**
 * Below md the sidebar collapses into a sticky workspace bar with a hamburger;
 * the drawer shows the exact sidebar content (top rows + pinned account
 * footer) as an off-canvas panel — 200ms slide, ease-out, none under
 * reduced-motion. Always mounted but `inert` when closed, so opening is
 * instant with no skeleton; closes on backdrop click, Escape, or any link
 * click (focus returns to the toggle except after navigation).
 */
export default function MobileNavDrawer({
  label,
  footer,
  children,
}: {
  /** Workspace/org name shown in the bar + drawer header (e.g. "Owner A"). */
  label: string
  /** Account-menu block, pinned to the drawer bottom (mirrors the aside). */
  footer: React.ReactNode
  /** Sidebar scroll-region content (search + nav; brand stays topbar-only). */
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // Link clicks navigate away — skip restoring focus to the toggle.
  const skipRestoreRef = useRef(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    // See modal.tsx — aria-modal alone leaves the page behind tabbable.
    const restoreTarget = toggleRef.current
    focusInitial(panelRef.current)
    const undoInert = inertOutside(overlayRef.current, document.body)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
      undoInert()
      if (skipRestoreRef.current) {
        skipRestoreRef.current = false
      } else {
        restoreTarget?.focus()
      }
    }
  }, [open])

  return (
    <div className="md:hidden">
      {/* Mobile workspace bar — pins under the fixed topbar while scrolling. */}
      <div className="sticky top-14 z-30 flex h-11 items-center gap-1.5 border-b border-border bg-background px-2">
        <button
          ref={toggleRef}
          type="button"
          aria-label="Open navigation"
          aria-expanded={open}
          aria-controls="mobile-nav-drawer"
          onClick={() => setOpen(true)}
          className={`${GHOST} size-8`}
        >
          <Menu className="size-4" />
        </button>
        <span className="min-w-0 truncate px-1 text-body leading-5 font-medium text-foreground">
          {label}
        </span>
      </div>

      <div ref={overlayRef}>
        {/* Dimmed backdrop — scrim only (close via Escape / Close button). */}
        <div
          aria-hidden="true"
          onClick={() => setOpen(false)}
          className={`fixed inset-0 z-[60] bg-overlay transition-opacity duration-150 ease-out motion-reduce:transition-none ${
            open ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        />

        {/* Off-canvas panel */}
        <div
          ref={panelRef}
          id="mobile-nav-drawer"
          role="dialog"
          aria-modal={open ? 'true' : undefined}
          aria-label={`${label} navigation`}
          tabIndex={-1}
          {...(open ? {} : { inert: true })}
          onClick={(e) => {
            // Any link click navigates away — close without stealing focus back.
            if ((e.target as HTMLElement).closest('a')) {
              skipRestoreRef.current = true
              setOpen(false)
            }
          }}
          className={`workspace-sidebar-mobile fixed inset-y-2 left-2 z-[70] flex w-[300px] max-w-[85vw] flex-col rounded-2xl border border-sidebar-border bg-sidebar outline-none transition-transform duration-300 ease-[var(--ease-out)] motion-reduce:transition-none ${
            open ? 'translate-x-0' : 'pointer-events-none -translate-x-[calc(100%+1rem)]'
          }`}
        >
          <div className="flex h-16 shrink-0 items-center justify-between gap-3 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <BrandMark className="size-8 shrink-0" />
              <div className="min-w-0">
                <span className="block text-lead font-medium">
                  Coach<span className="font-pixel-circle">XYZ</span>
                </span>
                <span className="block truncate text-caption text-muted-foreground">{label}</span>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close navigation"
              onClick={() => setOpen(false)}
              className={`${GHOST} size-8`}
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="workspace-sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 py-2">
            {children}
          </div>
          <div className="workspace-sidebar-footer shrink-0 px-3 py-2">{footer}</div>
        </div>
      </div>
    </div>
  )
}
