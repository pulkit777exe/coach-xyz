import { afterAll, describe, expect, test } from 'bun:test'

// ── Chat messages store integration (requires DATABASE_URL) ────────────────
// Proves the conversation merge: capability + library chat surfaces share
// one Postgres home keyed by (server_job_id, auth0_id), with the anonymous
// sentinel for bearer jobs. Skipped without a DB, keeping CI green.

const hasDb = Boolean(process.env.DATABASE_URL)

const tag = `chatmerge-${Math.random().toString(36).slice(2, 8)}`
const serverJobId = `srv-${tag}`
const owner = `test|${tag}`

async function cleanup(): Promise<void> {
  const { withHistoryStore } = await import('../src/lib/historyStore')
  await withHistoryStore(async (db) => {
    await db`delete from chat_messages where server_job_id = ${serverJobId};`
  }).catch(() => null)
}

afterAll(cleanup)

;(hasDb ? describe : describe.skip)('chat messages merge', () => {
  test('owner and anonymous keys round-trip through Postgres with the wire shape', async () => {
    const {
      ANONYMOUS_AUTH0_ID,
      deleteChatMessages,
      getChatMessages,
      saveChatMessage,
      toChatMessage,
    } = await import('../src/lib/chatMessages')

    try {
      await saveChatMessage({
        serverJobId,
        auth0Id: owner,
        role: 'user',
        content: 'hello',
      })
      await saveChatMessage({
        serverJobId,
        auth0Id: owner,
        role: 'assistant',
        content: 'hi',
        timestampRefs: [12.5],
        eventRefs: [],
      })
      await saveChatMessage({
        serverJobId,
        auth0Id: ANONYMOUS_AUTH0_ID,
        role: 'user',
        content: 'anon hello',
      })

      const owned = await getChatMessages(serverJobId, owner)
      expect(owned.map((m) => m.role)).toEqual(['user', 'assistant'])
      const wire = owned.map(toChatMessage)
      expect(wire[1]).toMatchObject({
        content: 'hi',
        timestamp_refs: [12.5],
        event_refs: [],
      })
      expect(typeof wire[0]?.created_at).toBe('number')

      // Owner and anonymous scopes never mix.
      const anon = await getChatMessages(serverJobId, ANONYMOUS_AUTH0_ID)
      expect(anon.map((m) => m.content)).toEqual(['anon hello'])
      expect(await getChatMessages(serverJobId, `test|other-${tag}`)).toEqual([])

      // Deletion is owner-scoped: clearing owner keeps anonymous rows intact.
      expect(await deleteChatMessages(serverJobId, owner)).toBe(2)
      expect(await getChatMessages(serverJobId, owner)).toEqual([])
      expect(await getChatMessages(serverJobId, ANONYMOUS_AUTH0_ID)).toHaveLength(1)
    } finally {
      await cleanup()
    }
  }, 30_000)

  test('getChatMessagesPage returns paged messages with total/hasMore', async () => {
    const { deleteChatMessages, getChatMessagesPage, saveChatMessage } =
      await import('../src/lib/chatMessages')
    const pageJobId = `${serverJobId}-page`
    const pageOwner = `${owner}-page`
    try {
      for (let i = 0; i < 3; i++) {
        await saveChatMessage({
          serverJobId: pageJobId,
          auth0Id: pageOwner,
          role: i % 2 === 0 ? 'user' : 'assistant',
          content: `msg-${i}`,
        })
      }
      const first = await getChatMessagesPage(pageJobId, pageOwner, { limit: 2, offset: 0 })
      expect(first.total).toBe(3)
      expect(first.hasMore).toBe(true)
      expect(first.messages.map((m) => m.content)).toEqual(['msg-0', 'msg-1'])

      const second = await getChatMessagesPage(pageJobId, pageOwner, { limit: 2, offset: 2 })
      expect(second.total).toBe(3)
      expect(second.hasMore).toBe(false)
      expect(second.messages.map((m) => m.content)).toEqual(['msg-2'])

      await deleteChatMessages(pageJobId, pageOwner)
    } finally {
      const { withHistoryStore } = await import('../src/lib/historyStore')
      await withHistoryStore(async (db) => {
        await db`delete from chat_messages where server_job_id = ${pageJobId};`
      }).catch(() => null)
    }
  }, 30_000)
})
