#!/usr/bin/env node
/**
 * Local engine capacity probe (no paid services).
 *
 * Measures engine RSS while a real clip is scanned/analyzed so you can size
 * the Render instance from actual footage instead of guesses.
 *
 * Usage:
 *   node scripts/engine-capacity-probe.mjs --video ./clip.mp4
 *   node scripts/engine-capacity-probe.mjs --video ./clip.mp4 --engine http://localhost:8001 --mode scan
 *   node scripts/engine-capacity-probe.mjs --video ./clip.mp4 --pid 12345   # sample a known engine PID
 *
 * Notes:
 * - Runs against a LOCAL engine you control. It does not create paid services.
 * - For docker: pass --container <name> to sample `docker stats`.
 * - RSS is sampled from /proc/<pid>/status (Linux) or `ps`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const getArg = (name, fallback = undefined) => {
  const i = args.indexOf(`--${name}`)
  if (i === -1) return fallback
  return args[i + 1] ?? fallback
}
const has = (name) => args.includes(`--${name}`)

if (has('help') || !getArg('video')) {
  console.log(
    `Usage: node scripts/engine-capacity-probe.mjs --video <file> [--engine http://localhost:8001] [--mode scan|analyze] [--pid <pid>] [--container <name>] [--interval-ms 1000]`,
  )
  process.exit(getArg('video') ? 0 : 2)
}

const video = path.resolve(getArg('video'))
const engine = getArg('engine', process.env.ENGINE_URL || 'http://localhost:8001').replace(
  /\/$/,
  '',
)
const mode = getArg('mode', 'scan')
if (!['scan', 'analyze'].includes(mode)) throw new Error('mode must be scan or analyze')
const deadlineMs = Math.max(1000, Number(getArg('timeout-ms', '600000')) || 600000)
const serviceHeaders = process.env.SERVICE_TOKEN
  ? { 'x-service-token': process.env.SERVICE_TOKEN }
  : {}
const intervalMs = Math.max(250, Number(getArg('interval-ms', '1000')) || 1000)
const explicitPid = getArg('pid')
const container = getArg('container')

if (!fs.existsSync(video)) {
  console.error(`video not found: ${video}`)
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fmtMb = (kb) => `${(kb / 1024).toFixed(1)} MB`

function rssKbFromProc(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    const m = status.match(/^VmRSS:\s+(\d+)\s+kB/m)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

function rssKbFromPs(pid) {
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    const n = Number(out)
    return Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

function dockerRssMb(name) {
  const r = spawnSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', name], {
    encoding: 'utf8',
  })
  if (r.status !== 0) return null
  // e.g. "412.3MiB / 4GiB"
  const m = r.stdout.match(/([0-9.]+)\s*([KMG]i?B)/)
  if (!m) return null
  const n = Number(m[1])
  const unit = m[2].toUpperCase()
  const mb = unit.startsWith('G') ? n * 1024 : unit.startsWith('K') ? n / 1024 : n
  return Number.isFinite(mb) ? mb : null
}

function findEnginePid() {
  if (explicitPid) return Number(explicitPid)
  // Best-effort local match; prefer an explicit --pid/--container.
  try {
    const out = execFileSync('pgrep', ['-af', 'uvicorn|engine/main.py|python.*engine'], {
      encoding: 'utf8',
    })
    const lines = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const pids = lines
      .map((l) => Number(l.split(/\s+/)[0]))
      .filter((n) => Number.isFinite(n) && n !== process.pid)
    return pids[0] ?? null
  } catch {
    return null
  }
}

async function readResponse(response) {
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const reason = data?.code ?? data?.detail ?? data?.message ?? 'request failed'
    throw new Error(
      `HTTP ${response.status}: ${typeof reason === 'string' ? reason : 'request rejected'}`,
    )
  }
  return data
}

async function postMultipart(url, filePath) {
  const buf = fs.readFileSync(filePath)
  const mimeTypes = {
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.mkv': 'video/x-matroska',
  }
  const mime = mimeTypes[path.extname(filePath).toLowerCase()] ?? 'video/mp4'
  const form = new FormData()
  form.append('video', new Blob([buf], { type: mime }), path.basename(filePath))
  return readResponse(
    await fetch(url, {
      method: 'POST',
      body: form,
      headers: serviceHeaders,
      signal: AbortSignal.timeout(deadlineMs),
    }),
  )
}

async function runScan() {
  return postMultipart(`${engine}/scan`, video)
}

async function runAnalyzeScanFirst() {
  const scan = await runScan()
  const player = scan?.players?.[0]
  if (!scan?.session_token || !player) throw new Error('Scan did not detect an athlete')
  const jobId = randomUUID()
  const created = await readResponse(
    await fetch(`${engine}/jobs`, {
      method: 'POST',
      headers: { ...serviceHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        job_id: jobId,
        session_token: scan.session_token,
        video_key: scan.video_key,
        angle: scan.angle,
        player_index: player.player_index,
      }),
      signal: AbortSignal.timeout(deadlineMs),
    }),
  )
  if (created.id !== jobId) throw new Error('Engine returned a different job identifier')
  const deadline = Date.now() + deadlineMs
  while (Date.now() < deadline) {
    const job = await readResponse(
      await fetch(`${engine}/jobs/${encodeURIComponent(jobId)}`, {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      }),
    )
    if (job.state === 'completed')
      return { players: scan.player_count, state: job.state, attempts: job.attempts }
    if (job.state === 'failed' || job.state === 'cancelled')
      throw new Error(`Engine job ${job.state}: ${job.error?.code ?? 'no result'}`)
    await sleep(500)
  }
  throw new Error('Engine analysis did not finish within the probe deadline')
}

const pid = container ? null : findEnginePid()
console.log(`probe: mode=${mode} engine=${engine}`)
console.log(`probe: video=${video} (${(fs.statSync(video).size / (1024 * 1024)).toFixed(1)} MB)`)
if (container) console.log(`probe: sampling docker container=${container}`)
else console.log(`probe: sampling pid=${pid ?? 'NOT FOUND (pass --pid or --container)'}`)

let peakKb = 0
let peakDockerMb = 0
let samples = 0
let stop = false

const sampler = async () => {
  while (!stop) {
    samples += 1
    if (container) {
      const mb = dockerRssMb(container)
      if (mb !== null) {
        peakDockerMb = Math.max(peakDockerMb, mb)
        console.log(
          `[sample ${samples}] docker rss=${mb.toFixed(1)} MB peak=${peakDockerMb.toFixed(1)} MB`,
        )
      } else {
        console.log(`[sample ${samples}] docker stats unavailable`)
      }
    } else if (pid) {
      const kb = rssKbFromProc(pid) ?? rssKbFromPs(pid)
      if (kb !== null) {
        peakKb = Math.max(peakKb, kb)
        console.log(`[sample ${samples}] rss=${fmtMb(kb)} peak=${fmtMb(peakKb)}`)
      } else {
        console.log(`[sample ${samples}] rss unavailable for pid ${pid}`)
      }
    } else {
      console.log(`[sample ${samples}] no pid/container to sample`)
    }
    await sleep(intervalMs)
  }
}

const samplePromise = sampler()
const started = Date.now()
try {
  const result =
    mode === 'analyze' ? await runAnalyzeScanFirst() : { players: (await runScan()).player_count }
  console.log('result:', JSON.stringify(result))
} catch (error) {
  console.error('probe failed:', error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  stop = true
  await samplePromise.catch(() => {})
}

const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log('---')
console.log(`duration=${seconds}s samples=${samples}`)
if (container) console.log(`peak_docker_rss_mb=${peakDockerMb.toFixed(1)}`)
else if (pid) console.log(`peak_rss_mb=${(peakKb / 1024).toFixed(1)}`)
console.log(
  'note: compare peak against container memory limit; one analysis is ~300-500 MB per engine docs, real clips vary.',
)
