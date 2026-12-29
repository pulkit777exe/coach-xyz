import { Elysia } from 'elysia'

import { getUserAnalysisById as defaultGetUserAnalysisById } from '../../lib/analyses'
import { answerChatTurn } from '../../lib/chatTurn'
import {
  deleteChatMessages as defaultDeleteChatMessages,
  getChatMessages,
  getChatMessagesPage,
  saveChatMessage,
  toChatMessage,
} from '../../lib/chatMessages'
import { buildError } from '../../lib/errors'
import { checkChatLimit, getIP } from '../../lib/ratelimit'
import { serviceGuard } from '../../lib/serviceGuard'
import { withUserJob } from '../../lib/userJob'

export type ChatAuthRouteDeps = {
  deleteChatMessages?: typeof defaultDeleteChatMessages
  getUserAnalysisById?: typeof defaultGetUserAnalysisById
  resolveCaller?: import('../../lib/userJob').UserJobDeps['resolveCaller']
}

// Per-analysis coach chat history: read page, append a turn, clear history.
export const chatAuthRoute = (deps: ChatAuthRouteDeps = {}) => {
  const deleteChatMessages = deps.deleteChatMessages ?? defaultDeleteChatMessages
  const getUserAnalysisById = deps.getUserAnalysisById ?? defaultGetUserAnalysisById
  return new Elysia()
    .use(serviceGuard)
    .get(
      '/api/auth/user/:auth0Id/analyses/:jobId/chat',
      async ({ params, query, request, set }) => {
        const { auth0Id, jobId } = params
        return withUserJob(
          request,
          set,
          {
            auth0Id,
            resourceId: jobId,
            permission: 'Analysis chat requires the analysis.read permission',
            requiredPermission: 'analysis.read',
          },
          async (caller) => {
            const rate = await checkChatLimit(
              `auth:${caller.verified ?? getIP(request)}:${auth0Id}:read`,
            )
            if (!rate.allowed) {
              return {
                status: 429,
                body: {
                  ...buildError('RATE_LIMITED', 'Too many chat requests. Please slow down.', true),
                  retry_after: Math.ceil((rate.reset - Date.now()) / 1000),
                },
              }
            }
            const limitRaw = (query as Record<string, string | undefined> | undefined)?.limit
            const offsetRaw = (query as Record<string, string | undefined> | undefined)?.offset
            const hasPaging = limitRaw !== undefined || offsetRaw !== undefined
            if (hasPaging) {
              const limit = limitRaw !== undefined ? Number(limitRaw) : undefined
              const offset = offsetRaw !== undefined ? Number(offsetRaw) : undefined
              const page = await getChatMessagesPage(jobId, auth0Id, {
                limit: Number.isFinite(limit) ? limit : undefined,
                offset: Number.isFinite(offset) ? offset : undefined,
              })
              return {
                status: 200,
                body: {
                  messages: page.messages.map(toChatMessage),
                  total: page.total,
                  hasMore: page.hasMore,
                },
              }
            }
            const messages = await getChatMessages(jobId, auth0Id)
            return { status: 200, body: { messages: messages.map(toChatMessage) } }
          },
        )
      },
    )
    .post(
      '/api/auth/user/:auth0Id/analyses/:jobId/chat',
      async ({ params, body, request, set }) => {
        const { auth0Id, jobId } = params
        return withUserJob(
          request,
          set,
          {
            auth0Id,
            resourceId: jobId,
            permission: 'Analysis chat requires the analysis.read permission',
            requiredPermission: 'analysis.read',
          },
          async (caller) => {
            const { message } = body as { message?: string }
            if (!message || typeof message !== 'string' || !message.trim()) {
              return {
                status: 400,
                body: buildError('INVALID_REQUEST', 'Missing message', false),
              }
            }
            if (message.length > 4000) {
              return {
                status: 400,
                body: buildError('INVALID_REQUEST', 'message must be under 4000 characters', false),
              }
            }

            // Rate limit by verified caller identity and target org/resource, not by IP+target only.
            const rate = await checkChatLimit(
              `auth:${caller.verified ?? getIP(request)}:${auth0Id}`,
            )
            if (!rate.allowed) {
              return {
                status: 429,
                body: {
                  ...buildError('RATE_LIMITED', 'Too many chat requests. Please slow down.', true),
                  retry_after: Math.ceil((rate.reset - Date.now()) / 1000),
                },
              }
            }

            const analysis = await getUserAnalysisById(auth0Id, jobId)
            if (!analysis) {
              return { status: 404, body: buildError('NOT_FOUND', 'Analysis not found', false) }
            }

            const trimmed = message.trim()
            await saveChatMessage({
              serverJobId: jobId,
              auth0Id,
              role: 'user',
              content: trimmed,
            })

            const summary = analysis.summary_json as Record<string, unknown> | null
            const history = await getChatMessages(jobId, auth0Id)
            const assistantMessage = await answerChatTurn({
              message: trimmed,
              summary,
              engineJobId: analysis.engine_job_id,
              conversationHistory: history.map((m) => ({
                role: m.role,
                content: m.content,
              })),
            })

            await saveChatMessage({
              serverJobId: jobId,
              auth0Id,
              role: 'assistant',
              content: assistantMessage,
            })

            return {
              status: 200,
              body: { message: assistantMessage, role: 'assistant' },
              audit: {
                action: 'chat.message_created',
                entity: 'analysis',
                id: jobId,
                meta: { targetAuth0Id: auth0Id, jobId },
              },
            }
          },
        )
      },
    )
    .delete('/api/auth/user/:auth0Id/analyses/:jobId/chat', async ({ params, request, set }) => {
      const { auth0Id, jobId } = params
      return withUserJob(
        request,
        set,
        {
          auth0Id,
          resourceId: jobId,
          permission: 'Analysis chat requires the analysis.read permission',
          requiredPermission: 'analysis.read',
        },
        async () => {
          const deleted = await deleteChatMessages(jobId, auth0Id)
          return {
            status: 200,
            body: { deleted },
            audit: {
              action: 'chat.cleared',
              entity: 'analysis',
              id: jobId,
              meta: { targetAuth0Id: auth0Id, jobId, deleted },
            },
          }
        },
        deps.resolveCaller ? { resolveCaller: deps.resolveCaller } : undefined,
      )
    })
}

export default chatAuthRoute
