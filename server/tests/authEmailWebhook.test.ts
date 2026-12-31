import { generateKeyPairSync, sign } from 'node:crypto'
import { expect, test, mock } from 'bun:test'
import { Elysia } from 'elysia'

import authEmailWebhookRoute, { handleAuthEmailWebhook } from '../src/routes/authEmailWebhook'
import { serviceGuard } from '../src/lib/serviceGuard'

const pair = generateKeyPairSync('ed25519')
const now = Date.parse('2026-12-31T08:00:00Z')
const event = {
  event_id: '550e8400-e29b-41d4-a716-446655440000',
  event_type: 'send.otp',
  context: { endpoint_id: 'ep-fixture' },
  user: { email: 'synthetic@example.invalid' },
  event_data: {
    otp_code: '072931',
    otp_type: 'email-verification',
    expires_at: '2026-12-31T08:05:00Z',
  },
}

function signedRequest({
  body = JSON.stringify(event),
  timestamp = now,
  sentBody = body,
}: { body?: string; timestamp?: number; sentBody?: string } = {}) {
  const protectedHeader = Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: 'fixture' })).toString(
    'base64url',
  )
  const payload = Buffer.from(`${timestamp}.${Buffer.from(body).toString('base64url')}`).toString(
    'base64url',
  )
  const signature = sign(
    null,
    Buffer.from(`${protectedHeader}.${payload}`),
    pair.privateKey,
  ).toString('base64url')
  return new Request('http://localhost/api/webhooks/neon-auth', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Better-Auth-Signature': `${protectedHeader}..${signature}`,
      'Neon-Better-Auth-Signature-Kid': 'fixture',
      'Neon-Better-Auth-Timestamp': String(timestamp),
      'Neon-Better-Auth-Event-Type': event.event_type,
      'Neon-Better-Auth-Event-Id': event.event_id,
    },
    body: sentBody,
  })
}

function fixture() {
  const send = mock(async (args: Parameters<typeof import('../src/lib/mailer').sendEmail>[0]) => ({
    id: 'synthetic-resend-id',
    to: args.to,
    subject: args.subject,
  }))
  const deps = {
    baseUrl: 'https://neon.example.invalid/auth',
    endpointId: 'ep-fixture',
    configured: () => true,
    key: async () => pair.publicKey,
    send,
    now: () => now,
  }
  return { deps, send }
}

test('signed raw webhook sends a branded OTP with stable provider idempotency', async () => {
  const { deps, send } = fixture()
  const app = new Elysia().post(
    '/api/webhooks/neon-auth',
    ({ request }) => handleAuthEmailWebhook(request, deps),
    { parse: 'none' },
  )
  const body = JSON.stringify(event, null, 2)
  expect((await app.handle(signedRequest({ body }))).status).toBe(204)
  expect((await app.handle(signedRequest({ body }))).status).toBe(204)
  expect(send).toHaveBeenCalledTimes(2)
  const args = send.mock.calls[0][0]
  expect(args.to).toBe(event.user.email)
  expect(args.subject).toBe('Verify your email')
  expect(args.html).toContain('072931')
  expect(args.text).toContain('072931')
  expect(args.idempotencyKey).toBe(send.mock.calls[1][0].idempotencyKey)
})

test('rejects tampered bodies, stale signatures, foreign branches and unsupported delivery channels', async () => {
  const { deps, send } = fixture()
  expect(
    (
      await handleAuthEmailWebhook(
        signedRequest({
          sentBody: JSON.stringify({ ...event, user: { email: 'attacker@example.invalid' } }),
        }),
        deps,
      )
    ).status,
  ).toBe(401)
  expect(
    (await handleAuthEmailWebhook(signedRequest({ timestamp: now - 300_001 }), deps)).status,
  ).toBe(401)
  expect(
    (
      await handleAuthEmailWebhook(
        signedRequest({ body: JSON.stringify({ ...event, context: { endpoint_id: 'ep-other' } }) }),
        deps,
      )
    ).status,
  ).toBe(401)
  expect(
    (
      await handleAuthEmailWebhook(
        signedRequest({
          body: JSON.stringify({
            ...event,
            event_data: { ...event.event_data, delivery_preference: 'sms' },
          }),
        }),
        deps,
      )
    ).status,
  ).toBe(400)
  expect(send).not.toHaveBeenCalled()
})

test('fails closed when unconfigured and retries provider delivery failures', async () => {
  const { deps, send } = fixture()
  expect(
    (await handleAuthEmailWebhook(signedRequest(), { ...deps, configured: () => false })).status,
  ).toBe(503)
  expect(send).not.toHaveBeenCalled()
  expect(
    (
      await handleAuthEmailWebhook(signedRequest(), {
        ...deps,
        key: async () => {
          throw new Error('offline')
        },
      })
    ).status,
  ).toBe(503)
  expect(
    (
      await handleAuthEmailWebhook(signedRequest(), {
        ...deps,
        send: async () => {
          throw new Error('offline')
        },
      })
    ).status,
  ).toBe(502)
})

test('provider route precedes the global service identity guard without opening guarded routes', async () => {
  const oldToken = process.env.SERVICE_TOKEN
  const oldBase = process.env.NEON_AUTH_BASE_URL
  process.env.SERVICE_TOKEN = 'fixture-service-token'
  delete process.env.NEON_AUTH_BASE_URL
  try {
    const app = new Elysia()
      .use(authEmailWebhookRoute)
      .use(serviceGuard)
      .get('/api/me/example', () => ({ ok: true }))
    expect((await app.handle(signedRequest())).status).toBe(503)
    expect((await app.handle(new Request('http://localhost/api/me/example'))).status).toBe(403)
  } finally {
    if (oldToken === undefined) delete process.env.SERVICE_TOKEN
    else process.env.SERVICE_TOKEN = oldToken
    if (oldBase === undefined) delete process.env.NEON_AUTH_BASE_URL
    else process.env.NEON_AUTH_BASE_URL = oldBase
  }
})
