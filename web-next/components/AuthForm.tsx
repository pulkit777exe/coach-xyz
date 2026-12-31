'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { Button } from '@/components/9ui/ui/button'
import { Input } from '@/components/9ui/ui/input'
import BrandMark from '@/components/BrandMark'
import { authClient } from '@/lib/neonAuthClient'

export type AuthMode =
  'login' | 'signup' | 'verify' | 'forgot-password' | 'reset-password' | 'logout'

const headings: Record<AuthMode, string> = {
  login: 'Welcome back',
  signup: 'Create your coaching workspace',
  verify: 'Verify your email',
  'forgot-password': 'Reset your password',
  'reset-password': 'Choose a new password',
  logout: 'Sign out of CoachXYZ',
}

export default function AuthForm({
  initialMode,
  returnTo,
  initialEmail = '',
}: {
  initialMode: AuthMode
  returnTo: string
  initialEmail?: string
}) {
  const [mode, setMode] = useState(initialMode)
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [otp, setOtp] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isLoading, setIsLoading] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isLoading) return
    setIsLoading(true)
    setError('')
    setNotice('')
    try {
      if (mode === 'logout') {
        const result = await authClient.signOut()
        if (result.error) throw new Error('Could not sign out. Please try again.')
        window.location.assign('/')
      } else if (mode === 'signup') {
        const result = await authClient.signUp.email({ email, password, name: name.trim() })
        if (result.error) throw new Error(result.error.message || 'Could not create your account.')
        setMode('verify')
        setPassword('')
      } else if (mode === 'login') {
        const result = await authClient.signIn.email({ email, password })
        if (result.error?.code === 'EMAIL_NOT_VERIFIED') {
          setMode('verify')
          setPassword('')
        } else if (result.error) {
          throw new Error('Could not sign in. Check your email and password.')
        } else {
          window.location.assign(returnTo)
        }
      } else if (mode === 'verify') {
        const result = await authClient.emailOtp.verifyEmail({ email, otp })
        if (result.error)
          throw new Error(result.error.message || 'The verification code was invalid.')
        const session = await authClient.getSession()
        if (session.data?.user?.emailVerified) window.location.assign(returnTo)
        else setMode('login')
      } else if (mode === 'forgot-password') {
        const result = await authClient.emailOtp.sendVerificationOtp({
          email,
          type: 'forget-password',
        })
        if (result.error) throw new Error('Could not send a reset code. Try again in a moment.')
        setMode('reset-password')
      } else {
        const result = await authClient.emailOtp.resetPassword({ email, otp, password })
        if (result.error) throw new Error(result.error.message || 'Could not reset your password.')
        setPassword('')
        setOtp('')
        setMode('login')
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Authentication is unavailable. Please try again.',
      )
    } finally {
      setIsLoading(false)
    }
  }

  async function social(provider: 'google' | 'github') {
    setIsLoading(true)
    setError('')
    setNotice('')
    try {
      const result = await authClient.signIn.social({
        provider,
        callbackURL: `${window.location.origin}${returnTo}`,
      })
      if (result.error) throw new Error('Could not start social sign-in. Please try again.')
    } catch {
      setError('Could not start social sign-in. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }

  async function resend() {
    if (isLoading) return
    setIsLoading(true)
    setError('')
    setNotice('')
    try {
      const result = await authClient.emailOtp.sendVerificationOtp({
        email,
        type: 'email-verification',
      })
      if (result.error) throw new Error('Could not resend the code. Please try again.')
      setNotice('A new verification code has been sent. Check your inbox.')
    } catch {
      setError('Could not resend the code. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }

  const isEntry = mode === 'login' || mode === 'signup'
  const showPassword = isEntry || mode === 'reset-password'
  const showOtp = mode === 'verify' || mode === 'reset-password'
  const submitText =
    mode === 'login'
      ? 'Log in'
      : mode === 'signup'
        ? 'Create account'
        : mode === 'verify'
          ? 'Verify email'
          : mode === 'forgot-password'
            ? 'Send reset code'
            : mode === 'reset-password'
              ? 'Reset password'
              : 'Sign out'

  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-[calc(100dvh-56px)] place-items-center bg-background px-6 py-10"
    >
      <div className="w-full max-w-[380px] rounded-xl border border-border bg-card p-6 text-body">
        <div className="flex items-center justify-center gap-2">
          <BrandMark className="size-7 shrink-0" />
          <span className="text-lead font-medium tracking-tight">
            Coach<span className="font-pixel-circle">XYZ</span>
          </span>
        </div>
        <h1 className="mt-6 text-center text-lead font-semibold tracking-tight">
          {headings[mode]}
        </h1>
        <p className="mt-2 text-center text-meta text-muted-foreground">
          {mode === 'verify'
            ? 'Enter the code sent to your email.'
            : mode === 'logout'
              ? 'End your current session on this device.'
              : mode === 'forgot-password'
                ? 'We’ll send a verification code to your email.'
                : mode === 'reset-password'
                  ? 'Enter your reset code and new password.'
                  : 'Access your coaching and athlete workspace.'}
        </p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {mode === 'signup' ? (
            <label className="block space-y-1.5">
              <span className="font-medium">Name</span>
              <Input
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          ) : null}
          {mode !== 'logout' ? (
            <label className="block space-y-1.5">
              <span className="font-medium">Email</span>
              <Input
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          ) : null}
          {showOtp ? (
            <label className="block space-y-1.5">
              <span className="font-medium">Verification code</span>
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
            </label>
          ) : null}
          {showPassword ? (
            <label className="block space-y-1.5">
              <span className="font-medium">Password</span>
              <Input
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                minLength={mode === 'login' ? undefined : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          ) : null}
          {error ? (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-meta text-destructive"
            >
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="rounded-md border border-border bg-muted p-3 text-meta">
              {notice}
            </p>
          ) : null}
          <Button type="submit" className="w-full" disabled={isLoading} aria-busy={isLoading}>
            {isLoading ? <BrandMark className="size-4" loading /> : null}
            {isLoading ? 'Please wait…' : submitText}
          </Button>
        </form>
        {mode === 'verify' ? (
          <Button variant="ghost" className="mt-2 w-full" disabled={isLoading} onClick={resend}>
            Resend code
          </Button>
        ) : null}
        {isEntry ? (
          <div className="mt-4 space-y-3">
            <Button
              variant="outline"
              className="w-full"
              disabled={isLoading}
              onClick={() => social('google')}
            >
              Continue with Google
            </Button>
            {process.env.NEXT_PUBLIC_NEON_AUTH_GITHUB_ENABLED === 'true' ? (
              <Button
                variant="outline"
                className="w-full"
                disabled={isLoading}
                onClick={() => social('github')}
              >
                Continue with GitHub
              </Button>
            ) : null}
            <p className="text-center text-meta text-muted-foreground">
              {mode === 'login' ? 'New to CoachXYZ? ' : 'Already have an account? '}
              <Link
                className="font-medium text-foreground underline underline-offset-4"
                href={`/auth/${mode === 'login' ? 'signup' : 'login'}?returnTo=${encodeURIComponent(returnTo)}`}
              >
                {mode === 'login' ? 'Create an account' : 'Log in'}
              </Link>
            </p>
            {mode === 'login' ? (
              <p className="text-center text-meta">
                <Link className="text-link" href="/auth/forgot-password">
                  Forgot your password?
                </Link>
              </p>
            ) : null}
          </div>
        ) : null}
        {mode !== 'logout' && !isEntry ? (
          <p className="mt-4 text-center text-meta">
            <Link
              className="text-link"
              href={`/auth/login?returnTo=${encodeURIComponent(returnTo)}`}
            >
              Back to log in
            </Link>
          </p>
        ) : null}
        {mode === 'signup' ? (
          <p className="mt-5 text-center text-label text-muted-foreground">
            By continuing you agree to our{' '}
            <Link href="/terms" className="text-link">
              Terms
            </Link>{' '}
            and{' '}
            <Link href="/privacy" className="text-link">
              Privacy Policy
            </Link>
            .
          </p>
        ) : null}
      </div>
    </main>
  )
}
