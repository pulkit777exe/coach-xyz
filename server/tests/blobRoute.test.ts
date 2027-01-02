import { afterEach, expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import blobRoute from '../src/routes/blob'
import { serviceGuard } from '../src/lib/serviceGuard'

const names = ['SERVICE_TOKEN', 'BLOB_PRIVATE_STORE_ID', 'BLOB_PRIVATE_READ_WRITE_TOKEN'] as const
const original = Object.fromEntries(names.map((name) => [name, process.env[name]]))
afterEach(() => {
  for (const name of names) {
    if (original[name] === undefined) delete process.env[name]
    else process.env[name] = original[name]
  }
})

function request(key: string, secret?: string, operation = 'get') {
  return new Request('http://localhost/api/internal/blob', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { 'x-service-token': secret } : {}),
    },
    body: JSON.stringify({ key, operation }),
  })
}

test('Blob control plane fails closed and validates key boundaries before provider access', async () => {
  const app = new Elysia().use(blobRoute).use(serviceGuard)
  delete process.env.SERVICE_TOKEN
  expect((await app.handle(request('results/job/result.json'))).status).toBe(403)
  process.env.SERVICE_TOKEN = 'fixture-service'
  expect((await app.handle(request('results/job/result.json', 'wrong'))).status).toBe(403)
  delete process.env.BLOB_PRIVATE_STORE_ID
  expect((await app.handle(request('results/job/result.json', 'fixture-service'))).status).toBe(503)
  process.env.BLOB_PRIVATE_STORE_ID = 'store_fixture'
  process.env.BLOB_PRIVATE_READ_WRITE_TOKEN = 'vercel_blob_rw_fixture_test'
  for (const key of [
    'results/../secret',
    'raw/session/../../object',
    'results/job//secret',
    'foreign/job/file',
  ]) {
    expect((await app.handle(request(key, 'fixture-service'))).status).toBe(400)
  }
  expect(
    (await app.handle(request('results/job/file', 'fixture-service', 'delete_prefix'))).status,
  ).toBe(400)
})
