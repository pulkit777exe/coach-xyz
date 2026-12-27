import type {
  AnalysisSummaryMovementFocus,
  AnalysisSummaryMovementMap,
} from '@/lib/analysisSummary'
import { formatRatePercent } from '@/lib/analysisDisplay'

// Null-prototype table + own-key check: `camera_motion` is untrusted input
// from stored `summary_json`. A plain object would leak inherited keys —
// `CAMERA_LABEL['__proto__']`/`['constructor']`/`['toString']` → non-string
// → React render crash. Unknown values fall back to a plain string.
const CAMERA_LABEL: Record<string, string> = Object.assign(Object.create(null), {
  static: 'Camera static',
  panning: 'Camera moving',
  unknown: 'Camera motion not measured',
})

function cameraLabel(value: string): string {
  return typeof value === 'string' && Object.hasOwn(CAMERA_LABEL, value)
    ? (CAMERA_LABEL[value] ?? `Camera ${value}`)
    : `Camera ${value}`
}

function gridMax(grid: number[][]): number {
  return grid.reduce(
    (current, row) => row.reduce((rowMax, cell) => Math.max(rowMax, cell), current),
    0,
  )
}

function HeatGrid({
  grid,
  cols,
  rows,
  aspect,
  ariaLabel,
}: {
  grid: number[][]
  cols: number
  rows: number
  aspect: number
  ariaLabel: string
}) {
  const max = gridMax(grid)
  if (max <= 0) return null
  return (
    <div
      className="overflow-hidden rounded-[6px] border border-border bg-background"
      style={{ aspectRatio: aspect }}
    >
      <svg
        viewBox={`0 0 ${cols} ${rows}`}
        className="h-full w-full"
        role="img"
        aria-label={ariaLabel}
        shapeRendering="crispEdges"
      >
        {grid.map((row, y) =>
          row.map((count, x) =>
            count > 0 ? (
              <rect
                key={`${x}-${y}`}
                x={x}
                y={y}
                width={1}
                height={1}
                className="fill-foreground"
                opacity={0.12 + 0.88 * (count / max)}
              />
            ) : null,
          ),
        )}
      </svg>
    </div>
  )
}

function FocusMap({
  focus,
  cols,
  rows,
  aspect,
}: {
  focus: AnalysisSummaryMovementFocus
  cols: number
  rows: number
  aspect: number
}) {
  return (
    <figure className="space-y-2">
      <figcaption className="text-meta font-medium text-foreground">{focus.label}</figcaption>
      <HeatGrid
        grid={focus.grid}
        cols={cols}
        rows={rows}
        aspect={aspect}
        ariaLabel={`${focus.label}: where the tracked pose landmark appeared in the camera frame.`}
      />
      <p className="text-meta text-muted-foreground tabular-nums">
        {focus.samples ?? 0} tracked frames · pose landmark, not equipment
      </p>
    </figure>
  )
}

/**
 * Frame-space activity card.
 *
 * This is deliberately not a court map: the engine tracks one athlete in image
 * coordinates, so the shading shows where that athlete appeared in the camera
 * frame. Distance, speed, court position and shot charts are not measured.
 *
 * The optional focus view is sport-specific but still camera-frame: the more
 * visible wrist (basketball/baseball/cricket/hockey/tennis) or ankle
 * (football) pose landmark, not a bat, racket, club, or ball, and not
 * "lead"-hand/"kicking"-leg inference. It is full-clip occupancy of that
 * landmark across every valid frame, NOT filtered to release/swing/shot/stroke/
 * kick moments. `cameraMotion` is normalized to static|panning|unknown.
 */
export default function MovementMap({ map }: { map: AnalysisSummaryMovementMap }) {
  if (!map.available) {
    return (
      <div className="rounded-[6px] border border-border bg-background p-4">
        <p className="text-body font-medium text-foreground">Not available for this clip.</p>
        <p className="mt-1 text-meta text-muted-foreground">
          The camera moved while this clip was recorded. Use a static wide-angle clip for a
          frame-space map.
        </p>
      </div>
    )
  }

  if (gridMax(map.grid) <= 0) {
    return (
      <p className="text-body text-muted-foreground">
        No tracked body position was available for this clip.
      </p>
    )
  }

  const aspect = map.aspect ?? map.cols / map.rows
  const sportLabel = map.sport ? `${map.sport.charAt(0).toUpperCase()}${map.sport.slice(1)}` : null
  const actionLabel = map.actionId ? map.actionId.replaceAll('_', ' ') : null

  return (
    <div className="space-y-4">
      {sportLabel ? (
        <p className="text-meta text-muted-foreground">
          {sportLabel}
          {actionLabel ? ` · ${actionLabel}` : ''}
        </p>
      ) : null}
      <div
        className={map.focus ? 'grid grid-cols-1 gap-4 lg:grid-cols-2' : 'grid grid-cols-1 gap-4'}
      >
        <figure className="space-y-2">
          <figcaption className="text-meta font-medium text-foreground">Body position</figcaption>
          <HeatGrid
            grid={map.grid}
            cols={map.cols}
            rows={map.rows}
            aspect={aspect}
            ariaLabel="Frame-space activity map showing where the tracked athlete's hip/foot midpoint appeared in the camera frame."
          />
          <p className="text-meta text-muted-foreground tabular-nums">
            {map.samples ?? 0} tracked frames · {formatRatePercent(map.coverage)} coverage
            {map.timeRange
              ? ` · ${map.timeRange[0].toFixed(1)}–${map.timeRange[1].toFixed(1)}s`
              : ''}
            {' · '}
            {cameraLabel(map.cameraMotion)}
          </p>
        </figure>
        {map.focus ? (
          <FocusMap focus={map.focus} cols={map.cols} rows={map.rows} aspect={aspect} />
        ) : null}
      </div>
      <p className="text-meta text-muted-foreground">
        {map.note ??
          'Where the tracked athlete appeared in the camera frame. Not court position, distance covered, speed, or a shot chart.'}
      </p>
    </div>
  )
}
