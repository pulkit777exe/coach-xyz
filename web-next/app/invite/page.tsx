import type { Metadata } from 'next'
import { Suspense } from 'react'
import { getSession } from '@/lib/session'
import { getUserProfile } from '@/lib/serverData'
import AcceptInviteClient from '@/components/AcceptInviteClient'

export const metadata: Metadata = {
  title: 'Accept Invitation | CoachXYZ',
  description: 'Join your organization with a single-use invite link.',
}

export default async function InvitePage() {
  const session = await getSession()
  if (session) await getUserProfile(session.user.sub)
  return (
    <main id="main" tabIndex={-1}>
      <Suspense>
        <AcceptInviteClient />
      </Suspense>
    </main>
  )
}
