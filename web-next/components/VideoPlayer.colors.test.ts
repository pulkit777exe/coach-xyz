// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { eventMarkerClass } from '@/components/VideoPlayer'
import type { ShotEvent } from '@/types'

const event = (form_score: number | null, event_state: ShotEvent['event_state'] = 'confirmed') =>
  ({ timestamp: 1, event_type: 'shot', form_score, event_state }) as ShotEvent

describe('video timeline uses semantic score and review colours', () => {
  test('maps confirmed scores onto the three theme tokens', () => {
    expect(eventMarkerClass(event(10))).toBe('bg-success')
    expect(eventMarkerClass(event(8))).toBe('bg-success')
    expect(eventMarkerClass(event(7.9))).toBe('bg-warning')
    expect(eventMarkerClass(event(5))).toBe('bg-warning')
    expect(eventMarkerClass(event(4.9))).toBe('bg-danger')
    expect(eventMarkerClass(event(0))).toBe('bg-danger')
    expect(eventMarkerClass(event(null))).toBe('bg-muted-foreground')
  })

  test('unconfirmed moments never display an assessment colour', () => {
    expect(eventMarkerClass(event(10, 'candidate'))).toBe('bg-warning')
    expect(eventMarkerClass(event(0, 'uncertain'))).toBe('bg-warning')
  })
})
