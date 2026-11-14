// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import DefRow from '@/components/org/DefRow'

describe('DefRow', () => {
  test('renders label and value', () => {
    const html = renderToStaticMarkup(<DefRow label="Status" value="Active" />)
    expect(html).toContain('Status')
    expect(html).toContain('Active')
  })

  test('renders mono value styling when requested', () => {
    const html = renderToStaticMarkup(<DefRow label="ID" value="abc-123" mono />)
    expect(html).toContain('font-mono')
    expect(html).toContain('abc-123')
  })
})
