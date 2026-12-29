import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test } from 'vitest'

import AnalysisQuality from './AnalysisQuality'

const baseView = {
  qualityIssues: [] as string[],
  needsReview: false,
  failures: [],
  recommendedAngles: [],
}

describe('AnalysisQuality', () => {
  test('renders guidance for a camera cut and marks review', () => {
    const html = renderToStaticMarkup(
      <AnalysisQuality
        view={{ ...baseView, needsReview: true, qualityIssues: ['camera_cut_detected'] }}
      />,
    )
    expect(html).toContain('camera cut')
    expect(html).toContain('Review before coaching')
  })

  test('stays hidden when the clip has no issues and needs no review', () => {
    expect(renderToStaticMarkup(<AnalysisQuality view={baseView} />)).toBe('')
  })
})
