export const DEMO_FIXTURE_ID = 'football-receptions-v1' as const

export type Reception = readonly [x: number, y: number]
export type ReceptionPlayer = {
  name: string
  receptions: readonly Reception[]
}

// Hand-authored synthetic reception coordinates, normalized to a 100 × 100 pitch.
export const demoPlayers: readonly [ReceptionPlayer, ReceptionPlayer] = [
  {
    name: 'Demo player A',
    receptions: [
      [17, 24],
      [20, 30],
      [31, 36],
      [34, 28],
      [39, 23],
      [42, 40],
      [46, 27],
      [51, 30],
      [55, 19],
      [59, 34],
      [65, 23],
      [70, 32],
      [78, 26],
      [81, 19],
      [84, 37],
      [88, 24],
    ],
  },
  {
    name: 'Demo player B',
    receptions: [
      [32, 65],
      [45, 73],
      [54, 76],
      [58, 67],
      [61, 80],
      [68, 72],
      [73, 76],
      [78, 63],
      [82, 73],
      [90, 66],
    ],
  },
]

export type HeatmapMode = 'count' | 'percent'

export const GRID_WIDTH = 100
export const GRID_HEIGHT = 68

// Sum of Gaussian kernels, each normalized over the visible pitch; grid
// values therefore conserve reception counts, even at the pitch boundaries.
export function receptionGrid(receptions: readonly Reception[], mode: HeatmapMode) {
  const grid = new Float64Array(GRID_WIDTH * GRID_HEIGHT)
  const sigma = 5
  for (const [x, y] of receptions) {
    const kernel = new Float64Array(grid.length)
    let weight = 0
    for (let i = 0; i < kernel.length; i++) {
      const dx = (i % GRID_WIDTH) + 0.5 - x
      const dy = Math.floor(i / GRID_WIDTH) + 0.5 - (y * GRID_HEIGHT) / 100
      const density = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))
      kernel[i] = density
      weight += density
    }
    for (let i = 0; i < grid.length; i++) grid[i] = (grid[i] ?? 0) + (kernel[i] ?? 0) / weight
  }
  if (mode === 'percent' && receptions.length) {
    for (let i = 0; i < grid.length; i++) grid[i] = ((grid[i] ?? 0) * 100) / receptions.length
  }
  return grid
}

export function receptionStats(receptions: readonly Reception[]) {
  const total = receptions.length
  const finalThird = receptions.filter(([x]) => x >= 200 / 3).length
  const upperHalf = receptions.filter(([, y]) => y < 50).length
  return { total, finalThird, upperHalf }
}
