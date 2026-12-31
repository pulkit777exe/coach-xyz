import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { chatRoute } from '../src/routes/chat'
import { buildError } from '../src/lib/errors'

const TEST_SERVICE_TOKEN = 'test-service-token-chat-route'

describe('chatRoute capability ownership and turn', () => {
  const prevToken = process.env.SERVICE_TOKEN
  beforeEach(() => {
    process.env.SERVICE_TOKEN = TEST_SERVICE_TOKEN
  })
  afterEach(() => {
    if (prevToken === undefined) delete process.env.SERVICE_TOKEN
    else process.env.SERVICE_TOKEN = prevToken
  })

  test('uses verified auth0Id for anonymous-job caller identity (not anonymous sentinel)', async () => {
    const calls: Array<{ jobId: string; owner: string }> = []
    const app = chatRoute({
      resolveJobRoute: async (jobId) => ({
        ok: true,
        // Simulate anonymous/bearer job access: no job owner match, but request is authenticated.
        serverJob: { id: jobId, engine_job_id: 'eng-1' } as never,
        callerSub: null,
      }),
      getChatMessages: async () => [],
      saveChatMessage: async () => null as never,
      deleteChatMessages: async (jobId, owner) => {
        calls.push({ jobId, owner })
        return 1
      },
    })

    const res = await app.handle(
      new Request('http://localhost/api/conversation/job-abc', {
        method: 'DELETE',
        headers: {
          'x-service-token': TEST_SERVICE_TOKEN,
          'x-verified-auth0-id': 'auth0|real-user',
        },
      }),
    )

    expect(res.status).toBe(200)
    expect(calls).toEqual([{ jobId: 'job-abc', owner: 'auth0|real-user' }])
  })

  test('falls back to anonymous sentinel only when there is no verified identity', async () => {
    const calls: Array<{ jobId: string; owner: string }> = []
    const app = chatRoute({
      resolveJobRoute: async (jobId) => ({
        ok: true,
        serverJob: { id: jobId, engine_job_id: 'eng-1' } as never,
        callerSub: null,
      }),
      deleteChatMessages: async (jobId, owner) => {
        calls.push({ jobId, owner })
        return 1
      },
    })

    const res = await app.handle(
      new Request('http://localhost/api/conversation/job-abc', { method: 'DELETE' }),
    )

    expect(res.status).toBe(200)
    expect(calls).toEqual([{ jobId: 'job-abc', owner: 'anonymous' }])
  })

  test('prefers access-resolved callerSub when present', async () => {
    const calls: Array<{ jobId: string; owner: string }> = []
    const app = chatRoute({
      resolveJobRoute: async (jobId) => ({
        ok: true,
        serverJob: { id: jobId, engine_job_id: 'eng-1' } as never,
        callerSub: 'auth0|owner-sub',
      }),
      deleteChatMessages: async (jobId, owner) => {
        calls.push({ jobId, owner })
        return 1
      },
    })

    const res = await app.handle(
      new Request('http://localhost/api/conversation/job-abc', { method: 'DELETE' }),
    )

    expect(res.status).toBe(200)
    expect(calls).toEqual([{ jobId: 'job-abc', owner: 'auth0|owner-sub' }])
  })

  test('non-streaming /api/chat uses shared turn logic and persists reply + refs', async () => {
    const saved: Array<Record<string, unknown>> = []
    const turnCalls: Array<Record<string, unknown>> = []
    const app = chatRoute({
      resolveJobRoute: async (jobId) => ({
        ok: true,
        serverJob: { id: jobId, engine_job_id: 'eng-99' } as never,
        callerSub: 'auth0|user-1',
      }),
      getChatMessages: async () =>
        [
          {
            id: 'm1',
            server_job_id: 'job-abc',
            auth0_id: 'auth0|user-1',
            role: 'user',
            content: 'hi',
            timestamp_refs: null,
            event_refs: null,
            created_at: new Date().toISOString(),
          },
        ] as never,
      saveChatMessage: async (msg) => {
        saved.push(msg as unknown as Record<string, unknown>)
        return null as never
      },
      runChatTurn: async (input) => {
        turnCalls.push(input as unknown as Record<string, unknown>)
        return {
          reply: 'fallback-aware reply',
          timestampRefs: [1.5],
          eventRefs: [2],
          source: 'engine',
        }
      },
    })

    const res = await app.handle(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ job_id: 'job-abc', message: '  Hello there  ' }),
      }),
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      reply: 'fallback-aware reply',
      timestamp_refs: [1.5],
      event_refs: [2],
    })
    expect(turnCalls).toHaveLength(1)
    expect(turnCalls[0]).toMatchObject({
      message: 'Hello there',
      summary: null,
      engineJobId: 'eng-99',
      systemPrompt: null,
    })
    expect(turnCalls[0].conversationHistory).toEqual([{ role: 'user', content: 'hi' }])
    expect(saved).toEqual([
      { serverJobId: 'job-abc', auth0Id: 'auth0|user-1', role: 'user', content: 'Hello there' },
      {
        serverJobId: 'job-abc',
        auth0Id: 'auth0|user-1',
        role: 'assistant',
        content: 'fallback-aware reply',
        timestampRefs: [1.5],
        eventRefs: [2],
      },
    ])
  })

  test('streaming /api/chat/stream persists a split SSE done event exactly once', async () => {
    const saved: Array<Record<string, unknown>> = []
    let assistantSaved!: () => void
    const assistantPersisted = new Promise<void>((resolve) => {
      assistantSaved = resolve
    })
    const encoder = new TextEncoder()
    const full = [
      'data: {"type":"token","text":"At 2.0s "}\n\n',
      'data: {"type":"token","text":"your Café release 🏀."}\n\n',
      `data: ${JSON.stringify({
        type: 'done',
        text: 'At 2.0s your Café release 🏀.',
        timestamp_refs: [2],
        event_refs: [2],
      })}\n\n`,
    ].join('')
    const bytes = encoder.encode(full)
    const cut = bytes.length - 9
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    })

    const app = chatRoute({
      resolveJobRoute: async (jobId) => ({
        ok: true,
        serverJob: { id: jobId, engine_job_id: 'eng-1' } as never,
        callerSub: 'auth0|user-1',
      }),
      getChatMessages: async () => [],
      checkChatLimit: (async () => ({
        allowed: true,
        remaining: 29,
        reset: Date.now() + 60_000,
      })) as never,
      withTimeout: (async () => new Response(stream)) as never,
      saveChatMessage: (async (msg: { role?: string } & Record<string, unknown>) => {
        saved.push(msg as unknown as Record<string, unknown>)
        if ((msg as { role?: string }).role === 'assistant') assistantSaved()
        return null as never
      }) as never,
    })

    const res = await app.handle(
      new Request('http://localhost/api/chat/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ job_id: 'job-abc', message: '  What about my release?  ' }),
      }),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(full)
    await assistantPersisted
    expect(saved).toEqual([
      {
        serverJobId: 'job-abc',
        auth0Id: 'auth0|user-1',
        role: 'user',
        content: 'What about my release?',
      },
      {
        serverJobId: 'job-abc',
        auth0Id: 'auth0|user-1',
        role: 'assistant',
        content: 'At 2.0s your Café release 🏀.',
        timestampRefs: [2],
        eventRefs: [2],
      },
    ])
  })

  test('non-streaming /api/chat propagates access denial', async () => {
    const app = chatRoute({
      resolveJobRoute: async (_jobId, _request, set) => {
        set.status = 403
        return { ok: false, status: 403, body: buildError('FORBIDDEN', 'Not allowed', false) }
      },
    })

    const res = await app.handle(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ job_id: 'job-abc', message: 'hi' }),
      }),
    )
    expect(res.status).toBe(403)
  })
})
