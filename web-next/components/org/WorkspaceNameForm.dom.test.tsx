// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import WorkspaceNameForm from './WorkspaceNameForm'

const { renameOrganization, refresh } = vi.hoisted(() => ({
  renameOrganization: vi.fn(),
  refresh: vi.fn(),
}))
vi.mock('@/lib/org/overview', () => ({ renameOrganization }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => vi.resetAllMocks())

test('owner can save a workspace name and refresh organization data', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  renameOrganization.mockResolvedValue({ organization: { name: 'New academy' } })
  try {
    await act(async () => root.render(<WorkspaceNameForm auth0Id="owner" initialName="Academy" />))
    const input = container.querySelector('input')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, 'New academy')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(renameOrganization).toHaveBeenCalledWith('owner', 'New academy')
    expect(refresh).toHaveBeenCalledOnce()
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
