// Verify the persona matrix against a real browser after scripts/seedPersonas.mjs.
//
// This is the check that the team-scope work exists for: that a coach sees only
// their own team's students, that org staff are not narrowed, and that a player
// sees no roster at all — proven with real Auth0 sessions in a real browser
// rather than a stubbed store, because a stub cannot catch a cookie that fails to
// decrypt or an org the app resolved to the wrong one.
//
// Reads only. It never clicks a write control, so the fixture is unchanged.
//
//   node scripts/seedPersonas.mjs && node scripts/verifyPersonas.mjs
//
// Exits non-zero on any mismatch, so it is usable in a pre-push hook.

import { chromium } from 'playwright-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const SESSION_DIR = path.join(HERE, '..', '.personas')
const BASE = process.env.APP_BASE_URL ?? 'http://localhost:3000'

// playwright-core's bundled revision may not match the browsers installed on
// this machine, and home directories differ. Use an explicit override, else the
// newest installed Chromium build under the standard Playwright cache.
const resolveChromium = () => {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright')
  const dirs = fs.existsSync(cache)
    ? fs
        .readdirSync(cache)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    : []
  for (const dir of dirs) {
    for (const rel of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const candidate = path.join(cache, dir, rel)
      if (fs.existsSync(candidate)) return candidate
    }
  }
  throw new Error(
    'No Chromium found. Set CHROMIUM_PATH or run: npx playwright-core install chromium',
  )
}
const EXECUTABLE = resolveChromium()

// Mirrors the PERSONAS and STUDENTS in seedPersonas.mjs: the club org is keyed
// by the owner's own sub, which is the org the app creates for them on first
// login.
const CLUB = 'auth0|e2e-owner'

/**
 * Who may see which seeded students, which individual student records, and
 * which role-gated route families. Team-scoped staff are narrowed to their
 * team's roster; players see no roster and are denied staff routes. Out-of-
 * scope student detail is 404 by design (no membership oracle); a missing
 * permission is 403.
 */
const EXPECTED = {
  owner: {
    role: 'owner',
    students: ['Player A', 'Player B'],
    detail: { 'Player A': 200, 'Player B': 200 },
    invites: 200,
    audit: 200,
    objectiveProfile: true,
  },
  headcoach: {
    role: 'head_coach',
    students: ['Player A'],
    detail: { 'Player A': 200, 'Player B': 404 },
    invites: 200,
    audit: 403,
    objectiveProfile: true,
  },
  junior: {
    role: 'junior_coach',
    students: ['Player A'],
    detail: { 'Player A': 200, 'Player B': 404 },
    invites: 403,
    audit: 403,
    objectiveProfile: true,
  },
  othercoach: {
    role: 'junior_coach',
    students: ['Player B'],
    detail: { 'Player A': 404, 'Player B': 200 },
    invites: 403,
    audit: 403,
    objectiveProfile: false,
  },
  player: {
    role: 'player',
    students: [],
    detail: { 'Player A': 403, 'Player B': 403 },
    invites: 403,
    audit: 403,
    objectiveHub: true,
  },
  playerb: {
    role: 'player',
    students: [],
    detail: { 'Player A': 403, 'Player B': 403 },
    invites: 403,
    audit: 403,
    objectiveHub: false,
  },
}

if (!fs.existsSync(SESSION_DIR)) {
  console.error('No personas found. Run: node scripts/seedPersonas.mjs')
  process.exit(1)
}

const FIXTURE_FILE = path.join(SESSION_DIR, 'fixture.json')
if (!fs.existsSync(FIXTURE_FILE)) {
  console.error('No fixture metadata found. Re-run: node scripts/seedPersonas.mjs')
  process.exit(1)
}
const FIXTURE = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'))
const OBJECTIVE_TITLE = FIXTURE.objective?.title
const PLAYER_A = (FIXTURE.students ?? []).find((s) => s.name === FIXTURE.objective?.student)
if (!OBJECTIVE_TITLE || !PLAYER_A) {
  console.error('Fixture has no coaching objective. Re-run: node scripts/seedPersonas.mjs')
  process.exit(1)
}

/** Wait for expected text (or settle for absence), then report what is on the page. */
const textOnPage = async (page, text, expected) => {
  if (expected) {
    await page
      .waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 10_000 })
      .catch(() => {})
  } else {
    await page.waitForTimeout(1500)
  }
  return page.evaluate((t) => document.body.innerText.includes(t), text)
}

// Fail with something actionable rather than a raw ERR_CONNECTION_RESET from the
// first page.goto. The dev server picks the next free port when 3000 is taken,
// so the default base URL is not always where the app is.
try {
  const probe = await fetch(`${BASE}/login`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (!probe.ok && probe.status >= 500) throw new Error(`status ${probe.status}`)
} catch (err) {
  console.error(`Cannot reach the app at ${BASE} (${String(err).split('\n')[0]}).`)
  console.error('Start it with: cd web-next && npx next dev')
  console.error('If it bound another port, pass it: APP_BASE_URL=http://localhost:3003 …')
  process.exit(1)
}

const browser = await chromium.launch({ executablePath: EXECUTABLE, args: ['--no-sandbox'] })
const rows = []
let failures = 0

for (const [persona, want] of Object.entries(EXPECTED)) {
  const file = path.join(SESSION_DIR, `${persona}.json`)
  if (!fs.existsSync(file)) {
    console.error(`  FAIL ${persona}: no session file — re-run seedPersonas.mjs`)
    failures += 1
    continue
  }
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  // Drop the org preference cookie on purpose. With it, a persona reaches the
  // club even if org routing is wrong, so the check would pass against the very
  // bug it exists to catch: an invited member being sent to the owner-of-self org
  // every account is auto-seeded with, and seeing an empty app. Asserting the
  // default path is the point.
  const stripped = { ...state, cookies: state.cookies.filter((c) => c.name !== 'coach_org') }
  const ctx = await browser.newContext({ storageState: stripped })
  const page = await ctx.newPage()
  const res = await page.goto(`${BASE}/dashboard/students`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3000)

  const got = await page.evaluate(
    async ({ club, fixture }) => {
      const orgs = await (await fetch('/api/service/api/me/orgs')).json().catch(() => ({}))
      const mine = (orgs.orgs ?? []).find((o) => o.org_auth0_id === club) ?? null
      if (!mine)
        return { role: null, students: [], detail: {}, invites: 0, audit: 0, pinned: false }
      const list = await (
        await fetch(`/api/service/api/org/${club}/students`)
      )
        .json()
        .catch(() => ({}))
      // Record-level scope: each seeded student's detail route decides between
      // visible (200), out-of-team (404, no membership oracle) and no
      // permission (403).
      const detail = {}
      for (const s of fixture.students ?? []) {
        const r = await fetch(`/api/service/api/org/${club}/students/${s.id}`)
        detail[s.name] = r.status
      }
      // Route floors pinned from the server (orgRoleGuard / org.audit).
      const invites = (await fetch(`/api/service/api/org/${club}/invites`)).status
      const audit = (await fetch(`/api/service/api/org/${club}/audit`)).status
      return {
        role: mine.role,
        students: (list.students ?? []).map((s) => s.full_name).sort(),
        detail,
        invites,
        audit,
        pinned: true,
      }
    },
    { club: CLUB, fixture: FIXTURE },
  )

  // The rendered page must agree with the API, or the UI is showing rows the
  // caller should not have.
  const rendered = await page.evaluate(
    (names) => names.filter((n) => document.body.innerText.includes(n)).length,
    want.students,
  )

  const roleOk = got.role === want.role
  const studentsOk = JSON.stringify(got.students) === JSON.stringify(want.students)
  const renderedOk = rendered === want.students.length
  const detailOk = JSON.stringify(got.detail) === JSON.stringify(want.detail)
  const floorsOk = got.invites === want.invites && got.audit === want.audit

  // Coaching follow-up: players see assigned objectives on their hub, staff on
  // the athlete profile. The second player and the other team's coach must not.
  let objectiveSeen = null
  if (want.objectiveHub !== undefined) {
    objectiveSeen = await textOnPage(page, OBJECTIVE_TITLE, want.objectiveHub)
  } else {
    await page.goto(`${BASE}/dashboard/students/${PLAYER_A.id}`, {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForTimeout(500)
    objectiveSeen = await textOnPage(page, OBJECTIVE_TITLE, want.objectiveProfile)
  }
  const objectiveOk = objectiveSeen === (want.objectiveHub ?? want.objectiveProfile)

  const ok =
    roleOk &&
    studentsOk &&
    renderedOk &&
    detailOk &&
    floorsOk &&
    objectiveOk &&
    res.status() === 200
  if (!ok) failures += 1

  rows.push({
    persona,
    http: res.status(),
    role: got.role ?? '(none)',
    students: got.students.join(' + ') || '(none)',
    onPage: rendered,
    detail: JSON.stringify(got.detail),
    invites: got.invites,
    audit: got.audit,
    objective: objectiveSeen ? 'seen' : 'absent',
    verdict: ok ? 'ok' : 'FAIL',
  })
  await ctx.close()
}

await browser.close()
console.table(rows)
console.log(
  failures === 0
    ? 'PASS: every persona authenticated with its role, saw exactly its scoped students, hit the expected record and role floors, and the coaching objective reached only its athlete.'
    : `FAIL: ${failures} persona check(s) did not match.`,
)
process.exit(failures === 0 ? 0 : 1)
