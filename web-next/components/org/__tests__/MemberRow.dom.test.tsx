// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import MemberRow from '@/components/org/MemberRow'
import type { OrgMember } from '@/lib/members'

const member: OrgMember = {
  id: 'm1',
  member_auth0_id: 'auth0|1',
  member_email: 'coach@example.com',
  role: 'head_coach',
  status: 'active',
  display_name: 'Alex Coach',
  picture: null,
  created_at: '2026-01-01T00:00:00Z',
}

describe('MemberRow', () => {
  test('renders member name, email, and role label', () => {
    const html = renderToStaticMarkup(
      <ul>
        <MemberRow member={member} />
      </ul>,
    )
    expect(html).toContain('Alex Coach')
    expect(html).toContain('coach@example.com')
    expect(html).toContain('Head Coach')
  })

  test('falls back when email is missing', () => {
    const html = renderToStaticMarkup(
      <ul>
        <MemberRow member={{ ...member, member_email: null, display_name: 'No Email Member' }} />
      </ul>,
    )
    expect(html).toContain('No Email Member')
    expect(html).toContain('No email on file')
  })
})
