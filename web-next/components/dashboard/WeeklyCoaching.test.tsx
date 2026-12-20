import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'
import WeeklyCoaching from './WeeklyCoaching'
import type { DashboardAnalysis } from '@/lib/library'
import type { TrainingObjective } from '@/lib/org/objectives'
import type { Student } from '@/lib/org/types'

describe('Weekly coaching', () => {
  test('links flagged clips and due or completed objectives to the athlete', () => {
    const athlete = { id: 'athlete', full_name: 'Ari' } as Student
    const objective = {
      id: 'one',
      title: 'Balance drill',
      student_id: athlete.id,
      status: 'done',
      updated_at: new Date().toISOString(),
    } as TrainingObjective
    const due = {
      ...objective,
      id: 'two',
      title: 'Follow-up clip',
      status: 'active',
      due_on: '2020-01-01',
    } as TrainingObjective
    const analysis = {
      server_job_id: 'clip',
      student_id: athlete.id,
      complete: true,
      summary_json: { needs_review: true },
    } as DashboardAnalysis
    const markup = renderToStaticMarkup(
      <WeeklyCoaching
        objectives={{ objectives: [objective, due] }}
        roster={{ students: [athlete] }}
        analyses={[analysis]}
        events={[]}
      />,
    )
    expect(markup).toContain('/dashboard/analysis/clip')
    expect(markup).toContain('/dashboard/students/athlete')
    expect(markup).toContain('Ari')
    expect(markup).toContain('Balance drill')
    expect(markup).toContain('Follow-up clip')
  })
  test('distinguishes unavailable data from successful empty responses', () => {
    const markup = renderToStaticMarkup(
      <WeeklyCoaching objectives={null} roster={null} analyses={null} events={null} />,
    )
    expect(markup).toContain('Review information unavailable')
    expect(markup).toContain('Objectives unavailable')
    expect(markup).toContain('Schedule unavailable')
  })
})
