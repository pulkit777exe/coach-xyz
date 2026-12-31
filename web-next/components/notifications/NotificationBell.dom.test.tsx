// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ReactElement } from 'react'

// Test the device preference gate, live subscription lifecycle, optimistic reads
// and reconciliation after a late snapshot or reconnect.

let container: HTMLDivElement
let root: Root
let noise: unknown[]

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const onRejection = (e: Event) => noise.push((e as PromiseRejectionEvent).reason ?? e)
const onError = (e: Event) => noise.push(e)

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  noise = []
  window.addEventListener('unhandledrejection', onRejection)
  window.addEventListener('error', onError)
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    noise.push(args[0])
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.removeEventListener('unhandledrejection', onRejection)
  window.removeEventListener('error', onError)
  vi.restoreAllMocks()
  vi.resetModules()
})

const render = async (ui: ReactElement) => {
  await act(async () => {
    root.render(ui)
  })
}
const settle = async (times = 3) => {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}
const text = () => document.body.textContent ?? ''

/** The unread badge lives on the trigger, so it reads with the menu closed. */
const badgeText = () => container.querySelector('[aria-label="Notifications"]')?.textContent ?? ''

/**
 * The unread dot of the row whose title matches — `DOT_BASE` plus `bg-primary` when
 * unread, `bg-transparent` when read. `cn` is a plain join, so the class is the flip.
 */
const dotFor = (title: string) =>
  [...document.body.querySelectorAll('span')].find(
    (s) =>
      typeof s.className === 'string' &&
      s.className.includes('size-1.5') &&
      (s.parentElement?.textContent ?? '').includes(title),
  ) ?? null

/** Click the row itself; the handler sits on the `DropdownMenuItem` this sits inside. */
const clickRow = async (title: string) => {
  const el = [...document.body.querySelectorAll('span')].find((s) =>
    (s.textContent ?? '').includes(title),
  )
  expect(el).not.toBeNull()
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await settle()
}

const buttonByLabel = (label: string) =>
  [...document.body.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) ?? null

const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull()
  await act(async () => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await settle()
}

/**
 * Open the dropdown. Rows live inside `DropdownMenuContent`, which is only mounted
 * while the menu is open — so an assertion on a notification title against the
 * closed tree would fail for a reason that has nothing to do with notifications,
 * which is what this case did before it was opened properly.
 */
const openMenu = async () => {
  const trigger = container.querySelector<HTMLElement>('[aria-label="Notifications"]')!
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  })
  await settle()
}

type Note = {
  id: string
  auth0_id: string
  type: string
  title: string
  body: string | null
  data: Record<string, unknown>
  read: boolean
  created_at: string
}

const note = (id: string, over: Partial<Note> = {}): Note => ({
  id,
  auth0_id: 'auth0|org',
  type: 'analysis.completed',
  title: `Analysis ${id}`,
  body: null,
  data: {},
  read: false,
  created_at: '2026-10-01T09:00:00.000Z',
  ...over,
})

/** Handles the fake SSE subscription exposes to the test. */
let emit: ((n: Note) => void) | null = null
let onReconnect: (() => void) | null = null
const unsubscribed: number[] = []

const load = async (opts: {
  enabled?: boolean
  hydrated?: boolean
  snapshot: () => Promise<{ notifications: Note[]; unread_count: number }>
  /** Defaults to a succeeding write; pass one to make the optimistic flip face a refusal. */
  markRead?: (id: string) => Promise<void>
  markAllRead?: () => Promise<void>
}) => {
  emit = null
  onReconnect = null
  unsubscribed.length = 0
  const pushed: string[] = []
  const toastError = vi.fn()
  let enabled = opts.enabled ?? true
  let hydrated = opts.hydrated ?? true

  vi.doMock('sonner', () => ({
    toast: { success: vi.fn(), error: toastError, info: vi.fn(), warning: vi.fn() },
    Toaster: () => null,
  }))
  vi.doMock('next/navigation', () => ({
    useRouter: () => ({
      push: (href: string) => pushed.push(href),
      replace: () => undefined,
      refresh: () => undefined,
      back: () => undefined,
      forward: () => undefined,
      prefetch: () => undefined,
    }),
  }))
  vi.doMock('@/lib/notifications', () => ({
    fetchNotificationsWithRetry: async () => opts.snapshot(),
    markRead:
      opts.markRead ??
      (async (id: string) => {
        pushed.push(`read:${id}`)
      }),
    markAllRead:
      opts.markAllRead ??
      (async () => {
        pushed.push('read-all')
      }),
    // Real behaviour: a `data.href` wins, otherwise fall back to the analysis route.
    notificationHref: (n: { data: Record<string, unknown> }) => {
      const href = n.data.href
      if (typeof href === 'string' && href.length > 0) return href
      const job = n.data.server_job_id
      if (typeof job === 'string' && job.length > 0) {
        return `/dashboard/analysis/${encodeURIComponent(job)}`
      }
      return null
    },
    subscribeNotifications: (
      handler: (n: Note) => void,
      _signal: AbortSignal,
      onOpen: () => void,
    ) => {
      emit = handler
      onReconnect = onOpen
      return () => unsubscribed.push(Date.now())
    },
  }))
  vi.doMock('@/lib/preferences', () => ({
    usePreferences: () => ({ prefs: { inAppNotifications: enabled }, isHydrated: hydrated }),
  }))
  vi.doMock('lucide-react', () => ({ BellIcon: () => null, CheckCheckIcon: () => null }))

  const mod = await import('@/components/notifications/NotificationBell')
  return {
    Bell: mod.default,
    pushed,
    toastError,
    setPreferences(nextEnabled: boolean, nextHydrated = true) {
      enabled = nextEnabled
      hydrated = nextHydrated
    },
  }
}

describe('NotificationBell — device preferences and delivery', () => {
  test('waits for device preferences to hydrate before opening a stream', async () => {
    const { Bell, setPreferences } = await load({
      hydrated: false,
      snapshot: async () => ({ notifications: [], unread_count: 0 }),
    })
    await render(<Bell />)
    expect(container.innerHTML).toBe('')
    expect(emit).toBeNull()
    setPreferences(true)
    await render(<Bell />)
    await settle()
    expect(container.querySelector('[aria-label="Notifications"]')).not.toBeNull()
    expect(emit).not.toBeNull()
  })

  test('disabled notifications never fetch a snapshot or open a stream', async () => {
    const snapshot = vi.fn(async () => ({ notifications: [], unread_count: 0 }))
    const { Bell } = await load({ enabled: false, snapshot })
    await render(<Bell />)
    await settle()
    expect(container.innerHTML).toBe('')
    expect(emit).toBeNull()
    expect(snapshot).not.toHaveBeenCalled()
    expect(noise).toEqual([])
  })

  test('switching notifications off disconnects the stream, and switching back on reloads', async () => {
    const snapshot = vi.fn(async () => ({ notifications: [], unread_count: 0 }))
    const { Bell, setPreferences } = await load({ snapshot })
    await render(<Bell />)
    await settle()
    expect(snapshot).toHaveBeenCalledTimes(1)
    setPreferences(false)
    await render(<Bell />)
    expect(container.innerHTML).toBe('')
    expect(unsubscribed).toHaveLength(1)
    setPreferences(true)
    await render(<Bell />)
    await settle()
    expect(container.querySelector('[aria-label="Notifications"]')).not.toBeNull()
    expect(snapshot).toHaveBeenCalledTimes(2)
  })

  test('the unread badge counts, and caps at 9+', async () => {
    const many = Array.from({ length: 12 }, (_, i) => note(`n${i}`))
    const { Bell } = await load({
      snapshot: async () => ({ notifications: many, unread_count: 12 }),
    })
    await render(<Bell />)
    await settle()
    const trigger = container.querySelector('[aria-label="Notifications"]')!
    expect(trigger.textContent).toContain('9+')
    expect(trigger.textContent).not.toContain('12')
  })

  test('the menu opens at all — a Label outside a Group throws on open', async () => {
    const { Bell } = await load({
      snapshot: async () => ({ notifications: [note('n1')], unread_count: 1 }),
    })
    await render(<Bell />)
    await settle()
    await openMenu()
    // REGRESSION GUARD for a live shipping bug. `DropdownMenuLabel` wraps Base UI's
    // `Menu.GroupLabel`, which throws "MenuGroupContext is missing" unless a
    // `Menu.Group` ancestor exists — so clicking the bell used to throw and show no
    // notifications at all. Nothing caught it: the render sweep cannot open a menu,
    // and `OrgPill.tsx` (the only other Label call site) wraps correctly, so the
    // component was the odd one out against its own sibling.
    expect(text()).toContain('Notifications')
    expect(text()).toContain('Analysis n1')
  })

  test('a snapshot arriving after a live row keeps both', async () => {
    // The merge subtlety: the snapshot is requested on mount, and a row delivered
    // over SSE while it is still in flight must survive it. `liveNotificationIdsRef`
    // is the mechanism, and it is invisible to any single-render assertion.
    let resolveSnapshot: (v: { notifications: Note[]; unread_count: number }) => void = () => {}
    const { Bell } = await load({
      snapshot: () => new Promise((resolve) => (resolveSnapshot = resolve)),
    })
    await render(<Bell />)
    await settle(1)

    // The live row arrives first; the snapshot is still in flight and still loading.
    await act(async () => {
      emit?.(note('live-1'))
    })
    await settle()

    // Now the snapshot lands, carrying a row of its own and a stale unread count.
    await act(async () => {
      resolveSnapshot({ notifications: [note('snap-1')], unread_count: 9 })
    })
    await settle()
    await openMenu()
    // Both rows survive. The live one is the half that matters: without the merge a
    // slow snapshot silently drops a notification the user was already looking at.
    expect(text()).toContain('snap-1')
    expect(text()).toContain('live-1')
  })

  test('the subscription is torn down on unmount', async () => {
    const { Bell } = await load({
      snapshot: async () => ({ notifications: [], unread_count: 0 }),
    })
    await render(<Bell />)
    await settle()
    expect(emit).not.toBeNull()
    act(() => root.unmount())
    // A leaked subscription keeps a live SSE connection and, worse, calls
    // setState on an unmounted component — neither of which a render assertion sees.
    expect(unsubscribed.length).toBe(1)
  })

  test('the snapshot is fetched once while enabled', async () => {
    let calls = 0
    const { Bell } = await load({
      snapshot: async () => {
        calls += 1
        return { notifications: [], unread_count: 0 }
      },
    })
    await render(<Bell />)
    await settle()
    expect(calls).toBe(1)
  })

  test('a reconnect re-fetches the snapshot — the subscription-gap recovery', async () => {
    // The subscription can drop rows that arrived while it was down, so the
    // post-connect callback is authoritative for that gap and re-fetches. Without
    // it a reconnect would leave the bell silently incomplete.
    let calls = 0
    const { Bell } = await load({
      snapshot: async () => {
        calls += 1
        return { notifications: [note(`n${calls}`)], unread_count: calls }
      },
    })
    await render(<Bell />)
    await settle()
    expect(calls).toBe(1)

    await act(async () => {
      onReconnect?.()
    })
    await settle()
    expect(calls).toBe(2)
    await openMenu()
    // The refetched row replaced the first rather than accumulating duplicates.
    expect(text()).toContain('n2')
  })

  test('a failing snapshot still leaves a usable bell', async () => {
    const { Bell } = await load({
      snapshot: async () => {
        throw new Error('notifications unavailable')
      },
    })
    await render(<Bell />)
    await settle()
    expect(container.querySelector('[aria-label="Notifications"]')).not.toBeNull()
  })
})
describe('NotificationBell — an optimistic read the server refuses', () => {
  test('a successful mark-read keeps the row read (positive control)', async () => {
    // Proves the click reaches `markRead` and the happy path renders — without it a
    // rollback that never restored anything would pass every case below by doing
    // nothing at all.
    const { Bell, toastError } = await load({
      snapshot: async () => ({ notifications: [note('n1')], unread_count: 1 }),
      markRead: async () => undefined,
    })
    await render(<Bell />)
    await settle()
    expect(badgeText()).toContain('1')

    await openMenu()
    expect(dotFor('Analysis n1')?.className).toContain('bg-primary')

    // Optimistic flip lands immediately, before the write settles.
    await clickRow('Analysis n1')
    expect(badgeText()).not.toContain('1')

    await openMenu()
    expect(dotFor('Analysis n1')?.className).toContain('bg-transparent')
    expect(toastError).not.toHaveBeenCalled()
    expect(noise).toEqual([])
  })

  test('a failed mark-read puts the row and the badge back, and says why', async () => {
    let rejectMark: (reason: unknown) => void = () => undefined
    const { Bell, toastError } = await load({
      snapshot: async () => ({ notifications: [note('n1')], unread_count: 1 }),
      markRead: () =>
        new Promise<void>((_resolve, reject) => {
          rejectMark = reject
        }),
    })
    await render(<Bell />)
    await settle()
    expect(badgeText()).toContain('1')
    await openMenu()
    expect(dotFor('Analysis n1')?.className).toContain('bg-primary')

    await clickRow('Analysis n1')
    // The optimistic half really did happen…
    expect(badgeText()).not.toContain('1')

    await act(async () => {
      rejectMark(new Error('Marking read failed'))
    })
    await settle()

    // …and is put back when the server refuses: the badge, the row, and a message.
    expect(badgeText()).toContain('1')
    expect(toastError).toHaveBeenCalledWith('Marking read failed')
    await openMenu()
    expect(dotFor('Analysis n1')?.className).toContain('bg-primary')
    expect(noise).toEqual([])
  })

  test('a failed mark-all restores every row it flipped and the count', async () => {
    let rejectAll: (reason: unknown) => void = () => undefined
    const { Bell, toastError } = await load({
      snapshot: async () => ({
        notifications: [note('n1'), note('n2'), note('n3')],
        unread_count: 3,
      }),
      markAllRead: () =>
        new Promise<void>((_resolve, reject) => {
          rejectAll = reject
        }),
    })
    await render(<Bell />)
    await settle()
    expect(badgeText()).toContain('3')

    await openMenu()
    await click(buttonByLabel('Mark all read'))
    expect(badgeText()).not.toContain('3')

    await act(async () => {
      rejectAll(new Error('read-all refused'))
    })
    await settle()

    expect(badgeText()).toContain('3')
    expect(toastError).toHaveBeenCalledWith('read-all refused')
    await openMenu()
    for (const title of ['Analysis n1', 'Analysis n2', 'Analysis n3']) {
      expect(dotFor(title)?.className).toContain('bg-primary')
    }
    expect(noise).toEqual([])
  })
})
