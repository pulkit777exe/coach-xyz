import type { ChatMessage } from '@/types'

import { getAttributionToken } from './data/attribution'
import { mutateJson, queryJson, streamJson, withTimeout } from './data/client'
import { authUserUrl, capabilityUrl } from './data/transport'

// ── Chat client ────────────────────────────────────────────────────────────
// Entity facade over the data core for live + persisted conversation.

// ── Chat API ─────────────────────────────────────────────────────────────────

export type { ChatMessage } from '@/types'

export type StreamEvent =
  | { type: 'token'; text: string }
  | { type: 'done'; text: string; timestamp_refs: number[]; event_refs: number[] }
  | { type: 'error'; message: string }

/**
 * Stream a chat message via SSE. Yields parsed StreamEvents as they arrive.
 * Pass an AbortSignal to cancel the stream on unmount or user action.
 */
export async function* sendChatMessageStream(
  jobId: string,
  message: string,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const attribution = await getAttributionToken().catch(() => null)
  yield* streamJson<StreamEvent>(
    capabilityUrl('/api/chat/stream'),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(attribution ? { 'x-attribution': attribution } : {}),
      },
      body: JSON.stringify({ job_id: jobId, message }),
      signal,
    },
    { failureCode: 'CHAT_FAILED', failureMessage: 'Chat request failed.', idleMs: 180_000 },
  )
}

export async function getConversation(
  jobId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<ChatMessagesPage> {
  return withTimeout(10_000, async (signal) => {
    const attribution = await getAttributionToken().catch(() => null)
    const params = new URLSearchParams()
    if (opts.limit !== undefined) params.set('limit', String(opts.limit))
    if (opts.offset !== undefined) params.set('offset', String(opts.offset))
    const qs = params.toString()
    return queryJson<ChatMessagesPage>(
      capabilityUrl(`/api/conversation/${jobId}${qs ? `?${qs}` : ''}`),
      {
        signal,
        headers: attribution ? { 'x-attribution': attribution } : {},
      },
    )
  })
}

export async function clearConversation(jobId: string): Promise<{ deleted: number }> {
  return withTimeout(10_000, async (signal) => {
    const attribution = await getAttributionToken().catch(() => null)
    return mutateJson<{ deleted: number }>(
      capabilityUrl(`/api/conversation/${jobId}`),
      'DELETE',
      undefined,
      { signal, headers: attribution ? { 'x-attribution': attribution } : {} },
    )
  })
}

export type ChatMessagesPage = { messages: ChatMessage[]; total?: number; hasMore?: boolean }

export const getHistoryChatMessages = async (
  auth0Id: string,
  jobId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<ChatMessagesPage> => {
  const params = new URLSearchParams()
  if (opts.limit !== undefined) params.set('limit', String(opts.limit))
  if (opts.offset !== undefined) params.set('offset', String(opts.offset))
  const qs = params.toString()
  return queryJson<ChatMessagesPage>(
    authUserUrl(auth0Id, `/analyses/${encodeURIComponent(jobId)}/chat${qs ? `?${qs}` : ''}`),
  )
}

export const sendHistoryChatMessage = async (
  auth0Id: string,
  jobId: string,
  message: string,
): Promise<{ message: string; role: string }> => {
  return mutateJson<{ message: string; role: string }>(
    authUserUrl(auth0Id, `/analyses/${encodeURIComponent(jobId)}/chat`),
    'POST',
    { message },
  )
}

export const clearHistoryChatMessages = async (
  auth0Id: string,
  jobId: string,
): Promise<{ deleted: number }> => {
  return mutateJson<{ deleted: number }>(
    authUserUrl(auth0Id, `/analyses/${encodeURIComponent(jobId)}/chat`),
    'DELETE',
  )
}
