import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  fetchNotifications,
  fetchNotificationsWithRetry,
  subscribeNotifications,
} from '../notifications'

const pendingFetch = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
  })

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('notification snapshots', () => {
  it('retries a transient snapshot failure within the recovery budget', async () => {
    vi.useFakeTimers()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ notifications: [], unread_count: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const request = fetchNotificationsWithRetry(new AbortController().signal)
    await vi.advanceTimersByTimeAsync(500)
    await expect(request).resolves.toEqual({ notifications: [], unread_count: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects a failed snapshot instead of returning an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })))
    await expect(fetchNotifications()).rejects.toMatchObject({
      code: 'NOTIFICATIONS_FETCH_FAILED',
      layer: 'server',
      retryable: true,
    })
    // The status stays in the message so the log still says which one it was.
    await expect(fetchNotifications()).rejects.toThrow('503')
  })

  it('does not spend the retry budget on a status that cannot succeed', async () => {
    // The mapping marks 401/403/404 non-retryable. Retrying them three times
    // only delayed the identical failure by 5s before surfacing it.
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'no session' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchNotificationsWithRetry(new AbortController().signal)).rejects.toMatchObject({
      code: 'NOTIFICATIONS_FETCH_FAILED',
      retryable: false,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

const lifecycle = () => {
  const windowHandlers = new Map<string, () => void>()
  const documentHandlers = new Map<string, () => void>()
  const windowStub = {
    addEventListener: vi.fn((type: string, fn: () => void) => windowHandlers.set(type, fn)),
    removeEventListener: vi.fn((type: string) => windowHandlers.delete(type)),
  }
  const documentStub = {
    visibilityState: 'visible',
    addEventListener: vi.fn((type: string, fn: () => void) => documentHandlers.set(type, fn)),
    removeEventListener: vi.fn((type: string) => documentHandlers.delete(type)),
  }
  vi.stubGlobal('window', windowStub)
  vi.stubGlobal('document', documentStub)
  return { windowHandlers, documentHandlers, documentStub }
}

describe('subscribeNotifications reconnect policy', () => {
  it('does not open a stream while the tab is hidden', () => {
    const { documentStub } = lifecycle()
    documentStub.visibilityState = 'hidden'
    const fetchMock = vi.fn(pendingFetch)
    vi.stubGlobal('fetch', fetchMock)

    const stop = subscribeNotifications(vi.fn(), new AbortController().signal)
    expect(fetchMock).not.toHaveBeenCalled()
    stop()
  })

  it('aborts the stream on hide and does not schedule a reconnect', async () => {
    vi.useFakeTimers()
    const { documentHandlers, documentStub } = lifecycle()
    const fetchMock = vi.fn(pendingFetch)
    vi.stubGlobal('fetch', fetchMock)

    const stop = subscribeNotifications(vi.fn(), new AbortController().signal)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    documentStub.visibilityState = 'hidden'
    documentHandlers.get('visibilitychange')?.()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    stop()
  })

  it('drops an inactive stream and reconnects on the next user input', async () => {
    vi.useFakeTimers()
    const { windowHandlers } = lifecycle()
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      let heartbeat: ReturnType<typeof setInterval> | undefined
      return new Response(
        new ReadableStream({
          start(controller) {
            // The real server sends a heartbeat every 30s; without it the
            // 90s stream-idle watchdog would reconnect before the activity
            // timer is the thing under test.
            heartbeat = setInterval(
              () => controller.enqueue(new TextEncoder().encode(': heartbeat\n\n')),
              30_000,
            )
          },
          cancel() {
            if (heartbeat) clearInterval(heartbeat)
          },
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const stop = subscribeNotifications(vi.fn(), new AbortController().signal)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Ten minutes without input drops the stream; the reconnect budget stays quiet.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.signal?.aborted).toBe(true)

    windowHandlers.get('pointerdown')?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    stop()
  })

  it('retries a transient HTTP response and stops on unsubscribe', async () => {
    vi.useFakeTimers()
    lifecycle()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(pendingFetch)
    vi.stubGlobal('fetch', fetchMock)
    const stop = subscribeNotifications(vi.fn(), new AbortController().signal)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reconnects when a tab is shown before its previous abort settles', async () => {
    vi.useFakeTimers()
    const { documentHandlers, documentStub } = lifecycle()
    const fetchMock = vi.fn(pendingFetch)
    vi.stubGlobal('fetch', fetchMock)
    const stop = subscribeNotifications(vi.fn(), new AbortController().signal)
    documentStub.visibilityState = 'hidden'
    documentHandlers.get('visibilitychange')?.()
    documentStub.visibilityState = 'visible'
    documentHandlers.get('visibilitychange')?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    stop()
  })

  it('starts a new attempt after a stalled connection times out', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const fetchMock = vi.fn(pendingFetch)
    vi.stubGlobal('fetch', fetchMock)

    const controller = new AbortController()
    const onReconnect = vi.fn()
    const stop = subscribeNotifications(vi.fn(), controller.signal, onReconnect)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(15_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // A stalled attempt has no established stream, so it must not trigger a
    // snapshot callback; the next successful connection will.
    expect(onReconnect).toHaveBeenCalledTimes(0)

    stop()
  })

  it('reconciles only after a replacement stream is established', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        new ReadableStream({
          start() {
            // Keep the stream open until the test cleanup aborts it.
          },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const onConnected = vi.fn()
    const stop = subscribeNotifications(vi.fn(), new AbortController().signal, onConnected)
    await Promise.resolve()
    await Promise.resolve()
    expect(onConnected).toHaveBeenCalledTimes(1)
    stop()
  })
})
