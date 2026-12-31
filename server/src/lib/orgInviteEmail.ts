import { envString } from './env'
import { logEvent } from './log'
import { emailConfigured, inviteEmail, sendEmail } from './mailer'
import { checkEmailLimit } from './ratelimit'
import { getUserByAuth0Id } from './users'

export type InviteDelivery = 'sent' | 'not_configured' | 'rate_limited' | 'failed'

/** Membership creation and mail delivery have separate outcomes. The invitation
 * remains usable if the provider is unavailable or the daily mail budget is spent. */
export async function deliverOrgInvite(
  orgId: string,
  recipient: string,
  token?: string,
): Promise<InviteDelivery> {
  if (!emailConfigured()) return 'not_configured'
  try {
    if (!(await checkEmailLimit(orgId)).allowed) return 'rate_limited'
    const owner = await getUserByAuth0Id(orgId)
    const coach = owner?.name ?? 'Your coach'
    const name = owner?.nickname || owner?.name
    const team = name ? `${name}’s team` : 'Your team'
    const url = new URL(
      token ? '/invite' : '/auth/signup',
      envString('FRONTEND_URL', 'http://localhost:3000'),
    )
    if (token) url.searchParams.set('token', token)
    await sendEmail({ to: recipient, ...inviteEmail(coach, team, url.toString(), 'member') })
    return 'sent'
  } catch {
    logEvent('warn', 'org_invite_email_failed', {})
    return 'failed'
  }
}
