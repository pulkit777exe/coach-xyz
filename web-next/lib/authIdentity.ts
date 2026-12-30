/** Existing application ownership keys are preserved; the new issuer has a distinct namespace. */
export function managedUserIdentity(user: {
  id: string
  email: string
  emailVerified: boolean
  name?: string | null
  image?: string | null
}) {
  if (!user.id || !user.email || user.emailVerified !== true) return null
  return {
    sub: `neon|${user.id}`,
    email: user.email,
    name: user.name ?? undefined,
    nickname: undefined as string | undefined,
    picture: user.image ?? undefined,
    email_verified: true,
  }
}

export function safeAuthReturnTo(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\\r\n]/.test(value)
  )
    return '/dashboard'
  try {
    const parsed = new URL(value, 'https://coachxyz.invalid')
    if (parsed.origin !== 'https://coachxyz.invalid' || parsed.pathname.startsWith('//'))
      return '/dashboard'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/dashboard'
  }
}
