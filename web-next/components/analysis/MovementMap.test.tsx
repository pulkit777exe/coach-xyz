import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import MovementMap from './MovementMap'
import type { AnalysisSummaryMovementMap } from '@/lib/analysisSummary'

function map(overrides: Partial<AnalysisSummaryMovementMap> = {}): AnalysisSummaryMovementMap {
  return {
    scope: 'image_frame',
    basis: 'hip_foot_midpoint',
    sport: 'basketball',
    actionId: 'free_throw',
    cols: 2,
    rows: 2,
    grid: [
      [0, 3],
      [1, 0],
    ],
    samples: 4,
    coverage: 1,
    timeRange: [0, 1],
    cameraMotion: 'static',
    available: true,
    aspect: 2,
    note: 'Where the tracked athlete appeared in the camera frame.',
    focus: null,
    ...overrides,
  }
}

describe('MovementMap', () => {
  it('renders shaded cells, samples, coverage and camera status', () => {
    const html = renderToStaticMarkup(<MovementMap map={map()} />)

    expect(html.match(/<rect/g)).toHaveLength(2)
    expect(html).toContain('Basketball · free throw')
    expect(html).toContain('Body position')
    expect(html).toContain('4 tracked frames')
    expect(html).toContain('100% coverage')
    expect(html).toContain('0.0–1.0s')
    expect(html).toContain('Camera static')
    expect(html).toContain('role="img"')
  })

  it('renders the sport-specific focus view when present', () => {
    const html = renderToStaticMarkup(
      <MovementMap
        map={map({
          focus: {
            basis: 'wrist',
            label: 'Wrist path (release)',
            landmark: 16,
            grid: [
              [1, 0],
              [0, 2],
            ],
            samples: 3,
          },
        })}
      />,
    )

    expect(html).toContain('Body position')
    expect(html).toContain('Wrist path (release)')
    expect(html).toContain('pose landmark, not equipment')
    expect(html.match(/<rect/g)).toHaveLength(4)
  })

  it('withholds the map when the camera moved', () => {
    const html = renderToStaticMarkup(
      <MovementMap map={map({ cameraMotion: 'panning', available: false })} />,
    )

    expect(html).toContain('Not available for this clip.')
    expect(html).not.toContain('<svg')
  })

  it('does not crash on prototype-key camera values (untrusted input)', () => {
    for (const cameraMotion of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const html = renderToStaticMarkup(<MovementMap map={map({ cameraMotion })} />)
      expect(html).toContain(`Camera ${cameraMotion}`)
      expect(html).not.toContain('[object Object]')
    }
  })

  it('handles a grid with no tracked cells', () => {
    const html = renderToStaticMarkup(
      <MovementMap
        map={map({
          grid: [
            [0, 0],
            [0, 0],
          ],
        })}
      />,
    )

    expect(html).toContain('No tracked body position was available')
    expect(html).not.toContain('<svg')
  })
})
