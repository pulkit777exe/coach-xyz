import { afterEach, describe, expect, mock, test } from 'bun:test'

import { persistChatStream, readChatStream } from '../src/routes/chat'
import { createSseJsonParser } from '../src/lib/sse'

const encoder = new TextEncoder()

const streamOf = (chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })

const chunksAt = (bytes: Uint8Array, split: number): Uint8Array[] => [
  bytes.slice(0, split),
  bytes.slice(split),
]

const line = (event: unknown): string => `data: ${JSON.stringify(event)}\n\n`

const done = {
  type: 'done',
  text: 'At 2.0s your Café release 🏀.',
  timestamp_refs: [2],
  event_refs: [2],
}

describe('buffered SSE JSON parser', () => {
  test('parses lines split inside prefix, JSON, and CRLF pairs', () => {
    const events: unknown[] = []
    const parser = createSseJsonParser((event) => events.push(event))
    const payload = encoder.encode(
      `data: {"type":"token","text":"Café 🏀"}\r\n\r\ndata:${JSON.stringify(done)}\r\n\r\n`,
    )
    for (let i = 0; i < payload.length; i += 1) {
      parser.push(payload.slice(i, i + 1))
    }
    parser.flush()
    expect(events).toEqual([{ type: 'token', text: 'Café 🏀' }, done])
  })

  test('flushes a final data line without a trailing newline at EOF', () => {
    const events: unknown[] = []
    const parser = createSseJsonParser((event) => events.push(event))
    parser.push(encoder.encode(`data: ${JSON.stringify(done)}`))
    parser.flush()
    expect(events).toEqual([done])
  })

  test('skips malformed JSON lines without losing later events', () => {
    const invalid: string[] = []
    const events: unknown[] = []
    const parser = createSseJsonParser(
      (event) => events.push(event),
      (text, error) => invalid.push(`${text}:${String(error)}`),
    )
    parser.push(encoder.encode(`data: {broken\n${line({ type: 'token', text: 'ok' })}`))
    parser.push(encoder.encode(line(done)))
    parser.flush()
    expect(events).toEqual([{ type: 'token', text: 'ok' }, done])
    expect(invalid).toHaveLength(1)
    expect(invalid[0]).toContain('data: {broken')
  })

  test('ignores pushes after flush', () => {
    const events: unknown[] = []
    const parser = createSseJsonParser((event) => events.push(event))
    parser.flush()
    parser.push(encoder.encode(line(done)))
    parser.flush()
    expect(events).toEqual([])
  })
})

describe('readChatStream', () => {
  const full = `${line({ type: 'token', text: 'At 2.0s ' })}${line({ type: 'token', text: 'your Café release 🏀.' })}${line(done)}`
  const bytes = encoder.encode(full)

  test('recovers the terminal done event when split at every byte boundary', async () => {
    for (let split = 1; split < bytes.length; split += 1) {
      const completion = await readChatStream(streamOf(chunksAt(bytes, split)))
      expect(completion, `split at byte ${split}`).toEqual({
        complete: true,
        fullText: done.text,
        timestampRefs: [2],
        eventRefs: [2],
      })
    }
  })

  test('handles CRLF line endings split across chunks and final EOF flush', async () => {
    const crlf = encoder.encode(`data: ${JSON.stringify(done)}\r\n\r\n`)
    for (const split of [1, crlf.length - 1, crlf.length - 2]) {
      const completion = await readChatStream(streamOf(chunksAt(crlf, split)))
      expect(completion.complete).toBe(true)
      expect(completion.fullText).toBe(done.text)
    }
    const noNewline = encoder.encode(`data: ${JSON.stringify(done)}`)
    const flushed = await readChatStream(streamOf(chunksAt(noNewline, 5)))
    expect(flushed).toMatchObject({ complete: true, fullText: done.text })
  })

  test('ignores malformed JSON and non-terminal events', async () => {
    const stream = streamOf([
      encoder.encode(`data: {partial\n${line({ type: 'token', text: 'ignored' })}${line(done)}`),
    ])
    const completion = await readChatStream(stream)
    expect(completion).toEqual({
      complete: true,
      fullText: done.text,
      timestampRefs: [2],
      eventRefs: [2],
    })
  })

  test('first done event wins when the terminal event is duplicated', async () => {
    const second = { ...done, text: 'duplicate', timestamp_refs: [9], event_refs: [9] }
    const completion = await readChatStream(
      streamOf([encoder.encode(`${line(done)}${line(second)}`)]),
    )
    expect(completion.fullText).toBe(done.text)
    expect(completion.timestampRefs).toEqual([2])
    expect(completion.eventRefs).toEqual([2])
  })

  test('clean EOF without a done event is not complete', async () => {
    const completion = await readChatStream(
      streamOf([encoder.encode(line({ type: 'token', text: 'partial' }))]),
    )
    expect(completion).toEqual({
      complete: false,
      fullText: '',
      timestampRefs: [],
      eventRefs: [],
    })
  })

  test('filters non-numeric timestamp refs and defaults malformed refs', async () => {
    const completion = await readChatStream(
      streamOf([
        encoder.encode(
          line({
            type: 'done',
            text: 'ok',
            timestamp_refs: [1, '2', null],
            event_refs: 'not-an-array',
          }),
        ),
      ]),
    )
    expect(completion).toEqual({
      complete: true,
      fullText: 'ok',
      timestampRefs: [1],
      eventRefs: [],
    })
  })
})

describe('persistChatStream', () => {
  const originalError = console.error
  afterEach(() => {
    console.error = originalError
  })

  const capture = () => {
    const saved: Array<Record<string, unknown>> = []
    const saveChatMessage = mock(async (msg: Record<string, unknown>) => {
      saved.push(msg)
      return null
    })
    console.error = mock(() => undefined) as typeof console.error
    return { saved, saveChatMessage: saveChatMessage as never }
  }

  test('saves exactly one user and one assistant row across every split point', async () => {
    const full = encoder.encode(`${line({ type: 'token', text: 'hi' })}${line(done)}`)
    for (const split of [1, 15, 30, 43, full.length - 1]) {
      const { saved, saveChatMessage } = capture()
      const completion = await persistChatStream({
        stream: streamOf(chunksAt(full, split)),
        saveChatMessage,
        serverJobId: 'srv-1',
        ownerKey: 'auth0|u1',
        userMessage: 'What about my release?',
      })
      expect(completion.complete).toBe(true)
      expect(saved).toEqual([
        {
          serverJobId: 'srv-1',
          auth0Id: 'auth0|u1',
          role: 'user',
          content: 'What about my release?',
        },
        {
          serverJobId: 'srv-1',
          auth0Id: 'auth0|u1',
          role: 'assistant',
          content: done.text,
          timestampRefs: [2],
          eventRefs: [2],
        },
      ])
    }
  })

  test('preserves the engine event_refs strings verbatim when persisting', async () => {
    const { saved, saveChatMessage } = capture()
    const engineDone = {
      type: 'done',
      text: 'Release at 2.0s [evt:e1].',
      timestamp_refs: [2],
      event_refs: ['evt:e1'],
    }
    await persistChatStream({
      stream: streamOf([encoder.encode(line(engineDone))]),
      saveChatMessage,
      serverJobId: 'srv-1',
      ownerKey: 'anon',
      userMessage: 'hi',
    })
    expect(saved[1]?.eventRefs).toEqual(['evt:e1'])
    expect(saved[1]?.timestampRefs).toEqual([2])
  })

  test('persists a single assistant row when done is duplicated', async () => {
    const { saved, saveChatMessage } = capture()
    const duplicate = { ...done, text: 'duplicate' }
    await persistChatStream({
      stream: streamOf([encoder.encode(`${line(done)}${line(duplicate)}`)]),
      saveChatMessage,
      serverJobId: 'srv-1',
      ownerKey: 'anon',
      userMessage: 'hi',
    })
    expect(saved.filter((row) => row.role === 'assistant')).toHaveLength(1)
    expect(saved[1]?.content).toBe(done.text)
  })

  test('persists user only when the stream has no done event', async () => {
    const { saved, saveChatMessage } = capture()
    await persistChatStream({
      stream: streamOf([encoder.encode(line({ type: 'token', text: 'partial' }))]),
      saveChatMessage,
      serverJobId: 'srv-1',
      ownerKey: 'anon',
      userMessage: 'hi',
    })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ role: 'user', content: 'hi' })
  })

  test('persists user only when the stream errors mid-read', async () => {
    const { saved, saveChatMessage } = capture()
    const failing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(done)}`))
        controller.error(new Error('engine stream dropped'))
      },
    })
    const completion = await persistChatStream({
      stream: failing,
      saveChatMessage,
      serverJobId: 'srv-1',
      ownerKey: 'anon',
      userMessage: 'hi',
    })
    expect(completion.complete).toBe(false)
    expect(saved).toEqual([{ serverJobId: 'srv-1', auth0Id: 'anon', role: 'user', content: 'hi' }])
  })

  test('does not throw when persistence fails', async () => {
    console.error = mock(() => undefined) as typeof console.error
    const saveChatMessage = mock(async () => {
      throw new Error('db down')
    })
    const completion = await persistChatStream({
      stream: streamOf([encoder.encode(line(done))]),
      saveChatMessage: saveChatMessage as never,
      serverJobId: 'srv-1',
      ownerKey: 'anon',
      userMessage: 'hi',
    })
    expect(completion.complete).toBe(true)
    expect(saveChatMessage).toHaveBeenCalledTimes(1)
  })
})
