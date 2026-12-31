// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { PreferencesProvider } from '@/lib/preferences'
import ThemeToggle from './ThemeToggle'
import PreferencesSection from './org/PreferencesSection'

const applyTheme = vi.hoisted(() => vi.fn())
vi.mock('next-themes', () => ({ useTheme: () => ({ setTheme: applyTheme }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Appearance theme picker', () => {
  afterEach(() => {
    localStorage.clear()
    applyTheme.mockClear()
  })

  test('allows explicit light, dark and system settings and restores the saved preference', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    const mount = async () => {
      await act(async () => {
        root.render(
          <PreferencesProvider>
            <ThemeToggle />
          </PreferencesProvider>,
        )
      })
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
    }
    try {
      await mount()
      const select = container.querySelector('select')!
      expect(select.value).toBe('system')
      for (const theme of ['light', 'dark', 'system', 'dark']) {
        await act(async () => {
          select.value = theme
          select.dispatchEvent(new Event('change', { bubbles: true }))
        })
        expect(applyTheme).toHaveBeenLastCalledWith(theme)
        expect(JSON.parse(localStorage.getItem('coachxyz:preferences')!).theme).toBe(theme)
      }
      await act(async () => root.unmount())
      root = createRoot(container)
      await mount()
      expect(container.querySelector('select')!.value).toBe('dark')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})

describe('Device notification preference', () => {
  afterEach(() => localStorage.clear())

  test('defaults old stored preferences to enabled and restores an explicit opt-out', async () => {
    localStorage.setItem('coachxyz:preferences', JSON.stringify({ theme: 'system' }))
    const container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    const mount = async () => {
      await act(async () => {
        root.render(
          <PreferencesProvider>
            <PreferencesSection />
          </PreferencesProvider>,
        )
      })
      await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      })
    }
    try {
      await mount()
      const toggle = () =>
        container.querySelector<HTMLElement>('[aria-label="In-app notifications"]')!
      expect(toggle().getAttribute('aria-checked')).toBe('true')
      await act(async () => toggle().click())
      expect(toggle().getAttribute('aria-checked')).toBe('false')
      expect(JSON.parse(localStorage.getItem('coachxyz:preferences')!).inAppNotifications).toBe(
        false,
      )
      await act(async () => root.unmount())
      root = createRoot(container)
      await mount()
      expect(toggle().getAttribute('aria-checked')).toBe('false')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})
