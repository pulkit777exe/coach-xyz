import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { ensureInitialized, withHistoryStoreOrThrow } from '../src/lib/historyStore'
import { upsertUser, getUserByAuth0Id } from '../src/lib/users'
import { listMembershipsForUser, removeOrgMember, listOrgMembers } from '../src/lib/orgMembers'
import orgRoute from '../src/routes/org'
import { mintInvite, acceptInvite } from '../src/lib/invites'
import { getLinkedPlayer } from '../src/lib/orgRoster'

describe.skipIf(process.env.RUN_ACADEMY_DB_TESTS !== '1')(
  'account bootstrap and workspace settings',
  () => {
    beforeAll(ensureInitialized, 30_000)

    test('concurrent verified identities synchronize safely and unverified collisions stay isolated', async () => {
      const id = randomUUID()
      const primary = 'auth0|legacy-owner-' + id
      const alias = 'neon|managed-' + id
      const unverified = 'neon|unverified-' + id
      const email = id + '@example.com'
      const first = await Promise.all([
        upsertUser({ sub: primary, email, email_verified: true }),
        upsertUser({ sub: primary, email, email_verified: true }),
      ])
      expect(first[0]?.id).toBe(first[1]?.id)
      const linked = await upsertUser({
        sub: alias,
        email: email.toUpperCase(),
        email_verified: true,
      })
      expect(linked?.auth0_id).toBe(primary)
      const independent = await upsertUser({
        sub: unverified,
        email,
        email_verified: false,
        name: 'Other',
      })
      expect(independent?.auth0_id).toBe(unverified)
      expect((await getUserByAuth0Id(alias))?.auth0_id).toBe(primary)
      expect((await getUserByAuth0Id(primary))?.name).not.toBe('Other')

      await upsertUser({ sub: primary, name: primary, email, email_verified: true })
      expect((await listMembershipsForUser(primary))[0]?.display_name).toBe('Personal workspace')

      const originalToken = process.env.SERVICE_TOKEN
      process.env.SERVICE_TOKEN = 'fixture-account-test'
      try {
        const app = new Elysia().use(orgRoute)
        const call = (caller: string, name: string) =>
          app.handle(
            new Request('http://localhost/api/org/' + encodeURIComponent(primary) + '/settings', {
              method: 'PATCH',
              headers: {
                'content-type': 'application/json',
                'x-service-token': 'fixture-account-test',
                'x-verified-auth0-id': caller,
              },
              body: JSON.stringify({ name }),
            }),
          )
        expect((await call(unverified, 'Wrong')).status).toBe(403)
        const result = await call(alias, 'New Academy')
        expect(result.status).toBe(200)
        expect((await listMembershipsForUser(primary))[0]?.display_name).toBe('New Academy')
        expect((await call(primary, ' '.repeat(3))).status).toBe(400)
      } finally {
        if (originalToken === undefined) delete process.env.SERVICE_TOKEN
        else process.env.SERVICE_TOKEN = originalToken
      }
    })
    test('invite identity is verified and multi-academy player access follows the selected roster', async () => {
      const id = randomUUID()
      const player = 'fixture|player-' + id
      const outsider = 'fixture|outsider-' + id
      const email = id + '@example.com'
      const orgs = ['fixture|first-' + id, 'fixture|second-' + id]
      await upsertUser({ sub: player, email, email_verified: true })
      await upsertUser({ sub: outsider, email: 'other-' + email, email_verified: true })
      for (const org of orgs) {
        await withHistoryStoreOrThrow(async (db) => {
          await db`insert into students (auth0_id, full_name, email) values (${org}, 'Fixture player', ${email})`
        })
        const minted = await mintInvite(org, org, { email, role: 'player' })
        if (!minted) throw new Error('Invitation fixture failed')
        expect((await acceptInvite(minted.token, outsider)).ok).toBe(false)
        expect((await acceptInvite(minted.token, player)).ok).toBe(true)
        expect((await acceptInvite(minted.token, player)).ok).toBe(false)
      }
      expect(await getLinkedPlayer(player)).toBeNull()
      for (const org of orgs) {
        expect((await getLinkedPlayer(player, org))?.coachAuth0Id).toBe(org)
      }
      const member = (await listOrgMembers(orgs[0]!)).find((row) => row.member_auth0_id === player)
      if (!member) throw new Error('Missing membership fixture')
      await removeOrgMember(orgs[0]!, member.id)
      expect((await getLinkedPlayer(player))?.coachAuth0Id).toBe(orgs[1])
    })
  },
)
