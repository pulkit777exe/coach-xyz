// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import DashboardNav from './DashboardNav'
import type { NavRole } from '@/lib/nav'

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('DashboardNav academy role journeys', () => {
  const container = document.createElement('div')
  let root: ReturnType<typeof createRoot> | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    container.remove()
  })

  test.each<NavRole>(['owner', 'head_coach', 'junior_coach', 'player'])(
    '%s sees links to their available workspace routes',
    async (role) => {
      document.body.appendChild(container)
      root = createRoot(container)
      await act(async () => root?.render(<DashboardNav role={role} />))

      const links = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
      expect(links).toContain('/dashboard')
      expect(links).toContain('/dashboard/new-analysis')
      expect(links).toContain('/dashboard/settings')

      const staffRoutes = [
        '/dashboard/students',
        '/dashboard/teams',
        '/dashboard/attendance',
        '/dashboard/schedule',
        '/dashboard/reports',
        '/dashboard/matches',
        '/dashboard/history',
        '/dashboard/news',
      ]
      for (const route of staffRoutes) {
        expect(links.includes(route), route).toBe(role !== 'player')
      }
      expect(links.includes('/dashboard/members')).toBe(role === 'owner' || role === 'head_coach')
      expect(links.includes('/dashboard/audit')).toBe(role === 'owner')
    },
  )
})

describe('WorkspaceSidebar collapse', () => {
  test('keeps navigation available and stores the collapsed state', async () => {
    const { default: WorkspaceSidebar } = await import('./WorkspaceSidebar')
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <WorkspaceSidebar label="Academy" footer={<span>Account</span>}>
            <DashboardNav role="owner" />
          </WorkspaceSidebar>,
        ),
      )
      const collapse = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Collapse sidebar"]',
      )
      expect(collapse).not.toBeNull()
      await act(async () => collapse?.click())
      expect(container.querySelector('aside')?.dataset.collapsed).toBe('true')
      expect(localStorage.getItem('coachxyz-sidebar-collapsed')).toBe('true')
      const link = container.querySelector('a[href="/dashboard/new-analysis"]')
      expect(link?.getAttribute('aria-label')).toBe('New analysis')
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')?.click(),
      )
      expect(container.querySelector('aside')?.dataset.collapsed).toBe('false')
      expect(localStorage.getItem('coachxyz-sidebar-collapsed')).toBe('false')
    } finally {
      act(() => root.unmount())
      localStorage.removeItem('coachxyz-sidebar-collapsed')
      container.remove()
    }
  })
})

describe('PlayerSidebarNav', () => {
  test.each([true, false])('shows only usable player links when linked is %s', async (linked) => {
    const { default: PlayerSidebarNav } = await import('./player/PlayerSidebarNav')
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<PlayerSidebarNav linked={linked} />))
      const links = [...container.querySelectorAll('a')].map((link) => link.getAttribute('href'))
      expect(links).toContain('/player')
      expect(links).toContain('/player/settings')
      expect(links.includes('/player#analyze')).toBe(linked)
      expect(links.includes('/player#objectives')).toBe(linked)
      expect(links.includes('/player#reports')).toBe(linked)
      expect(links.some((href) => href?.startsWith('/dashboard'))).toBe(false)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
