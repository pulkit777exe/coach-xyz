// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import PrivacySettings from './PrivacySettings'

const { getPrivacyRequests, submitPrivacyRequest } = vi.hoisted(() => ({
  getPrivacyRequests: vi.fn().mockResolvedValue({ requests: [] }),
  submitPrivacyRequest: vi.fn().mockResolvedValue({
    request: {
      id: 'request-1',
      kind: 'deletion',
      status: 'pending',
      created_at: '2026-12-26',
      updated_at: '2026-12-26',
    },
  }),
}))
vi.mock('@/lib/meApi', () => ({
  getPrivacyRequests,
  submitPrivacyRequest,
  getPersonalExport: vi.fn(),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('deletion explicitly requests human review and displays its pending status', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<PrivacySettings />))
    const select = container.querySelector('select')!
    await act(async () => {
      select.value = 'deletion'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const submit = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Submit privacy request',
    )!
    expect(submit.disabled).toBe(true)
    await act(async () =>
      container
        .querySelector('input[type=checkbox]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true })),
    )
    expect(submit.disabled).toBe(false)
    await act(async () => submit.click())
    expect(submitPrivacyRequest).toHaveBeenCalledWith('deletion')
    expect(container.textContent).toContain('Request recorded')
    expect(container.textContent).toContain('pending')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test('a late history response does not erase a newly submitted request', async () => {
  let resolveHistory!: (response: { requests: [] }) => void
  getPrivacyRequests.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveHistory = resolve
      }),
  )
  submitPrivacyRequest.mockResolvedValueOnce({
    request: {
      id: 'access-1',
      kind: 'access',
      status: 'pending',
      created_at: '2026-12-27',
      updated_at: '2026-12-27',
    },
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<PrivacySettings />))
    const submit = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Submit privacy request',
    )!
    await act(async () => submit.click())
    expect(container.textContent).toContain('pending')
    await act(async () => resolveHistory({ requests: [] }))
    expect(container.textContent).toContain('pending')
    expect(container.textContent).not.toContain('No privacy requests yet')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
