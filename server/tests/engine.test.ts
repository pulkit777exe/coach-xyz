import { afterEach, describe, expect, mock, test } from 'bun:test'
import { isConnectivityError } from '../src/lib/engine'
import type * as Engine from '../src/lib/engine'

// Re-evaluating the module lets each test control process.env.ENGINE_URL at
// import time (engine.ts reads it once at module load). The module only
// imports type-only deps, so a fresh evaluation is side-effect-free.
const loadEngine = (): Promise<typeof Engine> =>
  import(`../src/lib/engine?t=${Date.now()}-${Math.random()}`)

const realFetch = globalThis.fetch
const realEngineUrl = process.env.ENGINE_URL

afterEach(() => {
  globalThis.fetch = realFetch
  if (realEngineUrl === undefined) delete process.env.ENGINE_URL
  else process.env.ENGINE_URL = realEngineUrl
})

describe('ENGINE_URL', () => {
  test('defaults to localhost:8001 when unset', async () => {
    delete process.env.ENGINE_URL
    const mod = await loadEngine()
    expect(mod.ENGINE_URL).toBe('http://localhost:8001')
  })

  test('honors the ENGINE_URL env var', async () => {
    process.env.ENGINE_URL = 'http://engine.internal:8001'
    const mod = await loadEngine()
    expect(mod.ENGINE_URL).toBe('http://engine.internal:8001')
  })
})

describe('withTimeout', () => {
  test('resolves with the response when fetch completes in time', async () => {
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response('{"ok":true}', { status: 200 })),
    ) as unknown as typeof fetch

    const res = await mod.withTimeout('http://engine.test/scan', { method: 'POST' }, 5_000)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  test('aborts the request when the timeout elapses', async () => {
    const mod = await loadEngine()
    globalThis.fetch = mock(
      (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted.', 'AbortError')),
            { once: true },
          )
        }),
    ) as unknown as typeof fetch

    try {
      await mod.withTimeout('http://engine.test/slow', {}, 20)
      expect.unreachable('withTimeout should have aborted')
    } catch (error) {
      expect(error).toBeInstanceOf(DOMException)
      expect((error as DOMException).name).toBe('AbortError')
    }
  })
})

describe('isConnectivityError', () => {
  test('classifies TypeError and AbortError as connectivity failures', () => {
    expect(isConnectivityError(new TypeError('fetch failed'))).toBe(true)
    expect(isConnectivityError(new DOMException('aborted', 'AbortError'))).toBe(true)
  })

  test('classifies network-style message/codes', () => {
    expect(isConnectivityError(new Error('connect ECONNREFUSED 127.0.0.1:8001'))).toBe(true)
    expect(isConnectivityError(new Error('fetch failed', { cause: 'ECONNRESET' }))).toBe(true)
    expect(isConnectivityError({ code: 'ENOTFOUND' })).toBe(true)
    expect(isConnectivityError({ code: 'ECONNREFUSED' })).toBe(true)
  })

  test('rejects unrelated errors and values', () => {
    expect(isConnectivityError(new Error('something else'))).toBe(false)
    expect(isConnectivityError(new RangeError('bad range'))).toBe(false)
    expect(isConnectivityError(null)).toBe(false)
    expect(isConnectivityError('fetch failed')).toBe(false)
  })
})

describe('scanVideo', () => {
  test('POSTs the file and returns the ScanResult', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            session_token: 'tok',
            video_key: 'k',
            player_count: 1,
            players: [],
          }),
          { status: 200 },
        ),
      ),
    ) as unknown as typeof fetch

    const result = await mod.scanVideo(new File(['data'], 'clip.mp4'))
    expect(result.session_token).toBe('tok')

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(input).toBe('http://engine.test/scan')
    expect(init.method).toBe('POST')
  })

  test('maps connectivity failures to ENGINE_UNAVAILABLE', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.reject(new TypeError('fetch failed')),
    ) as unknown as typeof fetch

    try {
      await mod.scanVideo(new File(['data'], 'clip.mp4'))
      expect.unreachable('scanVideo should have thrown')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'ENGINE_UNAVAILABLE',
        layer: 'engine',
      })
    }
  })
})

describe('scanUploadStream', () => {
  test('forwards the raw multipart stream and content type to /scan', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            session_token: 'tok',
            video_key: 'k',
            player_count: 0,
            players: [],
          }),
          { status: 200 },
        ),
      ),
    ) as unknown as typeof fetch

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'))
        controller.close()
      },
    })
    const controller = new AbortController()
    const result = await mod.scanUploadStream(
      stream,
      'multipart/form-data; boundary=x',
      'req-1',
      undefined,
      undefined,
      controller.signal,
    )
    expect(result.session_token).toBe('tok')

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(input).toBe('http://engine.test/scan')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(
      'multipart/form-data; boundary=x',
    )
    expect(init.body).toBe(stream)
    controller.abort()
    expect(init.signal?.aborted).toBe(true)
  })
})

describe('getEngineJobStatus', () => {
  test('returns not_found on 404', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    ) as unknown as typeof fetch

    const result = await mod.getEngineJobStatus('j1')
    expect(result).toEqual({ status: 'not_found' })
  })

  test('returns found with the engine status data', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(JSON.stringify({ job_id: 'j1', state: 'scanning' }), {
          status: 200,
        }),
      ),
    ) as unknown as typeof fetch

    const result = await mod.getEngineJobStatus('j1')
    expect(result.status).toBe('found')
    if (result.status === 'found') expect(result.data).toMatchObject({ state: 'scanning' })
  })

  test('returns transient_error on connectivity failures', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.reject(new TypeError('fetch failed')),
    ) as unknown as typeof fetch

    const result = await mod.getEngineJobStatus('j1')
    expect(result).toEqual({ status: 'transient_error' })
  })
})

describe('getDownloadStream', () => {
  test('returns the response stream when available', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response('video', { status: 200 })),
    ) as unknown as typeof fetch

    const res = await mod.getDownloadStream('j1')
    expect(res.status).toBe(200)
  })

  test('throws JOB_NOT_FOUND on 404', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    ) as unknown as typeof fetch

    try {
      await mod.getDownloadStream('gone')
      expect.unreachable('getDownloadStream should have thrown')
    } catch (error) {
      expect(error).toMatchObject({ code: 'JOB_NOT_FOUND' })
    }
  })
})

describe('analyzeVideo', () => {
  test('submits the durable job to /jobs', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ state: 'queued' }), { status: 202 })),
    ) as unknown as typeof fetch

    await mod.analyzeVideo({
      engine_job_id: 'j1',
      session_token: 'tok',
      player_index: 2,
      video_key: 'k',
    })

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(input).toBe('http://engine.test/jobs')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({
      job_id: 'j1',
      session_token: 'tok',
      player_index: 2,
      video_key: 'k',
    })
  })

  test("preserves the engine's non-retryable code on failure", async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            code: 'JOB_NOT_FOUND',
            message: 'gone',
            layer: 'engine',
            retryable: false,
          }),
          { status: 404 },
        ),
      ),
    ) as unknown as typeof fetch

    try {
      await mod.analyzeVideo({
        engine_job_id: 'gone',
        session_token: null,
        player_index: null,
        video_key: null,
      })
      expect.unreachable('analyzeVideo should have thrown')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'JOB_NOT_FOUND',
        retryable: false,
        layer: 'engine',
      })
    }
  })

  test('maps connectivity failures to retryable ENGINE_UNAVAILABLE', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.reject(new TypeError('fetch failed')),
    ) as unknown as typeof fetch

    try {
      await mod.analyzeVideo({
        engine_job_id: 'j1',
        session_token: null,
        player_index: null,
        video_key: null,
      })
      expect.unreachable('analyzeVideo should have thrown')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'ENGINE_UNAVAILABLE',
        retryable: true,
        layer: 'engine',
      })
    }
  })
})

describe('markEngineJobFailed', () => {
  test('resolves when the engine acknowledges the failure', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 200 })),
    ) as unknown as typeof fetch

    await mod.markEngineJobFailed('j1', 'boom', 'INTERNAL_ERROR', true)
  })

  test('swallows connectivity errors (best-effort failure reporting)', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.reject(new TypeError('fetch failed')),
    ) as unknown as typeof fetch

    await mod.markEngineJobFailed('j1', 'boom', 'INTERNAL_ERROR', true)
  })
})

describe('engineRequest', () => {
  test('serializes object bodies as JSON with content-type', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response('{"a":1}', { status: 200 })),
    ) as unknown as typeof fetch

    const out = await mod.engineRequest<{ a: number }>('/ping', {
      method: 'POST',
      body: { a: 1 },
      requestId: 'r1',
      timeoutMs: 5_000,
    })
    expect(out).toEqual({ a: 1 })

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(input).toBe('http://engine.test/ping')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect((init.headers as Record<string, string>)['x-request-id']).toBe('r1')
    expect(JSON.parse(init.body as string)).toEqual({ a: 1 })
  })

  test('passes FormData through without a JSON content-type', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    const form = new FormData()
    form.append('video', new File(['x'], 'v.mp4', { type: 'video/mp4' }))
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response('{}', { status: 200 })),
    ) as unknown as typeof fetch

    await mod.engineRequest('/scan', { method: 'POST', body: form, timeoutMs: 5_000 })

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.body).toBe(form)
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  })

  test('honors custom non-ok and connectivity maps', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    ) as unknown as typeof fetch

    const mapped = await mod.engineRequest<string>('/thing', {
      timeoutMs: 5_000,
      mapNotOk: async () => 'missing',
    })
    expect(mapped).toBe('missing')

    globalThis.fetch = mock(() =>
      Promise.reject(new TypeError('fetch failed')),
    ) as unknown as typeof fetch
    const fallback = await mod.engineRequest<string>('/thing', {
      timeoutMs: 5_000,
      mapConnectivity: () => 'offline',
    })
    expect(fallback).toBe('offline')
  })

  test('omitted timeouts use plain fetch (held-open streams)', async () => {
    process.env.ENGINE_URL = 'http://engine.test'
    const mod = await loadEngine()
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response('x', { status: 200 })),
    ) as unknown as typeof fetch

    const res = await mod.engineRequest<Response>('/scan-progress/s1', {
      accept: 'text/event-stream',
      parse: async (r) => r,
    })
    expect(res.status).toBe(200)

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof mock>
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(init.signal).toBeUndefined()
    expect((init.headers as Record<string, string>)['Accept']).toBe('text/event-stream')
  })
})
