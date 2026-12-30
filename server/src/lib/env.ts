// ── Numeric environment settings ────────────────────────────────────────────
// One clamped reader for every numeric env knob. `Number('')` is 0 and
// `parseInt('abc')` is NaN, and comparisons against NaN are always false —
// which silently disables limits. Never read a numeric env var directly.

export const boundedInt = (
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.floor(value), min), max)
}

export const envInt = (
  name: string,
  fallback: number,
  min: number,
  max: number,
  source: NodeJS.ProcessEnv = process.env,
): number => {
  return boundedInt(source[name], fallback, min, max)
}

// ── Central environment access ──────────────────────────────────────────────
// Route and library modules read strings/booleans through these helpers rather
// than touching `process.env` directly. That keeps env semantics consistent,
// makes tests injectable, and lets the architecture check enforce one seam.

export const envString = (
  name: string,
  fallback = '',
  source: NodeJS.ProcessEnv = process.env,
): string => {
  const raw = source[name]
  if (raw === undefined || raw === null) return fallback
  const trimmed = raw.trim()
  return trimmed === '' ? fallback : trimmed
}

export const envBool = (
  name: string,
  fallback = false,
  source: NodeJS.ProcessEnv = process.env,
): boolean => {
  const raw = envString(name, '', source).toLowerCase()
  if (raw === '') return fallback
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on'
}

export type EnvIssue = { key: string; message: string }

const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Validate environment values that would otherwise fail later in a confusing
 * way (bad ports/URLs, unknown backend modes, missing required secrets).
 * Called once during server boot; returns every issue so operators see the
 * full list in one log line. Pure and source-injectable for tests.
 */
export const validateEnv = (source: NodeJS.ProcessEnv = process.env): EnvIssue[] => {
  const issues: EnvIssue[] = []
  const add = (key: string, message: string) => issues.push({ key, message })

  const engineUrl = envString('ENGINE_URL', '', source)
  if (!engineUrl) add('ENGINE_URL', 'is required')
  else if (/\s/.test(engineUrl) || !isHttpUrl(engineUrl)) {
    add('ENGINE_URL', 'must be an http(s) URL or host:port')
  }

  const frontendUrl = envString('FRONTEND_URL', '', source)
  if (frontendUrl && !isHttpUrl(frontendUrl)) {
    add('FRONTEND_URL', 'must be an http(s) URL')
  }

  const port = envString('PORT', '', source)
  if (port) {
    const parsed = Number(port)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      add('PORT', 'must be an integer between 1 and 65535')
    }
  }

  if (
    envString('REQUIRE_SERVICE_TOKEN', '', source) === '1' &&
    !envString('SERVICE_TOKEN', '', source)
  ) {
    add('SERVICE_TOKEN', 'is required when REQUIRE_SERVICE_TOKEN=1')
  }
  if (envString('SERVICE_TOKEN_PREVIOUS', '', source) && !envString('SERVICE_TOKEN', '', source)) {
    add('SERVICE_TOKEN_PREVIOUS', 'requires SERVICE_TOKEN to be set for rotation')
  }

  const rateBackend = envString('RATE_LIMIT_BACKEND', '', source).toLowerCase()
  if (rateBackend && rateBackend !== 'memory' && rateBackend !== 'postgres') {
    add('RATE_LIMIT_BACKEND', 'must be "memory" or "postgres"')
  }

  const retention = envString('RETENTION_MODE', '', source)
  if (retention && !['disabled', 'preview', 'apply'].includes(retention)) {
    add('RETENTION_MODE', 'must be "disabled", "preview" or "apply"')
  }

  const nodeEnv = envString('NODE_ENV', '', source)
  if (nodeEnv && !['development', 'test', 'production'].includes(nodeEnv)) {
    add('NODE_ENV', 'must be "development", "test" or "production"')
  }

  const databaseUrl = envString('DATABASE_URL', '', source)
  if (databaseUrl && !/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    add('DATABASE_URL', 'must be a postgres:// or postgresql:// URL')
  }

  const migrationMode = envString('SCHEMA_MIGRATION_MODE', 'apply', source)
  if (!['apply', 'verify'].includes(migrationMode))
    add('SCHEMA_MIGRATION_MODE', 'must be apply or verify')
  if (migrationMode === 'verify' && !databaseUrl)
    add('DATABASE_URL', 'is required in schema verify mode')

  if (envString('RESEND_FROM_DOMAIN', '', source).includes(' ')) {
    add('RESEND_FROM_DOMAIN', 'must not contain whitespace')
  }

  return issues
}
