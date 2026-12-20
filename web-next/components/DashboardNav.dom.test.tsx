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
