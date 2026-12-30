import { notFound, redirect } from 'next/navigation'
import AuthForm, { type AuthMode } from '@/components/AuthForm'
import { getSession } from '@/lib/session'
import { safeAuthReturnTo } from '@/lib/authIdentity'

const modes = new Set<string>([
  'login',
  'signup',
  'verify',
  'forgot-password',
  'reset-password',
  'logout',
])

export default async function AuthPage({
  params,
  searchParams,
}: {
  params: Promise<{ flow: string }>
  searchParams: Promise<{
    returnTo?: string
    redirectTo?: string
    screen_hint?: string
    email?: string
  }>
}) {
  const [{ flow }, query, session] = await Promise.all([params, searchParams, getSession()])
  const mode =
    flow === 'sign-in'
      ? 'login'
      : flow === 'sign-up' || query.screen_hint === 'signup'
        ? 'signup'
        : flow === 'verify-email'
          ? 'verify'
          : flow
  if (!modes.has(mode)) notFound()
  const returnTo = safeAuthReturnTo(query.returnTo ?? query.redirectTo)
  if (session && (mode === 'login' || mode === 'signup')) redirect(returnTo)
  return (
    <AuthForm
      initialMode={mode as AuthMode}
      returnTo={returnTo}
      initialEmail={typeof query.email === 'string' ? query.email : ''}
    />
  )
}
