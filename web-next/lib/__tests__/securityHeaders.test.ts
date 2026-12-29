import { describe, expect, test } from 'vitest'

import { buildCsp } from '../securityHeaders'

describe('buildCsp', () => {
  test('uses the per-request nonce and strict-dynamic for scripts', () => {
    const csp = buildCsp('abc123', { dev: false })
    expect(csp).toContain("'nonce-abc123'")
    expect(csp).toContain("'strict-dynamic'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("base-uri 'self'")
  })

  test('does not allow eval in production', () => {
    expect(buildCsp('n', { dev: false })).not.toContain("'unsafe-eval'")
    expect(buildCsp('n', { dev: true })).toContain("'unsafe-eval'")
  })

  test('does not allow any remote image host or the retired Upstash host', () => {
    const csp = buildCsp('n', { dev: false })
    expect(csp).not.toContain('upstash')
    expect(csp).toContain(
      "img-src 'self' data: blob: https://*.auth0.com https://s.gravatar.com https://*.googleusercontent.com https://*.githubusercontent.com",
    )
  })

  test('allows only explicitly configured exact storage upload origins', () => {
    const csp = buildCsp('n', {
      dev: false,
      storageUploadOrigins: [
        'https://media.example.com',
        'http://127.0.0.1:19090',
        'https://media.example.com/',
        'https://*.example.net',
        'https://user:pass@private.example.net',
        'https://path.example.net/bucket',
        'http://untrusted.example.net',
        "'unsafe-inline'",
        '*',
      ].join(','),
    })
    const connect = csp.split('; ').find((part) => part.startsWith('connect-src '))!
    expect(connect).toContain('https://media.example.com')
    expect(connect).toContain('http://127.0.0.1:19090')
    expect(connect.match(/https:\/\/media\.example\.com/g)).toHaveLength(1)
    expect(connect).not.toContain('example.net')
    expect(connect.split(' ')).not.toContain('*')
    expect(connect).not.toContain("'unsafe-inline'")
    expect(csp).toContain("media-src 'self' blob:")
  })

  test('allows only explicitly configured HTTPS publisher image origins', () => {
    const csp = buildCsp('n', {
      dev: false,
      newsImageOrigins: 'https://news.example.com,https://*.example.com,http://localhost:1234',
    })
    const images = csp.split('; ').find((part) => part.startsWith('img-src '))!
    const connect = csp.split('; ').find((part) => part.startsWith('connect-src '))!
    expect(images).toContain('https://news.example.com')
    expect(images).not.toContain('https://*.example.com')
    expect(images).not.toContain('localhost:1234')
    expect(connect).not.toContain('news.example.com')
  })

  test('upgrades insecure requests only in production', () => {
    expect(buildCsp('n', { dev: false })).toContain('upgrade-insecure-requests')
    expect(buildCsp('n', { dev: true })).not.toContain('upgrade-insecure-requests')
  })
})
