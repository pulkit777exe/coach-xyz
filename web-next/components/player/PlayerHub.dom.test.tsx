// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { PipelineServices, PipelineSnapshot } from '@/lib/usePipeline'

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

const baseProfile = {
  user: {
    id: 'u1',
    auth0_id: 'auth0|p1',
    email: 'p@example.com',
    name: 'Player',
    nickname: null,
    picture: null,
  },
  student: {
    id: 's1',
    user_id: 'u1',
    coach_auth0_id: 'coach|1',
    full_name: 'Player One',
    email: 'p@example.com',
    created_at: '2026-01-01T00:00:00Z',
  },
  coach_auth0_id: 'coach|1',
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function load() {
  const toastSuccess = vi.fn()
  const toastError = vi.fn()
  const meStartAnalysis = vi.fn(async () => ({ job_id: 'job-me' }))
  const getMyAnalyses = vi.fn(async () => ({ analyses: [], linked: true }))

  const send = vi.fn()
  const snapshot: PipelineSnapshot = {
    phase: 'idle',
    progress: 0,
    scanResult: null,
    angleScans: [],
    activeAngle: 'primary',
    job: { id: null, status: null },
    error: null,
  }

  const usePipeline = vi.fn(
    (_auth0Id: string | null, _initial: string | null, _services: PipelineServices) => ({
      snapshot,
      send,
    }),
  )

  const profileD = deferred<any>()
  vi.doMock('next/link', () => ({
    default: ({ href, children, ...rest }: any) => (
      <a href={href} {...rest}>
        {children}
      </a>
    ),
  }))
  vi.doMock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))
  vi.doMock('@/lib/playerUpload', () => ({ meStartAnalysis }))
  vi.doMock('@/lib/usePipeline', () => ({ usePipeline }))
  vi.doMock('@/lib/meApi', () => ({
    getMyProfile: vi.fn(() => profileD.promise),
    getMyAttendance: vi.fn(async () => ({ records: [], summary: null, linked: true })),
    getMySchedule: vi.fn(async () => ({ events: [], linked: true })),
    getMyPerformance: vi.fn(async () => ({ points: [], linked: true })),
    getMyAnalyses,
    cancelMyAnalysis: vi.fn(async () => ({ cancelled: true })),
    getMyReports: vi.fn(async () => ({ reports: [], linked: true })),
    getMyObjectives: vi.fn(async () => ({ objectives: [] })),
  }))
  vi.doMock('@/components/org/Spinner', () => ({ Spinner: () => <span>spinner</span> }))
  vi.doMock('@/components/org/PageHeader', () => ({
    default: ({ title, children }: any) => (
      <div>
        <h1>{title}</h1>
        {children}
      </div>
    ),
  }))
  vi.doMock('@/components/org/StatusPill', () => ({
    default: ({ children }: any) => <span>{children}</span>,
  }))
  vi.doMock('@/components/interior/progress-bar', () => ({
    ProgressBar: ({ label }: any) => <div>{label}</div>,
  }))
  vi.doMock('@/components/9ui/ui/button', () => ({
    Button: ({ children, onClick, ...rest }: any) => (
      <button type="button" onClick={onClick} {...rest}>
        {children}
      </button>
    ),
  }))
  vi.doMock('@/components/9ui/ui/skeleton', () => ({
    Skeleton: (props: any) => <div data-skeleton {...props} />,
  }))

  const { default: PlayerHub } = await import('./PlayerHub')
  await act(async () => {
    root.render(<PlayerHub />)
  })
  // resolve profile so the hub renders the analyze card
  await act(async () => {
    profileD.resolve(baseProfile)
  })

  return { usePipeline, send, toastSuccess, toastError, meStartAnalysis, getMyAnalyses }
}

describe('PlayerHub AnalyzeVideoCard wiring', () => {
  test('adapts usePipeline with player services and no navigation', async () => {
    const { usePipeline, toastSuccess, toastError, meStartAnalysis, getMyAnalyses } = await load()

    expect(usePipeline).toHaveBeenCalled()
    const [, , services] = usePipeline.mock.lastCall!
    expect(services.navigate).toBeUndefined()
    expect(typeof services.onCompleted).toBe('function')
    expect(typeof services.startAnalysisImpl).toBe('function')
    expect(typeof services.notify?.success).toBe('function')
    expect(typeof services.notify?.error).toBe('function')

    // startAnalysisImpl delegates to meStartAnalysis with player shape
    await services.startAnalysisImpl!(
      { session_token: 'sess-1', video_key: 'vk-1', angle: 'front', player_count: 1, players: [] },
      2,
    )
    expect(meStartAnalysis).toHaveBeenCalledWith({
      session_token: 'sess-1',
      player_index: 2,
      video_key: 'vk-1',
      angle: 'front',
    })

    // notify routes to toasts
    services.notify!.success!('done')
    services.notify!.error!('E', 'bad')
    expect(toastSuccess).toHaveBeenCalledWith('done')
    expect(toastError).toHaveBeenCalledWith('bad')

    expect(getMyAnalyses).toHaveBeenCalledTimes(1)
    await act(async () => services.onCompleted!())
    expect(getMyAnalyses).toHaveBeenCalledTimes(2)
  })

  test('file pick sends pipeline file event', async () => {
    const { send } = await load()

    const input = container.querySelector('input[type="file"]') as HTMLInputElement | null
    expect(input).toBeTruthy()
    const choose = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Choose a video'),
    )
    expect(choose).toBeTruthy()
    const open = vi.spyOn(input!, 'click')
    await act(async () => choose!.click())
    expect(open).toHaveBeenCalledOnce()
    const file = new File(['video'], 'clip.mp4', { type: 'video/mp4' })

    await act(async () => {
      Object.defineProperty(input!, 'files', { value: [file], configurable: true })
      input!.dispatchEvent(new Event('change', { bubbles: true }))
    })

    expect(send).toHaveBeenCalledWith({ type: 'file', file })
  })
})
