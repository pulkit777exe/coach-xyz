'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import BrandMark from '@/components/BrandMark'
import { usePathname } from 'next/navigation'
import { Menu, X, ChevronDown } from 'lucide-react'
import UserAvatar from './UserAvatar'
import ThemeToggle from './ThemeToggle'
import GlobalSearch from './GlobalSearch'
import NotificationBell from './notifications/NotificationBell'
import OrgPill from '@/components/org/OrgPill'
import { Button } from '@/components/9ui/ui/button'
import type { MyOrg } from '@/lib/meApi'

type HeaderUser = {
  picture?: string | null
  name?: string | null
  email?: string | null
  sub?: string | null
} | null

const MARKETING_ROUTES = [
  '/',
  '/pricing',
  '/features',
  '/about',
  '/contact',
  '/login',
  '/signup',
  '/privacy',
  '/terms',
  '/blog',
  '/match-demo',
]
const isMarketing = (p: string) => MARKETING_ROUTES.some((r) => p === r || p.startsWith(r + '/'))

/* Notion-style nav model: two dropdown groups + direct links. Every original
   route stays reachable (Features, Pricing, Blog, About, Contact, /#analyze). */
const NAV_GROUPS = [
  {
    label: 'Product',
    items: [
      { href: '/features', label: 'Features' },
      { href: '/#analyze', label: 'Analyze a video' },
      { href: '/match-demo', label: 'Match Center demo' },
    ],
  },
  {
    label: 'For teams',
    items: [
      { href: '/signup', label: 'Academy workspace' },
      { href: '/player', label: 'Player Hub' },
      { href: '/contact', label: 'Academy access' },
    ],
  },
  {
    label: 'Resources',
    items: [
      { href: '/blog', label: 'Blog' },
      { href: '/about', label: 'About' },
      { href: '/contact', label: 'Contact' },
    ],
  },
] as const

const NAV_DIRECT = [{ href: '/pricing', label: 'Pricing' }] as const

/* Notion palette via semantic tokens — ink, hover fill and CTA colors all
   resolve through globals.css (docs/DESIGN_FOUNDATIONS.md, Tokens). */
const NAV_TEXT = 'text-foreground hover:text-foreground-strong'
const NAV_FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'

function NavGroup({
  label,
  items,
  isOpen,
  onToggle,
  onClose,
}: {
  label: string
  items: readonly { href: string; label: string }[]
  isOpen: boolean
  onToggle: () => void
  onClose: () => void
}) {
  const toggleRef = useRef<HTMLButtonElement>(null)

  return (
    <div>
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={isOpen}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && isOpen) {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            toggleRef.current?.focus()
          }
        }}
        className={`inline-flex h-9 items-center gap-1 rounded-[6px] px-2.5 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
      >
        {label}
        <ChevronDown
          aria-hidden
          className={`size-3.5 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {isOpen && (
        <div className="absolute inset-x-0 top-full z-50 border-b border-border bg-background">
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                onClose()
                toggleRef.current?.focus()
              }
            }}
            // `dark:shadow-none`, not a deeper shadow. globals.css is explicit that
            // dark surfaces "live on low-opacity white borders (shadows don't read on
            // dark)", and every 9ui primitive follows it — card, dialog and
            // dropdown-menu all pair their light shadow with `dark:shadow-none`. This
            // one site had a hand-written rgba pair that went the other way and
            // DEEPENED the shadow 5.6x in dark mode, inverting the system.
            className="mx-auto grid max-w-[1200px] grid-cols-3 gap-4 px-8 py-7 shadow-none dark:shadow-none"
          >
            {items.map((it) => (
              <Link
                key={it.href}
                href={it.href}
                role="menuitem"
                onClick={onClose}
                className={`block border-b border-border px-3 py-4 text-lead leading-5 transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
              >
                {it.label}
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

function MarketingNav({ user }: { user: HeaderUser }) {
  const [open, setOpen] = useState(false)
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!openGroup) return
    const onClick = () => setOpenGroup(null)
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [openGroup])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        mobileMenuButtonRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  const authActions = user ? (
    <>
      <Link
        href="/dashboard"
        onClick={() => setOpen(false)}
        className={`inline-flex h-9 items-center rounded-[6px] px-3 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
      >
        Dashboard
      </Link>
      <Button
        variant="neutral"
        nativeButton={false}
        render={<Link href="/account" />}
        onClick={() => setOpen(false)}
        className="h-9 rounded-full px-4 text-body leading-5 font-medium"
      >
        Account
      </Button>
    </>
  ) : (
    <>
      <Link
        href="/login"
        onClick={() => setOpen(false)}
        className={`inline-flex h-9 items-center rounded-[6px] px-3 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
      >
        Log in
      </Link>
      <Button
        variant="neutral"
        nativeButton={false}
        render={<Link href="/signup" />}
        onClick={() => setOpen(false)}
        className="h-9 rounded-full px-4 text-body leading-5 font-medium"
      >
        Get started free
      </Button>
    </>
  )

  return (
    <nav className="sticky top-0 z-40 border-b border-topbar-border bg-topbar">
      <div className="mx-auto flex h-14 max-w-[1200px] items-center gap-7 px-5 lg:px-12">
        <Link href="/" className={`flex shrink-0 items-center gap-2 rounded-[6px] ${NAV_FOCUS}`}>
          <BrandMark className="size-7 shrink-0" />
          <span className="text-[20px] leading-5 font-medium tracking-tight text-foreground-strong">
            Coach<span className="font-pixel-circle">XYZ</span>
          </span>
        </Link>

        {/* Center links — 14px/500 */}
        <div className="hidden items-center gap-1 lg:flex">
          {NAV_GROUPS.map((g) => (
            <NavGroup
              key={g.label}
              label={g.label}
              items={g.items}
              isOpen={openGroup === g.label}
              onToggle={() => setOpenGroup((cur) => (cur === g.label ? null : g.label))}
              onClose={() => setOpenGroup(null)}
            />
          ))}
          {NAV_DIRECT.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`inline-flex h-9 items-center rounded-[6px] px-2.5 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
            >
              {l.label}
            </Link>
          ))}
        </div>

        <div className="ml-auto hidden items-center gap-3 lg:flex">
          <ThemeToggle />
          <Link href="/contact" className="text-meta text-muted-foreground hover:text-foreground">
            Get a demo
          </Link>
          {authActions}
        </div>

        <button
          ref={mobileMenuButtonRef}
          type="button"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          aria-controls="marketing-mobile-menu"
          onClick={() => {
            setOpenGroup(null)
            setOpen((v) => !v)
          }}
          className={`inline-flex ml-auto size-11 items-center justify-center rounded-[6px] text-foreground transition-colors duration-150 hover:bg-muted lg:hidden ${NAV_FOCUS}`}
        >
          {open ? <X className="size-4" /> : <Menu className="size-4" />}
        </button>
      </div>

      {open && (
        <div
          id="marketing-mobile-menu"
          className="border-t border-topbar-border bg-topbar lg:hidden"
        >
          <div className="mx-auto flex max-w-[1184px] flex-col px-5 py-3">
            {NAV_GROUPS.map((g) => (
              <div key={g.label} className="py-1">
                <p className="px-2 pb-1 text-label font-medium tracking-[0.08em] text-muted-foreground uppercase">
                  {g.label}
                </p>
                {g.items.map((it) => (
                  <Link
                    key={it.href}
                    href={it.href}
                    onClick={() => setOpen(false)}
                    className={`block rounded-[6px] px-2 py-2.5 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
                  >
                    {it.label}
                  </Link>
                ))}
              </div>
            ))}
            <div className="mt-1 border-t border-topbar-border pt-1">
              {NAV_DIRECT.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  onClick={() => setOpen(false)}
                  className={`block rounded-[6px] px-2 py-2.5 text-body leading-5 font-medium transition-colors duration-150 hover:bg-muted ${NAV_TEXT} ${NAV_FOCUS}`}
                >
                  {l.label}
                </Link>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2 border-t border-topbar-border pt-3">
              {authActions}
              <ThemeToggle />
            </div>
          </div>
        </div>
      )}
    </nav>
  )
}

export default function HeaderClient({
  user,
  orgs = [],
  currentOrgId = null,
  playerFace = false,
}: {
  user: HeaderUser
  /** Orgs registered under the user (server-fed; [] when signed out/failed). */
  orgs?: MyOrg[]
  /** Org the current data context is scoped to (org-switcher selection). */
  currentOrgId?: string | null
  /**
   * Does this viewer belong on the PLAYER face? One rule, shared with the
   * `/dashboard` routing gate (`lib/appFace`): the account column alone does
   * not decide it — a live staff membership keeps a student-born account on
   * the coach face. `false` (including any unresolved read) → full topbar.
   */
  playerFace?: boolean
}) {
  const pathname = usePathname()
  // Players: no workspace to switch (only the owner-of-self phantom) and no
  // dashboard to open (/dashboard redirects them to /player) — the sidebar's
  // My Hub is their nav.
  const isPlayer = playerFace
  const inWorkspace =
    pathname === '/dashboard' ||
    pathname.startsWith('/dashboard/') ||
    pathname === '/player' ||
    pathname.startsWith('/player/')

  // Marketing pages get their own theme-aware Notion nav
  if (pathname === '/login' || pathname === '/signup') {
    return (
      <header className="flex h-14 items-center justify-between px-5 sm:px-8">
        <Link
          href="/"
          className="flex items-center gap-2 text-meta font-medium text-muted-foreground hover:text-foreground"
        >
          <span aria-hidden>←</span>
          Home
        </Link>
        <ThemeToggle />
      </header>
    )
  }

  if (isMarketing(pathname)) return <MarketingNav user={user} />

  // Dashboard / app — theme-aware (light/dark) with spacer so body doesn't need pt
  return (
    <>
      <header className="fixed top-0 left-0 right-0 z-50 h-14 flex items-center justify-between gap-2 sm:gap-3 lg:gap-4 bg-topbar border-b border-topbar-border px-3 sm:px-4">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            aria-label="CoachXYZ home"
            className={`flex items-center gap-2.5 shrink-0 rounded-[6px] px-1 py-1 transition-colors duration-150 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${inWorkspace ? 'md:hidden' : ''}`}
          >
            <BrandMark className="size-7 shrink-0" />
            <span className="hidden sm:inline text-body leading-5 font-semibold text-foreground">
              Coach<span className="font-pixel-circle">XYZ</span>
            </span>
          </Link>
          {/* Workspace context — the orgs registered under the user. The app
              brand lives only above; the sidebar stays nav-only. */}
          {!isPlayer && orgs.length > 0 && !inWorkspace && (
            <span className="hidden sm:inline text-muted-foreground/40" aria-hidden>
              |
            </span>
          )}
          {!isPlayer && <OrgPill orgs={orgs} currentAuth0Id={currentOrgId} />}
          {isPlayer && inWorkspace ? (
            <span className="hidden text-meta font-medium md:inline">Player Hub</span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {!isPlayer &&
          orgs.find((org) => org.org_auth0_id === currentOrgId)?.role !== 'player' &&
          currentOrgId ? (
            <GlobalSearch key={currentOrgId} sub={currentOrgId} keyboardShortcut={!inWorkspace} />
          ) : null}
          <div className="hidden sm:flex items-center text-muted-foreground">
            <ThemeToggle />
          </div>
          {user ? (
            <div className="flex items-center gap-2">
              <NotificationBell />
              {!isPlayer && !inWorkspace && (
                <Link
                  href="/dashboard"
                  className="hidden sm:inline-flex h-9 items-center rounded-[6px] bg-foreground px-4 text-body leading-5 font-medium text-background transition-colors duration-150 hover:bg-foreground/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  Dashboard
                </Link>
              )}
              <Link
                href="/account"
                className="rounded-[6px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <UserAvatar picture={user.picture} name={user.name} email={user.email} size="sm" />
              </Link>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <a
                href="/auth/login"
                className="hidden sm:inline-flex h-9 items-center rounded-[6px] px-3 text-body leading-5 font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Log in
              </a>
              <a
                href="/auth/login?screen_hint=signup"
                className="inline-flex h-9 items-center rounded-[6px] bg-foreground px-4 text-body leading-5 font-medium text-background transition-colors duration-150 hover:bg-foreground/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Sign up
              </a>
            </div>
          )}
        </div>
      </header>
      <div className="h-14 shrink-0" aria-hidden />
    </>
  )
}
