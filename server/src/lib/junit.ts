// ── JUnit gate helpers ───────────────────────────────────────────────────────
// Bun's `--reporter=junit` writes a small XML summary that CI can assert on.
// Mandatory DB suites use this so a misconfigured environment (which silently
// skips every test via `describe.skipIf`) still fails the release gate.

export type JunitSummary = {
  tests: number
  failures: number
  skipped: number
  assertions: number
  suites: number
}

const ATTR_RE = /([a-zA-Z][\w-]*)="([^"]*)"/g

function rootAttributes(xml: string): Record<string, string> {
  const match = xml.match(/<testsuites\b([^>]*)>/)
  if (!match) return {}
  const attrs: Record<string, string> = {}
  for (const item of match[1]!.matchAll(ATTR_RE)) {
    attrs[item[1]!] = item[2] ?? ''
  }
  return attrs
}

function intAttr(attrs: Record<string, string>, name: string): number {
  const value = Number(attrs[name] ?? 0)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

export function parseJunitSummary(xml: string): JunitSummary {
  const attrs = rootAttributes(xml)
  return {
    tests: intAttr(attrs, 'tests'),
    failures: intAttr(attrs, 'failures'),
    skipped: intAttr(attrs, 'skipped'),
    assertions: intAttr(attrs, 'assertions'),
    suites: (xml.match(/<testsuite\b/g) ?? []).length,
  }
}

export function evaluateJunitGate(
  summary: JunitSummary,
  opts: { minTests?: number; allowSkipped?: boolean } = {},
): { ok: boolean; violations: string[] } {
  const violations: string[] = []
  const minTests = Math.max(1, opts.minTests ?? 1)
  if (summary.tests < minTests) {
    violations.push(`expected at least ${minTests} tests, saw ${summary.tests}`)
  }
  if (summary.failures > 0) {
    violations.push(`${summary.failures} failing tests`)
  }
  if (!opts.allowSkipped && summary.skipped > 0) {
    violations.push(`${summary.skipped} skipped tests (mandatory suite must not skip)`)
  }
  if (summary.assertions === 0) {
    violations.push('no assertions ran')
  }
  return { ok: violations.length === 0, violations }
}
