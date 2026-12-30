import { afterEach, describe, expect, mock, test } from 'bun:test'

import { answerChatTurn, runChatTurn } from '../src/lib/chatTurn'

const summary = {
  sport: 'Tennis',
  form_score: 8,
  overall_rating: 'Advanced',
  summary: 'Solid baseline session.',
  top_tips: ['Bend the knees', 'Follow through'],
  strengths: ['Footwork'],
  priority_drill: 'Shadow swings x20',
  shot_events: [
    { timestamp: 12.5, event_type: 'forehand', form_score: 8, feedback: 'Good rotation' },
  ],
}

const history = [{ role: 'user', content: 'How did I do?' }]

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('answerChatTurn', () => {
  test('returns the engine reply when the engine answers', async () => {
    const reply = await answerChatTurn(
      { message: 'How did I do?', summary, engineJobId: 'eng-1', conversationHistory: history },
      { chatWithEngine: async () => 'Engine says: solid session.' },
    )
    expect(reply).toBe('Engine says: solid session.')
  })

  test('passes the analysis context and history to the engine', async () => {
    const seen: Array<{
      engineJobId: string
      message: string
      conversationHistory: unknown[]
      systemPrompt: string | null
    }> = []
    await answerChatTurn(
      { message: 'Any tips?', summary, engineJobId: 'eng-1', conversationHistory: history },
      {
        chatWithEngine: async (args) => {
          seen.push(args)
          return 'tips!'
        },
      },
    )
    expect(seen[0]?.engineJobId).toBe('eng-1')
    expect(seen[0]?.message).toBe('Any tips?')
    expect(seen[0]?.conversationHistory).toEqual(history)
    expect(seen[0]?.systemPrompt).toContain('Sport: Tennis')
    expect(seen[0]?.systemPrompt).toContain(
      'Experimental form score (provisional, unvalidated weighting): 8/10',
    )
    expect(seen[0]?.systemPrompt).toContain('Experimental rating label (unvalidated): Advanced')
    expect(seen[0]?.systemPrompt).toContain('not a validated measure of performance')
    expect(seen[0]?.systemPrompt).toContain('Top Tips: Bend the knees; Follow through')
    expect(seen[0]?.systemPrompt).toContain('Strengths: Footwork')
    expect(seen[0]?.systemPrompt).toContain('Priority Drill: Shadow swings x20')
    expect(seen[0]?.systemPrompt).toContain('Events (1):')
    expect(seen[0]?.systemPrompt).toContain('Event state: unstated')
  })

  test('falls back to keyword answers when the engine returns nothing', async () => {
    const reply = await answerChatTurn(
      {
        message: 'What was my score?',
        summary,
        engineJobId: 'eng-1',
        conversationHistory: history,
      },
      { chatWithEngine: async () => null },
    )
    expect(reply).toContain('8/10')
    expect(reply).toContain('Advanced')
  })

  test('falls back when the engine throws or replies empty', async () => {
    const throwing = await answerChatTurn(
      { message: 'Give me tips', summary, engineJobId: 'eng-1', conversationHistory: history },
      {
        chatWithEngine: async () => {
          throw new Error('boom')
        },
      },
    )
    expect(throwing).toContain('Bend the knees')

    const empty = await answerChatTurn(
      { message: 'What drills?', summary, engineJobId: 'eng-1', conversationHistory: history },
      { chatWithEngine: async () => '' },
    )
    expect(empty).toContain('Shadow swings x20')
  })

  test('does not present a missing score or a candidate as a confirmed result', async () => {
    const reply = await answerChatTurn(
      {
        message: 'What was my score?',
        summary: {
          sport: 'Basketball',
          form_score: null,
          overall_rating: null,
          rating_status: 'not_available',
          summary: 'The camera angle hid the shooting arm.',
          shot_events: [],
        },
        engineJobId: 'eng-1',
        conversationHistory: [],
      },
      { chatWithEngine: async () => null },
    )
    expect(reply).toContain('no experimental form score')
    expect(reply).not.toContain('0/10')

    let prompt = ''
    await answerChatTurn(
      {
        message: 'Events?',
        summary: {
          ...summary,
          form_score: null,
          overall_rating: null,
          shot_events: [
            {
              timestamp: 3,
              event_type: 'free_throw',
              form_score: null,
              event_state: 'candidate',
              feedback: 'Motion peak only.',
            },
          ],
        },
        engineJobId: 'eng-1',
        conversationHistory: [],
      },
      {
        chatWithEngine: async (args) => {
          prompt = args.systemPrompt ?? ''
          return 'ok'
        },
      },
    )
    expect(prompt).toContain('Event state: candidate — not a confirmed sports action.')
    expect(prompt).toContain('No experimental score (insufficient measured coverage).')
  })

  test('falls back to the unavailable message without a summary', async () => {
    const reply = await answerChatTurn(
      {
        message: 'What was my score?',
        summary: null,
        engineJobId: 'eng-1',
        conversationHistory: [],
      },
      { chatWithEngine: async () => null },
    )
    expect(reply).toBe("I don't have the analysis details available. Please try again later.")
  })

  test('default engine path POSTs to the engine /chat endpoint', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ reply: 'live reply' }), { status: 200 })),
    ) as unknown as typeof fetch

    const reply = await answerChatTurn({
      message: 'How did I do?',
      summary,
      engineJobId: 'eng-1',
      conversationHistory: history,
    })
    expect(reply).toBe('live reply')

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(input).endsWith('/chat')).toBe(true)
    expect(init.method).toBe('POST')
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body).toMatchObject({ job_id: 'eng-1', message: 'How did I do?' })
    expect(typeof body.system_prompt).toBe('string')
    expect(body.conversation_history).toEqual(history)
  })

  test('default engine path falls back on engine errors', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 500 })),
    ) as unknown as typeof fetch

    const reply = await answerChatTurn({
      message: 'What was my score?',
      summary,
      engineJobId: 'eng-1',
      conversationHistory: history,
    })
    expect(reply).toContain('8/10')
  })

  test('runChatTurn returns structured refs and source', async () => {
    const result = await runChatTurn(
      { message: 'How did I do?', summary, engineJobId: 'eng-1', conversationHistory: history },
      {
        chatWithEngine: async () => ({
          reply: 'Engine says: solid session.',
          timestampRefs: [1, 2.5],
          eventRefs: [3],
        }),
      },
    )
    expect(result).toEqual({
      reply: 'Engine says: solid session.',
      timestampRefs: [1, 2.5],
      eventRefs: [3],
      source: 'engine',
    })
  })

  test('runChatTurn falls back with empty refs when engine unavailable', async () => {
    const result = await runChatTurn(
      { message: 'score?', summary: null, engineJobId: 'eng-1', conversationHistory: [] },
      { chatWithEngine: async () => null },
    )
    expect(result.source).toBe('fallback')
    expect(result.timestampRefs).toEqual([])
    expect(result.eventRefs).toEqual([])
    expect(result.reply).toContain("don't have the analysis details")
  })

  test('runChatTurn omits system_prompt when explicitly null (capability surface)', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ reply: 'ok' }), { status: 200 })),
    ) as unknown as typeof fetch

    await runChatTurn({
      message: 'hi',
      summary: null,
      engineJobId: 'eng-1',
      conversationHistory: [],
      systemPrompt: null,
    })

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body.system_prompt).toBeUndefined()
    expect(body).toMatchObject({ job_id: 'eng-1', message: 'hi' })
  })
})
