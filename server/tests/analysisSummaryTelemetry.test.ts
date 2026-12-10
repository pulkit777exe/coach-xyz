import { describe, expect, test } from 'bun:test'

import { inspectDrillCards } from '../src/lib/analysisSummaryTelemetry'

describe('inspectDrillCards', () => {
  test('returns empty telemetry for missing or non-object summary', () => {
    const empty = {
      count: 0,
      validCount: 0,
      invalidCount: 0,
      hasStructuredFields: false,
      fallbackLikely: false,
      issues: [],
    }

    expect(inspectDrillCards(null)).toEqual(empty)
    expect(inspectDrillCards(undefined)).toEqual(empty)
    expect(inspectDrillCards('not-an-object')).toEqual(empty)
    expect(inspectDrillCards([])).toEqual(empty)
  })

  test('returns empty telemetry when drill_cards is missing', () => {
    expect(inspectDrillCards({ priority_drill: 'Do the thing' })).toEqual({
      count: 0,
      validCount: 0,
      invalidCount: 0,
      hasStructuredFields: false,
      fallbackLikely: false,
      issues: [],
    })
  })

  test('reports non-list drill_cards', () => {
    expect(inspectDrillCards({ drill_cards: { title: 'x' } })).toEqual({
      count: 0,
      validCount: 0,
      invalidCount: 0,
      hasStructuredFields: false,
      fallbackLikely: false,
      issues: ['drill_cards must be a list'],
    })
  })

  test('counts valid structured drill cards', () => {
    const result = inspectDrillCards({
      drill_cards: [
        {
          title: 'Wall release drill',
          why: 'Improve release timing',
          cue: 'Elbow under ball',
          reps: '3x10',
          success_criteria: '8/10 clean releases',
        },
        {
          title: 'Balance holds',
          why: null,
          cue: null,
          reps: null,
          success_criteria: null,
        },
      ],
      priority_drill: 'Wall release drill',
    })

    expect(result).toEqual({
      count: 2,
      validCount: 2,
      invalidCount: 0,
      hasStructuredFields: true,
      fallbackLikely: false,
      issues: [],
    })
  })

  test('reports invalid cards and field types defensively', () => {
    const result = inspectDrillCards({
      drill_cards: [
        'bad',
        { title: '  ', why: 123 },
        { cue: 'missing title' },
        { title: 'OK', reps: { bad: true }, success_criteria: false },
      ],
    })

    expect(result.count).toBe(4)
    expect(result.validCount).toBe(0)
    expect(result.invalidCount).toBe(4)
    expect(result.hasStructuredFields).toBe(true)
    expect(result.fallbackLikely).toBe(false)
    expect(result.issues).toEqual([
      'drill_cards[0] must be an object',
      'drill_cards[1].title must be a non-empty string',
      'drill_cards[1].why must be a string or null',
      'drill_cards[2].title must be a non-empty string',
      'drill_cards[3].reps must be a string or null',
      'drill_cards[3].success_criteria must be a string or null',
    ])
  })

  test('marks fallbackLikely for single priority_drill-only card', () => {
    const result = inspectDrillCards({
      priority_drill: '  Balance Drill  ',
      drill_cards: [
        {
          title: 'balance drill',
          why: null,
          cue: ' ',
          reps: undefined,
        },
      ],
    })

    expect(result.count).toBe(1)
    expect(result.validCount).toBe(1)
    expect(result.invalidCount).toBe(0)
    expect(result.hasStructuredFields).toBe(false)
    expect(result.fallbackLikely).toBe(true)
    expect(result.issues).toEqual([])
  })

  test('does not mark fallbackLikely when card has structured fields or title differs', () => {
    expect(
      inspectDrillCards({
        priority_drill: 'Balance drill',
        drill_cards: [{ title: 'Balance drill', cue: 'Stay tall' }],
      }).fallbackLikely,
    ).toBe(false)

    expect(
      inspectDrillCards({
        priority_drill: 'Balance drill',
        drill_cards: [{ title: 'Different drill' }],
      }).fallbackLikely,
    ).toBe(false)

    expect(
      inspectDrillCards({
        priority_drill: 'Balance drill',
        drill_cards: [{ title: 'Balance drill' }, { title: 'Another drill' }],
      }).fallbackLikely,
    ).toBe(false)
  })

  test('does not throw on malformed nested values', () => {
    const weird: Record<string, unknown> = {}
    weird.drill_cards = [{ title: 'ok', why: weird }]
    expect(() => inspectDrillCards({ drill_cards: [weird] })).not.toThrow()
    const result = inspectDrillCards({
      drill_cards: [{ title: 'ok', why: 1n as unknown as string }],
    })
    expect(result.invalidCount).toBe(1)
  })
})
