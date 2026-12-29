// Run as a one-off migration process with migration-role DATABASE_URL.
// SCHEMA_MIGRATION_MODE=verify performs the same checks used by application boot.
import { envString } from '../src/lib/env'
import { ensureInitialized, shutdownHistoryStore } from '../src/lib/historyStore'
import { SCHEMA_VERSION } from '../src/lib/dbSchema'

const mode = envString('SCHEMA_MIGRATION_MODE', 'apply')
if (!envString('DATABASE_URL') || !['apply', 'verify'].includes(mode)) {
  console.error('DATABASE_URL and a valid SCHEMA_MIGRATION_MODE (apply or verify) are required')
  process.exit(1)
}

try {
  await ensureInitialized()
  console.log(JSON.stringify({ mode, schemaVersion: SCHEMA_VERSION, status: 'ok' }))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Schema operation failed')
  process.exitCode = 1
} finally {
  await shutdownHistoryStore()
}
