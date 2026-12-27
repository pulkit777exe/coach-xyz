import { boundedInt } from '../lib/env'
import { Elysia } from 'elysia'

import { buildError } from '../lib/errors'
import { SERVICE_HEADERS, serviceGuard } from '../lib/serviceGuard'
import {
  listNotifications,
  unreadCount,
  markNotificationRead,
  markAllRead,
} from '../lib/notificationsStore'
import type { NotificationRow } from '../lib/notificationsStore'
import { onNotification } from '../lib/notificationsEvents'

export function notificationStream(
  signal: AbortSignal,
  subscribe: (send: (notification: NotificationRow) => void) => () => void,
): ReadableStream<Uint8Array> {
  let cleanup = () => {}
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const encoder = new TextEncoder()
        let closed = false
        const resources: { heartbeat?: ReturnType<typeof setInterval>; unsubscribe?: () => void } =
          {}
        cleanup = () => {
          if (closed) return
          closed = true
          resources.unsubscribe?.()
          if (resources.heartbeat) clearInterval(resources.heartbeat)
          signal.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
          cleanup()
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        }
        const send = (data: string) => {
          if (closed) return
          // Bound pending events for a slow or disconnected client. Notification
          // records are persisted and recoverable on the next snapshot.
          if ((controller.desiredSize ?? 0) <= 0) {
            onAbort()
            return
          }
          try {
            controller.enqueue(encoder.encode(data))
          } catch {
            cleanup()
          }
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        resources.unsubscribe = subscribe((notification) =>
          send(`data: ${JSON.stringify(notification)}\n\n`),
        )
        if (closed) {
          resources.unsubscribe()
          return
        }
        resources.heartbeat = setInterval(() => send(': heartbeat\n\n'), 30_000)
        signal.addEventListener('abort', onAbort, { once: true })
        send('data: {"connected":true}\n\n')
      },
      cancel() {
        cleanup()
      },
    },
    { highWaterMark: 64 },
  )
}

export default new Elysia()
  .use(serviceGuard)

  // ── GET /api/me/notifications — list + unread count ─────────────────────
  .get('/api/me/notifications', async ({ request, set }) => {
    const verified = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    if (!verified) {
      set.status = 403
      return buildError('FORBIDDEN', 'Missing verified identity', false)
    }

    const url = new URL(request.url)
    const limit = boundedInt(url.searchParams.get('limit'), 20, 1, 100)
    const unreadOnly = url.searchParams.get('unreadOnly') === '1'

    const [notifications, unread] = await Promise.all([
      listNotifications(verified, { limit, unreadOnly }),
      unreadCount(verified),
    ])

    set.status = 200
    return { notifications, unread_count: unread }
  })

  // ── GET /api/me/notifications/sse — SSE stream ─────────────────────────
  .get('/api/me/notifications/sse', async ({ request, set }) => {
    const verified = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    if (!verified) {
      set.status = 403
      return buildError('FORBIDDEN', 'Missing verified identity', false)
    }

    const stream = notificationStream(request.signal, (handler) =>
      onNotification(verified, handler),
    )

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  // ── POST /api/me/notifications/:id/read — mark single read ─────────────
  .post('/api/me/notifications/:id/read', async ({ request, params, set }) => {
    const verified = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    if (!verified) {
      set.status = 403
      return buildError('FORBIDDEN', 'Missing verified identity', false)
    }

    const updated = await markNotificationRead(verified, params.id)
    if (!updated) {
      set.status = 404
      return buildError('NOT_FOUND', 'Notification not found', false)
    }

    set.status = 200
    return { notification: updated }
  })

  // ── POST /api/me/notifications/read-all — mark all read ─────────────────
  .post('/api/me/notifications/read-all', async ({ request, set }) => {
    const verified = request.headers.get(SERVICE_HEADERS.verifiedAuth0Id)
    if (!verified) {
      set.status = 403
      return buildError('FORBIDDEN', 'Missing verified identity', false)
    }

    await markAllRead(verified)
    set.status = 200
    return { ok: true }
  })
