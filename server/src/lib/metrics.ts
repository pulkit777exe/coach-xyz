// ── Metrics registry (dependency-free Prometheus exposition) ────────────────
// Bounded in-process counters/gauges/histograms scraped through /metrics.
// Labels are low-cardinality strings (normalised routes, job kinds, statuses).
// Nothing here touches Postgres or the network so it is safe on hot paths.

type Labels = Record<string, string>

type CounterEntry = { name: string; help: string; labels: Labels; value: number }
type GaugeEntry = { name: string; help: string; labels: Labels; value: number }
type HistogramEntry = {
  name: string
  help: string
  labels: Labels
  buckets: number[]
  counts: number[]
  sum: number
  count: number
}

const counters = new Map<string, CounterEntry>()
const gauges = new Map<string, GaugeEntry>()
const histograms = new Map<string, HistogramEntry>()
const metricHelp = new Map<string, string>()

export const DEFAULT_HTTP_BUCKETS_SECONDS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
]

const escapeLabel = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')

const labelKey = (labels: Labels): string =>
  Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(',')

const renderLabels = (labels: Labels): string => {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) return ''
  return `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`
}

const sanitizeName = (name: string): string => name.replace(/[^a-zA-Z0-9_:]/g, '_')

const registerHelp = (name: string, help: string): void => {
  if (!metricHelp.has(name)) metricHelp.set(name, help)
}

export const incCounter = (
  name: string,
  labels: Labels = {},
  value = 1,
  help = `${name} counter`,
): void => {
  const metric = sanitizeName(name)
  registerHelp(metric, help)
  const key = `${metric}|${labelKey(labels)}`
  const existing = counters.get(key)
  if (existing) {
    existing.value += value
    return
  }
  counters.set(key, { name: metric, help, labels: { ...labels }, value })
}

export const setGauge = (
  name: string,
  value: number,
  labels: Labels = {},
  help = `${name} gauge`,
): void => {
  const metric = sanitizeName(name)
  registerHelp(metric, help)
  const key = `${metric}|${labelKey(labels)}`
  gauges.set(key, { name: metric, help, labels: { ...labels }, value })
}

export const observeHistogram = (
  name: string,
  valueSeconds: number,
  labels: Labels = {},
  buckets: number[] = DEFAULT_HTTP_BUCKETS_SECONDS,
  help = `${name} histogram`,
): void => {
  const metric = sanitizeName(name)
  registerHelp(metric, help)
  const key = `${metric}|${labelKey(labels)}`
  let entry = histograms.get(key)
  if (!entry) {
    const sorted = [...buckets].sort((a, b) => a - b)
    entry = {
      name: metric,
      help,
      labels: { ...labels },
      buckets: sorted,
      counts: sorted.map(() => 0),
      sum: 0,
      count: 0,
    }
    histograms.set(key, entry)
  }
  const value = Number.isFinite(valueSeconds) && valueSeconds >= 0 ? valueSeconds : 0
  entry.sum += value
  entry.count += 1
  for (let index = 0; index < entry.buckets.length; index += 1) {
    if (value <= entry.buckets[index]!) entry.counts[index] = (entry.counts[index] ?? 0) + 1
  }
}

/** Normalise a request path into a bounded-cardinality route label. */
const httpMethods = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'CONNECT',
  'TRACE',
])

export const recordHttpRequest = (
  method: string,
  route: string,
  status: number,
  durationMs: number,
): void => {
  const normalizedMethod = method.toUpperCase()
  const labels = {
    method: httpMethods.has(normalizedMethod) ? normalizedMethod : 'OTHER',
    route,
    status: String(status),
  }
  incCounter('coachxyz_http_requests_total', labels, 1, 'HTTP requests served')
  observeHistogram(
    'coachxyz_http_request_duration_seconds',
    durationMs / 1000,
    { method: labels.method, route },
    DEFAULT_HTTP_BUCKETS_SECONDS,
    'HTTP request duration in seconds',
  )
}

export const recordJobOutcome = (
  kind: 'analysis' | 'ai_report',
  outcome: 'completed' | 'retry_scheduled' | 'failed' | 'lease_lost',
): void => {
  incCounter('coachxyz_job_outcomes_total', { kind, outcome }, 1, 'Durable job outcomes by kind')
}

export const recordJobDuration = (kind: 'analysis' | 'ai_report', durationMs: number): void => {
  observeHistogram(
    'coachxyz_job_duration_seconds',
    durationMs / 1000,
    { kind },
    [1, 5, 15, 30, 60, 120, 300, 600, 900],
    'Durable job processing duration in seconds',
  )
}

export const recordOutboxDrain = (result: {
  delivered: number
  failed: number
  retried: number
}): void => {
  if (result.delivered > 0) {
    incCounter(
      'coachxyz_outbox_deliveries_total',
      { result: 'delivered' },
      result.delivered,
      'Outbox delivery outcomes',
    )
  }
  if (result.failed > 0) {
    incCounter(
      'coachxyz_outbox_deliveries_total',
      { result: 'failed' },
      result.failed,
      'Outbox delivery outcomes',
    )
  }
  if (result.retried > 0) {
    incCounter(
      'coachxyz_outbox_deliveries_total',
      { result: 'retried' },
      result.retried,
      'Outbox delivery outcomes',
    )
  }
}

export const renderMetrics = (): string => {
  const lines: string[] = []
  const renderedCounters = new Set<string>()
  for (const entry of counters.values()) {
    if (!renderedCounters.has(entry.name)) {
      lines.push(`# HELP ${entry.name} ${entry.help}`)
      lines.push(`# TYPE ${entry.name} counter`)
      renderedCounters.add(entry.name)
    }
    lines.push(`${entry.name}${renderLabels(entry.labels)} ${entry.value}`)
  }
  const renderedGauges = new Set<string>()
  for (const entry of gauges.values()) {
    if (!renderedGauges.has(entry.name)) {
      lines.push(`# HELP ${entry.name} ${entry.help}`)
      lines.push(`# TYPE ${entry.name} gauge`)
      renderedGauges.add(entry.name)
    }
    lines.push(`${entry.name}${renderLabels(entry.labels)} ${entry.value}`)
  }
  const renderedHistograms = new Set<string>()
  for (const entry of histograms.values()) {
    if (!renderedHistograms.has(entry.name)) {
      lines.push(`# HELP ${entry.name} ${entry.help}`)
      lines.push(`# TYPE ${entry.name} histogram`)
      renderedHistograms.add(entry.name)
    }
    for (let index = 0; index < entry.buckets.length; index += 1) {
      const bucketLabels = { ...entry.labels, le: String(entry.buckets[index]!) }
      lines.push(`${entry.name}_bucket${renderLabels(bucketLabels)} ${entry.counts[index] ?? 0}`)
    }
    const infLabels = { ...entry.labels, le: '+Inf' }
    lines.push(`${entry.name}_bucket${renderLabels(infLabels)} ${entry.count}`)
    lines.push(`${entry.name}_sum${renderLabels(entry.labels)} ${entry.sum}`)
    lines.push(`${entry.name}_count${renderLabels(entry.labels)} ${entry.count}`)
  }

  // Runtime basics are always present so a scrape never returns an empty body.
  const memory = typeof process.memoryUsage === 'function' ? process.memoryUsage() : null
  lines.push('# HELP coachxyz_process_uptime_seconds Process uptime in seconds')
  lines.push('# TYPE coachxyz_process_uptime_seconds gauge')
  lines.push(`coachxyz_process_uptime_seconds ${process.uptime().toFixed(3)}`)
  if (memory) {
    lines.push('# HELP coachxyz_process_resident_memory_bytes Resident memory in bytes')
    lines.push('# TYPE coachxyz_process_resident_memory_bytes gauge')
    lines.push(`coachxyz_process_resident_memory_bytes ${memory.rss}`)
  }
  return lines.join('\n') + '\n'
}

/** Test helper: clear every registered metric series. */
export const resetMetricsForTests = (): void => {
  counters.clear()
  gauges.clear()
  histograms.clear()
  metricHelp.clear()
}
