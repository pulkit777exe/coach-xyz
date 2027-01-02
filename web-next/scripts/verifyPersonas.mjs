// Verify the persona matrix against a real browser after scripts/seedPersonas.mjs.
//
// This is the check that the team-scope work exists for: that a coach sees only
// their own team's students, that org staff are not narrowed, and that a player
// sees no roster at all — proven with managed-auth SDK sessions against a loopback identity fixture in a real browser
// rather than a stubbed store, because a stub cannot catch a session cookie that fails to
// resolve or an org the app resolved to the wrong one.
//
// Authenticated persona checks are read-only unless PERSONA_MEDIA_FILE points
// to a synthetic video and the API and app are both isolated loopback services.
// The guest workflow also exercises deterministic intercepted HTTP responses.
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
const guestOnly = process.argv.includes('--guest-only')
const mediaFile = process.env.PERSONA_MEDIA_FILE
const storageName = process.env.STORAGE_BACKEND === 'blob' ? 'Private Blob' : 'S3'
const apiBase = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000'
if (mediaFile) {
  for (const url of [BASE, apiBase]) {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))
      throw new Error('Persona media verification requires isolated loopback services.')
  }
  if (!fs.existsSync(mediaFile)) throw new Error('PERSONA_MEDIA_FILE does not exist.')
}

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

if (!guestOnly && !fs.existsSync(SESSION_DIR)) {
  console.error('No personas found. Run: node scripts/seedPersonas.mjs')
  process.exit(1)
}

const FIXTURE_FILE = path.join(SESSION_DIR, 'fixture.json')
if (!guestOnly && !fs.existsSync(FIXTURE_FILE)) {
  console.error('No fixture metadata found. Re-run: node scripts/seedPersonas.mjs')
  process.exit(1)
}
const FIXTURE = guestOnly ? null : JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'))
const OBJECTIVE_TITLE = FIXTURE?.objective?.title
const PLAYER_A = (FIXTURE?.students ?? []).find((s) => s.name === FIXTURE?.objective?.student)
if (!guestOnly && (!OBJECTIVE_TITLE || !PLAYER_A)) {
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

// Verify the native file-input activation path at mobile width. Staff must
// first select a scoped roster athlete, just as they do in the real workflow.
async function checkUpload(page, route, students = []) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${BASE}${route}`, { waitUntil: 'load' })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  if (students.length) {
    const roster = page.getByLabel('Roster athlete')
    await roster.waitFor()
    const options = (await roster.locator('option').allTextContents()).slice(1).sort()
    if (JSON.stringify(options) !== JSON.stringify([...students].sort())) {
      throw new Error(`Upload roster scope mismatch: ${options.join(', ')}`)
    }
    await roster.selectOption({ label: students[0] })
  }
  const choose = page.getByRole('button', { name: /^choose (a )?video$/i })
  await choose.waitFor({ timeout: 15_000 })
  await choose.scrollIntoViewIfNeeded()
  await choose.focus()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 10_000 }),
    choose.press('Enter'),
  ])
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    throw new Error('Mobile viewport overflow')
  return chooser
}

async function checkPersonaMedia(page, chooser, persona, want) {
  await chooser.setFiles(mediaFile)
  const player = want.role === 'player'
  const athlete = page
    .getByRole('button', { name: player ? /^Player \d+ ·/ : /^Select Subject \d+/i })
    .first()
  await athlete.waitFor({ timeout: 60_000 })
  if (!player) await athlete.click()
  const submit = player ? athlete : page.getByRole('button', { name: 'Confirm selection' })
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/analyze'),
      { timeout: 60_000 },
    ),
    submit.click(),
  ])
  if (!response.ok())
    throw new Error(
      `Analysis admission HTTP ${response.status()}: ${JSON.stringify(await response.json())}`,
    )
  const { job_id: jobId } = await response.json()
  if (!jobId) throw new Error('Analysis admission returned no job id')
  if (player) {
    const link = page.locator(`a[href="/player/analyses/${encodeURIComponent(jobId)}"]`)
    await link.waitFor({ timeout: 90_000 })
    await link.click()
  } else {
    await page.waitForURL(`**/dashboard/analysis/${encodeURIComponent(jobId)}`, { timeout: 30_000 })
  }
  await verifyVideo(page, jobId)
  console.log(
    `PASS ${persona}: real ${storageName} upload, analysis, authenticated decoded playback, seek and range read`,
  )
  return jobId
}

async function verifyVideo(page, jobId) {
  const video = page.locator('video').first()
  await video.waitFor({ state: 'visible', timeout: 90_000 })
  await page.waitForFunction(
    () => {
      const element = document.querySelector('video')
      return (
        element &&
        element.readyState >= 1 &&
        Number.isFinite(element.duration) &&
        element.duration > 3
      )
    },
    undefined,
    { timeout: 30_000 },
  )
  // Seek and decode actual video frames, in addition to checking HTTP ranges.
  const start = await video.evaluate(async (element) => {
    element.muted = true
    element.currentTime = 2
    await element.play()
    return element.currentTime
  })
  await page.waitForFunction(
    (time) => document.querySelector('video').currentTime > time + 0.15,
    start,
    { timeout: 15_000 },
  )
  await video.evaluate((element) => element.pause())
  const range = await page.evaluate(async (id) => {
    const response = await fetch(`/api/download/${encodeURIComponent(id)}`, {
      headers: { Range: 'bytes=16-31' },
    })
    return {
      status: response.status,
      bytes: (await response.arrayBuffer()).byteLength,
      contentRange: response.headers.get('content-range'),
    }
  }, jobId)
  if (
    range.status !== 206 ||
    range.bytes !== 16 ||
    !range.contentRange?.startsWith('bytes 16-31/')
  ) {
    throw new Error(`Video range verification failed: ${JSON.stringify(range)}`)
  }
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    throw new Error('Analysis result overflows mobile viewport')
}

async function submitGuestMedia(page) {
  const chooser = await checkUpload(page, '/analyze')
  await chooser.setFiles(mediaFile)
  await page
    .getByRole('button', { name: /^Select Subject \d+/i })
    .first()
    .click({ timeout: 60_000 })
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/analyze-video',
      { timeout: 60_000 },
    ),
    page.getByRole('button', { name: 'Confirm selection' }).click(),
  ])
  if (!response.ok()) throw new Error(`Guest admission HTTP ${response.status()}`)
  const { job_id: jobId } = await response.json()
  if (!jobId) throw new Error('Guest admission returned no job id')
  return jobId
}

async function checkRealGuestMedia(page) {
  const completed = await submitGuestMedia(page)
  await verifyVideo(page, completed)
  if (new URL(page.url()).pathname !== '/analyze')
    throw new Error('Guest analysis was redirected away from the public page')
  console.log(
    `PASS guest: real ${storageName} upload, completed analysis, decoded playback and range read`,
  )

  const cancelled = await submitGuestMedia(page)
  const button = page.getByRole('button', { name: 'Cancel analysis' })
  await button.waitFor({ timeout: 30_000 })
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === `/api/job-status/${cancelled}/cancel`,
    ),
    button.click(),
  ])
  if (!response.ok() || !(await response.json()).cancelled)
    throw new Error(`Guest cancellation HTTP ${response.status()}`)
  await page.getByRole('button', { name: 'Choose video', exact: true }).waitFor()
  const status = await fetch(`${apiBase.replace(/\/$/, '')}/api/job-status/${cancelled}`).then(
    (response) => response.json(),
  )
  if (status.error_code !== 'ANALYSIS_CANCELLED')
    throw new Error('Guest cancellation was not durably persisted')
  console.log('PASS guest: actual anonymous cancellation and reset')
}

// Exercise the public workflow, including the queued status transition and
// cancellation, with no real upload or paid model call. All capability requests
// are intercepted in this browser context. The actual HTTP engine integration
// is covered separately by the media smoke test.
async function checkGuestPipeline(page) {
  const api = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000').replace(/\/$/, '')
  let cancellations = 0
  const job = 'guest-browser-fixture'
  const scan = {
    session_token: 'browser-fixture',
    video_key: 'raw/browser-fixture/primary/clip.mp4',
    angle: 'primary',
    player_count: 1,
    players: [{ player_index: 1, confidence: 0.95, crop_base64: '' }],
  }
  await page.route(`${api}/api/**`, async (route) => {
    const request = route.request()
    const pathname = new URL(request.url()).pathname
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': '*',
    }
    const json = (value) =>
      route.fulfill({
        status: 200,
        headers,
        contentType: 'application/json',
        body: JSON.stringify(value),
      })
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (pathname === '/api/scan-intent')
      return json({
        key: scan.video_key,
        session_token: scan.session_token,
        angle: scan.angle,
        upload: { mode: 'multipart', scan_url: '/scan' },
      })
    if (pathname === '/api/scan-video') return json(scan)
    if (pathname === `/api/scan-progress/${scan.session_token}`) {
      return route.fulfill({
        status: 200,
        headers,
        contentType: 'text/event-stream',
        body: `data: ${JSON.stringify({ session_token: scan.session_token, current: 1, total: 1, complete: true, error: null })}\n\n`,
      })
    }
    if (pathname === '/api/analyze-video') return json({ job_id: job })
    if (pathname === `/api/job-status/${job}`) {
      return json({
        job_id: job,
        state: 'scanning',
        stage: 0,
        stage_name: 'Queued',
        progress: 0,
        complete: false,
        summary: null,
        video_ready: false,
        error: null,
        error_code: null,
        retryable: true,
      })
    }
    if (pathname === `/api/job-status/${job}/cancel`) {
      cancellations += 1
      return json({ cancelled: true })
    }
    return route.fulfill({ status: 404, headers })
  })
  await page.goto(`${BASE}/analyze`, { waitUntil: 'load' })
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  const choose = page.getByRole('button', { name: 'Choose video', exact: true })
  await choose.waitFor()
  await choose.scrollIntoViewIfNeeded()
  await choose.focus()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.press('Enter')])
  await chooser.setFiles({
    name: 'training.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('synthetic browser fixture'),
  })
  await page.getByRole('button', { name: /select subject 1/i }).click()
  const statusRequest = page.waitForResponse((response) =>
    response.url().endsWith(`/api/job-status/${job}`),
  )
  await page.getByRole('button', { name: 'Confirm selection' }).click()
  await statusRequest
  const cancel = page.getByRole('button', { name: 'Cancel analysis' })
  await cancel.waitFor()
  if (new URL(page.url()).pathname !== '/analyze')
    throw new Error('Guest was redirected away from the public workflow')
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
    throw new Error('Queued progress overflows mobile width')
  await cancel.click()
  await choose.waitFor()
  if (cancellations !== 1)
    throw new Error(`Expected one guest cancellation, received ${cancellations}`)
}

const guestContext = await browser.newContext()
try {
  const guest = await guestContext.newPage()
  const asset = await guestContext.request.get(`${BASE}/images/football-review.webp`, {
    maxRedirects: 0,
  })
  if (asset.status() !== 200 || !asset.headers()['content-type']?.startsWith('image/')) {
    throw new Error(`Public marketing image unavailable: HTTP ${asset.status()}`)
  }
  await checkUpload(guest, '/analyze')
  console.log('PASS: guest mobile keyboard video chooser')
  await checkGuestPipeline(guest)
  console.log('PASS: guest mobile queue and cancellation workflow with synthetic HTTP responses')
} catch (error) {
  console.error('FAIL: guest mobile upload workflow', String(error))
  failures += 1
} finally {
  await guestContext.close()
}

if (mediaFile) {
  const guestMediaContext = await browser.newContext()
  try {
    await checkRealGuestMedia(await guestMediaContext.newPage())
  } catch (error) {
    console.error('FAIL: real guest media workflow', String(error))
    failures += 1
  } finally {
    await guestMediaContext.close()
  }
}

if (guestOnly) {
  await browser.close()
  process.exit(failures === 0 ? 0 : 1)
}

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
  let uploadOk = false
  let mediaJob = null
  try {
    const chooser = await checkUpload(
      page,
      want.role === 'player' ? '/player#analyze' : '/dashboard/new-analysis',
      want.students,
    )
    uploadOk = true
    if (mediaFile) mediaJob = await checkPersonaMedia(page, chooser, persona, want)
  } catch (error) {
    console.error(`FAIL ${persona} video workflow`, String(error))
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 500),
    )
  }

  const ok =
    roleOk &&
    studentsOk &&
    renderedOk &&
    detailOk &&
    floorsOk &&
    objectiveOk &&
    uploadOk &&
    (!mediaFile || mediaJob) &&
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
    mobileUpload: uploadOk ? 'ok' : 'FAIL',
    media: mediaFile ? (mediaJob ? 'ok' : 'FAIL') : 'not requested',
    jobId: mediaJob,
    verdict: ok ? 'ok' : 'FAIL',
  })
  await ctx.close()
}

// A successfully produced video must remain private across team and player scopes.
if (mediaFile && rows.length === Object.keys(EXPECTED).length && rows.every((row) => row.jobId)) {
  for (const [caller, target] of [
    ['player', 'playerb'],
    ['playerb', 'player'],
    ['junior', 'othercoach'],
    ['othercoach', 'junior'],
  ]) {
    const jobId = rows.find((row) => row.persona === target).jobId
    const context = await browser.newContext({
      storageState: path.join(SESSION_DIR, `${caller}.json`),
    })
    try {
      const response = await context.request.get(
        `${BASE}/api/download/${encodeURIComponent(jobId)}`,
        { headers: { Range: 'bytes=16-31' } },
      )
      if (![403, 404].includes(response.status()))
        throw new Error(`Unexpected HTTP ${response.status()}`)
      console.log(`PASS ${caller}: denied ${target}'s out-of-scope media`)
    } catch (error) {
      console.error(`FAIL ${caller} cross-scope media read`, String(error))
      failures += 1
    } finally {
      await context.close()
    }
  }
}

await browser.close()
console.table(rows)
console.log(
  failures === 0
    ? 'PASS: every persona authenticated with its role, saw exactly its scoped students, hit the expected record and role floors, and the coaching objective reached only its athlete.'
    : `FAIL: ${failures} persona check(s) did not match.`,
)
process.exit(failures === 0 ? 0 : 1)
