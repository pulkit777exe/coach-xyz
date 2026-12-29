import { Database } from 'bun:sqlite'
import { SQL } from 'bun'
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rehearseEngineStateImport } from '../scripts/rehearseEngineStateImport'

const enabled = process.env.RUN_ENGINE_IMPORT_DB_TESTS === '1'

describe.skipIf(!enabled)('engine execution state import (isolated Postgres)', () => {
  test('reconciles all tables and sequence high-water marks, rejects a different replay', async () => {
    const databaseUrl = process.env.ENGINE_STATE_IMPORT_DATABASE_URL
    if (!databaseUrl) throw new Error('ENGINE_STATE_IMPORT_DATABASE_URL is required')
    const directory = mkdtempSync(join(tmpdir(), 'engine-import-'))
    const sourcePath = join(directory, 'engine.db')
    const source = new Database(sourcePath)
    const postgres = new SQL(databaseUrl, { max: 1 })
    try {
      // The fixture tracks the actual deployed SQLite schema, including defaults.
      const python = readFileSync(resolve(import.meta.dir, '../../engine/core/db.py'), 'utf8')
      const schema = python.match(/SCHEMA = """([\s\S]*?)"""/)?.[1]
      if (!schema) throw new Error('Engine SQLite schema not found')
      source.exec(schema)
      source.exec('drop table job_artifacts')
      await expect(rehearseEngineStateImport(sourcePath, databaseUrl)).rejects.toThrow()
      const [rollback] = await postgres<
        { created: boolean }[]
      >`select to_regnamespace('coachxyz_engine') is not null as created;`
      expect(rollback?.created).toBe(false)
      source.exec(schema)
      source.exec(`
        insert into jobs(id,state,params,created_at) values ('fixture','running','{"video_key":"raw/fixture.mp4"}',1.5);
        insert into events(stream,type,data,ts,delivered) values ('fixture','job.queued','{}',1.5,1), ('fixture','job.started','{}',2,0);
        insert into events(stream,type,data,ts) values ('fixture','deleted','{}',3);
        delete from events where seq=3;
        insert into sessions(token,created_at,data) values ('fixture-session',1,'{"angles":{}}');
        insert into upload_intents values ('raw/fixture.mp4',1000,3);
        insert into retired_uploads values ('raw/retired.mp4');
        insert into job_artifacts(job_id,name,kind,storage_key,size_bytes,sha256,created_at) values ('fixture','result.json','result','results/fixture/result.json',10,'digest',3);
      `)
      const first = await rehearseEngineStateImport(sourcePath, databaseUrl)
      expect(first.replay).toBe(false)
      expect(Object.keys(first.manifest.tables)).toHaveLength(6)
      expect(first.manifest.tables.events?.rows).toBe(2)
      expect(first.manifest.sequences.events).toBe('3')
      const [sequence] = await postgres<
        { last_value: string; is_called: boolean }[]
      >`select last_value::text,is_called from coachxyz_engine.events_seq_seq;`
      expect(sequence).toMatchObject({ last_value: '4', is_called: false })
      const [job] = await postgres<
        { state: string }[]
      >`select state from coachxyz_engine.jobs where id='fixture';`
      expect(job?.state).toBe('running')
      const second = await rehearseEngineStateImport(sourcePath, databaseUrl)
      expect(second).toEqual({ replay: true, manifest: first.manifest })
      source.exec('update events set delivered=1 where seq=2;')
      await expect(rehearseEngineStateImport(sourcePath, databaseUrl)).rejects.toThrow(
        'reconciliation failed',
      )
      const [unchanged] = await postgres<
        { delivered: number }[]
      >`select delivered from coachxyz_engine.events where seq=2;`
      expect(unchanged?.delivered).toBe(0)
    } finally {
      source.close()
      await postgres.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
