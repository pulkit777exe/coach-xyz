// ── Versioned SQL schema migrations ──────────────────────────────────────────
// Ordered, immutable .sql files under `server/migrations/`. Each file is
// checksummed and recorded in `coachxyz_ddl_migrations` inside the same
// transaction that applies it. Re-running a migration whose checksum changed
// fails loudly; application startup (`ensureInitialized`) applies pending
// migrations under the existing advisory lock.
//
// `0001_existing_schema_baseline.sql` is generated from `SCHEMA_LEVELS` in
// `dbSchema.ts`; `migrations.test.ts` pins the two together so they cannot
// drift until the baseline is retired.
import type { TransactionSQL } from 'bun'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const MIGRATIONS_DIR = resolve(import.meta.dir, '../../migrations')
export const MIGRATION_FILE_RE = /^(\d{4})_[a-z0-9_]+\.sql$/

const DOLLAR_TAG_RE = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/

export interface SqlMigration {
  name: string
  prefix: number
  sql: string
  checksum: string
  statements: string[]
}

export class MigrationChecksumMismatchError extends Error {
  constructor(
    readonly name: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `Schema migration ${name} checksum mismatch: recorded ${expected}, file is ${actual}. Migrations are immutable; add a new migration instead of editing an applied one.`,
    )
    this.name = 'MigrationChecksumMismatchError'
  }
}

export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql, 'utf8').digest('hex')
}

function hasSqlCode(statement: string): boolean {
  return (
    statement
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim().length > 0
  )
}

/**
 * Split a SQL script into executable statements. Handles single/double-quoted
 * literals (including doubled escapes), line/block comments and PostgreSQL
 * dollar-quoted blocks (`do $tag$ ... $tag$;`) so semicolons inside them do
 * not split the statement.
 */
export function splitSqlStatements(input: string): string[] {
  const statements: string[] = []
  const len = input.length
  let start = 0
  let i = 0

  const push = (end: number) => {
    const stmt = input.slice(start, end).trim()
    if (stmt && hasSqlCode(stmt)) statements.push(stmt)
    start = end
  }

  while (i < len) {
    const ch = input[i]
    const next = input[i + 1]

    if (ch === '-' && next === '-') {
      i += 2
      while (i < len && input[i] !== '\n') i += 1
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) i += 1
      i = Math.min(len, i + 2)
      continue
    }
    if (ch === "'") {
      i += 1
      while (i < len) {
        if (input[i] === "'") {
          if (input[i + 1] === "'") {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '"') {
      i += 1
      while (i < len) {
        if (input[i] === '"') {
          if (input[i + 1] === '"') {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '$') {
      const match = DOLLAR_TAG_RE.exec(input.slice(i))
      if (match) {
        const tag = match[0]
        const close = input.indexOf(tag, i + tag.length)
        if (close === -1) {
          throw new Error(`Unterminated dollar-quoted block in SQL migration near offset ${i}`)
        }
        i = close + tag.length
        continue
      }
    }
    if (ch === ';') {
      push(i + 1)
      i += 1
      continue
    }
    i += 1
  }

  const tail = input.slice(start).trim()
  if (tail && hasSqlCode(tail)) {
    throw new Error(
      `SQL migration has a trailing statement without a terminating semicolon: ${tail.slice(0, 60)}`,
    )
  }
  return statements
}

export function loadSqlMigrations(dir: string = MIGRATIONS_DIR): SqlMigration[] {
  const entries = readdirSync(dir).filter((name) => name.endsWith('.sql'))
  const parsed: SqlMigration[] = []
  const seenPrefixes = new Map<number, string>()

  for (const name of entries.sort()) {
    const match = MIGRATION_FILE_RE.exec(name)
    if (!match) {
      throw new Error(`Invalid migration filename: ${name} (expected NNNN_lower_snake.sql)`)
    }
    const prefix = Number(match[1])
    const existing = seenPrefixes.get(prefix)
    if (existing) {
      throw new Error(`Duplicate migration prefix ${match[1]}: ${existing} and ${name}`)
    }
    seenPrefixes.set(prefix, name)
    const sql = readFileSync(join(dir, name), 'utf8')
    parsed.push({
      name,
      prefix,
      sql,
      checksum: migrationChecksum(sql),
      statements: splitSqlStatements(sql),
    })
  }

  return parsed.sort((a, b) => a.prefix - b.prefix)
}

export class MigrationLedgerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MigrationLedgerError'
  }
}

type RecordedMigration = { name: string; checksum: string }

function validateLedger(
  migrations: SqlMigration[],
  rows: RecordedMigration[],
): Map<string, string> {
  const expected = new Map(migrations.map((migration) => [migration.name, migration.checksum]))
  const recorded = new Map(rows.map((row) => [row.name, row.checksum]))
  for (const [name, checksum] of recorded) {
    const current = expected.get(name)
    if (current === undefined) throw new MigrationLedgerError(`Unknown applied migration ${name}`)
    if (current !== checksum) throw new MigrationChecksumMismatchError(name, checksum, current)
  }
  return recorded
}

/** Verify the entire migration ledger without applying any changes. */
export async function verifySqlMigrations(
  tx: TransactionSQL,
  migrations: SqlMigration[],
): Promise<void> {
  const rows = await tx<RecordedMigration[]>`select name, checksum from coachxyz_ddl_migrations;`
  const recorded = validateLedger(migrations, rows)
  const pending = migrations.filter((migration) => !recorded.has(migration.name))
  if (pending.length)
    throw new MigrationLedgerError(`Pending migrations: ${pending.map((m) => m.name).join(', ')}`)
}

export interface ApplyMigrationsResult {
  applied: string[]
  skipped: string[]
}

/** Apply pending migrations in order and record checksums in the same tx. */
export async function applySqlMigrations(
  tx: TransactionSQL,
  migrations: SqlMigration[],
): Promise<ApplyMigrationsResult> {
  await tx`
    create table if not exists coachxyz_ddl_migrations (
      name text primary key,
      checksum text not null,
      applied_at timestamptz not null default now()
    );
  `
  const rows = await tx<{ name: string; checksum: string }[]>`
    select name, checksum from coachxyz_ddl_migrations;
  `
  const recorded = validateLedger(migrations, rows ?? [])
  const applied: string[] = []
  const skipped: string[] = []

  for (const migration of migrations) {
    const previous = recorded.get(migration.name)
    if (previous !== undefined) {
      skipped.push(migration.name)
      continue
    }
    for (const statement of migration.statements) {
      await tx.unsafe(statement)
    }
    await tx`
      insert into coachxyz_ddl_migrations (name, checksum)
      values (${migration.name}, ${migration.checksum});
    `
    applied.push(migration.name)
  }

  return { applied, skipped }
}
