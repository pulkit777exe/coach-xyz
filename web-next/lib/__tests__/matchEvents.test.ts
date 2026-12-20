import { describe, expect, it } from 'vitest'
import { demoPlayers, receptionGrid, receptionStats } from '../matchEvents'

describe('football reception maps', () => {
  it('preserves both counts and percentages including pitch boundaries', () => {
    const events = [
      [0, 0],
      [100, 100],
      [50, 50],
    ] as const
    const total = (grid: Float64Array) => grid.reduce((sum, value) => sum + value, 0)
    expect(total(receptionGrid(events, 'count'))).toBeCloseTo(3)
    expect(total(receptionGrid(events, 'percent'))).toBeCloseTo(100)
    expect(total(receptionGrid([], 'percent'))).toBe(0)
  })
  it('derives deterministic statistics from the same events shown on the map', () => {
    expect(receptionStats(demoPlayers[0].receptions)).toEqual({
      total: 16,
      finalThird: 5,
      upperHalf: 16,
    })
    expect(receptionStats(demoPlayers[1].receptions)).toEqual({
      total: 10,
      finalThird: 5,
      upperHalf: 0,
    })
  })
})
