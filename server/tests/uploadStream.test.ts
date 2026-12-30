import { describe, expect, test } from 'bun:test'

import { envInt } from '../src/lib/env'
import { capStream, UPLOAD_LIMIT_ERROR } from '../src/lib/uploadStream'

const chunked = (...chunks: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<number> => {
  const reader = stream.getReader()
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return total
    total += value.byteLength
  }
}

describe('envInt', () => {
  test('clamps, floors and falls back instead of producing NaN', () => {
    const source = { A: '7.9', B: 'abc', C: '', D: '-3', E: '99999' } as NodeJS.ProcessEnv
    expect(envInt('A', 1, 1, 10, source)).toBe(7)
    expect(envInt('B', 4, 1, 10, source)).toBe(4)
    expect(envInt('C', 5, 1, 10, source)).toBe(5)
    expect(envInt('D', 2, 1, 10, source)).toBe(1)
    expect(envInt('E', 2, 1, 10, source)).toBe(10)
    expect(envInt('MISSING', 3, 1, 10, source)).toBe(3)
  })
})

describe('capStream', () => {
  test('passes a body under the cap through unchanged', async () => {
    const capped = capStream(chunked(new Uint8Array(4), new Uint8Array(5)), 10)
    expect(await readAll(capped.stream)).toBe(9)
    expect(capped.exceeded()).toBe(false)
    expect(capped.bytes()).toBe(9)
  })

  test('errors at the cap and records the overflow', async () => {
    const capped = capStream(chunked(new Uint8Array(6), new Uint8Array(6)), 10)
    await expect(readAll(capped.stream)).rejects.toThrow(UPLOAD_LIMIT_ERROR)
    expect(capped.exceeded()).toBe(true)
    expect(capped.bytes()).toBe(12)
  })

  test('exactly at the cap is allowed', async () => {
    const capped = capStream(chunked(new Uint8Array(10)), 10)
    expect(await readAll(capped.stream)).toBe(10)
    expect(capped.exceeded()).toBe(false)
  })
})
