import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { getSession } from '@/lib/session'
import { getOrgContext } from '@/lib/serverData'
import { changePasswordUrl } from '@/lib/authUrls'
import { unstable_noStore as noStore } from 'next/cache'
import SettingsClient, { type SettingsIdentity } from '@/components/org/SettingsClient'

export const metadata: Metadata = {
  title: 'Settings | CoachXYZ',
  description: 'Manage your profile, security, members, and records.',
}

/**
 * Use the selected membership to choose the appropriate settings variant.
 * The dashboard layout already resolves this same cached org context.
 */
export default async function SettingsPage() {
  noStore()
  const [session, org] = await Promise.all([getSession(), getOrgContext()])
  if (!session) redirect('/auth/login')

  const identity: SettingsIdentity = {
    sub: session.user.sub,
    name: session.user.name ?? null,
    email: session.user.email ?? null,
    picture: session.user.picture ?? null,
    nickname: session.user.nickname ?? null,
    emailVerified: Boolean(session.user.email_verified),
  }

  return (
    <SettingsClient
      variant={org.role === 'player' ? 'player' : 'dashboard'}
      identity={identity}
      passwordUrl={changePasswordUrl()}
    />
  )
}
