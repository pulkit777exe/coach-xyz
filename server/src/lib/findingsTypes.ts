// Shared findings row shapes. Kept in a leaf module so pure policy code and the
// persistence layer can both import them without a runtime/type cycle.

export type FindingRecord = {
  id: string
  category?: string | null
  start_ms?: number | null
  end_ms?: number | null
  confidence?: number | null
  confidence_band?: string | null
  severity?: string | null
  observation?: string | null
  feedback?: string | null
  form_score?: number | null
  evidence_frames?: unknown
  measured_at_timestamp?: number | null
  model_versions?: unknown
  review_state?: string | null
}

export type StoredFinding = {
  id: string
  server_job_id: string
  category: string | null
  start_ms: number | null
  end_ms: number | null
  confidence: number | null
  confidence_band: string | null
  severity: string | null
  observation: string | null
  feedback: string | null
  form_score: number | null
  evidence_frames: unknown
  measured_at_timestamp: number | null
  model_versions: unknown
  review_state: string
  created_at: string
}
