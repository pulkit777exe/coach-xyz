// ── History store ────────────────────────────────────────────────────────────
// One lazily-initialized Postgres handle shared by every persistence module.
// The schema itself lives in ./dbSchema; this file only owns the connection,
// reconnect-once retry, and the two error postures callers choose between:
//
//   withHistoryStore         → nullable/best-effort: returns null when disabled
//                              or when a query fails (caller handles absence)
//   withHistoryStoreOrThrow  → strict: throws when disabled or on query failure
//                              (caller must not swallow or add null fallbacks)
//
// Both retry exactly once after a dropped connection ("Connection closed"),
// or a missing-schema error, re-running the idempotent schema init before the
// second attempt. Call sites must pick one contract and use it consistently —
// never alias one name to the other.
import { createHash } from 'node:crypto'
import { SQL } from 'bun'
import { logEvent } from './log'
import { envInt, envString } from './env'
import { SCHEMA_VERSION, schemaVersionVerdict } from './dbSchema'
import {
  applySqlMigrations,
  loadSqlMigrations,
  MigrationLedgerError,
  verifySqlMigrations,
} from './migrations'

const databaseUrl = envString('DATABASE_URL')

const sql = databaseUrl
  ? new SQL(databaseUrl, {
      idleTimeout: 300,
      max: 5,
    })
  : null

let initPromise: Promise<void> | null = null
let warnedDisabled = false

// When the DB is unreachable, callers like the drain/sweep loops would otherwise
// hammer it every tick and flood logs. Track a backoff window and throttle
// operation-failure logs so an outage degrades quietly.
let dbBackoffUntil = 0
let dbBackoffMs = 1_000
const DB_BACKOFF_MAX_MS = 30_000
let lastFailureLog = 0
let suppressedFailures = 0
const FAILURE_LOG_INTERVAL_MS = 30_000

const isEnabled = (): boolean => sql !== null

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown database error'

const warnDisabled = (): void => {
  if (warnedDisabled) return
  warnedDisabled = true
  logEvent('warn', 'history_store_disabled', { message: 'DATABASE_URL not set' })
}

const isConnectionError = (error: unknown): boolean => {
  const msg = messageOf(error)
  return (
    msg.includes('Connection closed') ||
    msg.includes('Failed to connect') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ERR_POSTGRES_CONNECTION_REFUSED') ||
    msg.includes('Connection terminated') ||
    msg.toLowerCase().includes('timeout')
  )
}

const noteDbSuccess = (): void => {
  dbBackoffMs = 1_000
  dbBackoffUntil = 0
}

const noteDbFailure = (error: unknown): void => {
  // Back off polling on connectivity failures so workers don't spin on a dead DB.
  if (!isConnectionError(error)) return
  dbBackoffMs = Math.min(dbBackoffMs * 2, DB_BACKOFF_MAX_MS)
  dbBackoffUntil = Date.now() + dbBackoffMs
}

export const isDbBackingOff = (): boolean => dbBackoffUntil > Date.now()

const logOperationFailure = (error: unknown): void => {
  const now = Date.now()
  suppressedFailures += 1
  if (lastFailureLog !== 0 && now - lastFailureLog < FAILURE_LOG_INTERVAL_MS) return
  const suppressed = suppressedFailures - 1
  suppressedFailures = 0
  lastFailureLog = now
  logEvent('error', 'history_store_operation_failed', {
    error: messageOf(error),
    ...(suppressed > 0 ? { suppressed } : {}),
  })
}

/**
 * True for Postgres "undefined table/column" errors. Those mean the schema
 * levels were never applied (e.g. the DB was unreachable at boot and came up
 * later) — not a caller bug — so `execute` re-runs the idempotent init once.
 */
export const isSchemaMissingError = (error: unknown): boolean => {
  const message = messageOf(error)
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : ''
  return (
    /(?:relation|table|column)\s+"?[^"\s]+"?\s+does not exist/i.test(message) ||
    /\b(?:42P01|42703)\b/.test(message) ||
    code === '42P01' ||
    code === '42703'
  )
}

/** True for a Postgres unique-constraint violation (race loser on a unique key). */
export const isUniqueViolation = (error: unknown): boolean => {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : ''
  return (
    code === '23505' ||
    (error instanceof Error && /duplicate key value violates unique constraint/.test(error.message))
  )
}

/** Retry once after a dropped connection or a missing-schema failure. */
const execute = async <T>(fn: (db: SQL) => Promise<T>): Promise<T> => {
  const run = async (): Promise<T> => {
    const result = await fn(sql!)
    noteDbSuccess()
    return result
  }

  try {
    return await run()
  } catch (error) {
    if (isSchemaMissingError(error)) {
      logEvent('warn', 'history_store_schema_missing', { error: messageOf(error) })
      initPromise = null
      await ensureInitialized()
      return run()
    }

    if (!messageOf(error).includes('Connection closed')) throw error

    logEvent('warn', 'history_store_reconnecting')
    initPromise = null
    try {
      return await run()
    } catch (retryError) {
      logEvent('error', 'history_store_retry_failed', { error: messageOf(retryError) })
      throw retryError
    }
  }
}

export const withHistoryStore = async <T>(fn: (db: SQL) => Promise<T>): Promise<T | null> => {
  if (!sql) {
    warnDisabled()
    return null
  }

  try {
    return await execute(fn)
  } catch (error) {
    noteDbFailure(error)
    logOperationFailure(error)
    return null
  }
}

export const withHistoryStoreOrThrow = async <T>(fn: (db: SQL) => Promise<T>): Promise<T> => {
  if (!sql) {
    warnDisabled()
    throw new Error('History store is not configured (DATABASE_URL not set)')
  }

  try {
    return await execute(fn)
  } catch (error) {
    noteDbFailure(error)
    logOperationFailure(error)
    throw error
  }
}

/**
 * Run `fn` inside a single SQL transaction. Throws on failure (so the
 * transaction rolls back) and uses the same connection/retry posture as
 * `withHistoryStoreOrThrow`. Callers must not nest `withHistoryStore*` inside
 * `fn` — use the provided `tx` for every query in the atomic unit.
 */
export const withTransaction = async <T>(fn: (tx: SQL) => Promise<T>): Promise<T> => {
  return withHistoryStoreOrThrow((db) =>
    db.begin(async (tx) => {
      // Transaction-local statement timeout: one slow query can hold a pool
      // slot (max 5) forever. Set the role/database default too for the
      // non-transaction reads; this covers every write path.
      const timeoutMs = envInt('DB_STATEMENT_TIMEOUT_MS', 30_000, 1_000, 300_000)
      await tx`select set_config('statement_timeout', ${`${timeoutMs}ms`}, true);`
      return fn(tx as unknown as SQL)
    }),
  )
}

const migrateShareTokensToHash = async (db: SQL): Promise<void> => {
  // Bounded loop: share tokens are short-lived, but avoid one-shot 500-row cap.
  for (let batch = 0; batch < 20; batch += 1) {
    const rows = await db<{ token: string }[]>`
      select token from share_tokens where token_hash is null limit 500;
    `
    if (!rows?.length) return
    for (const row of rows) {
      const rawToken = row.token
      if (!rawToken) continue
      const tokenHash = createHash('sha256').update(rawToken).digest('hex')
      // Move PK to hash so no plaintext remains at rest. Idempotent guard.
      await db`
        update share_tokens
        set token_hash = ${tokenHash}, token = ${tokenHash}
        where token = ${rawToken} and token_hash is null;
      `
    }
    if (rows.length < 500) return
  }
}

/** The database was migrated by a newer build; running would corrupt it. */
export class SchemaTooNewError extends Error {
  constructor(
    readonly dbVersion: number,
    readonly codeVersion: number,
  ) {
    super(
      `Database schema version ${dbVersion} is newer than this build (${codeVersion}); refusing to run.`,
    )
    this.name = 'SchemaTooNewError'
  }
}

export const schemaVerifyOnly = (): boolean => envString('SCHEMA_MIGRATION_MODE') === 'verify'

export const ensureInitialized = async (): Promise<void> => {
  if (!sql) return

  if (!initPromise) {
    initPromise = (async () => {
      try {
        const migrations = loadSqlMigrations()
        await sql.connect()
        if (schemaVerifyOnly()) {
          await sql.begin(async (tx) => {
            await tx`set transaction read only;`
            const [meta] = await tx<{ version: number }[]>`
              select version from coachxyz_schema_meta where id = 1;
            `
            if (meta?.version !== SCHEMA_VERSION) {
              throw new MigrationLedgerError(
                `Expected schema version ${SCHEMA_VERSION}, found ${meta?.version ?? 'none'}`,
              )
            }
            await verifySqlMigrations(tx, migrations)
            const [legacy] = await tx<{ pending: boolean }[]>`
              select exists(select 1 from share_tokens where token_hash is null) as pending;
            `
            if (legacy?.pending)
              throw new MigrationLedgerError('Legacy share token backfill is incomplete')
          })
          return
        }
        // One transaction under an advisory lock: concurrent instances
        // serialize instead of racing on ALTER TABLE, and a failure leaves
        // the schema untouched. The version row is a downgrade guard.
        await sql.begin(async (tx) => {
          await tx`select pg_advisory_xact_lock(hashtext('coachxyz_schema_init'));`
          // Don't hang a deploy forever behind a long-running query.
          await tx`set local lock_timeout = '30s';`
          await tx`
            create table if not exists coachxyz_schema_meta (
              id integer primary key check (id = 1),
              version integer not null,
              updated_at timestamptz not null default now()
            );
          `
          const [meta] = await tx<{ version: number }[]>`
            select version from coachxyz_schema_meta where id = 1;
          `
          const verdict = schemaVersionVerdict(meta?.version ?? null)
          if (verdict === 'too-new') {
            throw new SchemaTooNewError(meta!.version, SCHEMA_VERSION)
          }
          // Ordered, checksummed SQL migrations (server/migrations/*.sql).
          // The baseline migration is idempotent, so existing databases heal
          // and record its checksum on first boot of this build.
          await applySqlMigrations(tx, migrations)
          await tx`
            insert into coachxyz_schema_meta (id, version) values (1, ${SCHEMA_VERSION})
            on conflict (id) do update set version = excluded.version, updated_at = now();
          `
        })
        // Backfill legacy plaintext share tokens to hash-only storage.
        await migrateShareTokensToHash(sql)
      } catch (error) {
        // Reset so the next call retries initialization.
        initPromise = null
        throw error
      }
    })()
  }

  await initPromise
}

export const initializeHistoryStore = async (): Promise<void> => {
  if (!sql) {
    warnDisabled()
    return
  }
  await ensureInitialized()
}

export const historyStoreEnabled = isEnabled

export const shutdownHistoryStore = async (): Promise<void> => {
  if (sql) await sql.close()
}
