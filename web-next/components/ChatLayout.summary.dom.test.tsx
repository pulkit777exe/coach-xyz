// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AnalysisSummary, JobStatus } from '@/types'

vi.mock('@/components/ChatPanel', () => ({ default: () => null }))
vi.mock('@/components/ClipsSection', () => ({ default: () => null }))
vi.mock('@/components/FindingsTimeline', () => ({ default: () => null }))
vi.mock('@/components/VideoPlayer', () => ({
  VideoPlayer: () => null,
}))
vi.mock('@/lib/library', () => ({ reviewFinding: vi.fn() }))

import ChatLayout from '@/components/ChatLayout'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

function statusWithSummary(summary: Partial<AnalysisSummary>): JobStatus {
  return {
    job_id: 'job-1',
    state: 'completed',
    stage: 4,
    stage_name: 'done',
    progress: 100,
    complete: true,
    summary: {
      sport: 'basketball',
      form_score: null,
      overall_rating: null,
      top_tips: [],
      summary: '',
      strengths: [],
      shot_events: [],
      ...summary,
    },
    video_ready: false,
    error: null,
    error_code: null,
    retryable: false,
  }
}

async function renderLayout(summary: Partial<AnalysisSummary>) {
  await act(async () => {
    root.render(
      <ChatLayout
        auth0Id="auth0|u1"
        jobId="job-1"
        jobStatus={statusWithSummary(summary)}
        onBackToResults={() => {}}
      />,
    )
  })
  return container.textContent ?? ''
}

describe('ChatLayout analysis summary reads', () => {
  test('renders safe score + event-count values from the shared readers', async () => {
    const text = await renderLayout({
      form_score: 7.2,
      event_detection: {
        method: 'test',
        candidate_count: 4,
        confirmed: 3,
        uncertain: 0,
        rejected: 1,
        candidate: 1,
        validation_status: 'ok',
        note: '',
      },
    })

    expect(text).toContain('7.2/10')
    expect(text).toContain('3')
  })

  test('renders — instead of NaN/noisy values for invalid numeric fields', async () => {
    const text = await renderLayout({ form_score: NaN })

    expect(text).not.toContain('NaN/10')
    expect(text).toContain('—')
  })
})
