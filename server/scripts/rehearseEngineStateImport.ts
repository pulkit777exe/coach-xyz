/** Import a protected SQLite snapshot into an isolated Postgres staging schema.
 * The SQLite source is read-only; the destination is never overwritten. An
 * identical import is verified on replay, while any mismatched replay fails.
 */
import { SQL } from 'bun'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { splitSqlStatements } from '../src/lib/migrations'

const schema = 'coachxyz_engine'
const definitions = {
  jobs: {
    key: 'id',
    columns:
      'id state stage progress params callback_url error degraded cancel attempts created_at started_at finished_at',
    integers: 'progress cancel attempts',
  },
  events: {
    key: 'seq',
    columns: 'seq stream type data ts delivered attempts next_try',
    integers: 'seq delivered attempts',
  },
  sessions: { key: 'token', columns: 'token created_at data', integers: '' },
  upload_intents: { key: 'key', columns: 'key max_bytes expires_at', integers: 'max_bytes' },
  retired_uploads: { key: 'key', columns: 'key', integers: '' },
  job_artifacts: {
    key: 'id',
    columns: 'id job_id name kind storage_key size_bytes sha256 created_at',
    integers: 'id size_bytes',
  },
} as const

type Table = keyof typeof definitions
type Row = Record<string, string | number | bigint | null>
type Fingerprint = { rows: number; sha256: string }
type Manifest = { tables: Record<string, Fingerprint>; sequences: Record<string, string> }

export async function rehearseEngineStateImport(
  sourcePath: string,
  databaseUrl: string,
): Promise<{ replay: boolean; manifest: Manifest }> {
  const source = new Database(sourcePath, { readonly: true, safeIntegers: true })
  const destination = new SQL(databaseUrl, { max: 1 })
  const ddl = readFileSync(
    resolve(import.meta.dir, '../../engine/migrations/0001_execution_state.sql'),
    'utf8',
  )
  const ddlHash = createHash('sha256').update(ddl).digest('hex')
  const tables = Object.keys(definitions) as Table[]
  try {
    source.run('BEGIN')
    const integrity = source.query<{ quick_check: string }, []>('PRAGMA quick_check').all()
    if (integrity.length !== 1 || integrity[0]?.quick_check !== 'ok')
      throw new Error('Source integrity check failed')
    return await destination.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('coachxyz_engine_import'));`
      const [existing] = await tx<
        { exists: boolean }[]
      >`select to_regnamespace(${schema}) is not null as exists;`
      let prior: { schema_sha256: string; manifest: Manifest } | undefined
      if (existing?.exists) {
        ;[prior] = await tx<
          { schema_sha256: string; manifest: Manifest }[]
        >`select schema_sha256, manifest from coachxyz_engine.import_manifest where id=1;`
        if (!prior || prior.schema_sha256 !== ddlHash)
          throw new Error('Engine import schema checksum mismatch or unadopted schema')
      } else {
        for (const statement of splitSqlStatements(ddl)) await tx.unsafe(statement)
      }
      const manifest: Manifest = { tables: {}, sequences: {} }
      for (const table of tables) {
        const definition = definitions[table]
        const columns = definition.columns.split(' ')
        const integers = new Set(definition.integers.split(' '))
        const numericKey = integers.has(definition.key)
        const fingerprint = (row: Row) =>
          JSON.stringify(
            columns.map((column) => {
              const value = row[column]
              return value !== null && integers.has(column) ? String(value) : value
            }),
          ) + '\n'
        const sourceDigest = createHash('sha256')
        const targetDigest = createHash('sha256')
        const tableName = `${schema}.${table}`
        const select = `select ${columns.join(',')} from ${table}`
        let rows = 0
        if (!prior) {
          const [{ count }] = await tx.unsafe<{ count: string }[]>(
            `select count(*)::text as count from ${tableName}`,
          )
          if (count !== '0') throw new Error(`Destination table ${table} is not empty`)
        }
        for (const row of source.query<Row, []>(`${select} order by ${definition.key}`).iterate()) {
          sourceDigest.update(fingerprint(row))
          rows++
          if (!prior) {
            const values = columns.map((column) => row[column] ?? null)
            await tx.unsafe(
              `insert into ${tableName} (${columns.join(',')}) values (${columns.map((_column, index) => `$${index + 1}`).join(',')})`,
              values,
            )
          }
        }
        // Keyset pagination bounds target memory even for long histories.
        let cursor: Row[string] | undefined
        let targetRows = 0
        const order = numericKey ? definition.key : `${definition.key} collate "C"`
        for (;;) {
          const batch = await tx.unsafe<Row[]>(
            `select ${columns.join(',')} from ${tableName} ${cursor === undefined ? '' : `where ${order} > $1`} order by ${order} limit 1000`,
            cursor === undefined ? [] : [cursor],
          )
          if (!batch.length) break
          for (const row of batch) targetDigest.update(fingerprint(row))
          targetRows += batch.length
          cursor = batch[batch.length - 1]![definition.key]
        }
        const digest = sourceDigest.digest('hex')
        if (rows !== targetRows || digest !== targetDigest.digest('hex'))
          throw new Error(`Engine import reconciliation failed for ${table}`)
        manifest.tables[table] = { rows, sha256: digest }
      }
      for (const table of ['events', 'job_artifacts'] as const) {
        const [{ seq } = { seq: 0n }] = source
          .query<{ seq: bigint }, [string]>('select seq from sqlite_sequence where name=?')
          .all(table)
        // Preserve the SQLite high-water mark even when the latest rows were deleted.
        manifest.sequences[table] = String(seq)
        const column = definitions[table].key
        const maximum =
          source
            .query<{ maximum: bigint }, []>(
              `select coalesce(max(${column}),0) as maximum from ${table}`,
            )
            .get()?.maximum ?? 0n
        if (seq < maximum || seq < 0n || seq >= 9223372036854775807n)
          throw new Error(`Invalid SQLite sequence for ${table}`)
        const next = seq + 1n
        const sequenceName = `${schema}.${table}_${column}_seq`
        if (!prior) {
          // ALTER SEQUENCE RESTART is transactional, unlike setval.
          await tx.unsafe(`alter sequence ${sequenceName} restart with ${next}`)
        } else {
          const [sequence] = await tx.unsafe<{ last_value: string; is_called: boolean }[]>(
            `select last_value::text, is_called from ${sequenceName}`,
          )
          if (!sequence || sequence.last_value !== String(next) || sequence.is_called) {
            throw new Error(`Engine import sequence mismatch for ${table}`)
          }
        }
      }
      if (prior) {
        for (const table of tables) {
          if (
            prior.manifest.tables[table]?.sha256 !== manifest.tables[table]?.sha256 ||
            prior.manifest.tables[table]?.rows !== manifest.tables[table]?.rows
          )
            throw new Error(`Stored manifest mismatch for ${table}`)
        }
        for (const table of ['events', 'job_artifacts']) {
          if (prior.manifest.sequences[table] !== manifest.sequences[table])
            throw new Error(`Stored sequence mismatch for ${table}`)
        }
      } else
        await tx`insert into coachxyz_engine.import_manifest (id, schema_sha256, manifest) values (1, ${ddlHash}, ${JSON.stringify(manifest)}::text::jsonb);`
      return { replay: Boolean(prior), manifest }
    })
  } finally {
    source.close()
    await destination.close()
  }
}

if (import.meta.main) {
  const sourcePath = process.argv[2]
  const databaseUrl = process.env.ENGINE_STATE_IMPORT_DATABASE_URL
  if (!sourcePath || !databaseUrl || !process.argv.includes('--apply')) {
    console.error(
      'Usage: ENGINE_STATE_IMPORT_DATABASE_URL=<isolated database> bun scripts/rehearseEngineStateImport.ts <snapshot.db> --apply',
    )
    process.exit(1)
  }
  try {
    // Do not connect to a remote or production database from the rehearsal tool.
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname))
      throw new Error('Rehearsal requires a local isolated PostgreSQL database')
    console.log(JSON.stringify(await rehearseEngineStateImport(sourcePath, databaseUrl)))
  } catch (error) {
    // Database errors can contain row content. Never print source payloads or DSNs.
    console.error(
      `Engine import failed (${error instanceof Error ? error.name : 'unknown'}). Verify the snapshot and isolated target database.`,
    )
    process.exitCode = 1
  }
}
