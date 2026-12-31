import { Elysia } from 'elysia'

import { badRequest, buildError } from '../lib/errors'
import {
  capabilityLimitKey,
  gateRateLimit,
  resolveJobRoute as defaultResolveJobRoute,
  type CapabilitySet,
} from '../lib/capability'
import { checkChatLimit as defaultCheckChatLimit } from '../lib/ratelimit'
import {
  ANONYMOUS_AUTH0_ID,
  deleteChatMessages as defaultDeleteChatMessages,
  getChatMessages as defaultGetChatMessages,
  getChatMessagesPage as defaultGetChatMessagesPage,
  saveChatMessage as defaultSaveChatMessage,
  toChatMessage,
} from '../lib/chatMessages'
import {
  ENGINE_URL,
  engineServiceHeaders,
  requestIdFrom,
  withTimeout as defaultWithTimeout,
} from '../lib/engine'
import { resolveJobCaller } from '../lib/jobAccess'
import { runChatTurn as defaultRunChatTurn } from '../lib/chatTurn'
import { createSseJsonParser } from '../lib/sse'

/**
 * Resolve the engine job ID and conversation history for a given server job.
 * Shared between /api/chat and /api/chat/stream: job lookup + access via the
 * capability kernel, history shaped for the engine here.
 */

/** Max user message length — bounds stored rows and per-turn engine spend. */
export const MAX_CHAT_MESSAGE_CHARS = 4000
/** Recent messages replayed to the engine per turn (full history stays readable via GET). */
export const MAX_ENGINE_HISTORY_MESSAGES = 40

export type ValidChatMessage = { ok: true; text: string } | { ok: false; message: string }

/** Pure validation for chat input: required, and capped against DB bloat. */
export const validateChatMessage = (message: unknown): ValidChatMessage => {
  if (typeof message !== 'string' || !message.trim()) {
    return { ok: false, message: 'message is required.' }
  }
  if (message.trim().length > MAX_CHAT_MESSAGE_CHARS) {
    return {
      ok: false,
      message: `message must be under ${MAX_CHAT_MESSAGE_CHARS} characters.`,
    }
  }
  return { ok: true, text: message.trim() }
}

export type ChatStreamCompletion = {
  complete: boolean
  fullText: string
  timestampRefs: number[]
  eventRefs: number[]
}

/**
 * Consume the engine-side copy of a chat SSE stream. The stream is parsed
 * incrementally so chunk boundaries never drop or corrupt the terminal
 * `done` event. The first terminal event wins; later duplicates are ignored.
 * Any read failure clears `complete` so callers persist the user turn only.
 */
export const readChatStream = async (
  stream: ReadableStream<Uint8Array>,
): Promise<ChatStreamCompletion> => {
  const result: ChatStreamCompletion = {
    complete: false,
    fullText: '',
    timestampRefs: [],
    eventRefs: [],
  }
  let sawDone = false
  const parser = createSseJsonParser((raw) => {
    if (!raw || typeof raw !== 'object' || sawDone) return
    const event = raw as Record<string, unknown>
    if (event.type !== 'done') return
    sawDone = true
    result.complete = true
    result.fullText = typeof event.text === 'string' ? event.text : ''
    result.timestampRefs = Array.isArray(event.timestamp_refs)
      ? event.timestamp_refs.filter((value): value is number => typeof value === 'number')
      : []
    // Preserve the engine's array verbatim (matching the pre-buffer contract);
    // storage/read typing owns array normalization.
    result.eventRefs = Array.isArray(event.event_refs) ? (event.event_refs as number[]) : []
  })

  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) parser.push(value)
    }
    parser.flush()
    return result
  } catch (error) {
    result.complete = false
    throw error
  } finally {
    reader.releaseLock()
  }
}

/**
 * Consume one engine-side copy of a chat SSE stream and persist the exchange:
 * the user turn is always saved, the assistant turn only after a clean stream
 * that delivered a `done` event with non-empty text. Persistence errors are
 * logged without leaking into the client stream.
 */
export const persistChatStream = async (input: {
  stream: ReadableStream<Uint8Array>
  saveChatMessage: typeof defaultSaveChatMessage
  serverJobId: string
  ownerKey: string
  userMessage: string
}): Promise<ChatStreamCompletion> => {
  const { stream, saveChatMessage, serverJobId, ownerKey, userMessage } = input
  let completion: ChatStreamCompletion = {
    complete: false,
    fullText: '',
    timestampRefs: [],
    eventRefs: [],
  }
  try {
    completion = await readChatStream(stream)
  } catch (err) {
    console.error(
      JSON.stringify({
        type: 'chat_stream_parse_error',
        message: err instanceof Error ? err.message : 'unknown',
        timestamp: new Date().toISOString(),
      }),
    )
  }

  try {
    // Always save the user message, even if parsing/streaming failed.
    await saveChatMessage({
      serverJobId,
      auth0Id: ownerKey,
      role: 'user',
      content: userMessage,
    })
    // Save assistant reply only after a clean stream with one done event.
    if (completion.complete && completion.fullText) {
      await saveChatMessage({
        serverJobId,
        auth0Id: ownerKey,
        role: 'assistant',
        content: completion.fullText,
        timestampRefs: completion.timestampRefs,
        eventRefs: completion.eventRefs,
      })
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        type: 'chat_stream_save_error',
        message: err instanceof Error ? err.message : 'unknown',
        timestamp: new Date().toISOString(),
      }),
    )
  }
  return completion
}

export type ChatRouteDeps = {
  resolveJobRoute?: typeof defaultResolveJobRoute
  deleteChatMessages?: typeof defaultDeleteChatMessages
  getChatMessages?: typeof defaultGetChatMessages
  getChatMessagesPage?: typeof defaultGetChatMessagesPage
  saveChatMessage?: typeof defaultSaveChatMessage
  checkChatLimit?: typeof defaultCheckChatLimit
  withTimeout?: typeof defaultWithTimeout
  runChatTurn?: typeof defaultRunChatTurn
}

/**
 * Owner key for capability chat storage. Authenticated callers use their
 * verified auth0Id consistently (even on anonymous/bearer jobs where job
 * access returns no callerSub). Truly anonymous callers use the sentinel.
 */
const resolveOwnerKey = (callerSub: string | null, request: Request): string =>
  callerSub ?? resolveJobCaller(request) ?? ANONYMOUS_AUTH0_ID

export const chatRoute = (deps: ChatRouteDeps = {}) => {
  const resolveJobRoute = deps.resolveJobRoute ?? defaultResolveJobRoute
  const deleteChatMessages = deps.deleteChatMessages ?? defaultDeleteChatMessages
  const getChatMessages = deps.getChatMessages ?? defaultGetChatMessages
  const getChatMessagesPage = deps.getChatMessagesPage ?? defaultGetChatMessagesPage
  const saveChatMessage = deps.saveChatMessage ?? defaultSaveChatMessage
  const checkChatLimit = deps.checkChatLimit ?? defaultCheckChatLimit
  const withTimeout = deps.withTimeout ?? defaultWithTimeout
  const runChatTurn = deps.runChatTurn ?? defaultRunChatTurn

  async function resolveChatContext(
    jobId: string,
    request: Request,
    set: { status?: number | string },
  ) {
    const resolved = await resolveJobRoute(jobId, request, set)
    if (!resolved.ok) return { error: resolved.body as unknown, status: resolved.status }

    // One conversation per (job, owner) in Postgres: the verified sub when
    // present, the anonymous sentinel only for truly anonymous callers.
    const ownerKey = resolveOwnerKey(resolved.callerSub, request)
    const history = await getChatMessages(jobId, ownerKey)
    // Window the engine replay: unbounded history re-sent every turn is a
    // spend amplifier (paid Gemini input) and grows with the conversation.
    const historyForEngine = history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-MAX_ENGINE_HISTORY_MESSAGES)
      .map((m) => ({ role: m.role, content: m.content }))

    return { engineJobId: resolved.serverJob.engine_job_id, historyForEngine, ownerKey }
  }

  /** Rate-limit gate: verified sub when present (per-account Gemini spend). */
  async function checkChatRateLimit(
    request: Request,
    set: CapabilitySet,
  ): Promise<ReturnType<typeof buildError> | null> {
    const gate = await gateRateLimit(request, set, {
      check: () => checkChatLimit(capabilityLimitKey(request)),
      deniedMessage: 'Too many chat requests. Try again later.',
      emitRemaining: false,
    })
    if (gate.proceed) return null
    set.status = gate.status
    return gate.body as ReturnType<typeof buildError>
  }

  return (
    new Elysia()
      // Send a chat message and get AI reply (non-streaming)
      .post('/api/chat', async ({ body, request, set }) => {
        const { job_id, message } = body as { job_id?: string; message?: string }

        if (!job_id) {
          return badRequest(set, 'job_id is required.')
        }
        const valid = validateChatMessage(message)
        if (!valid.ok) {
          return badRequest(set, valid.message)
        }
        const chatMessage = valid.text

        const limited = await checkChatRateLimit(request, set)
        if (limited) return limited

        const ctx = await resolveChatContext(job_id, request, set)
        if ('error' in ctx) {
          return ctx.error
        }
        const { engineJobId, historyForEngine, ownerKey } = ctx

        try {
          // Shared turn logic with the library chat surface: same engine
          // request/fallback path (chatTurn) so capability chat does not bypass it.
          const result = await runChatTurn({
            message: chatMessage,
            summary: null,
            engineJobId,
            conversationHistory: historyForEngine,
            // No summary available on the capability surface: do not fabricate a
            // system prompt; preserve the engine's own context behavior.
            systemPrompt: null,
            requestId: requestIdFrom(request),
          })

          await saveChatMessage({
            serverJobId: job_id,
            auth0Id: ownerKey,
            role: 'user',
            content: chatMessage,
          })
          await saveChatMessage({
            serverJobId: job_id,
            auth0Id: ownerKey,
            role: 'assistant',
            content: result.reply,
            timestampRefs: result.timestampRefs.length ? result.timestampRefs : undefined,
            eventRefs: result.eventRefs.length ? result.eventRefs : undefined,
          })

          set.status = 200
          return {
            reply: result.reply,
            timestamp_refs: result.timestampRefs,
            event_refs: result.eventRefs,
          }
        } catch (error) {
          const isTimeout = error instanceof DOMException && error.name === 'AbortError'
          const isConnectivity = error instanceof TypeError || isTimeout

          if (isConnectivity) {
            set.status = 502
            return buildError(
              'ENGINE_UNAVAILABLE',
              'Analysis engine is temporarily unavailable. Please try again.',
              true,
            )
          }

          console.error(
            JSON.stringify({
              type: 'chat_proxy_error',
              message: error instanceof Error ? error.message : 'unknown',
              timestamp: new Date().toISOString(),
            }),
          )
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Chat service error.', true)
        }
      })

      // Streaming chat — proxies SSE from engine to frontend
      .post('/api/chat/stream', async ({ body, request, set }) => {
        const { job_id, message } = body as { job_id?: string; message?: string }

        if (!job_id) {
          return badRequest(set, 'job_id is required.')
        }
        const valid = validateChatMessage(message)
        if (!valid.ok) {
          return badRequest(set, valid.message)
        }
        const chatMessage = valid.text

        const limited = await checkChatRateLimit(request, set)
        if (limited) return limited

        const ctx = await resolveChatContext(job_id, request, set)
        if ('error' in ctx) {
          return ctx.error
        }
        const { engineJobId, historyForEngine, ownerKey } = ctx

        try {
          const engineRes = await withTimeout(
            `${ENGINE_URL}/chat/stream`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...engineServiceHeaders(requestIdFrom(request)),
              },
              body: JSON.stringify({
                job_id: engineJobId,
                message: chatMessage,
                conversation_history: historyForEngine,
              }),
            },
            120_000,
          )

          if (!engineRes.ok) {
            const errBody = (await engineRes.json().catch(() => ({}))) as Record<string, unknown>
            const code = (errBody.code as string) ?? 'CHAT_FAILED'
            const msg = (errBody.message as string) ?? 'AI service error.'
            set.status = engineRes.status >= 400 && engineRes.status < 500 ? engineRes.status : 502
            return buildError(code, msg, engineRes.status >= 500)
          }

          // Tee the stream: one copy goes to the client, we parse the other
          // to save messages once the stream completes
          const [clientStream, parseStream] = (engineRes.body as ReadableStream).tee()

          // Background: consume parseStream to save conversation on completion.
          // Always saves the user message; saves assistant message only if
          // the stream completed successfully with a "done" event.
          void persistChatStream({
            stream: parseStream,
            saveChatMessage,
            serverJobId: job_id,
            ownerKey,
            userMessage: chatMessage,
          })

          // Return the stream directly to the client
          return new Response(clientStream, {
            headers: {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            },
          })
        } catch (error) {
          const isTimeout = error instanceof DOMException && error.name === 'AbortError'
          const isConnectivity = error instanceof TypeError || isTimeout

          if (isConnectivity) {
            set.status = 502
            return buildError(
              'ENGINE_UNAVAILABLE',
              'Analysis engine is temporarily unavailable. Please try again.',
              true,
            )
          }

          console.error(
            JSON.stringify({
              type: 'chat_stream_proxy_error',
              message: error instanceof Error ? error.message : 'unknown',
              timestamp: new Date().toISOString(),
            }),
          )
          set.status = 500
          return buildError('INTERNAL_ERROR', 'Chat service error.', true)
        }
      })

      // Load conversation history for a job
      .get('/api/conversation/:jobId', async ({ params, query, request, set }) => {
        const resolved = await resolveJobRoute(params.jobId, request, set)
        if (!resolved.ok) {
          return resolved.body
        }
        const ownerKey = resolveOwnerKey(resolved.callerSub, request)
        const limitRaw = (query as Record<string, string | undefined> | undefined)?.limit
        const offsetRaw = (query as Record<string, string | undefined> | undefined)?.offset
        const hasPaging = limitRaw !== undefined || offsetRaw !== undefined
        if (hasPaging) {
          const limit = limitRaw !== undefined ? Number(limitRaw) : undefined
          const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined
          const page = await getChatMessagesPage(params.jobId, ownerKey, {
            limit: Number.isFinite(limit) ? limit : undefined,
            offset: Number.isFinite(offset) ? offset : undefined,
          })
          set.status = 200
          return {
            messages: page.messages.map(toChatMessage),
            total: page.total,
            hasMore: page.hasMore,
          }
        }
        const messages = (await getChatMessages(params.jobId, ownerKey)).map(toChatMessage)
        set.status = 200
        return { messages }
      })
      // Clear conversation history for a job (owner-scoped; never crosses callers).
      .delete('/api/conversation/:jobId', async ({ params, request, set }) => {
        const resolved = await resolveJobRoute(params.jobId, request, set)
        if (!resolved.ok) {
          return resolved.body
        }
        const ownerKey = resolveOwnerKey(resolved.callerSub, request)
        const deleted = await deleteChatMessages(params.jobId, ownerKey)
        set.status = 200
        return { deleted }
      })
  )
}

export default chatRoute()
