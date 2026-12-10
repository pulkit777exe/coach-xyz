import type { AnalysisSummaryFailure, AnalysisSummaryProvenance } from './analysisSummary'

function formatFailurePrefix(failure: AnalysisSummaryFailure): string {
  return [failure.code, failure.stage].filter(Boolean).join(' · ')
}

function formatFailureRetryable(failure: AnalysisSummaryFailure): string | null {
  if (typeof failure.retryable !== 'boolean') return null
  return failure.retryable ? 'retryable' : 'not retryable'
}

function failureMessage(failure: AnalysisSummaryFailure): string {
  let message = typeof failure.message === 'string' && failure.message ? failure.message : ''
  if (failure.code === 'F07_MISSED_CANDIDATE' && failure.unseenCandidates) {
    const unseen = failure.unseenCandidates
    message = `${unseen} candidate moment${unseen === 1 ? '' : 's'} not shown for model review${message ? ` — ${message}` : ''}`
  }
  return message
}

/** ResultsSummary/AnalysisDetailClient failure note: code · stage: message · retryable. */
export function formatFailureNoteSummary(failure: AnalysisSummaryFailure): string {
  const message = failureMessage(failure)
  const core = message || failure.code || ''
  const prefix = formatFailurePrefix(failure)
  const retryable = formatFailureRetryable(failure)
  return [prefix && core && prefix !== core ? `${prefix}: ${core}` : core, retryable]
    .filter(Boolean)
    .join(' · ')
}

/** Share-page failure note: includes selected detail bits and share-specific fallback. */
export function formatFailureNoteDetail(failure: AnalysisSummaryFailure): string {
  const message = failureMessage(failure)
  const prefix = formatFailurePrefix(failure)
  const retryable = formatFailureRetryable(failure)
  const detail = failure.detail
  const detailBits = detail
    ? Object.entries(detail)
        .filter(
          ([k, v]) =>
            k !== 'unseen_candidates' &&
            (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'),
        )
        .slice(0, 3)
        .map(([k, v]) => `${k}=${String(v)}`)
    : []
  const coreBase = message || prefix || 'Analysis issue'
  const core = prefix && message ? `${prefix}: ${message}` : coreBase
  const suffix = [retryable, detailBits.length ? detailBits.join(', ') : null]
    .filter(Boolean)
    .join(' · ')
  return [core, suffix].filter(Boolean).join(' · ')
}

/** ResultsSummary provenance: engine, analyzed_at, pack vN. */
export function formatProvenanceSummary(
  provenance: AnalysisSummaryProvenance | null | undefined,
): string {
  if (!provenance) return ''
  return [
    provenance.engine ? `engine ${provenance.engine}` : null,
    provenance.analyzedAt ? `analyzed ${provenance.analyzedAt}` : null,
    provenance.sportPackVersion !== null ? `pack v${provenance.sportPackVersion}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** AnalysisDetailClient provenance: engine, prompt, analyzed_at, sport, pack vN. */
export function formatProvenanceDetail(
  provenance: AnalysisSummaryProvenance | null | undefined,
): string {
  if (!provenance) return ''
  return [
    provenance.engine ? `engine ${provenance.engine}` : null,
    provenance.analysisPrompt ? `prompt ${provenance.analysisPrompt}` : null,
    provenance.analyzedAt ? `analyzed ${provenance.analyzedAt}` : null,
    provenance.sport ? `sport ${provenance.sport}` : null,
    provenance.sportPackVersion !== null ? `pack v${provenance.sportPackVersion}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export type ShareProvenanceOptions = {
  fallbackModel?: string | null
  fallbackSport?: string | null
  fallbackSportPackVersion?: string | number | null
  formatDate?: (value: string) => string
}

/** Share page provenance: includes model/analysis fallbacks and formatted analyzed date. */
export function formatProvenanceShare(
  provenance: AnalysisSummaryProvenance | null | undefined,
  opts: ShareProvenanceOptions = {},
): string {
  const formatDate = opts.formatDate ?? ((v: string) => v)
  const model = opts.fallbackModel ?? provenance?.model ?? null
  const sport = provenance?.sport ?? opts.fallbackSport ?? null
  const packFromProvenance =
    provenance?.sportPackVersion !== null && provenance?.sportPackVersion !== undefined
      ? `pack v${provenance.sportPackVersion}`
      : null
  const packFromSummary =
    !packFromProvenance &&
    (typeof opts.fallbackSportPackVersion === 'string' ||
      typeof opts.fallbackSportPackVersion === 'number')
      ? `pack ${String(opts.fallbackSportPackVersion)}`
      : null

  return [
    model ? `model ${model}` : null,
    provenance?.engine ? `engine ${provenance.engine}` : null,
    provenance?.analysisPrompt ? `prompt ${provenance.analysisPrompt}` : null,
    provenance?.analyzedAt ? `analyzed ${formatDate(provenance.analyzedAt)}` : null,
    sport ? `sport ${sport}` : null,
    packFromProvenance ?? packFromSummary,
  ]
    .filter(Boolean)
    .join(' · ')
}
