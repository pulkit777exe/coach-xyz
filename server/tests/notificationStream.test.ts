import { expect, mock, test } from 'bun:test'
import { notificationStream } from '../src/routes/notifications'

test('cancelling a notification stream removes its subscription immediately', async () => {
  const abort = new AbortController()
  const unsubscribe = mock(() => {})
  const subscribe = mock(() => unsubscribe)
  const reader = notificationStream(abort.signal, subscribe).getReader()
  expect((await reader.read()).done).toBe(false)
  await reader.cancel()
  abort.abort()
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

test('aborting closes an active notification stream and removes its subscription', async () => {
  const abort = new AbortController()
  const unsubscribe = mock(() => {})
  const reader = notificationStream(abort.signal, () => unsubscribe).getReader()
  await reader.read()
  const pending = reader.read()
  abort.abort()
  expect((await pending).done).toBe(true)
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

test('an already aborted stream does not subscribe', async () => {
  const abort = new AbortController()
  abort.abort()
  const subscribe = mock(() => () => {})
  const reader = notificationStream(abort.signal, subscribe).getReader()
  expect((await reader.read()).done).toBe(true)
  expect(subscribe).not.toHaveBeenCalled()
})
