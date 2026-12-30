import { describe, expect, test } from 'bun:test'

import { SCHEMA_LEVELS } from '../src/lib/dbSchema'
import {
  MIGRATIONS_DIR,
  MigrationChecksumMismatchError,
  applySqlMigrations,
  loadSqlMigrations,
  migrationChecksum,
  splitSqlStatements,
  verifySqlMigrations,
  MigrationLedgerError,
  type SqlMigration,
} from '../src/lib/migrations'

describe('splitSqlStatements', () => {
  test('splits simple statements and skips comments/blank tails', () => {
    const sql = `
      -- header comment
      create table a (id int);
      /* block ; comment */
      insert into a values ('x;y');
    `
    expect(splitSqlStatements(sql)).toEqual([
      '-- header comment\n      create table a (id int);',
      "/* block ; comment */\n      insert into a values ('x;y');",
    ])
  })

  test('handles doubled quotes and dollar-quoted blocks', () => {
    const sql = `
      update t set note = 'it''s;fine' where id = 1;
      do $migration$
      begin
        perform 1;
        delete from t where note = 'a;b';
      end $migration$;
    `
    const statements = splitSqlStatements(sql)
    expect(statements).toHaveLength(2)
    expect(statements[1]).toContain('delete from t')
    expect(statements[1]!.endsWith('$migration$;')).toBe(true)
  })

  test('rejects an unterminated dollar block or missing trailing semicolon', () => {
    expect(() => splitSqlStatements('do $tag$ begin perform 1; end $tag$')).toThrow(
      /terminating semicolon/,
    )
    expect(() => splitSqlStatements('do $tag$ begin perform 1;')).toThrow(/Unterminated/)
  })
})

describe('migration files', () => {
  test('load in numeric order with stable sha256 checksums', () => {
    const migrations = loadSqlMigrations()
    expect(migrations.length).toBeGreaterThan(0)
    expect(migrations[0]!.name).toBe('0001_existing_schema_baseline.sql')
    for (const migration of migrations) {
      expect(migration.checksum).toBe(migrationChecksum(migration.sql))
      expect(migration.checksum).toMatch(/^[0-9a-f]{64}$/)
      expect(migration.statements.length).toBeGreaterThan(0)
    }
    const prefixes = migrations.map((m) => m.prefix)
    expect([...prefixes].sort((a, b) => a - b)).toEqual(prefixes)
  })

  test('includes the durable execution migration after the frozen baseline', () => {
    const names = loadSqlMigrations().map((m) => m.name)
    expect(names).toContain('0002_durable_job_leases_attempts_outbox.sql')
    expect(names).toContain('0003_rate_limit_buckets.sql')
    expect(names).toContain('0004_query_indexes_and_ownership_indexes.sql')
    expect(names.indexOf('0002_durable_job_leases_attempts_outbox.sql')).toBeGreaterThan(
      names.indexOf('0001_existing_schema_baseline.sql'),
    )
    expect(names.indexOf('0003_rate_limit_buckets.sql')).toBeGreaterThan(
      names.indexOf('0002_durable_job_leases_attempts_outbox.sql'),
    )
    expect(names.indexOf('0004_query_indexes_and_ownership_indexes.sql')).toBeGreaterThan(
      names.indexOf('0003_rate_limit_buckets.sql'),
    )
  })

  test('baseline migration matches the current SCHEMA_LEVELS statements', () => {
    const baseline = loadSqlMigrations().find((m) =>
      m.name.endsWith('_existing_schema_baseline.sql'),
    )
    expect(baseline).toBeDefined()
    const expected = SCHEMA_LEVELS.flat().map((statement) => statement.trim())
    expect(baseline!.statements).toEqual(expected)
    expect(baseline!.statements).toHaveLength(115)
  })

  test('migration directory resolves to server/migrations', () => {
    expect(MIGRATIONS_DIR.endsWith('/server/migrations')).toBe(true)
  })
})

describe('applySqlMigrations', () => {
  function fakeTx(existing: { name: string; checksum: string }[] = []) {
    const executed: string[] = []
    const inserted: { name: string; checksum: string }[] = []
    const tx = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?')
      if (text.includes('select name, checksum')) return existing
      if (text.includes('insert into coachxyz_ddl_migrations')) {
        inserted.push({ name: String(values[0]), checksum: String(values[1]) })
        return []
      }
      return []
    }) as unknown as Parameters<typeof applySqlMigrations>[0]
    Object.assign(tx, {
      unsafe: async (statement: string) => {
        executed.push(statement)
        return []
      },
    })
    return { tx, executed, inserted }
  }

  test('applies pending migrations in order and records checksums', async () => {
    const migrations = loadSqlMigrations()
    const { tx, executed, inserted } = fakeTx()
    const result = await applySqlMigrations(tx, migrations)
    expect(result.applied).toEqual(migrations.map((m) => m.name))
    expect(result.skipped).toEqual([])
    expect(executed).toHaveLength(
      migrations.reduce((total, migration) => total + migration.statements.length, 0),
    )
    expect(inserted).toEqual(migrations.map((m) => ({ name: m.name, checksum: m.checksum })))
  })

  test('skips already-applied migrations with a matching checksum', async () => {
    const migrations = loadSqlMigrations()
    const { tx, executed } = fakeTx(migrations.map((m) => ({ name: m.name, checksum: m.checksum })))
    const result = await applySqlMigrations(tx, migrations)
    expect(result.applied).toEqual([])
    expect(result.skipped).toEqual(migrations.map((m) => m.name))
    expect(executed).toEqual([])
  })

  test('verifies a complete ledger and rejects pending or unknown migrations without writes', async () => {
    const migrations = loadSqlMigrations()
    const complete = fakeTx(migrations.map((m) => ({ name: m.name, checksum: m.checksum })))
    await verifySqlMigrations(complete.tx, migrations)
    expect(complete.executed).toEqual([])
    const pending = fakeTx([])
    await expect(verifySqlMigrations(pending.tx, migrations)).rejects.toBeInstanceOf(
      MigrationLedgerError,
    )
    const unknown = fakeTx([{ name: '9999_unknown.sql', checksum: 'a' }])
    await expect(applySqlMigrations(unknown.tx, migrations)).rejects.toBeInstanceOf(
      MigrationLedgerError,
    )
    expect(unknown.executed).toEqual([])
  })

  test('rejects a changed checksum for an applied migration', async () => {
    const migration: SqlMigration = {
      name: '0001_existing_schema_baseline.sql',
      prefix: 1,
      sql: 'select 1;',
      checksum: migrationChecksum('select 2;'),
      statements: ['select 1;'],
    }
    const { tx } = fakeTx([{ name: migration.name, checksum: migrationChecksum('select 1;') }])
    await expect(applySqlMigrations(tx, [migration])).rejects.toBeInstanceOf(
      MigrationChecksumMismatchError,
    )
  })
})
