import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(import.meta.dir, '..', p), 'utf8')

describe('org scope enforcement (source contracts)', () => {
  test('orgInsights enforces scope (no ignored _scope params)', () => {
    const src = read('src/lib/orgInsights.ts')
    expect(src).not.toContain('_scope')
    expect(src).toContain('export type OrgReadScope')
    expect(src).toContain('scope.teamIds.filter')
    // empty scope returns safe defaults
    expect(src).toContain('if (scoped && (scopeParam?.length ?? 0) === 0) return EMPTY_OVERVIEW')
    expect(src).toContain('if (scoped && (scopeParam?.length ?? 0) === 0) return EMPTY_SEARCH')
    expect(src).toContain('if (scoped && (allowed?.length ?? 0) === 0) return []')
    // actual filters wired
    expect(src).toContain('and (not ${scoped} or team_id = any(${scopeParam}::uuid[]))')
    expect(src).toContain('a.student_id is not null')
  })

  test('orgAnalysisQueries enforces scope', () => {
    const src = read('src/lib/orgAnalysisQueries.ts')
    expect(src).not.toContain('_scope')
    expect(src).toContain('type OrgReadScope')
    expect(src).toContain('if (scoped && (scopeParam?.length ?? 0) === 0) return []')
    // both queries filtered
    expect(src.match(/and \(\n\s+not \$\{scoped\}/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  test('orgRoster enforces scope for listStudentSports and listMatches', () => {
    const src = read('src/lib/orgRoster.ts')
    expect(src).not.toContain('_scope')
    // listStudentSports
    expect(src).toContain('export const listStudentSports = async (')
    expect(src).toContain('scope?: OrgReadScope')
    expect(src).toContain('and (not ${scoped} or team_id = any(${scopeParam}::uuid[]))')
    // listMatches
    expect(src).toContain(
      'const scoped = opts.scopeTeamIds !== undefined && opts.scopeTeamIds !== null',
    )
    expect(src).toContain('if (scoped && scopeIds.length === 0) return []')
  })

  test('orgObjectives enforces scopeTeamIds in listObjectives', () => {
    const src = read('src/lib/orgObjectives.ts')
    // listObjectives must not ignore scopeTeamIds
    expect(src).toContain('export const listObjectives = async (')
    expect(src).toContain(
      'const scoped = opts.scopeTeamIds !== undefined && opts.scopeTeamIds !== null',
    )
    // should have scope filter in objectives query
    expect(src).toContain('or team_id = any(${scopeParam}::uuid[])')
    expect(src).toContain(
      'select id from students where auth0_id = ${auth0Id} and team_id = any(${scopeParam}::uuid[])',
    )
    // short-circuit
    expect(src).toMatch(/listObjectives[\s\S]*?if \(scoped && scopeIds.length === 0\) return \[\]/)
  })

  test('orgReportContent OrgReadScope import is valid and scope is forwarded', () => {
    const src = read('src/lib/orgReportContent.ts')
    expect(src).toContain("import type { OrgReadScope } from './orgInsights'")
    expect(src).toContain('scope: opts.scope')
    expect(src).toContain('listRecentAnalysisScores(auth0Id, 20, opts.scope)')
    expect(src).toContain('getOrgOverview(auth0Id, opts.scope)')
  })

  test('scope-enforcing readers still use withHistoryStoreOrThrow (no posture regression)', () => {
    for (const p of [
      'src/lib/orgInsights.ts',
      'src/lib/orgAnalysisQueries.ts',
      'src/lib/orgRoster.ts',
      'src/lib/orgObjectives.ts',
    ]) {
      const src = read(p)
      expect(src).toMatch(
        /import\s*\{[^}]*\bwithHistoryStoreOrThrow\b[^}]*\}\s*from '\.\/historyStore'/,
      )
      expect(src).not.toContain('orgStore')
      expect(src).not.toContain('withHistoryStoreOrNull')
    }
  })
})
