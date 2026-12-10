// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// ── Mocks: isolate the clear-confirmation + jobId-reset logic under test ──────
const clearConversation = vi.fn(async (_jobId: string) => ({ deleted: 1 }))
const setMessages = vi.fn()

vi.mock('@/lib/chat', () => ({
  clearConversation: (jobId: string) => clearConversation(jobId),
  getConversation: async () => ({ messages: [] }),
  sendChatMessageStream: async () => {},
}))
vi.mock('@/lib/useChatThread', () => ({
  makeChatMessage: (id: string, role: string, text: string) => ({ id, role, text }),
  makeErrorMessage: (text: string) => ({ id: 'err', role: 'assistant', text }),
  makeUserMessage: (text: string) => ({ id: 'u', role: 'user', text }),
  useChatThread: () => ({
    messages: [{ id: 'm1', role: 'assistant', text: 'hello' }],
    setMessages,
    isLoading: false,
    hasError: false,
    messagesEndRef: { current: null },
  }),
}))
// Stub children; we only exercise the header clear UI in ChatPanel itself.
vi.mock('./ChatMessage', () => ({ ChatMessageBubble: () => null }))
vi.mock('./ChatInput', () => ({ ChatInput: () => null }))
vi.mock('./ChatTyping', () => ({ ChatTyping: () => null }))
vi.mock('./QuickActions', () => ({ QuickActions: () => null }))

let container: HTMLDivElement
let root: Root
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  clearConversation.mockClear()
  setMessages.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const renderPanel = async (
  Panel: React.ComponentType<{ jobId: string; jobStatus: null }>,
  jobId: string,
) => {
  await act(async () => {
    root.render(<Panel jobId={jobId} jobStatus={null} />)
  })
}
const clickButton = async (label: string) => {
  const btn = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  expect(btn, `button "${label}"`).toBeTruthy()
  await act(async () => {
    btn!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('ChatPanel clear conversation', () => {
  test('two-step confirm; no clear on first click; clears + resets on confirm', async () => {
    const { default: Panel } = await import('./ChatPanel')
    await renderPanel(Panel as never, 'job-1')

    // First click only arms confirmation — no clearing yet.
    await clickButton('Clear')
    expect(container.textContent).toContain('Confirm clear')
    expect(container.textContent).toContain('Cancel')
    expect(clearConversation).not.toHaveBeenCalled()

    // Second click actually clears.
    await clickButton('Confirm clear')
    expect(clearConversation).toHaveBeenCalledWith('job-1')
    expect(setMessages).toHaveBeenCalledWith([])
    // confirmation dismissed afterwards
    expect(container.textContent).not.toContain('Confirm clear')
  })

  test('Cancel dismisses confirmation without clearing', async () => {
    const { default: Panel } = await import('./ChatPanel')
    await renderPanel(Panel as never, 'job-1')
    await clickButton('Clear')
    await clickButton('Cancel')
    expect(clearConversation).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Confirm clear')
  })

  test('confirmation resets when jobId changes (render-phase adjustment)', async () => {
    const { default: Panel } = await import('./ChatPanel')
    await renderPanel(Panel as never, 'job-1')
    await clickButton('Clear')
    expect(container.textContent).toContain('Confirm clear')

    // Switch target conversation: my prevJobId render-phase reset must clear confirmClear.
    await renderPanel(Panel as never, 'job-2')
    expect(container.textContent).not.toContain('Confirm clear')
    expect(clearConversation).not.toHaveBeenCalled()
  })
})
