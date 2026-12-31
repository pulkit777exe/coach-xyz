// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

let container: HTMLDivElement
let root: Root
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.resetModules()
})

/* eslint-disable @typescript-eslint/no-explicit-any */

type PollConfig = {
  onStatus?: (s: any) => void
  onComplete?: (s: any) => void
  onTransient?: (f: any) => void
  onError?: (f: any) => void
  onWarn?: () => void
}

const baseData = {
  server_job_id: 's1',
  engine_job_id: 'e1',
  display_name: 'Test',
  file_name: 'f',
  requested_at: '2026-01-01T00:00:00Z',
  completed_at: null,
  model: 'm',
  player_count: 1,
  complete: true,
  error_code: null,
  error_message: null,
  video_ready: false,
  download_count: 0,
  session_token: null,
  student_id: null,
  summary_json: null,
} as any

async function load(opts?: {
  initialData?: any
  shareOpen?: boolean
  shareToken?: { url: string; expires_at: string }
  shareFail?: string
}) {
  let pollConfig: PollConfig | null = null
  const stop = vi.fn()
  const refresh = vi.fn()
  const createShareToken = vi.fn(async () => {
    if (opts?.shareFail) throw { message: opts.shareFail }
    return opts?.shareToken ?? { url: '/share/abc', expires_at: '2026-12-01T00:00:00Z' }
  })

  vi.doMock('@/lib/scan', () => ({
    getJobStatus: vi.fn(async () => ({ complete: false })),
  }))
  vi.doMock('@/lib/aiReports', () => ({ createShareToken }))
  vi.doMock('@/lib/jobPolling', () => ({
    COLD_START_MAX_FAILURES: 8,
    startJobPolling: (config: any) => {
      pollConfig = config
      return { stop, refresh }
    },
  }))
  vi.doMock('@/lib/useAuthorizedMediaUrl', () => ({
    useAuthorizedMediaUrl: (jobId: string) => `https://dl/${jobId}`,
  }))

  const mod = await import('@/lib/useAnalysisDetailState')
  let current: any = null

  function Harness(props: { shareOpen?: boolean; initialData?: any }) {
    const initialData =
      'initialData' in props
        ? props.initialData
        : opts && 'initialData' in opts
          ? opts.initialData
          : baseData
    current = mod.useAnalysisDetailState({
      auth0Id: 'u1',
      jobId: 'job-1',
      initialData,
      shareOpen: props.shareOpen ?? opts?.shareOpen ?? false,
    })
    return null
  }

  await act(async () => {
    root.render(<Harness />)
  })

  return {
    get current() {
      return current
    },
    get pollConfig() {
      return pollConfig as PollConfig
    },
    stop,
    refresh,
    createShareToken,
    rerender: async (props: { shareOpen?: boolean; initialData?: any }) => {
      await act(async () => {
        root.render(<Harness {...props} />)
      })
    },
  }
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('useAnalysisDetailState', () => {
  test('starts polling and exposes loading state', async () => {
    const h = await load()
    expect(h.current.loading).toBe(true)
    expect(h.current.status).toBeNull()
    expect(h.pollConfig).toBeTruthy()
  })

  test('onStatus updates status and clears pollError/loading', async () => {
    const h = await load()
    await act(async () => {
      h.pollConfig.onStatus?.({ complete: false, progress: 50 })
    })
    expect(h.current.loading).toBe(false)
    expect(h.current.status).toEqual({ complete: false, progress: 50 })
    expect(h.current.pollError).toBeNull()
  })

  test('onComplete with JOB_NOT_FOUND and no initialData sets expiredMessage', async () => {
    const h = await load({ initialData: null })
    await act(async () => {
      h.pollConfig.onComplete?.({
        complete: true,
        error_code: 'JOB_NOT_FOUND',
        error: 'gone',
      })
    })
    expect(h.current.loading).toBe(false)
    expect(h.current.expiredMessage).toBe('gone')
  })

  test('onComplete with JOB_NOT_FOUND but initialData preserves data path', async () => {
    const h = await load({ initialData: baseData })
    await act(async () => {
      h.pollConfig.onComplete?.({
        complete: true,
        error_code: 'JOB_NOT_FOUND',
        error: 'gone',
      })
    })
    expect(h.current.expiredMessage).toBeNull()
    expect(h.current.status?.complete).toBe(true)
  })

  test('onTransient surfaces retry message', async () => {
    const h = await load()
    await act(async () => {
      h.pollConfig.onTransient?.({ attempts: 2 })
    })
    expect(h.current.loading).toBe(false)
    expect(h.current.pollError).toBe('Connection issue. Retrying... (2/4)')
  })

  test('a confirmed not-found error without initialData sets expiredMessage', async () => {
    const h = await load({ initialData: null })
    await act(async () => {
      h.pollConfig.onError?.({ hadSucceeded: false, error: { code: 'JOB_NOT_FOUND' } })
    })
    expect(h.current.expiredMessage).toBe('Analysis not found or expired.')
  })

  test('retryable DATABASE_UNAVAILABLE on first read offers retry instead of expiry', async () => {
    const h = await load({ initialData: null })
    const previous = h.pollConfig
    await act(async () => {
      previous.onError?.({
        hadSucceeded: false,
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'Analysis status is temporarily unavailable. Please retry shortly.',
          layer: 'server',
          retryable: true,
        },
      })
    })
    expect(h.current.expiredMessage).toBeNull()
    expect(h.current.pollError).toContain('may still be running')
    await act(async () => {
      h.current.refreshStatus()
    })
    expect(h.stop).toHaveBeenCalled()
    expect(h.pollConfig).not.toBe(previous)
  })

  test('onError after success sets pollError', async () => {
    const h = await load()
    await act(async () => {
      h.pollConfig.onError?.({ hadSucceeded: true })
    })
    expect(h.current.pollError).toBe(
      'Live status is unavailable. Your analysis may still be running.',
    )
  })

  test('network failure on first read offers a fresh poll instead of claiming expiry', async () => {
    const h = await load({ initialData: null })
    const previous = h.pollConfig
    await act(async () => {
      previous.onError?.({ hadSucceeded: false, error: { code: 'NETWORK_ERROR' } })
    })
    expect(h.current.expiredMessage).toBeNull()
    expect(h.current.pollError).toContain('may still be running')
    await act(async () => {
      h.current.refreshStatus()
    })
    expect(h.stop).toHaveBeenCalled()
    expect(h.pollConfig).not.toBe(previous)
  })

  test('stuck warning can be dismissed and refreshes polling', async () => {
    const h = await load()
    await act(async () => {
      h.pollConfig.onWarn?.()
    })
    expect(h.current.stuckWarning).toBe(true)
    await act(async () => {
      h.current.dismissStuckWarning()
    })
    expect(h.current.stuckWarning).toBe(false)
    expect(h.refresh).toHaveBeenCalledTimes(1)
  })

  test('refreshStatus delegates to polling controller', async () => {
    const h = await load()
    await act(async () => {
      h.current.refreshStatus()
    })
    expect(h.refresh).toHaveBeenCalledTimes(1)
  })

  test('reconnect events refresh polling immediately', async () => {
    const h = await load()
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(h.refresh).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(h.refresh).toHaveBeenCalledTimes(2)
  })

  test('share open loads token and exposes URL/expiry', async () => {
    const h = await load({ shareOpen: false })
    expect(h.createShareToken).not.toHaveBeenCalled()
    await h.rerender({ shareOpen: true, initialData: baseData })
    await flush()
    expect(h.createShareToken).toHaveBeenCalledWith('u1', 's1')
    expect(h.current.shareUrl).toBe(`${window.location.origin}/share/abc`)
    expect(h.current.shareExpires).toBe('2026-12-01T00:00:00Z')
    expect(h.current.shareLoading).toBe(false)
  })

  test('share error is surfaced and retryShare retries', async () => {
    const h = await load({ shareOpen: true, shareFail: 'nope' })
    await flush()
    expect(h.current.shareError).toBe('nope')
    expect(h.current.shareLoading).toBe(false)

    h.createShareToken.mockResolvedValueOnce({
      url: '/share/def',
      expires_at: '2026-12-02T00:00:00Z',
    })
    await act(async () => {
      h.current.retryShare()
    })
    await flush()
    expect(h.current.shareError).toBeNull()
    expect(h.current.shareUrl).toBe(`${window.location.origin}/share/def`)
  })

  test('stale share response is ignored when a newer request wins', async () => {
    let resolveFirst!: (v: any) => void
    let resolveSecond!: (v: any) => void
    const h = await load({ shareOpen: true })
    // Override createShareToken with controllable promises
    h.createShareToken
      .mockReset()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveFirst = r
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r
          }),
      )

    // Trigger first load via rerender cycle: remount with fresh share open
    await h.rerender({ shareOpen: false, initialData: baseData })
    await h.rerender({ shareOpen: true, initialData: baseData })
    await flush()
    expect(h.createShareToken).toHaveBeenCalledTimes(1)

    // Retry while first is in flight
    await act(async () => {
      h.current.retryShare()
    })
    await flush()
    expect(h.createShareToken).toHaveBeenCalledTimes(2)

    await act(async () => {
      resolveSecond({ url: '/share/second', expires_at: '2026-12-02T00:00:00Z' })
    })
    await flush()
    expect(h.current.shareUrl).toBe(`${window.location.origin}/share/second`)

    await act(async () => {
      resolveFirst({ url: '/share/first', expires_at: '2026-12-01T00:00:00Z' })
    })
    await flush()
    // Stale first response must not overwrite second
    expect(h.current.shareUrl).toBe(`${window.location.origin}/share/second`)
  })

  test('exposes downloadUrl from authorized media hook', async () => {
    const h = await load()
    expect(h.current.downloadUrl).toBe('https://dl/job-1')
  })
})
