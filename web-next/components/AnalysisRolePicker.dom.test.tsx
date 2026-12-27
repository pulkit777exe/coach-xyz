// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import AnalysisRolePicker from './AnalysisRolePicker'
import type { AnalysisSelection } from '@/lib/analysisRoles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('selecting a sport exposes appropriate role choices and clears old role on sport change', async () => {
  const rootNode = document.createElement('div')
  document.body.append(rootNode)
  const root = createRoot(rootNode)
  function Harness() {
    const [selection, setSelection] = useState<AnalysisSelection>({})
    return <AnalysisRolePicker selection={selection} onChange={setSelection} />
  }
  try {
    await act(async () => root.render(<Harness />))
    const [sport, role] = Array.from(rootNode.querySelectorAll('select'))
    expect(role.disabled).toBe(true)
    await act(async () => {
      sport.value = 'cricket'
      sport.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(Array.from(role.options).map((option) => option.value)).toContain('wicketkeeper')
    await act(async () => {
      role.value = 'fast_bowler'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(role.value).toBe('fast_bowler')
    await act(async () => {
      sport.value = 'football'
      sport.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(role.value).toBe('')
    expect(Array.from(role.options).map((option) => option.value)).toContain('defender')
  } finally {
    await act(async () => root.unmount())
    rootNode.remove()
  }
})
