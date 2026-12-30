// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const { acceptInviteMock, setOrgCookieMock, navState } = vi.hoisted(() => ({
  acceptInviteMock: vi.fn(),
  setOrgCookieMock: vi.fn(),
  navState: { token: 'tok-1' },
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(navState.token ? `token=${navState.token}` : ''),
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/lib/meApi', () => ({
  acceptInvite: (...args: unknown[]) => acceptInviteMock(...args),
}))

vi.mock('@/lib/orgCookie', () => ({
  setOrgCookie: (...args: unknown[]) => setOrgCookieMock(...args),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}))

let container: HTMLDivElement
let root: Root
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function renderClient() {
  const { default: AcceptInviteClient } = await import('../AcceptInviteClient')
  await act(async () => {
    root.render(React.createElement(AcceptInviteClient))
  })
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
  })
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(() => {
  navState.token = 'tok-1'
  acceptInviteMock.mockReset()
  setOrgCookieMock.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.resetModules()
})

describe('AcceptInviteClient', () => {
  test('requires explicit confirmation before redeeming invite', async () => {
    acceptInviteMock.mockResolvedValue({ org_auth0_id: 'org-1', role: 'head_coach' })
    await renderClient()

    expect(buttonByText('Accept invitation')).toBeTruthy()
    expect(acceptInviteMock).not.toHaveBeenCalled()

    await act(async () => {
      buttonByText('Accept invitation')!.click()
    })
    await flush()

    expect(acceptInviteMock).toHaveBeenCalledWith('tok-1')
    expect(setOrgCookieMock).toHaveBeenCalledWith('org-1')
    expect(document.body.textContent).toContain('Accepted — you joined as head coach.')
  })

  test.each(['head_coach', 'junior_coach', 'player'])(
    'redeeming a %s invite provides the correct next action',
    async (role) => {
      acceptInviteMock.mockResolvedValue({ org_auth0_id: 'academy', role })
      await renderClient()
      await act(async () => {
        buttonByText('Accept invitation')!.click()
      })
      await flush()
      expect(acceptInviteMock).toHaveBeenCalledTimes(1)
      expect(setOrgCookieMock).toHaveBeenCalledWith('academy')
      const expected = role === 'player' ? 'Open Player Hub' : 'Open coaching workspace'
      expect(document.body.textContent).toContain(expected)
      const next = Array.from(document.body.querySelectorAll('a')).find((a) =>
        a.textContent?.includes(expected),
      )
      expect(next?.getAttribute('href')).toBe('/dashboard')
    },
  )

  test('401 shows login-to-accept action with returnTo', async () => {
    acceptInviteMock.mockRejectedValue(Object.assign(new Error('Unauthorized'), { status: 401 }))
    await renderClient()

    await act(async () => {
      buttonByText('Accept invitation')!.click()
    })
    await flush()

    expect(acceptInviteMock).toHaveBeenCalledWith('tok-1')
    const login = Array.from(document.body.querySelectorAll('a')).find((a) =>
      a.textContent?.includes('Log in to accept'),
    ) as HTMLAnchorElement | undefined
    expect(login).toBeTruthy()
    expect(login?.getAttribute('href')).toBe(
      `/auth/login?returnTo=${encodeURIComponent('/invite?token=tok-1')}`,
    )
    expect(document.body.textContent).not.toContain('Try again')
  })
})
