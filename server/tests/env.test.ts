import { describe, expect, it } from 'bun:test'

import { boundedInt, envBool, envInt, envString, validateEnv } from '../src/lib/env'

describe('environment helpers', () => {
  it('trims strings and applies defaults for empty or missing values', () => {
    const source = { EMPTY: '   ', SET: ' value ' }
    expect(envString('SET', 'fallback', source)).toBe('value')
    expect(envString('EMPTY', 'fallback', source)).toBe('fallback')
    expect(envString('MISSING', 'fallback', source)).toBe('fallback')
  })

  it('parses booleans consistently', () => {
    expect(envBool('FLAG', false, { FLAG: 'true' })).toBe(true)
    expect(envBool('FLAG', false, { FLAG: '1' })).toBe(true)
    expect(envBool('FLAG', true, { FLAG: 'off' })).toBe(false)
    expect(envBool('FLAG', true, {})).toBe(true)
  })

  it('clamps bounded integers and ignores non-numeric input', () => {
    expect(boundedInt('150', 10, 0, 100)).toBe(100)
    expect(boundedInt('-5', 10, 0, 100)).toBe(0)
    expect(boundedInt('abc', 10, 0, 100)).toBe(10)
    expect(envInt('PORT', 8000, 1, 65535, { PORT: '9000' })).toBe(9000)
  })
})

describe('validateEnv', () => {
  const valid = {
    ENGINE_URL: 'http://localhost:8001',
    FRONTEND_URL: 'http://localhost:3000',
    PORT: '8000',
    SERVICE_TOKEN: 'test-token',
    REQUIRE_SERVICE_TOKEN: '1',
    RATE_LIMIT_BACKEND: 'postgres',
    RETENTION_MODE: 'preview',
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  }

  it('accepts a complete valid environment', () => {
    expect(validateEnv(valid)).toEqual([])
  })

  it('reports missing required values and invalid formats together', () => {
    const issues = validateEnv({
      ENGINE_URL: 'not a url with spaces',
      FRONTEND_URL: 'ftp://wrong',
      PORT: '70000',
      REQUIRE_SERVICE_TOKEN: '1',
      SERVICE_TOKEN_PREVIOUS: 'old-token',
      RATE_LIMIT_BACKEND: 'redis',
      RETENTION_MODE: 'forever',
      NODE_ENV: 'staging',
      DATABASE_URL: 'sqlite://local',
    })
    const keys = issues.map((issue) => issue.key)
    expect(keys).toEqual(
      expect.arrayContaining([
        'ENGINE_URL',
        'FRONTEND_URL',
        'PORT',
        'SERVICE_TOKEN',
        'RATE_LIMIT_BACKEND',
        'RETENTION_MODE',
        'NODE_ENV',
        'DATABASE_URL',
      ]),
    )
  })

  it('requires ENGINE_URL and validates rotating secret pairing', () => {
    expect(validateEnv({}).some((issue) => issue.key === 'ENGINE_URL')).toBe(true)
    expect(
      validateEnv({ ENGINE_URL: 'engine:8001', SERVICE_TOKEN_PREVIOUS: 'old' }),
    ).toContainEqual({
      key: 'SERVICE_TOKEN_PREVIOUS',
      message: 'requires SERVICE_TOKEN to be set for rotation',
    })
    expect(validateEnv({ ENGINE_URL: 'engine:8001' })).toEqual([])
  })
})
