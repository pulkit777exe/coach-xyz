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

function mkStatus(overrides: Record<string, unknown> = {}) {
  return {
    job_id: 'job-1',
    state: 'analyzing',
    stage: 1,
    stage_name: 'Analyzing',
    progress: 40,
    complete: false,
    summary: null,
    video_ready: false,
    error: null,
    error_code: null,
    retryable: true,
    ...overrides,
  }
}

async function load(opts?: {
  initialJobId?: string | null
  auth0Id?: string | null
  fetchStatus?: (jobId: string) => Promise<any>
  cancelAnalysisImpl?: (jobId: string) => Promise<{ cancelled: boolean }>
}) {
  let pollConfig: any = null
  const stop = vi.fn()
  const refresh = vi.fn()
  const resetFlow = vi.fn()
  const notifyError = vi.fn()
  const notifySuccess = vi.fn()
  const cancelGuestAnalysis = vi.fn(async () => ({ cancelled: true }))
  const cancelOwnedAnalysis = vi.fn(async () => ({ cancelled: true }))
  const fetchStatus = opts?.fetchStatus ?? vi.fn(async () => mkStatus())

  vi.doMock('next/navigation', () => ({
    useRouter: () => ({ push: vi.fn() }),
    usePathname: () => '/',
  }))
  vi.doMock('@/lib/scan', () => ({
    startAnalysis: vi.fn(async () => ({ job_id: 'new-job' })),
    getJobStatus: vi.fn(async () => mkStatus()),
    cancelGuestAnalysis,
  }))
  vi.doMock('@/lib/jobPolling', () => ({
    COLD_START_MAX_FAILURES: 8,
    startJobPolling: (config: any) => {
      pollConfig = config
      return { stop, refresh }
    },
  }))
  vi.doMock('@/lib/useScanFlow', () => ({
    useScanFlow: () => ({
      phase: 'idle',
      uploadProgress: null,
      scanResult: null,
      angleScans: [],
      activeAngle: 'primary',
      selectedPlayerIndex: null,
      errorStatus: null,
      handleFileSelected: vi.fn(),
      handleAddAngle: vi.fn(),
      handleAngleChange: vi.fn(),
      handlePlayerSelected: vi.fn(),
      handlePlayersSelected: vi.fn(),
      reset: resetFlow,
      revive: vi.fn(),
    }),
  }))
  vi.doMock('@/lib/library', () => ({
    cancelAnalysis: cancelOwnedAnalysis,
  }))

  const mod = await import('@/lib/usePipeline')
  let current: any = null

  function Harness() {
    current = mod.usePipeline(
      opts?.auth0Id === null ? null : 'auth|1',
      opts?.initialJobId ?? null,
      {
        fetchStatus,
        notify: { error: notifyError, success: notifySuccess },
        cancelAnalysisImpl: opts?.cancelAnalysisImpl,
      },
    )
    return null
  }

  await act(async () => {
    root.render(<Harness />)
  })
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }

  return {
    get current() {
      return current
    },
    get pollConfig() {
      return pollConfig
    },
    stop,
    refresh,
    resetFlow,
    notifyError,
    notifySuccess,
    cancelGuestAnalysis,
    cancelOwnedAnalysis,
  }
}

describe('usePipeline refresh / cancel / reconnect / resume', () => {
  test('resumes an in-progress job by polling and starts from its current phase', async () => {
    const h = await load({
      initialJobId: 'job-1',
      fetchStatus: vi.fn(async () => mkStatus({ progress: 100 })),
    })
    expect(h.current.jobId).toBe('job-1')
    expect(h.current.pipelineState).toBe('analyzing')
    expect(h.current.jobStatus.progress).toBe(99) // capped while running
    expect(h.pollConfig).toBeTruthy()
    expect(h.stop).not.toHaveBeenCalled()
  })

  test('queued and detecting engine jobs remain in cancellable analysis progress', async () => {
    const h = await load({
      auth0Id: null,
      initialJobId: 'job-1',
      fetchStatus: vi.fn(async () =>
        mkStatus({ state: 'scanning', stage: 0, stage_name: 'Queued', progress: 0 }),
      ),
    })
    expect(h.current.pipelineState).toBe('analyzing')
    await act(async () =>
      h.pollConfig.onStatus(mkStatus({ state: 'uploading', stage: 0, stage_name: 'Queued' })),
    )
    expect(h.current.pipelineState).toBe('analyzing')
    await act(async () =>
      h.pollConfig.onStatus(
        mkStatus({ state: 'scanning', stage: 1, stage_name: 'Detecting players' }),
      ),
    )
    expect(h.current.pipelineState).toBe('analyzing')
    await act(async () => h.current.handleCancel())
    expect(h.cancelGuestAnalysis).toHaveBeenCalledWith('job-1')
  })

  test('resuming a completed job paints results without polling', async () => {
    const h = await load({
      initialJobId: 'job-1',
      fetchStatus: vi.fn(async () => mkStatus({ complete: true, progress: 100 })),
    })
    expect(h.current.pipelineState).toBe('completed')
    expect(h.current.jobStatus.complete).toBe(true)
    expect(h.pollConfig).toBeNull()
    expect(h.notifySuccess).not.toHaveBeenCalled()
  })

  test('resuming a failed completed job lands on error', async () => {
    const h = await load({
      initialJobId: 'job-1',
      fetchStatus: vi.fn(async () =>
        mkStatus({
          complete: true,
          error: 'Engine failed.',
          error_code: 'ANALYSIS_FAILED',
          retryable: true,
        }),
      ),
    })
    expect(h.current.pipelineState).toBe('error')
    expect(h.current.errorStatus.code).toBe('ANALYSIS_FAILED')
  })

  test('refresh event and reconnect events trigger an immediate re-poll', async () => {
    const h = await load({ initialJobId: 'job-1' })
    await act(async () => {
      h.current.handleRefreshStatus()
    })
    expect(h.refresh).toHaveBeenCalledTimes(1)

    await act(async () => {
      h.current.send({ type: 'refresh' })
    })
    expect(h.refresh).toHaveBeenCalledTimes(2)

    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(h.refresh).toHaveBeenCalledTimes(3)

    await act(async () => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(h.refresh).toHaveBeenCalledTimes(4)
  })

  test('cancel stops polling and resets the pipeline once the server confirms', async () => {
    let resolveCancel!: (v: { cancelled: boolean }) => void
    const cancel = vi.fn(
      () =>
        new Promise<{ cancelled: boolean }>((resolve) => {
          resolveCancel = resolve
        }),
    )
    const h = await load({ initialJobId: 'job-1', cancelAnalysisImpl: cancel })
    expect(h.current.pipelineState).toBe('analyzing')

    await act(async () => {
      h.current.handleCancel()
    })
    expect(cancel).toHaveBeenCalledWith('job-1')
    expect(h.current.isCancelling).toBe(true)
    await act(async () => {
      h.current.handleCancel()
    })
    expect(cancel).toHaveBeenCalledTimes(1)
    // Polling continues until the cancel request succeeds.
    expect(h.stop).not.toHaveBeenCalled()

    await act(async () => {
      resolveCancel({ cancelled: true })
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(h.stop).toHaveBeenCalled()
    expect(h.resetFlow).toHaveBeenCalled()
    expect(h.current.jobId).toBeNull()
    expect(h.current.pipelineState).toBe('idle')

    await act(async () => {
      h.current.send({ type: 'cancel' })
    })
    // No job id left: cancel falls back to a local reset without calling the API.
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  test('guest cancellation stays on the anonymous capability route', async () => {
    const h = await load({ auth0Id: null, initialJobId: 'job-1' })
    await act(async () => h.current.handleCancel())
    expect(h.cancelGuestAnalysis).toHaveBeenCalledWith('job-1')
    expect(h.cancelOwnedAnalysis).not.toHaveBeenCalled()
    expect(h.current.pipelineState).toBe('idle')
  })

  test('cancel failure surfaces an error and leaves polling active', async () => {
    const cancel = vi.fn(async () => {
      throw new Error('cancel failed')
    })
    const h = await load({ initialJobId: 'job-1', cancelAnalysisImpl: cancel })
    await act(async () => {
      h.current.handleCancel()
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(h.notifyError).toHaveBeenCalledWith('UNKNOWN', 'Error: cancel failed')
    expect(h.current.cancelError).toBe('Error: cancel failed')
    expect(h.current.isCancelling).toBe(false)
    expect(h.stop).not.toHaveBeenCalled()
    expect(h.current.pipelineState).toBe('analyzing')
  })
})
