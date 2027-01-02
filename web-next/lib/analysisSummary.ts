import { getShotEvents, readSummaryRecord, summaryNumber, type SummaryCarrier } from './analysis'
import {
  formatConfidencePercent,
  getEventDetectionCounts,
  type EventDetectionCounts,
} from './analysisDisplay'
import type { Finding, ProfessionalStats, SessionMetric, ShotEvent } from '@/types'

/** Engine/web summary contract version. Bump only on breaking shape/semantic changes. */
export const ANALYSIS_SUMMARY_SCHEMA_VERSION = 5

export type AnalysisSummaryProvenance = {
  engine: string | null
  model: string | null
  analysisPrompt: string | null
  analyzedAt: string | null
  sport: string | null
  sportPackVersion: number | null
}

export type AnalysisSummaryComposite = {
  coverage: number | null
  scoredEvents: number | null
  consideredEvents: number | null
  minimumCoverage: number | null
  method: string | null
  status: string | null
  reason: string | null
}

export type AnalysisSummaryEventDetection = {
  method: string | null
  validationStatus: string | null
  rejected: number | null
  note: string | null
}

export type AnalysisSummaryFailure = {
  code: string | null
  stage: string | null
  message: string | null
  retryable: boolean | null
  unseenCandidates: number | null
  detail: Record<string, unknown> | null
}

export type AnalysisSummaryDrillCard = {
  title: string
  why: string | null
  cue: string | null
  reps: string | null
  successCriteria: string | null
}

export type AnalysisSummaryCriteriaRegistryEntry = {
  criterionId: string | null
  engineKey: string | null
  label: string
  evidenceType: string | null
  validationStatus: string | null
  measurementType: string | null
  calibration: string | null
  implementation: string | null
  qualityGate: string | null
  paperDefinition: string | null
  implementationNote: string | null
  allowedViews: string[]
  phaseScope: string[]
  requiredLandmarks: string[]
  requiredObjects: string[]
}

export type AnalysisSummaryMovementFocus = {
  basis: string | null
  label: string
  landmark: number | null
  grid: number[][]
  samples: number | null
}

export type AnalysisSummaryMovementMap = {
  scope: string | null
  basis: string | null
  sport: string | null
  actionId: string | null
  cols: number
  rows: number
  grid: number[][]
  samples: number | null
  coverage: number | null
  timeRange: [number, number] | null
  cameraMotion: string
  available: boolean
  aspect: number | null
  note: string | null
  focus: AnalysisSummaryMovementFocus | null
}

export type AnalysisSummaryReadModel = {
  /** Schema version from the producer contract; null when absent/unknown. */
  schemaVersion: number | null
  sport: string | null
  sportPackVersionRaw: string | number | null
  formScore: number | null
  overallRating: string | null
  confidence: number | null
  confidenceKind: string | null
  poseConfidence: number | null
  confidenceDetail: string | null
  averageScore: number | null
  successRate: number | null
  narrative: string
  scopeNote: string | null
  angle: string | null
  angleSource: string | null
  recommendedAngles: string[]
  strengths: string[]
  focusAreas: string[]
  keyInsights: string[]
  tacticalSummary: string | null
  priorityDrill: string | null
  drillCards: AnalysisSummaryDrillCard[]
  needsReview: boolean
  videoExportAvailable: boolean
  qualityIssues: string[]
  failures: AnalysisSummaryFailure[]
  shotEvents: ShotEvent[]
  findings: Finding[]
  sessionMetrics: SessionMetric[]
  proStats: ProfessionalStats | null
  criteriaRegistry: AnalysisSummaryCriteriaRegistryEntry[]
  eventCounts: EventDetectionCounts
  eventDetection: AnalysisSummaryEventDetection | null
  composite: AnalysisSummaryComposite | null
  provenance: AnalysisSummaryProvenance | null
  movementMap: AnalysisSummaryMovementMap | null
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function asTrimmedString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
}

function unwrapSummaryInput(input: unknown): unknown {
  // A JSON string is the summary blob itself (legacy/stored payloads).
  if (typeof input === 'string') return input
  const rec = asRecord(input)
  if (!rec) return input
  // Carrier shape: { summary_json: ... } (may itself be a JSON string).
  if ('summary_json' in rec) return rec.summary_json
  return input
}

function buildConfidenceDetail(
  confidence: number | null,
  confidenceKind: string | null,
  poseConfidence: number | null,
): string | null {
  if (confidence === null) return null
  const label =
    confidenceKind === 'tracking' || confidenceKind === 'pose'
      ? 'Pose visibility'
      : 'Event confidence'
  const base = `${label} ${formatConfidencePercent(confidence)}`
  if (
    poseConfidence !== null &&
    confidenceKind !== 'tracking' &&
    confidenceKind !== 'pose' &&
    Math.abs(poseConfidence - confidence) > 0.01
  ) {
    return `${base} · pose ${formatConfidencePercent(poseConfidence)}`
  }
  return base
}

function readRecommendedAngles(summary: Record<string, unknown> | null): string[] {
  if (!Array.isArray(summary?.recommended_angles)) return []
  return (summary.recommended_angles as unknown[])
    .map((a) => {
      const rec = asRecord(a)
      if (!rec) return null
      const label = asString(rec.label) ?? asString(rec.id)
      const description = asString(rec.description)
      if (!label && !description) return null
      return description ? `${label ?? 'Angle'} — ${description}` : (label as string)
    })
    .filter((x): x is string => Boolean(x))
}

function readComposite(summary: Record<string, unknown> | null): AnalysisSummaryComposite | null {
  const composite = asRecord(summary?.composite)
  if (!composite) return null
  return {
    coverage: asFiniteNumber(composite.coverage),
    scoredEvents: asFiniteNumber(composite.scored_events),
    consideredEvents: asFiniteNumber(composite.considered_events),
    minimumCoverage: asFiniteNumber(composite.minimum_coverage),
    method: asString(composite.method),
    status: asString(composite.status),
    reason: asString(composite.reason),
  }
}

function readEventDetection(
  summary: Record<string, unknown> | null,
): AnalysisSummaryEventDetection | null {
  const ed = asRecord(summary?.event_detection)
  if (!ed) return null
  return {
    method: asString(ed.method),
    validationStatus: asString(ed.validation_status),
    rejected: asFiniteNumber(ed.rejected),
    note: asString(ed.note),
  }
}

function readFailures(summary: Record<string, unknown> | null): AnalysisSummaryFailure[] {
  if (!Array.isArray(summary?.failures)) return []
  return summary.failures
    .filter((f): f is Record<string, unknown> => asRecord(f) !== null)
    .map((f) => {
      const detail = asRecord(f.detail)
      const unseen = Array.isArray(detail?.unseen_candidates)
        ? detail.unseen_candidates.length
        : null
      return {
        code: asString(f.code),
        stage: asString(f.stage),
        message: typeof f.message === 'string' ? f.message : null,
        retryable: typeof f.retryable === 'boolean' ? f.retryable : null,
        unseenCandidates: unseen,
        detail,
      }
    })
}

function readProvenance(summary: Record<string, unknown> | null): AnalysisSummaryProvenance | null {
  const p = asRecord(summary?.provenance)
  if (!p) return null
  const sportPackVersion = asFiniteNumber(p.sport_pack_version)
  return {
    engine: asString(p.engine),
    model: asString(p.model),
    analysisPrompt: asString(p.analysis_prompt),
    analyzedAt: asString(p.analyzed_at),
    sport: asString(p.sport),
    sportPackVersion,
  }
}

function readCriteriaRegistry(
  summary: Record<string, unknown> | null,
): AnalysisSummaryCriteriaRegistryEntry[] {
  if (!Array.isArray(summary?.criteria_registry)) return []
  return summary.criteria_registry
    .filter((e): e is Record<string, unknown> => asRecord(e) !== null)
    .map((e) => {
      const criterionId = asString(e.criterion_id)
      return {
        criterionId,
        engineKey: asString(e.engine_key),
        label: asString(e.label) ?? criterionId ?? 'Criterion',
        evidenceType: asString(e.evidence_type),
        validationStatus: asString(e.validation_status),
        measurementType: asString(e.measurement_type),
        calibration: asString(e.calibration),
        implementation: asString(e.implementation),
        qualityGate: asString(e.quality_gate),
        paperDefinition: asString(e.paper_definition),
        implementationNote: asString(e.implementation_note),
        allowedViews: asStringArray(e.allowed_views),
        phaseScope: asStringArray(e.phase_scope),
        requiredLandmarks: asStringArray(e.required_landmarks),
        requiredObjects: asStringArray(e.required_objects),
      }
    })
}

function readSessionMetrics(summary: Record<string, unknown> | null): SessionMetric[] {
  if (!Array.isArray(summary?.session_metrics)) return []
  return summary.session_metrics.filter(
    (m): m is SessionMetric =>
      asRecord(m) !== null &&
      typeof (m as Record<string, unknown>).value === 'number' &&
      Number.isFinite((m as Record<string, unknown>).value as number),
  ) as SessionMetric[]
}

function readProStats(summary: Record<string, unknown> | null): ProfessionalStats | null {
  const stats = summary?.stats
  return stats && typeof stats === 'object' && !Array.isArray(stats)
    ? (stats as ProfessionalStats)
    : null
}

function readDrillCards(
  summary: Record<string, unknown> | null,
  priorityDrill: string | null,
  focusAreas: string[],
): AnalysisSummaryDrillCard[] {
  const raw = Array.isArray(summary?.drill_cards) ? summary.drill_cards : []
  const cards = raw
    .map((item) => {
      const rec = asRecord(item)
      if (!rec) return null
      const title = asString(rec.title) ?? asString(rec.name)
      if (!title) return null
      return {
        title,
        why: asString(rec.why) ?? asString(rec.reason),
        cue: asString(rec.cue) ?? asString(rec.coaching_cue),
        reps: asString(rec.reps) ?? asString(rec.prescription),
        successCriteria: asString(rec.success_criteria) ?? asString(rec.successCriteria),
      } satisfies AnalysisSummaryDrillCard
    })
    .filter((c): c is AnalysisSummaryDrillCard => c !== null)

  if (cards.length > 0) return cards
  if (priorityDrill) {
    return [
      {
        title: priorityDrill,
        why: focusAreas[0] ?? null,
        cue: null,
        reps: null,
        successCriteria: null,
      },
    ]
  }
  return []
}

function readMovementGrid(raw: unknown, cols: number, rows: number): number[][] | null {
  if (!Array.isArray(raw) || raw.length !== rows) return null
  const grid: number[][] = []
  for (const rawRow of raw) {
    if (!Array.isArray(rawRow) || rawRow.length !== cols) return null
    const row: number[] = []
    for (const cell of rawRow) {
      if (typeof cell !== 'number' || !Number.isFinite(cell) || cell < 0) return null
      row.push(cell)
    }
    grid.push(row)
  }
  return grid
}

function readMovementMap(
  summary: Record<string, unknown> | null,
): AnalysisSummaryMovementMap | null {
  const map = asRecord(summary?.movement_map)
  if (!map) return null
  const cols = asFiniteNumber(map.cols)
  const rows = asFiniteNumber(map.rows)
  if (
    cols === null ||
    rows === null ||
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols > 64 ||
    rows > 64
  ) {
    return null
  }
  const grid = readMovementGrid(map.grid, cols, rows)
  if (!grid) return null
  const rawRange = map.time_range
  let timeRange: [number, number] | null = null
  if (Array.isArray(rawRange) && rawRange.length === 2) {
    const start = asFiniteNumber(rawRange[0])
    const end = asFiniteNumber(rawRange[1])
    if (start !== null && end !== null) timeRange = [start, end]
  }
  // Engine emits only static|panning|unknown; normalize anything else to
  // 'unknown' so untrusted stored input can't inject odd camera states.
  const rawCamera = asString(map.camera_motion)
  const cameraMotion =
    rawCamera === 'static' || rawCamera === 'panning' || rawCamera === 'unknown'
      ? rawCamera
      : 'unknown'
  const aspect = asFiniteNumber(map.aspect)
  const rawFocus = asRecord(map.focus)
  const focusLabel = rawFocus ? asString(rawFocus.label) : null
  const focusGrid = rawFocus ? readMovementGrid(rawFocus.grid, cols, rows) : null
  const focusLandmark = rawFocus ? asFiniteNumber(rawFocus.landmark) : null
  const focus: AnalysisSummaryMovementFocus | null =
    rawFocus && focusLabel && focusGrid
      ? {
          basis: asString(rawFocus.basis),
          label: focusLabel,
          landmark:
            focusLandmark !== null && Number.isInteger(focusLandmark) ? focusLandmark : null,
          grid: focusGrid,
          samples: asFiniteNumber(rawFocus.samples),
        }
      : null
  return {
    scope: asString(map.scope),
    basis: asString(map.basis),
    sport: asString(map.sport),
    actionId: asString(map.action_id),
    cols,
    rows,
    grid,
    samples: asFiniteNumber(map.samples),
    coverage: asFiniteNumber(map.coverage),
    timeRange,
    cameraMotion,
    available: typeof map.available === 'boolean' ? map.available : cameraMotion !== 'panning',
    aspect: aspect !== null && aspect > 0 ? aspect : null,
    note: asString(map.note),
    focus,
  }
}

export function readAnalysisSummary(input: unknown): AnalysisSummaryReadModel {
  const blob = unwrapSummaryInput(input)
  const summary = readSummaryRecord(blob)
  const carrier: SummaryCarrier = { summary_json: summary ?? blob }

  const confidence = summaryNumber(blob, 'confidence')
  const confidenceKind = asString(summary?.confidence_kind)
  const poseConfidence = summaryNumber(blob, 'pose_confidence')
  const quality = asRecord(summary?.quality)
  const needsReview = Boolean(summary?.needs_review || quality?.needs_review)

  const sportPackVersionRaw =
    typeof summary?.sport_pack_version === 'string' ||
    typeof summary?.sport_pack_version === 'number'
      ? summary.sport_pack_version
      : null

  const schemaVersionRaw = asFiniteNumber(summary?.schema_version)
  const schemaVersion =
    schemaVersionRaw !== null && Number.isInteger(schemaVersionRaw) ? schemaVersionRaw : null

  return {
    schemaVersion,
    sport: asString(summary?.sport),
    sportPackVersionRaw,
    formScore: summaryNumber(blob, 'form_score'),
    overallRating: asString(summary?.overall_rating),
    confidence,
    confidenceKind,
    poseConfidence,
    confidenceDetail: buildConfidenceDetail(confidence, confidenceKind, poseConfidence),
    averageScore: summaryNumber(blob, 'average_score'),
    successRate: summaryNumber(blob, 'success_rate'),
    narrative: asTrimmedString(summary?.summary),
    scopeNote: asString(summary?.scope_note),
    angle: asString(summary?.angle),
    angleSource: asString(summary?.angle_source),
    recommendedAngles: readRecommendedAngles(summary),
    strengths: asStringArray(summary?.strengths),
    focusAreas: asStringArray(summary?.top_tips),
    keyInsights: asStringArray(summary?.key_insights),
    tacticalSummary: asString(summary?.tactical_summary),
    priorityDrill: asString(summary?.priority_drill),
    drillCards: readDrillCards(
      summary,
      asString(summary?.priority_drill),
      asStringArray(summary?.top_tips),
    ),
    needsReview,
    videoExportAvailable: summary?.video_export_available === true,
    qualityIssues: asStringArray(quality?.issues),
    failures: readFailures(summary),
    shotEvents: getShotEvents(carrier) as ShotEvent[],
    findings: Array.isArray(summary?.findings) ? (summary.findings as Finding[]) : [],
    sessionMetrics: readSessionMetrics(summary),
    proStats: readProStats(summary),
    criteriaRegistry: readCriteriaRegistry(summary),
    eventCounts: getEventDetectionCounts(carrier),
    eventDetection: readEventDetection(summary),
    composite: readComposite(summary),
    provenance: readProvenance(summary),
    movementMap: readMovementMap(summary),
  }
}
