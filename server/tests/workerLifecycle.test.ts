// ── workerLifecycle tests (pure gain: zero queue tests existed) ─────────────
// All adapters are exercised with in-memory fakes — no Postgres,
// or Supabase. Importing the lifecycle module is side-effect free when the
// Upstash env is unset (queues stay null, workers start only via bootWorkers).

import { describe, expect, mock, test } from 'bun:test'
import {
  STUCK_SWEEP_INITIAL_DELAY_MS,
  STUCK_SWEEP_INTERVAL_MS,
  RETENTION_SWEEP_INITIAL_DELAY_MS,
  RETENTION_SWEEP_INTERVAL_MS,
  bootWorkerRuntime,
  classifyProcessorError,
  extractUnrecoverableCode,
  handleAnalysisFailure,
  handleReportFailure,
  isTerminalJobState,
  pruneOldAnalyses,
  runAiReportProcessor,
  runAnalysisProcessor,
  shouldMarkAnalysisFailed,
  startSweeps,
  toClaimedAnalysis,
  toClaimedReport,
  waitUntilIdle,
} from '../src/lib/workerLifecycle'
import type { AnalysisPayload, AiReportPayload } from '../src/lib/workerLifecycle'

const analysisData = (overrides: Partial<AnalysisPayload> = {}): AnalysisPayload => ({
  server_job_id: 'srv-1',
  engine_job_id: 'eng-1',
  session_token: null,
  player_index: null,
  video_key: null,
  owner_ids: [],
  ...overrides,
})

const reportData = (overrides: Partial<AiReportPayload> = {}): AiReportPayload => ({
  report_job_id: 'rep-job-1',
  auth0_id: 'auth0|coach-1',
  report_type: 'progress',
  report_context: {},
  ...overrides,
})

const engineError = (code: string, retryable: boolean) => ({
  code,
  message: `${code} happened`,
  layer: 'engine' as const,
  retryable,
})

// ── Retry mapping ────────────────────────────────────────────────────────────

describe('classifyProcessorError', () => {
  test('non-retryable engine error maps to doomed (UnrecoverableError path)', () => {
    const mapped = classifyProcessorError(engineError('NO_PLAYERS_DETECTED', false))
    expect(mapped.retryable).toBe(false)
    expect(mapped.code).toBe('NO_PLAYERS_DETECTED')
  })

  test('retryable engine error keeps its identity for BullMQ retries', () => {
    const err = engineError('GEMINI_TIMEOUT', true)
    const mapped = classifyProcessorError(err)
    expect(mapped.retryable).toBe(true)
    expect(mapped.error).toBe(err)
  })

  test('plain errors wrap as retryable ENGINE_ERROR by default', () => {
    const mapped = classifyProcessorError(new Error('boom'))
    expect(mapped.retryable).toBe(true)
    expect(mapped.code).toBe('ENGINE_ERROR')
    expect(mapped.message).toBe('boom')
  })
})

describe('runAnalysisProcessor retry mapping', () => {
  test('a missing engine result leaves the durable job retryable', async () => {
    const deps = {
      analyzeVideo: async () => {},
      getEngineJobStatus: async () => ({ status: 'not_found' as const }),
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
    }
    await expect(
      runAnalysisProcessor(analysisData(), async () => 'processing', deps),
    ).rejects.toThrow('Engine result is not available yet.')
  })

  test('accepted analysis polls through progress and a temporary disconnect without resubmitting', async () => {
    const pending = {
      status: 'found' as const,
      data: { state: 'analyzing', complete: false, progress: 25 },
    }
    const terminal = {
      status: 'found' as const,
      data: { state: 'completed', complete: true, progress: 100 },
    }
    const getEngineJobStatus = mock()
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ status: 'transient_error' })
      .mockResolvedValueOnce(terminal)
    const analyzeVideo = mock(async () => {})
    const persistAnalysisStatus = mock(async () => {})
    await runAnalysisProcessor(analysisData(), async () => 'processing', {
      analyzeVideo,
      getEngineJobStatus,
      persistAnalysisStatus,
      getJob: async () => null,
      wait: async () => {},
    })
    expect(analyzeVideo).toHaveBeenCalledTimes(1)
    expect(getEngineJobStatus).toHaveBeenCalledTimes(3)
    expect(persistAnalysisStatus).toHaveBeenCalledTimes(1)
  })

  test('non-retryable engine failure throws UnrecoverableError CODE: message', async () => {
    let calls = 0
    const deps = {
      analyzeVideo: async () => {
        calls++
        throw engineError('VIDEO_DECODE_FAILED', false)
      },
      getEngineJobStatus: async () => {
        throw new Error('unreachable')
      },
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
    }
    const thrown = await runAnalysisProcessor(analysisData(), async () => 'active', deps).catch(
      (e) => e,
    )
    expect(calls).toBe(1)
    expect((thrown as Error).name).toBe('UnrecoverableError')
    expect((thrown as Error).message).toBe('VIDEO_DECODE_FAILED: VIDEO_DECODE_FAILED happened')
  })

  test('retryable engine failure rethrows the engine error (BullMQ retries)', async () => {
    const err = engineError('GEMINI_TIMEOUT', true)
    const deps = {
      analyzeVideo: async () => {
        throw err
      },
      getEngineJobStatus: async () => {
        throw new Error('unreachable')
      },
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
    }
    const thrown = await runAnalysisProcessor(analysisData(), async () => 'active', deps).catch(
      (e) => e,
    )
    expect(thrown).toBe(err)
  })
})

describe('runAiReportProcessor retry mapping', () => {
  const baseDeps = () => {
    const patches: unknown[] = []
    return {
      patches,
      deps: {
        updateAiReportJob: async (_id: string, patch: unknown) => {
          patches.push(patch)
          return null
        },
        generateAiReport: async () => ({ report: {}, raw: 'raw' }),
        publishReport: async (id: string) => {
          patches.push({ published: id })
          return { id: 'rep-1' }
        },
      },
    }
  }

  test('non-retryable failure marks the job failed then throws UnrecoverableError', async () => {
    const { patches, deps } = baseDeps()
    const failing = {
      ...deps,
      generateAiReport: async () => {
        throw engineError('GEMINI_QUOTA_EXCEEDED', false)
      },
    }
    const thrown = await runAiReportProcessor(reportData(), async () => 'active', failing).catch(
      (e) => e,
    )
    expect((thrown as Error).name).toBe('UnrecoverableError')
    expect(patches).toEqual([
      { status: 'running', progress: 10 },
      { status: 'failed', error: 'GEMINI_QUOTA_EXCEEDED: GEMINI_QUOTA_EXCEEDED happened' },
    ])
  })

  test('success persists the report row and marks the job done', async () => {
    const { patches, deps } = baseDeps()
    const result = await runAiReportProcessor(reportData(), async () => 'active', deps)
    expect(result).toEqual({ ok: true })
    expect(patches[patches.length - 1]).toEqual({ published: reportData().report_job_id })
  })

  test('forwards prompt_version only when the flag-selected payload carries it', async () => {
    const seen: unknown[] = []
    const deps = {
      updateAiReportJob: async () => null,
      generateAiReport: async (payload: unknown) => {
        seen.push(payload)
        return { report: {}, raw: 'raw' }
      },
      publishReport: async () => ({ id: 'rep-1' }),
    }
    await runAiReportProcessor(reportData(), async () => 'active', deps)
    await runAiReportProcessor(reportData({ prompt_version: 'v2' }), async () => 'active', deps)
    expect(seen[0]).not.toHaveProperty('prompt_version')
    expect((seen[1] as { prompt_version?: string }).prompt_version).toBe('v2')
  })
})

// ── Idempotency ──────────────────────────────────────────────────────────────

describe('isTerminalJobState', () => {
  test('completed/failed are terminal; active/waiting/null are not', () => {
    expect(isTerminalJobState('completed')).toBe(true)
    expect(isTerminalJobState('failed')).toBe(true)
    expect(isTerminalJobState('active')).toBe(false)
    expect(isTerminalJobState('waiting')).toBe(false)
    expect(isTerminalJobState(null)).toBe(false)
    expect(isTerminalJobState(undefined)).toBe(false)
  })
})

describe('processor idempotency', () => {
  test('analysis skips engine call when already terminal', async () => {
    let calls = 0
    const deps = {
      analyzeVideo: async () => {
        calls++
      },
      getEngineJobStatus: async () => ({ status: 'not_found' as const }),
      getJob: async () => null,
      persistAnalysisStatus: async () => {},
    }
    for (const state of ['completed', 'failed']) {
      const result = await runAnalysisProcessor(analysisData(), async () => state, deps)
      expect(result).toEqual({ ok: true, skipped: 'already_terminal' })
    }
    expect(calls).toBe(0)
  })

  test('report skips engine call when already terminal', async () => {
    let calls = 0
    const deps = {
      updateAiReportJob: async () => null,
      generateAiReport: async () => {
        calls++
        return { report: {}, raw: 'raw' }
      },
      publishReport: async () => ({ id: 'rep-1' }),
    }
    const result = await runAiReportProcessor(reportData(), async () => 'completed', deps)
    expect(result).toEqual({ ok: true, skipped: 'already_terminal' })
    expect(calls).toBe(0)
  })
})

// ── Persist-on-failure ───────────────────────────────────────────────────────

describe('shouldMarkAnalysisFailed', () => {
  test('exhausted retries mark; remaining retries do not', () => {
    expect(
      shouldMarkAnalysisFailed({ attemptsMade: 3, attempts: 3, failedReason: 'boom' }).mark,
    ).toBe(true)
    expect(
      shouldMarkAnalysisFailed({ attemptsMade: 1, attempts: 3, failedReason: 'boom' }).mark,
    ).toBe(false)
  })

  test('unrecoverable marks even with retries remaining', () => {
    const r = shouldMarkAnalysisFailed({
      attemptsMade: 0,
      attempts: 3,
      failedReason: 'UnrecoverableError: VIDEO_DECODE_FAILED: bad file',
    })
    expect(r).toEqual({ mark: true, unrecoverable: true })
  })
})

describe('extractUnrecoverableCode', () => {
  test('takes the leading CODE token; null-safe', () => {
    expect(extractUnrecoverableCode('UnrecoverableError: VIDEO_DECODE_FAILED: bad')).toBe(
      'VIDEO_DECODE_FAILED',
    )
    expect(extractUnrecoverableCode(null)).toBe(null)
    expect(extractUnrecoverableCode(undefined)).toBe(null)
  })
})

describe('handleAnalysisFailure', () => {
  const failureDeps = () => {
    const calls = { mark: [] as unknown[], persist: [] as unknown[] }
    return {
      calls,
      deps: {
        markEngineJobFailed: async (
          engineJobId: string,
          message: string,
          code: string,
          retryable: boolean,
          serverJobId?: string | null,
        ) => {
          calls.mark.push({ engineJobId, message, code, retryable, serverJobId })
        },
        getJob: async () => ({ model: 'gemini-2.5-flash' }) as never,
        persistAnalysisStatus: async (record: unknown) => {
          calls.persist.push(record)
        },
      },
    }
  }

  test('exhausted retries mark the engine job + persist Failed history', async () => {
    const { calls, deps } = failureDeps()
    const job = {
      attemptsMade: 3,
      opts: { attempts: 3 },
      data: analysisData(),
    }
    const result = await handleAnalysisFailure(
      { jobId: 'bull-1', failedReason: 'Error: timeout' },
      async () => job,
      deps,
    )
    expect(result).toEqual({ handled: true, errorCode: 'ANALYSIS_FAILED', retryable: true })
    expect(calls.mark).toEqual([
      {
        engineJobId: 'eng-1',
        message: 'Analysis failed after retries. Please try again.',
        code: 'ANALYSIS_FAILED',
        retryable: true,
        serverJobId: 'srv-1',
      },
    ])
    expect(calls.persist.length).toBe(1)
    const record = calls.persist[0] as {
      serverJobId: string
      status: { stage: number; stage_name: string; complete: boolean; error_code: string }
    }
    expect(record.serverJobId).toBe('srv-1')
    expect(record.status.stage).toBe(-1)
    expect(record.status.stage_name).toBe('Failed')
    expect(record.status.complete).toBe(true)
    expect(record.status.error_code).toBe('ANALYSIS_FAILED')
  })

  test('unrecoverable failure persists with retryable=false', async () => {
    const { calls, deps } = failureDeps()
    const job = { attemptsMade: 0, opts: { attempts: 3 }, data: analysisData() }
    const result = await handleAnalysisFailure(
      { jobId: 'bull-1', failedReason: 'UnrecoverableError: VIDEO_DECODE_FAILED: bad file' },
      async () => job,
      deps,
    )
    expect(result.handled).toBe(true)
    expect(result.retryable).toBe(false)
    expect((calls.mark[0] as { retryable: boolean }).retryable).toBe(false)
  })

  test('attempt-1 permanent failure persists terminal status (D6)', async () => {
    const { calls, deps } = failureDeps()
    const job = { attemptsMade: 1, opts: { attempts: 3 }, data: analysisData() }
    const result = await handleAnalysisFailure(
      { jobId: 'bull-1', failedReason: 'UnrecoverableError: VIDEO_DECODE_FAILED: bad file' },
      async () => job,
      deps,
    )
    expect(result.handled).toBe(true)
    expect(result.retryable).toBe(false)
    expect(calls.mark.length).toBe(1)
    expect(calls.persist.length).toBe(1)
    const record = calls.persist[0] as {
      status: {
        stage: number
        stage_name: string
        complete: boolean
        error_code: string
        retryable: boolean
      }
    }
    expect(record.status.stage_name).toBe('Failed')
    expect(record.status.complete).toBe(true)
    expect(record.status.retryable).toBe(false)
  })

  test('missing engine job → not handled', async () => {
    const { deps } = failureDeps()
    expect(await handleAnalysisFailure({ jobId: 'x' }, async () => null, deps)).toEqual({
      handled: false,
    })
    expect(
      await handleAnalysisFailure({ jobId: 'x' }, async () => ({ data: {} }) as never, deps),
    ).toEqual({ handled: false })
  })
})

describe('handleReportFailure', () => {
  test('exhausted retries mark the report job record failed', async () => {
    const updates: unknown[] = []
    const result = await handleReportFailure(
      { jobId: 'bull-r', failedReason: 'Error: llm down' },
      async () => ({
        attemptsMade: 3,
        opts: { attempts: 3 },
        data: { report_job_id: 'rep-job-1' },
      }),
      {
        updateAiReportJob: async (_id: string, patch: unknown) => {
          updates.push(patch)
          return null
        },
      },
    )
    expect(result).toEqual({ handled: true })
    expect(updates).toEqual([{ status: 'failed', error: 'Error: llm down' }])
  })

  test('missing id → not handled', async () => {
    const noop = { updateAiReportJob: async () => null }
    expect(await handleReportFailure({ jobId: 'b' }, async () => null, noop)).toEqual({
      handled: false,
    })
  })

  test('attempt-1 permanent failure marks report failed (D6)', async () => {
    const updates: unknown[] = []
    const result = await handleReportFailure(
      { jobId: 'bull-r', failedReason: 'UnrecoverableError: BAD_INPUT: bad' },
      async () => ({
        attemptsMade: 1,
        opts: { attempts: 3 },
        data: { report_job_id: 'rep-job-1' },
      }),
      {
        updateAiReportJob: async (_id: string, patch: unknown) => {
          updates.push(patch)
          return null
        },
      },
    )
    expect(result).toEqual({ handled: true })
    expect(updates).toEqual([{ status: 'failed', error: 'UnrecoverableError: BAD_INPUT: bad' }])
  })
})

// ── Boot ordering ────────────────────────────────────────────────────────────

describe('bootWorkerRuntime', () => {
  test('recovers interrupted claims before starting the drain', async () => {
    const order: string[] = []
    await bootWorkerRuntime({
      recoverStuck: async () => {
        order.push('recover')
      },
      startDrain: () => {
        order.push('start-drain')
      },
      startSweeps: () => {
        order.push('start-sweeps')
        return { stop: () => {} }
      },
      registerSignals: () => {
        order.push('signals')
      },
      drain: async () => {
        order.push('drain')
      },
    })
    expect(order).toEqual(['recover', 'start-drain', 'start-sweeps', 'signals', 'drain'])
  })

  test('still starts drain, sweeps and signals when boot recovery fails', async () => {
    const order: string[] = []
    await bootWorkerRuntime({
      recoverStuck: async () => {
        throw new Error('db unavailable')
      },
      startDrain: () => {
        order.push('start-drain')
      },
      startSweeps: () => {
        order.push('start-sweeps')
        return { stop: () => {} }
      },
      registerSignals: () => {
        order.push('signals')
      },
      drain: async () => {
        order.push('drain')
      },
    })
    expect(order).toEqual(['start-drain', 'start-sweeps', 'signals', 'drain'])
  })
})

// ── Sweep scheduling ─────────────────────────────────────────────────────────

describe('pruneOldAnalyses', () => {
  test('returns pruned count; errors resolve to 0', async () => {
    expect(await pruneOldAnalyses(async () => 7)).toBe(7)
    expect(
      await pruneOldAnalyses(async () => {
        throw new Error('db down')
      }),
    ).toBe(0)
  })
})

describe('startSweeps', () => {
  test('registers 10-min + daily intervals, staggered initial runs, and stops both', () => {
    const intervals: number[] = []
    const timeouts: number[] = []
    const cleared: unknown[] = []
    let unrefs = 0
    const handles = [{ id: 'stuck' }, { id: 'retention' }]
    let n = 0
    const stopper = startSweeps(
      () => {},
      () => {},
      {
        setIntervalFn: ((fn: () => void, ms: number) => {
          void fn
          intervals.push(ms)
          return {
            unref: () => {
              unrefs++
            },
          }
        }) as never,
        setTimeoutFn: ((fn: () => void, ms: number) => {
          void fn
          timeouts.push(ms)
          return n++
        }) as never,
        clearIntervalFn: ((h: unknown) => {
          cleared.push(h)
        }) as never,
      },
    )
    expect(intervals).toEqual([STUCK_SWEEP_INTERVAL_MS, RETENTION_SWEEP_INTERVAL_MS])
    expect(timeouts).toEqual([STUCK_SWEEP_INITIAL_DELAY_MS, RETENTION_SWEEP_INITIAL_DELAY_MS])
    expect(unrefs).toBe(2)
    void handles
    stopper.stop()
    expect(cleared.length).toBe(2)
  })

  test('sweep callbacks invoke the injected runners', () => {
    const ran: string[] = []
    const fns: Array<() => void> = []
    startSweeps(
      () => {
        ran.push('stuck')
      },
      () => {
        ran.push('retention')
      },
      {
        setIntervalFn: (() => ({ unref: () => {} })) as never,
        setTimeoutFn: ((fn: () => void) => {
          fns.push(fn)
          return 0
        }) as never,
      },
    )
    for (const fn of fns) fn()
    expect(ran).toEqual(['stuck', 'retention'])
  })
})

describe('waitUntilIdle', () => {
  test('returns true immediately when nothing is in flight', async () => {
    const idle = await waitUntilIdle(
      () => ({ analysis: 0, report: 0, cancellations: 0, draining: false }),
      50,
      5,
    )
    expect(idle).toBe(true)
  })

  test('waits for in-flight work to drain', async () => {
    let analysis = 2
    setTimeout(() => {
      analysis = 0
    }, 20)
    const idle = await waitUntilIdle(
      () => ({ analysis, report: 0, cancellations: 0, draining: false }),
      200,
      5,
    )
    expect(idle).toBe(true)
  })

  test('returns false when work is still in flight at timeout', async () => {
    const idle = await waitUntilIdle(
      () => ({ analysis: 1, report: 0, cancellations: 0, draining: false }),
      30,
      5,
    )
    expect(idle).toBe(false)
  })

  test('treats an active drain as not idle', async () => {
    let draining = true
    setTimeout(() => {
      draining = false
    }, 20)
    const idle = await waitUntilIdle(
      () => ({ analysis: 0, report: 0, cancellations: 0, draining }),
      200,
      5,
    )
    expect(idle).toBe(true)
  })

  test('waits for in-flight cancellation delivery', async () => {
    let cancellations = 1
    setTimeout(() => {
      cancellations = 0
    }, 20)
    const idle = await waitUntilIdle(
      () => ({ analysis: 0, report: 0, cancellations, draining: false }),
      200,
      5,
    )
    expect(idle).toBe(true)
  })
})

// ── Lease token propagation ──────────────────────────────────────────────────

describe('claimed job mapping', () => {
  test('analysis wrapper preserves the fencing lease token', () => {
    const claimed = toClaimedAnalysis({
      key: 'srv-1',
      payload: analysisData(),
      attempts: 2,
      max_attempts: 3,
      lease_token: 'lease-token-1',
    })
    expect(claimed).toEqual({
      key: 'srv-1',
      payload: analysisData(),
      attempts: 2,
      max_attempts: 3,
      lease_token: 'lease-token-1',
    })
  })

  test('report wrapper preserves the fencing lease token', () => {
    const claimed = toClaimedReport({
      key: 'rep-job-1',
      payload: reportData(),
      attempts: 1,
      max_attempts: 3,
      lease_token: 'lease-token-2',
    })
    expect(claimed.lease_token).toBe('lease-token-2')
  })

  test('missing lease token maps to null rather than undefined', () => {
    const claimed = toClaimedAnalysis({
      key: 'srv-2',
      payload: analysisData({ server_job_id: 'srv-2' }),
      attempts: 1,
      max_attempts: 3,
    })
    expect(claimed.lease_token).toBeNull()
  })
})
