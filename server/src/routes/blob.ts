import {
  BlobNotFoundError,
  del,
  head,
  issueSignedToken,
  list,
  presignUrl,
  type IssuedSignedToken,
} from '@vercel/blob'
import { Elysia, t } from 'elysia'
import { envString } from '../lib/env'
import { serviceGuardEnabled, serviceTokenMatches } from '../lib/serviceGuard'

// Only the engine calls this control-plane route. Video bytes go directly to Blob.
const keyPattern = /^(?:raw|results|engine-attempts)\/[A-Za-z0-9_@.|:-]+\/[A-Za-z0-9_@.|:/-]*$/
const prefixPattern = /^[a-zA-Z0-9_-]+$/

// The SDK's store-scoped signing material remains server-only. Concrete URLs
// are signed for one operation, pathname, validity and upload constraints.
// Separate read/write delegation caches avoid a provider request per artifact.
const delegations = new Map<
  'get' | 'put',
  { token: string; expiresAt: number; grant: Promise<IssuedSignedToken> }
>()
async function getDelegation(token: string, operation: 'get' | 'put', validUntil: number) {
  const cached = delegations.get(operation)
  if (cached?.token === token && cached.expiresAt > validUntil + 10_000) return cached.grant
  const expiresAt = Date.now() + 2 * 3600 * 1000
  const grant = issueSignedToken({
    token,
    pathname: '*',
    operations: [operation],
    validUntil: expiresAt,
  })
  delegations.set(operation, { token, expiresAt, grant })
  try {
    return await grant
  } catch (error) {
    if (delegations.get(operation)?.grant === grant) delegations.delete(operation)
    throw error
  }
}

export default new Elysia({ name: 'private-blob-control' }).post(
  '/api/internal/blob',
  async ({ request, body, set }) => {
    set.headers['Cache-Control'] = 'private, no-store'
    if (!serviceGuardEnabled() || !serviceTokenMatches(request.headers.get('x-service-token'))) {
      set.status = 403
      return { error: 'Forbidden' }
    }
    const token = envString('BLOB_PRIVATE_READ_WRITE_TOKEN')
    const storeId = envString('BLOB_PRIVATE_STORE_ID')
    const prefix = envString('BLOB_OBJECT_PREFIX', 'coachxyz')
    // Vercel read-write tokens include the store ID. Refuse a mismatched store.
    const tokenStore = token?.split('_')[3]?.toLowerCase()
    if (
      !token ||
      !storeId ||
      tokenStore !== storeId.replace(/^store_/, '').toLowerCase() ||
      !prefixPattern.test(prefix)
    ) {
      set.status = 503
      return { error: 'Private Blob is not configured' }
    }
    const segments = body.key.replace(/\/$/, '').split('/')
    if (
      !keyPattern.test(body.key) ||
      segments.some((p) => !p || p === '.' || p === '..') ||
      (body.operation === 'delete_prefix' ? !body.key.endsWith('/') : body.key.endsWith('/'))
    ) {
      set.status = 400
      return { error: 'Invalid object key' }
    }
    const pathname = `${prefix}/${body.key}`
    try {
      if (body.operation === 'head') {
        const metadata = await head(pathname, { token })
        return { size: metadata.size }
      }
      if (body.operation === 'delete') {
        await del(pathname, { token })
        return { ok: true }
      }
      if (body.operation === 'delete_prefix') {
        // Restart from the first page after each deletion. No changing-list cursor gaps.
        for (;;) {
          const page = await list({ token, prefix: pathname, limit: 100 })
          if (!page.blobs.length) break
          await del(
            page.blobs.map((blob) => blob.pathname),
            { token },
          )
        }
        return { ok: true }
      }
      const validUntil = Date.now() + Math.min(3600, Math.max(1, body.expires_in ?? 300)) * 1000
      if (body.operation === 'get') {
        const grant = await getDelegation(token, 'get', validUntil)
        const { presignedUrl } = await presignUrl(grant, {
          pathname,
          operation: 'get',
          access: 'private',
          validUntil,
          useCache: false,
        })
        return { url: presignedUrl }
      }
      if (!body.mime || !body.max_bytes || body.max_bytes < 1 || body.max_bytes > 5 * 1024 ** 3) {
        set.status = 400
        return { error: 'Invalid upload constraints' }
      }
      const constraints = { allowedContentTypes: [body.mime], maximumSizeInBytes: body.max_bytes }
      const grant = await getDelegation(token, 'put', validUntil)
      const { presignedUrl } = await presignUrl(grant, {
        pathname,
        operation: 'put',
        access: 'private',
        validUntil,
        ...constraints,
        addRandomSuffix: false,
        allowOverwrite: body.overwrite === true,
      })
      return { url: presignedUrl }
    } catch (error) {
      if (error instanceof BlobNotFoundError) {
        set.status = 404
        return { error: 'Object not found' }
      }
      // Provider errors can contain signed URLs. Do not pass them to logs or callers.
      set.status = 502
      return { error: 'Private Blob operation failed' }
    }
  },
  {
    body: t.Object({
      operation: t.Union([
        t.Literal('head'),
        t.Literal('get'),
        t.Literal('put'),
        t.Literal('delete'),
        t.Literal('delete_prefix'),
      ]),
      key: t.String({ maxLength: 1024 }),
      expires_in: t.Optional(t.Integer()),
      mime: t.Optional(t.String({ maxLength: 128 })),
      max_bytes: t.Optional(t.Integer()),
      overwrite: t.Optional(t.Boolean()),
    }),
  },
)
