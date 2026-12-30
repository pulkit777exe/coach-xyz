import type { UserRecord } from './user'
import type { OrgMemberRole } from './members'
import { mutateJson, postJob, queryJson } from './data/client'
import { meUrl } from './data/transport'
import type {
  AttendanceWithStudent,
  AttendanceSummary,
  PerformanceSeriesPoint,
  ReportRecord,
  ScheduleEvent,
  Student,
} from './org/types'

// ── Player Hub API ──────────────────────────────────────────────────────────
// Self-scoped ("/api/me/*") read-only endpoints for the player/student face.
// Identity is guaranteed by the browser session (client) or service headers
// (server) — never by a caller-supplied auth0Id.

export type MyOrg = {
  org_auth0_id: string
  role: OrgMemberRole
  display_name: string | null
  has_workspace_data?: boolean
}

export type MyOrgs = {
  orgs: MyOrg[]
}

export type MyProfile = {
  user: UserRecord | null
  student: Student | null
  coach_auth0_id: string | null
}

export type MyAttendance = {
  records: AttendanceWithStudent[]
  summary: AttendanceSummary | null
  linked: boolean
}

export type MySchedule = {
  events: ScheduleEvent[]
  linked: boolean
}

export type MyPerformance = {
  points: PerformanceSeriesPoint[]
  linked: boolean
}

export type MyAnalyses = {
  analyses: DashboardPlayerAnalysis[]
  linked: boolean
}

export type DashboardPlayerAnalysis = {
  server_job_id: string
  engine_job_id: string
  model: string
  complete: boolean
  video_ready: boolean
  error_code?: string | null
  summary_json: unknown
  display_name: string | null
  requested_at: string
  completed_at: string | null
}

export type MyReports = {
  reports: Array<ReportRecord & { full_name: string | null }>
  linked: boolean
}

export type PrivacyRequestKind = 'access' | 'correction' | 'deletion' | 'processing_preferences'
export type PrivacyRequest = {
  id: string
  kind: PrivacyRequestKind
  status: 'pending' | 'in_review' | 'completed' | 'declined'
  created_at: string
  updated_at: string
}

export const getPrivacyRequests = async () =>
  queryJson<{ requests: PrivacyRequest[] }>(meUrl('/privacy/requests'))
export const submitPrivacyRequest = async (kind: PrivacyRequestKind) =>
  mutateJson<{ request: PrivacyRequest }>(meUrl('/privacy/requests'), 'POST', { kind })
export const getPersonalExport = () => queryJson<Record<string, unknown>>(meUrl('/privacy/export'))

export type MyFeatures = { flags: Record<string, boolean> }
export const getMyFeatures = () => queryJson<MyFeatures>(meUrl('/features'))

const me = (path: string) => meUrl(path)

export async function getMyOrgs(): Promise<MyOrgs> {
  return queryJson<MyOrgs>(me('/orgs'))
}

export async function getMyProfile(): Promise<MyProfile> {
  return queryJson<MyProfile>(me('/profile'))
}

export async function updateMyProfile(input: {
  name?: string | null
  nickname?: string | null
  picture?: string | null
}): Promise<{ user: UserRecord }> {
  return mutateJson<{ user: UserRecord }>(me('/profile'), 'PUT', input)
}

export async function getMyAttendance(): Promise<MyAttendance> {
  return queryJson<MyAttendance>(me('/attendance'))
}

export async function getMySchedule(): Promise<MySchedule> {
  return queryJson<MySchedule>(me('/schedule'))
}

export async function getMyPerformance(): Promise<MyPerformance> {
  return queryJson<MyPerformance>(me('/performance'))
}

export async function getMyAnalyses(): Promise<MyAnalyses> {
  return queryJson<MyAnalyses>(me('/analyses'))
}

export type MyAnalysisDetail = Omit<DashboardPlayerAnalysis, 'engine_job_id' | 'model'> & {
  error_code: string | null
}

export async function getMyAnalysis(
  id: string,
): Promise<{ analysis: MyAnalysisDetail | null; linked: boolean }> {
  return queryJson(me(`/analyses/${encodeURIComponent(id)}`))
}

export async function getMyReports(): Promise<MyReports> {
  return queryJson<MyReports>(me('/reports'))
}

export type MyObjectives = {
  objectives: Array<{
    id: string
    title: string
    description: string | null
    status: string
    due_on: string | null
    finding_id: string | null
    analysis_job_id?: string | null
    followup_analysis_job_id?: string | null
    created_at: string
  }>
  linked: boolean
}

export async function getMyObjectives(): Promise<MyObjectives> {
  return queryJson<MyObjectives>(me('/objectives'))
}

export async function submitMyObjectiveFollowup(
  id: string,
  jobId: string,
): Promise<{ objective: MyObjectives['objectives'][number] | null }> {
  return mutateJson(me(`/objectives/${encodeURIComponent(id)}/followup`), 'POST', { job_id: jobId })
}

export async function acceptInvite(token: string): Promise<{ org_auth0_id: string; role: string }> {
  return mutateJson<{ org_auth0_id: string; role: string }>(me('/invites/accept'), 'POST', {
    token,
  })
}

export async function getMyReport(
  id: string,
): Promise<{ report: (ReportRecord & { full_name: string | null }) | null; linked: boolean }> {
  return queryJson<{
    report: (ReportRecord & { full_name: string | null }) | null
    linked: boolean
  }>(me(`/reports/${encodeURIComponent(id)}`))
}

// ── Capability helpers (self-scoped) ────────────────────────────────────────
// Low-level wrappers for /api/me endpoints used by browser-direct capability
// flows. Higher-level flows (e.g. cached attribution minting, upload/analyze
// orchestration) may live in dedicated modules; these keep the API surface
// discoverable in one place.

export type AttributionMint = { token: string; exp: number }

export async function mintAttribution(): Promise<AttributionMint> {
  return queryJson<AttributionMint>(me('/attribution/mint'))
}

export type MeAnalyzeInput = {
  session_token: string | null
  player_index?: number | null
  video_key?: string | null
  angle?: string | null
  sport?: string
  analysis_role?: string
  idempotencyKey?: string
}

export async function startMyAnalysis(params: MeAnalyzeInput): Promise<{ job_id: string }> {
  return postJob(
    meUrl('/analyze'),
    {
      session_token: params.session_token,
      player_index: params.player_index ?? null,
      video_key: params.video_key ?? null,
      angle: params.angle ?? null,
      ...(params.sport ? { sport: params.sport } : {}),
      ...(params.analysis_role ? { analysis_role: params.analysis_role } : {}),
    },
    { timeoutMs: 30_000, idempotencyKey: params.idempotencyKey },
  )
}

export async function getNotificationPrefs(): Promise<{ inApp: boolean }> {
  return { inApp: true }
}

export function cancelMyAnalysis(jobId: string): Promise<{ cancelled: boolean }> {
  return mutateJson<{ cancelled: boolean }>(
    meUrl(`/analyses/${encodeURIComponent(jobId)}/cancel`),
    'POST',
  )
}
