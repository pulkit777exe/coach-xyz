// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, test, vi } from 'vitest'
import DrillAssignment from './DrillAssignment'
import PlayerObjectiveFollowup from '@/components/player/PlayerObjectiveFollowup'
import type { MyObjectives, MyAnalyses } from '@/lib/meApi'

const { assign, submit } = vi.hoisted(() => ({ assign: vi.fn(), submit: vi.fn() }))
vi.mock('@/lib/org/objectives', () => ({ orgCreateObjective: assign }))
vi.mock('@/lib/meApi', () => ({ submitMyObjectiveFollowup: submit }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Training assignment and follow-up', () => {
  test('coach assigns an edited drill with an athlete, source, target and due date', async () => {
    assign.mockResolvedValue({ objective: { id: 'objective' } })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <DrillAssignment
            auth0Id="org"
            jobId="source"
            studentId="athlete"
            card={{
              title: 'Balance drill',
              why: null,
              cue: 'Plant foot',
              reps: '5 reps',
              successCriteria: 'Stable landing',
            }}
          />,
        ),
      )
      await act(async () => container.querySelector('button')!.click())
      const date = container.querySelector<HTMLInputElement>('input[type="date"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          date,
          '2026-12-30',
        )
        date.dispatchEvent(new Event('input', { bubbles: true }))
        date.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () =>
        container
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
      )
      expect(assign).toHaveBeenCalledWith(
        'org',
        expect.objectContaining({
          student_id: 'athlete',
          analysis_job_id: 'source',
          title: 'Balance drill',
          description: expect.stringContaining('Target: Stable landing'),
          due_on: '2026-12-30',
        }),
      )
      expect(container.textContent).toContain('Assigned.')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  test('player submits an eligible completed newer clip and sees confirmation', async () => {
    submit.mockResolvedValue({ objective: { id: 'objective' } })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const objective = {
      id: 'objective',
      status: 'active',
      analysis_job_id: 'source',
      created_at: '2026-12-01',
    } as MyObjectives['objectives'][number]
    const analyses = [
      { server_job_id: 'source', complete: true, summary_json: {}, requested_at: '2026-12-01' },
      { server_job_id: 'pending', complete: false, requested_at: '2026-12-10' },
      {
        server_job_id: 'next',
        display_name: 'Practice clip',
        complete: true,
        summary_json: {},
        requested_at: '2026-12-10',
      },
    ] as MyAnalyses['analyses']
    try {
      await act(async () =>
        root.render(<PlayerObjectiveFollowup objective={objective} analyses={analyses} />),
      )
      const select = container.querySelector('select')!
      expect(Array.from(select.options).map((option) => option.value)).toEqual(['', 'next'])
      await act(async () => {
        select.value = 'next'
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await act(async () =>
        container
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
      )
      expect(submit).toHaveBeenCalledWith('objective', 'next')
      expect(container.textContent).toContain('Follow-up submitted')
      expect(container.querySelector('a')?.getAttribute('href')).toBe('/player/analyses/next')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})
