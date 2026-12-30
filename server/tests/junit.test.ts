import { describe, expect, test } from 'bun:test'

import { evaluateJunitGate, parseJunitSummary } from '../src/lib/junit'

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" assertions="12" failures="0" skipped="0" time="0.2">
  <testsuite name="tests/a.test.ts" tests="4" assertions="12" failures="0" skipped="0" />
</testsuites>`

describe('junit gate', () => {
  test('parses summary attributes', () => {
    expect(parseJunitSummary(XML)).toEqual({
      tests: 4,
      failures: 0,
      skipped: 0,
      assertions: 12,
      suites: 1,
    })
  })

  test('accepts a non-skipped suite and rejects skipped/empty runs', () => {
    expect(evaluateJunitGate(parseJunitSummary(XML)).ok).toBe(true)
    const skipped = parseJunitSummary(XML.replace('skipped="0" time', 'skipped="4" time'))
    const result = evaluateJunitGate(skipped)
    expect(result.ok).toBe(false)
    expect(result.violations.some((v) => v.includes('skipped'))).toBe(true)
    expect(evaluateJunitGate(skipped, { allowSkipped: true }).ok).toBe(true)

    const empty = evaluateJunitGate(parseJunitSummary('<testsuites tests="0" />'))
    expect(empty.ok).toBe(false)
    expect(evaluateJunitGate(parseJunitSummary(XML), { minTests: 5 }).ok).toBe(false)
    expect(
      evaluateJunitGate(
        parseJunitSummary('<testsuites tests="1" failures="0" skipped="0" assertions="0" />'),
      ).ok,
    ).toBe(false)
  })
})
