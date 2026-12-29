import type { AnalysisSummaryReadModel } from '@/lib/analysisSummary'

const QUALITY_GUIDANCE: Record<string, string> = {
  small_athlete_in_frame:
    'The selected athlete occupies too few pixels for detailed joint measurements. Move the camera closer while keeping the full athlete in frame.',
  subject_interval_limited:
    'The selected athlete was visible for only part of this clip. Record the full action with the same athlete visible throughout.',
  camera_cut_detected:
    'This clip contains a camera cut. Upload a continuous recording, or analyze each camera view separately.',
  low_track_coverage:
    'The athlete was tracked for less than half the clip. Keep them in frame throughout the action.',
  low_pose_confidence:
    'The athlete’s joints were hard to see. Try a closer, steadier clip with better lighting.',
  no_events:
    'No actions were confirmed. Try a clip that shows the full action from setup through finish.',
  no_measurable_events:
    'The actions were visible, but the joints were too difficult to measure. Try a steady, full-body recording.',
  insufficient_measurement_coverage:
    'Try a closer recording with a clear view of the full body and minimal obstruction.',
  view_unverified:
    'Some measurements require a labeled camera angle. Select the view when you upload the clip.',
  invalid_view: 'The camera angle limited some measurements. Try the recommended views below.',
  partial_review:
    'Some detected moments still need review. Check their timestamps before using them in coaching.',
  F11_VLM_UNAVAILABLE:
    'AI review was unavailable. Use the pose measurements to inspect the suggested moments.',
}

type QualityInput = Pick<
  AnalysisSummaryReadModel,
  'qualityIssues' | 'needsReview' | 'failures' | 'recommendedAngles'
>

export default function AnalysisQuality({ view }: { view: QualityInput }) {
  const keys = new Set(view.qualityIssues)
  if (keys.has('no_measurable_events')) keys.delete('insufficient_measurement_coverage')
  if (view.failures.some((failure) => failure.code === 'F11_VLM_UNAVAILABLE')) {
    keys.delete('partial_review')
    keys.add('F11_VLM_UNAVAILABLE')
  }
  const viewFailure = view.failures.find((failure) => failure.code === 'F05_UNSUITABLE_VIEW')
  if (!keys.has('view_unverified') && !keys.has('invalid_view') && viewFailure) {
    keys.add(viewFailure.detail?.view_state === 'invalid_view' ? 'invalid_view' : 'view_unverified')
  }
  const notes = [...keys].map((key) => QUALITY_GUIDANCE[key]).filter(Boolean)
  if (!view.needsReview && notes.length === 0) return null

  return (
    <aside
      aria-label="Clip quality"
      className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3"
    >
      <p className="text-body font-medium text-foreground">Review before coaching</p>
      {notes.length > 0 ? (
        <ul className="mt-1 list-disc space-y-1 pl-4 text-meta text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-meta text-muted-foreground">
          Review the footage and evidence for this clip.
        </p>
      )}
      {view.recommendedAngles.length > 0 ? (
        <p className="mt-2 text-meta text-muted-foreground">
          Next recording · {view.recommendedAngles.join(' · ')}
        </p>
      ) : null}
    </aside>
  )
}
