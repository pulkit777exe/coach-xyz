import { withHistoryStore } from './historyStore'
export type ChatMessageRecord = {
  id: string
  server_job_id: string
  auth0_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp_refs: number[] | null
  event_refs: number[] | null
  created_at: string | number | Date
}

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp_refs?: number[]
  event_refs?: number[]
  created_at: number
}

/**
 * Owner key for bearer (anonymous) capability chats. The chat_messages
 * auth0_id column is NOT NULL, so anonymous conversations persist under
 * this sentinel — always combined with the server_job_id filter (and the
 * job-level access check upstream), so jobs never leak across bearers.
 */
export const ANONYMOUS_AUTH0_ID = 'anonymous'

/** Default/max page bounds for GET /api/conversation/:jobId?limit=&offset=. */
export const DEFAULT_CHAT_PAGE_LIMIT = 100
export const MAX_CHAT_PAGE_LIMIT = 200

/** Bun returns jsonb columns as text — parse defensively to number arrays. */
const parseRefs = (value: unknown): number[] | undefined => {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? (() => {
          try {
            return JSON.parse(value) as unknown
          } catch {
            return null
          }
        })()
      : null
  if (!Array.isArray(list)) return undefined
  return list.filter((n): n is number => typeof n === 'number')
}

const toEpochSeconds = (value: string | number | Date): number => {
  if (typeof value === 'string') return new Date(value).getTime() / 1000
  if (value instanceof Date) return value.getTime() / 1000
  return value
}

/** Row → wire shape (epoch-seconds created_at, matching the web ChatMessage). */
export const toChatMessage = (m: ChatMessageRecord): ChatMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  timestamp_refs: parseRefs(m.timestamp_refs),
  event_refs: parseRefs(m.event_refs),
  created_at: toEpochSeconds(m.created_at),
})

export const saveChatMessage = async (msg: {
  serverJobId: string
  auth0Id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestampRefs?: number[]
  eventRefs?: number[]
}): Promise<ChatMessageRecord | null> => {
  return withHistoryStore(async (db) => {
    const rows = await db<ChatMessageRecord[]>`
      insert into chat_messages (server_job_id, auth0_id, role, content, timestamp_refs, event_refs)
      values (
        ${msg.serverJobId},
        ${msg.auth0Id},
        ${msg.role},
        ${msg.content},
        ${msg.timestampRefs ? JSON.stringify(msg.timestampRefs) : null}::text::jsonb,
        ${msg.eventRefs ? JSON.stringify(msg.eventRefs) : null}::text::jsonb
      )
      returning *;
    `
    return rows?.[0] ?? null
  })
}

/**
 * Delete one owner's conversation for a job. Scoped by (server_job_id,
 * auth0_id) so a coach clearing their own chat never touches another
 * caller's rows. Returns the number of removed messages.
 */
export const deleteChatMessages = async (serverJobId: string, auth0Id: string): Promise<number> => {
  return (
    (await withHistoryStore(async (db) => {
      const rows = await db<{ id: string }[]>`
        delete from chat_messages
        where server_job_id = ${serverJobId}
          and auth0_id = ${auth0Id}
        returning id;
      `
      return rows?.length ?? 0
    })) ?? 0
  )
}

export const getChatMessages = async (
  serverJobId: string,
  auth0Id: string,
): Promise<ChatMessageRecord[]> => {
  return (
    (await withHistoryStore(async (db) => {
      const rows = await db<ChatMessageRecord[]>`
      select * from chat_messages
      where server_job_id = ${serverJobId}
        and auth0_id = ${auth0Id}
      order by created_at asc;
    `
      return rows ?? []
    })) ?? []
  )
}

export const getChatMessagesPage = async (
  serverJobId: string,
  auth0Id: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ messages: ChatMessageRecord[]; total: number; hasMore: boolean }> => {
  const limit = Math.max(
    1,
    Math.min(Math.floor(opts.limit ?? DEFAULT_CHAT_PAGE_LIMIT), MAX_CHAT_PAGE_LIMIT),
  )
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  return (
    (await withHistoryStore(async (db) => {
      const [countRow] = await db<{ count: number | string }[]>`
        select count(*)::int as count
        from chat_messages
        where server_job_id = ${serverJobId}
          and auth0_id = ${auth0Id};
      `
      const total = Number(countRow?.count ?? 0)
      const rows = await db<ChatMessageRecord[]>`
        select * from chat_messages
        where server_job_id = ${serverJobId}
          and auth0_id = ${auth0Id}
        order by created_at asc
        limit ${limit}
        offset ${offset};
      `
      const messages = rows ?? []
      return { messages, total, hasMore: offset + messages.length < total }
    })) ?? { messages: [], total: 0, hasMore: false }
  )
}
