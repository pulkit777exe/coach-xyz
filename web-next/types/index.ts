// ── Shared API Types ──────────────────────────────────────────────────────────
// These types mirror the server/src/types/index.ts (source of truth).
// Frontend adds "idle" and "error" states for UI state management.
// Runtime values (upload caps) live in lib/uploadLimits.ts so this stays type-only.

export type Player = {
  player_index: number
  confidence: number
  crop_base64: string
  frame_timestamp?: number
  first_seen?: number
  last_seen?: number
}

export type ScanResult = {
  sport?: string
  analysis_role?: string
  selected_player_indices?: number[]
  analysis_group_id?: string
  session_token: string
  video_key: string
  /** Camera perspective this upload was scanned as (engine-normalized). */
  angle?: string
  /** All perspectives accumulated in this session (primary first). */
  angles?: string[]
  player_count: number
  players: Player[]
  /** ffprobe media inspection (present when the engine probed the bytes). */
  media?: { width: number; height: number; duration: number; has_audio: boolean } | null
}

// ── Pipeline States ──────────────────────────────────────────────────────────
// Engine states: uploading → scanning → player_selection → analyzing → rendering → completed
// Frontend adds: idle (before upload), error (terminal failure)
//
// This list is a wire contract pinned by the pipeline contract tests in all
// three layers. Keep it in sync with the engine's STATE_FLOW in engine/core/jobs.py.

export const ENGINE_PIPELINE_STATES = [
  'uploading',
  'scanning',
  'player_selection',
  'analyzing',
  'rendering',
  'completed',
  'failed',
] as const

export type EnginePipelineState = (typeof ENGINE_PIPELINE_STATES)[number]

// UI-only states layer on top of the engine states. "selecting" is the
// user-facing name for engine "player_selection"; "error" for "failed".

export type PipelineState =
  | 'idle'
  | 'uploading'
  | 'scanning'
  | 'selecting'
  | 'analyzing'
  | 'rendering'
  | 'completed'
  | 'chatting'
  | 'error'

// ── Job Status ───────────────────────────────────────────────────────────────
// Returned by GET /api/job-status/:jobId (server polls engine status; durable state is Postgres-backed)

export type JobStatus = {
  job_id: string
  state: EnginePipelineState
  stage: number
  stage_name: string
  progress: number
  complete: boolean
  summary: AnalysisSummary | null
  video_ready: boolean
  error: string | null
  error_code: string | null
  retryable: boolean
}

// ── Analysis Results ─────────────────────────────────────────────────────────
// Wire contract emitted by engine/core/gemini_client.py normalize_gemini_result.
// The engine is the source of truth — keep this type in sync with it and with
// the analysis contract tests in all three layers.

export type CameraAngleGuidance = {
  id: string
  label: string
  description: string
}

export type Finding = {
  id: string
  coach_correction?: string | null
  category?: string
  start_ms?: number
  end_ms?: number
  confidence?: number | null
  confidence_band?: string
  severity?: string
  observation?: string
  feedback?: string
  /** Experimental composite; never a validated performance measure. */
  form_score?: number | null
  evidence_frames?: number[]
  measured_at_timestamp?: number | null
  model_versions?: Record<string, unknown>
  /** Lifecycle state: a candidate is not a confirmed event. */
  event_state?: EventState
  confirmed?: boolean
  review_state?: string
}

export type AnalysisProvenance = {
  engine: string
  model: string | null
  analysis_prompt: string
  sport: string | null
  sport_pack_version: number
  analyzed_at: string
}

export type PerformanceMetric = {
  key: string
  label: string
  metric?: string
  unit: string
  value: number | null
  ideal?: number[] | null
  score?: number | null
  note?: string
}

export type SessionMetric = {
  key: string
  label: string
  unit: string
  kind: 'metric' | 'session' | 'matchup'
  n?: number
  value: number
  best?: number | null
  worst?: number | null
  /** How the number was produced. */
  source?: ProfessionalStatSource
  /** Sport-pack target band, when the pack declares one. */
  ideal?: number[] | null
  acceptable?: number[] | null
}

// ── Professional stat layer ─────────────────────────────────────────────────
// Mirrors server/src/types/index.ts. Every stat is labelled by provenance;
// stats the clip cannot support live in `unavailable` rather than being guessed.

export type ProfessionalStatSource = 'measured' | 'counted' | 'observed'

export type ProfessionalStat = {
  key: string
  label: string
  unit: string
  value: number | null
  /** A non-numeric reading (for example a trend direction). */
  display?: string | null
  source: ProfessionalStatSource
  /** Engine band key; the human meaning is in ProfessionalStats.bands. */
  band?: string | null
  note?: string
}

export type ProfessionalStatGroup = {
  key: string
  label: string
  stats: ProfessionalStat[]
}

export type ProfessionalStats = {
  groups: ProfessionalStatGroup[]
  event_breakdown: Array<{ type: string; label: string; count: number; share: number }>
  outcomes: Array<{
    result: string
    label: string
    count: number
    tone: 'positive' | 'negative' | 'neutral'
  }>
  tags: Array<{ tag: string; count: number }>
  trend: {
    direction: string
    delta: number
    first: number
    second: number
    n: number
    source: ProfessionalStatSource
    note?: string
  } | null
  provenance: { measured: number; counted: number; observed: number }
  bands: Record<string, string>
  unavailable: Array<{ label: string; reason: string }>
}

export type MatchupRole = {
  role: string
  side?: string
  confidence?: number
  /** False when the matchup primary could not be reliably tracked as that athlete. */
  tracked?: boolean
  metrics?: PerformanceMetric[]
}

export type Matchup = {
  roles: { primary: string; opponent: string }
  primary?: MatchupRole | null
  opponent?: MatchupRole | null
  found_opponent?: boolean
  separation?: {
    side?: string
    distance?: number
    dx?: number
    dy?: number
  } | null
  frames?: Array<{
    t: number
    primary: number[][] | null
    opponent: number[][] | null
  }>
}

// ── Research evidence contract ──────────────────────────────────────────────
// Mirrors engine/core/evidence.py and engine/core/failures.py. The axes are
// independent: a VLM judgement can be valid evidence without being a
// measurement, and an unavailable criterion is missing evidence, not a zero.

export type EvidenceSource = 'pose' | 'object_tracking' | 'vlm' | 'rule' | 'human_reference'
export type EvidenceState =
  'valid' | 'low_confidence' | 'invalid_view' | 'occluded' | 'unavailable' | 'not_applicable'
export type EvidenceType = 'measured' | 'conditional' | 'judged' | 'excluded'
export type ValidationStatus =
  'proposed' | 'coach_reviewed' | 'measurement_tested' | 'coach_validated' | 'production_approved'
export type EventState = 'confirmed' | 'uncertain' | 'rejected' | 'candidate'
export type AnalysisJobStatus =
  'queued' | 'running' | 'completed' | 'degraded' | 'failed' | 'cancelled'
export type ScoringStatus = 'experimental_unvalidated' | 'not_available' | 'excluded_from_research'

/** Experimental composite. Never present this as a validated performance score. */
export type CompositeScore = {
  value: number | null
  scale: '0-10'
  status: ScoringStatus
  validated: false
  method: string
  coverage: number | null
  minimum_coverage: number
  /** Confirmed events whose score contributed to the composite. */
  scored_events?: number
  /** Confirmed events considered for composite coverage. */
  considered_events?: number
  excluded_from_research: true
  reason: string | null
}

export type CriterionEvidence = {
  criterion_id: string
  criterion: string
  label: string
  measured_value: number | null
  unit: string
  ideal_range?: number[] | null
  acceptable_range?: number[] | null
  score: number | null
  weight: number
  source: EvidenceSource | null
  state: EvidenceState
  evidence_type: EvidenceType
  validation_status: ValidationStatus
  measurement_type?: string
  calibration?: string
  source_frames?: number[]
  rationale?: string
}

export type CriteriaRegistryEntry = {
  criterion_id: string
  engine_key: string | null
  label: string
  evidence_type: EvidenceType | string
  validation_status: ValidationStatus | string
  measurement_type?: string
  calibration?: string
  allowed_views?: string[]
  phase_scope?: string[]
  required_landmarks?: string[]
  required_objects?: string[]
  quality_gate?: string
  implementation:
    | 'partial'
    | 'partial_proxy'
    | 'not_implemented'
    | 'excluded_by_protocol'
    | 'engine_only'
    | string
  paper_definition?: string | null
  implementation_note?: string
}

export type EventDetectionSummary = {
  method: string
  candidate_count: number
  confirmed: number
  uncertain: number
  rejected: number
  candidate: number
  validation_status: string
  note: string
}

export type AnalysisFailure = {
  code: string
  stage: string
  message: string
  retryable: boolean
  detail?: Record<string, unknown> | null
}

export type AnalysisSummary = {
  video_export_available?: boolean
  /** Engine result contract version this summary was built from. */
  schema_version?: number
  sport: string
  action_id?: string | null
  analysis_role?: string | null
  sport_pack_version?: string | number | null
  player_name?: string
  session_date?: string | null
  job_status?: AnalysisJobStatus
  /** Experimental 0–10 composite. `null` when measured coverage is insufficient. */
  form_score: number | null
  /** Experimental label derived from the composite. `null` when unavailable. */
  overall_rating: string | null
  rating_status?: ScoringStatus
  composite?: CompositeScore
  top_tips: string[]
  summary: string
  strengths: string[]
  priority_drill?: string
  shot_events: ShotEvent[]
  success_rate_percent?: number | null
  /** @deprecated experimental composite; use `composite` for research output. */
  average_form_score?: number | null
  /** Experimental 0–10 mean technique score across measured events. */
  average_score?: number | null
  /** 0–1 share of judged results that were successful. */
  success_rate?: number | null
  /** 0–1 mean confidence for the session (event or tracking, see `confidence_kind`). */
  confidence?: number | null
  /** What `confidence` measures: event confidence when events were scored, else tracking/pose. */
  confidence_kind?: 'event' | 'tracking' | 'pose' | string
  /** 0–1 mean pose/track confidence across the clip. */
  pose_confidence?: number | null
  /** Sport-specific numbers measured over the whole session. */
  session_metrics?: SessionMetric[]
  /** Grouped professional stats with provenance and unavailable-stat disclosure. */
  stats?: ProfessionalStats
  /** Analyst-readable pattern across the session (model, or deterministic fallback). */
  tactical_summary?: string
  /** Up to four specific analyst points for the session. */
  key_insights?: string[]
  tracking_coverage?: number | null
  total_events?: number
  /** Camera perspective the analysis ran on (engine-stamped). */
  angle?: string
  /** Whether the angle was declared by the caller, detected, or defaulted. */
  angle_source?: 'declared' | 'detected' | 'default' | string
  /** Paper criteria this run implemented, partial, or left unimplemented. */
  criteria_registry?: CriteriaRegistryEntry[]
  /** Confirmed vs candidate events, kept separate from technique assessment. */
  event_detection?: EventDetectionSummary
  /** Evidence failures; a degraded job can carry several. */
  failures?: AnalysisFailure[]
  /** The bounded research action this pack assesses, when configured. */
  scope_note?: string | null
  /** Sport-specific guidance for the next angle to film. */
  recommended_angles?: CameraAngleGuidance[]
  /** True when any finding needs human review (§21 job-level flag). */
  needs_review?: boolean
  /** Pre-render quality-gate report (engine-stamped, never blocks). */
  quality?: {
    passed: boolean
    issues: string[]
    needs_review: boolean
  }
  /** Click-traceable evidence findings (§19). */
  findings?: Finding[]
  /** Model/prompt/pack versions so a report stays explainable (§22). */
  provenance?: AnalysisProvenance
}

export type ShotEvent = {
  timestamp: number
  event_type: string
  /** Experimental event composite. `null` when coverage is insufficient. */
  form_score: number | null
  feedback: string
  key_observation?: string
  result?: string
  /** Lifecycle state: only `confirmed` is a confirmed sports action. */
  event_state?: EventState
  confirmed?: boolean
  confidence?: number
  /** What `confidence` measures for this event (pose, event, or tracking). */
  confidence_kind?: 'pose' | 'event' | 'tracking' | string
  /** 0–1 pose confidence at the event frame. */
  pose_confidence?: number
  coverage?: number
  metrics?: PerformanceMetric[]
  /** Model-observed short labels for this event. */
  tags?: string[]
  /** Model-observed defender spacing: open, contested, tight or unknown. */
  pressure?: string | null
  /** The ball carrier / action player and the nearest opponent at this event. */
  matchup?: Matchup | null
  form_breakdown?: Record<string, string>
  biomechanics?: Record<string, unknown> | null
  weighted_scoring?: Record<string, unknown> | null
  injury_risk?: Record<string, unknown> | null
}

// ── Error Types ──────────────────────────────────────────────────────────────
// Canonical error shape shared across all layers.
// Matches server/src/types/index.ts CoachAIError.

export type CoachAIError = {
  code: string
  message: string
  layer: 'engine' | 'server' | 'client'
  retryable: boolean
  retry_after?: number
}

// ── Upload Progress ──────────────────────────────────────────────────────────

export type UploadProgress =
  { phase: 'uploading'; percent: number } | { phase: 'scanning'; percent: number }

// ── Chat Types ───────────────────────────────────────────────────────────────

export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp_refs?: number[]
  event_refs?: number[]
  created_at: number
}
