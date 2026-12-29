// Assert a Bun JUnit report actually ran a real, non-skipped test suite.
//
// Usage:
//   bun scripts/assertJunit.ts <junit.xml> [--min-tests=N] [--allow-skipped]
//
// CI runs mandatory Postgres suites with --reporter=junit and this gate so a
// missing DATABASE_URL / RUN_* flag cannot silently skip everything.

import { readFileSync } from 'node:fs'

import { evaluateJunitGate, parseJunitSummary } from '../src/lib/junit'

const args = process.argv.slice(2)
const file = args.find((arg) => !arg.startsWith('--'))
if (!file) {
  console.error('usage: bun scripts/assertJunit.ts <junit.xml> [--min-tests=N] [--allow-skipped]')
  process.exit(2)
}
const minTestsArg = args.find((arg) => arg.startsWith('--min-tests='))
const minTests = minTestsArg ? Number(minTestsArg.slice('--min-tests='.length)) : 1
const allowSkipped = args.includes('--allow-skipped')

let xml: string
try {
  xml = readFileSync(file, 'utf8')
} catch (error) {
  console.error(`cannot read JUnit report ${file}: ${String(error)}`)
  process.exit(2)
}

const summary = parseJunitSummary(xml)
const gate = evaluateJunitGate(summary, {
  minTests: Number.isFinite(minTests) ? minTests : 1,
  allowSkipped,
})
console.log(JSON.stringify({ file, ...summary, ...gate }))
if (!gate.ok) {
  console.error(`junit gate failed: ${gate.violations.join('; ')}`)
  process.exit(1)
}
