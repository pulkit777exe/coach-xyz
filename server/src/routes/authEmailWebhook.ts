import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import { Elysia } from 'elysia'
import { z } from 'zod'

import { envString } from '../lib/env'
import { logEvent } from '../lib/log'
import { authOtpEmail, emailConfigured, sendEmail } from '../lib/mailer'

const MAX_BODY = 16_384
const MAX_AGE_MS = 300_000

const otpEvent = z.object({
  event_id: z.uuid(),
  event_type: z.literal('send.otp'),
  context: z.object({ endpoint_id: z.string() }),
  user: z.object({ email: z.email() }),
  event_data: z.object({
    otp_code: z.string().regex(/^\d{6}$/),
    otp_type: z.enum(['email-verification', 'forget-password', 'sign-in']),
    delivery_preference: z.literal('email').optional(),
    expires_at: z.iso.datetime({ offset: true }),
  }),
})

const signingKey = z.object({
  kid: z.string(),
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string(),
})
const jwksSchema = z.object({ keys: z.array(z.unknown()).max(100) })

let keyCache: { url: string; keys: Map<string, KeyObject>; expires: number } | undefined
let keyRefresh: Promise<void> | undefined
let lastRefresh = 0

async function getVerificationKey(baseUrl: string, kid: string): Promise<KeyObject | undefined> {
  const url = new URL(baseUrl.replace(/\/$/, '') + '/.well-known/jwks.json')
  if (url.protocol !== 'https:') throw new Error('Neon Auth URL must use HTTPS.')
  const now = Date.now()
  const cached = keyCache?.url === url.href ? keyCache : undefined
  if (cached && cached.expires > now && cached.keys.has(kid)) return cached.keys.get(kid)

  // A random kid cannot force a new provider request on every incoming request.
  if (!keyRefresh && now - lastRefresh >= 15_000) {
    lastRefresh = now
    keyRefresh = (async () => {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: 'error' })
      if (!response.ok) throw new Error('Neon JWKS unavailable.')
      const { keys } = jwksSchema.parse(await response.json())
      const verifiedKeys = new Map<string, KeyObject>()
      for (const candidate of keys) {
        const parsed = signingKey.safeParse(candidate)
        if (parsed.success) {
          verifiedKeys.set(parsed.data.kid, createPublicKey({ key: parsed.data, format: 'jwk' }))
        }
      }
      keyCache = {
        url: url.href,
        keys: verifiedKeys,
        expires: Date.now() + MAX_AGE_MS,
      }
    })().finally(() => {
      keyRefresh = undefined
    })
  }
  await keyRefresh
  if (keyCache?.url !== url.href || keyCache.expires <= Date.now()) {
    throw new Error('Neon JWKS unavailable.')
  }
  return keyCache.keys.get(kid)
}

type WebhookDependencies = {
  baseUrl: string
  endpointId: string
  configured: () => boolean
  key: typeof getVerificationKey
  send: typeof sendEmail
  now: () => number
}

const webhookDependencies = (): WebhookDependencies => ({
  baseUrl: envString('NEON_AUTH_BASE_URL'),
  endpointId: envString('NEON_AUTH_ENDPOINT_ID'),
  configured: emailConfigured,
  key: getVerificationKey,
  send: sendEmail,
  now: Date.now,
})

const signatureHeader = z.object({
  alg: z.literal('EdDSA'),
  kid: z.string(),
})

export async function handleAuthEmailWebhook(
  request: Request,
  deps = webhookDependencies(),
): Promise<Response> {
  const reply = (status: number) => new Response(null, { status })
  if (!deps.baseUrl || !deps.endpointId || !deps.configured()) return reply(503)

  const header = (name: string) => request.headers.get('neon-better-auth-' + name)
  const signature = header('signature')
  const kid = header('signature-kid')
  const timestamp = header('timestamp')
  const eventId = header('event-id')
  if (
    !signature ||
    signature.length > 4096 ||
    !kid ||
    kid.length > 128 ||
    !timestamp ||
    !/^\d{13}$/.test(timestamp) ||
    Math.abs(deps.now() - Number(timestamp)) > MAX_AGE_MS ||
    header('event-type') !== 'send.otp' ||
    !eventId
  )
    return reply(401)

  const [encodedHeader, emptyPayload, encodedSignature, extra] = signature.split('.')
  if (!encodedHeader || emptyPayload !== '' || !encodedSignature || extra !== undefined)
    return reply(401)
  let publicHeader: z.infer<typeof signatureHeader>
  try {
    publicHeader = signatureHeader.parse(
      JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')),
    )
  } catch {
    return reply(401)
  }
  if (publicHeader.kid !== kid) return reply(401)

  const bodySize = request.headers.get('content-length')
  if (bodySize && (!/^\d+$/.test(bodySize) || Number(bodySize) > MAX_BODY)) return reply(413)
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return reply(415)
  const raw = Buffer.from(await request.arrayBuffer())
  if (raw.length > MAX_BODY) return reply(413)

  let key: KeyObject | undefined
  try {
    key = await deps.key(deps.baseUrl, kid)
  } catch {
    logEvent('warn', 'auth_email_key_unavailable', {})
    return reply(503)
  }
  if (!key) return reply(401)
  const payload = Buffer.from(`${timestamp}.${raw.toString('base64url')}`).toString('base64url')
  if (
    !verify(
      null,
      Buffer.from(`${encodedHeader}.${payload}`),
      key,
      Buffer.from(encodedSignature, 'base64url'),
    )
  )
    return reply(401)

  let event: z.infer<typeof otpEvent>
  try {
    event = otpEvent.parse(JSON.parse(raw.toString('utf8')))
  } catch {
    return reply(400)
  }
  if (event.event_id !== eventId || event.context.endpoint_id !== deps.endpointId) return reply(401)
  if (Date.parse(event.event_data.expires_at) <= deps.now()) return reply(400)

  try {
    const startedAt = deps.now()
    await deps.send({
      to: event.user.email,
      ...authOtpEmail(
        event.event_data.otp_type,
        event.event_data.otp_code,
        event.event_data.expires_at,
      ),
      idempotencyKey: `neon-otp/${event.event_id}`,
      timeoutMs: 3_500,
    })
    logEvent('info', 'auth_email_accepted', {
      otp_type: event.event_data.otp_type,
      duration_ms: Math.max(0, deps.now() - startedAt),
    })
    return reply(204)
  } catch {
    // Never log the recipient, OTP, signed payload, or provider error body.
    logEvent('warn', 'auth_email_delivery_failed', {})
    return reply(502)
  }
}

export default new Elysia({ name: 'auth-email-webhook' }).post(
  '/api/webhooks/neon-auth',
  ({ request }) => handleAuthEmailWebhook(request),
  { parse: 'none' },
)
