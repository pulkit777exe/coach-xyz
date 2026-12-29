import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import AuthForm from './AuthForm'

vi.mock('@/lib/neonAuthClient', () => ({ authClient: {} }))

describe('managed authentication UI', () => {
  test('sign-in exposes accessible email and password fields and recovery', () => {
    const html = renderToStaticMarkup(<AuthForm initialMode="login" returnTo="/dashboard" />)
    expect(html).toContain('Welcome back')
    expect(html).toContain('type="email"')
    expect(html).toContain('type="password"')
    expect(html).toContain('/auth/forgot-password')
  })
  test('verification and password recovery expose the code field', () => {
    for (const mode of ['verify', 'reset-password'] as const) {
      const html = renderToStaticMarkup(<AuthForm initialMode={mode} returnTo="/dashboard" />)
      expect(html).toContain('Verification code')
      expect(html.toLowerCase()).toContain('autocomplete="one-time-code"')
    }
  })
})
