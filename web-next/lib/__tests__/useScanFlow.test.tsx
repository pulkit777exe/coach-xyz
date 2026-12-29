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
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetModules()
})

/* eslint-disable @typescript-eslint/no-explicit-any */

type Deferred<T> = {
  promise: Promise<T>
  resolve: (v: T) => void
  reject: (e: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush(n = 8) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function makeFile(size = 1024, type = 'video/mp4') {
  return new File([new Uint8Array(size)], 'clip.mp4', { type })
}

const scanResult = {
  session_token: 'sess-1',
  angle: 'primary',
  player_count: 2,
  players: [{ player_index: 1 }, { player_index: 2 }],
} as any

async function load(requireSelection = false) {
  const scanVideoWithProgress = vi.fn()
  const streamScanProgress = vi.fn()
  const onAnalyze = vi.fn(async () => {})

  vi.doMock('@/lib/scan', () => ({
    scanVideoWithProgress,
    streamScanProgress,
  }))

  const mod = await import('@/lib/useScanFlow')
  let current: any = null

  function Harness() {
    current = mod.useScanFlow({ auth0Id: 'auth|1', onAnalyze, requireSelection })
    return null
  }

  await act(async () => {
    root.render(<Harness />)
  })

  return {
    get current() {
      return current
    },
    scanVideoWithProgress,
    streamScanProgress,
    onAnalyze,
  }
}

describe('useScanFlow', () => {
  test('rejects invalid file type', async () => {
    const h = await load()
    await act(async () => {
      await h.current.handleFileSelected(new File(['x'], 'x.txt', { type: 'text/plain' }))
    })
    expect(h.current.phase).toBe('error')
    expect(h.current.errorStatus?.code).toBe('INVALID_TYPE')
    expect(h.scanVideoWithProgress).not.toHaveBeenCalled()
  })

  test('single-player scan auto-analyzes and propagates onAnalyze rejection', async () => {
    const h = await load()
    h.onAnalyze.mockRejectedValueOnce(new Error('boom'))
    h.scanVideoWithProgress.mockResolvedValueOnce({
      ...scanResult,
      player_count: 1,
      players: [{ player_index: 7 }],
    })
    h.streamScanProgress.mockImplementationOnce(async function* () {
      yield { total: 1, current: 1, complete: true, error: null }
    })

    await act(async () => {
      await h.current.handleFileSelected(makeFile()).catch(() => {})
    })
    await flush()

    expect(h.onAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ session_token: 'sess-1' }),
      7,
    )
    expect(h.current.phase).toBe('error')
    expect(String(h.current.errorStatus?.message ?? '')).toContain('boom')
  })

  test('explicit role selection works for a single-player clip and survives a retry', async () => {
    const h = await load(true)
    h.scanVideoWithProgress.mockResolvedValueOnce({
      ...scanResult,
      player_count: 1,
      players: [{ player_index: 7 }],
    })
    h.streamScanProgress.mockImplementationOnce(async function* () {
      yield { total: 1, current: 1, complete: true, error: null }
    })
    await act(async () => {
      await h.current.handleFileSelected(makeFile())
    })
    expect(h.current.phase).toBe('selecting')
    expect(h.onAnalyze).not.toHaveBeenCalled()
    await act(async () => {
      await h.current.handlePlayerSelected(7, { sport: 'cricket', analysis_role: 'fast_bowler' })
    })
    expect(h.onAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ sport: 'cricket', analysis_role: 'fast_bowler' }),
      7,
    )
    expect(h.current.scanResult).toMatchObject({ sport: 'cricket', analysis_role: 'fast_bowler' })
  })

  test('multiple players share one scan and retain a replay group after failure', async () => {
    const h = await load(true)
    h.scanVideoWithProgress.mockResolvedValueOnce(scanResult)
    h.streamScanProgress.mockImplementationOnce(async function* () {
      yield { total: 1, current: 1, complete: true, error: null }
    })
    await act(async () => {
      await h.current.handleFileSelected(makeFile())
    })
    h.onAnalyze.mockRejectedValueOnce(new Error('temporary failure'))
    await act(async () => {
      await h.current.handlePlayersSelected([1, 2, 2, 999], {
        sport: 'football',
        analysis_role: 'defender',
      })
    })
    expect(h.current.scanResult.selected_player_indices).toEqual([1, 2])
    expect(h.current.scanResult.analysis_group_id).toBeTruthy()
    expect(h.onAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ selected_player_indices: [1, 2], analysis_role: 'defender' }),
      1,
    )
    expect(h.current.phase).toBe('error')
  })

  test('multi-player scan moves to selecting and uses active angle for analysis', async () => {
    const h = await load()
    h.scanVideoWithProgress.mockResolvedValueOnce(scanResult)
    h.streamScanProgress.mockImplementationOnce(async function* () {
      yield { total: 10, current: 5, complete: false, error: null }
      yield { total: 10, current: 10, complete: true, error: null }
    })

    await act(async () => {
      await h.current.handleFileSelected(makeFile())
    })
    await flush()

    expect(h.current.phase).toBe('selecting')
    expect(h.current.scanResult?.session_token).toBe('sess-1')

    await act(async () => {
      await h.current.handlePlayerSelected(2)
    })
    await flush()
    expect(h.onAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ session_token: 'sess-1' }),
      2,
    )
  })

  test('SSE ending without complete fails with SCAN_FAILED', async () => {
    const h = await load()
    h.scanVideoWithProgress.mockResolvedValueOnce(scanResult)
    h.streamScanProgress.mockImplementationOnce(async function* () {
      yield { total: 10, current: 3, complete: false, error: null }
      // ends without complete
    })

    await act(async () => {
      await h.current.handleFileSelected(makeFile())
    })
    await flush()

    expect(h.current.phase).toBe('error')
    expect(h.current.errorStatus?.code).toBe('SCAN_FAILED')
  })

  test('reset aborts active scan and returns to idle', async () => {
    const h = await load()
    const upload = deferred<any>()
    h.scanVideoWithProgress.mockImplementationOnce((_f: any, _p: any, _a: any, opts: any) => {
      opts?.signal?.addEventListener('abort', () =>
        upload.reject(new DOMException('Aborted', 'AbortError')),
      )
      return upload.promise
    })
    h.streamScanProgress.mockImplementationOnce(async function* () {})

    await act(async () => {
      void h.current.handleFileSelected(makeFile())
    })
    await flush(2)
    expect(h.current.phase).toBe('uploading')

    await act(async () => {
      h.current.reset()
    })
    await flush()

    expect(h.current.phase).toBe('idle')
    expect(h.current.scanResult).toBeNull()
    expect(h.current.errorStatus).toBeNull()
  })

  test('scan-stage timeout after upload fails with REQUEST_TIMEOUT', async () => {
    vi.useFakeTimers()
    const h = await load()
    h.scanVideoWithProgress.mockResolvedValueOnce(scanResult)
    h.streamScanProgress.mockImplementationOnce(async function* (
      _token: string,
      signal?: AbortSignal,
    ) {
      await new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
          return
        }
        signal?.addEventListener(
          'abort',
          () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
      yield { total: 1, current: 1, complete: true, error: null }
    })

    await act(async () => {
      void h.current.handleFileSelected(makeFile())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 50)
    })
    await flush()

    expect(h.current.phase).toBe('error')
    expect(h.current.errorStatus?.code).toBe('REQUEST_TIMEOUT')
  })

  test.each(['resolves', 'rejects'])(
    'stale scan is ignored when a newer scan starts and the old upload %s',
    async (outcome) => {
      const h = await load()
      const firstUpload = deferred<any>()
      h.scanVideoWithProgress
        .mockImplementationOnce(() => firstUpload.promise)
        .mockResolvedValueOnce({ ...scanResult, session_token: 'sess-2' })
      h.streamScanProgress.mockImplementation(async function* (token: string) {
        yield { total: 1, current: 1, complete: true, error: null, session_token: token }
      })

      await act(async () => {
        void h.current.handleFileSelected(makeFile())
      })
      await flush(2)
      expect(h.current.phase).toBe('uploading')

      await act(async () => {
        await h.current.handleFileSelected(makeFile())
      })
      await flush()

      expect(h.current.scanResult?.session_token).toBe('sess-2')

      await act(async () => {
        if (outcome === 'rejects') firstUpload.reject(new Error('Old upload failed'))
        else firstUpload.resolve({ ...scanResult, session_token: 'sess-1' })
      })
      await flush()

      expect(h.current.scanResult?.session_token).toBe('sess-2')
      expect(h.current.phase).toBe('selecting')
    },
  )
})
