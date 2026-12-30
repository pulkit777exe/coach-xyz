'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  demoPlayers,
  GRID_HEIGHT,
  GRID_WIDTH,
  receptionGrid,
  receptionStats,
  type HeatmapMode,
  type ReceptionPlayer,
} from '@/lib/matchEvents'

function drawPitch(context: CanvasRenderingContext2D, width: number, height: number) {
  context.strokeStyle = 'rgba(255,255,255,0.75)'
  context.lineWidth = 1.5
  context.strokeRect(1, 1, width - 2, height - 2)
  context.beginPath()
  context.moveTo(width / 2, 0)
  context.lineTo(width / 2, height)
  context.stroke()
  context.beginPath()
  context.arc(width / 2, height / 2, width * 0.087, 0, Math.PI * 2)
  context.stroke()
  for (const direction of [0, 1]) {
    context.strokeRect(direction ? width * 0.84 : 0, height * 0.2, width * 0.16, height * 0.6)
    context.strokeRect(direction ? width * 0.945 : 0, height * 0.365, width * 0.055, height * 0.27)
  }
}

function Pitch({
  player,
  grid,
  maximum,
}: {
  player: ReceptionPlayer
  grid: Float64Array
  maximum: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.fillStyle = '#15513a'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const offscreen = document.createElement('canvas')
    offscreen.width = GRID_WIDTH
    offscreen.height = GRID_HEIGHT
    const small = offscreen.getContext('2d')
    if (!small) return
    const img = small.createImageData(GRID_WIDTH, GRID_HEIGHT)
    for (let i = 0; i < grid.length; i++) {
      const level = Math.min(1, maximum > 0 ? (grid[i] ?? 0) / maximum : 0)
      img.data[4 * i] = 255
      img.data[4 * i + 1] = Math.round(225 * (1 - level))
      img.data[4 * i + 2] = 44
      img.data[4 * i + 3] = Math.round(235 * Math.sqrt(level))
    }
    small.putImageData(img, 0, 0)
    ctx.drawImage(offscreen, 0, 0, canvas.width, canvas.height)
    drawPitch(ctx, canvas.width, canvas.height)
  }, [grid, maximum])

  const { total, finalThird, upperHalf } = receptionStats(player.receptions)
  return (
    <article className="min-w-0 rounded-lg border border-border bg-card p-4">
      <h3 className="font-semibold">{player.name}</h3>
      <p className="mt-1 text-meta text-muted-foreground">{total} receptions</p>
      <canvas
        ref={ref}
        width={600}
        height={408}
        role="img"
        aria-label={`${player.name}: ${total} receptions, ${finalThird} in final third, ${upperHalf} in upper half`}
        className="mt-4 h-auto w-full rounded-sm"
      />
      <p className="mt-2 text-meta text-muted-foreground">Attacking direction →</p>
    </article>
  )
}

export default function ReceptionComparison() {
  const [mode, setMode] = useState<HeatmapMode>('count')
  const { grids, maximum } = useMemo(() => {
    const grids = demoPlayers.map((player) => ({
      player,
      grid: receptionGrid(player.receptions, mode),
    }))
    return { grids, maximum: Math.max(...grids.flatMap(({ grid }) => Array.from(grid))) }
  }, [mode])
  return (
    <section className="space-y-4" aria-labelledby="receptions-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="receptions-heading" className="text-lead font-semibold">
            Reception patterns
          </h2>
          <p className="text-meta text-muted-foreground">
            Synthetic fixture · {demoPlayers.reduce((n, p) => n + p.receptions.length, 0)} reception
            events · same pitch orientation
          </p>
        </div>
        <div
          className="flex gap-1 rounded-md border border-border p-1"
          aria-label="Heatmap scale"
          role="group"
        >
          {(['count', 'percent'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
              className={`rounded px-3 py-2 text-meta font-medium focus-visible:outline-2 ${mode === value ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}
            >
              {value === 'count' ? 'Shared count' : 'Per-player %'}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {grids.map(({ player, grid }) => (
          <Pitch key={player.name} player={player} grid={grid} maximum={maximum} />
        ))}
      </div>
      <div className="flex flex-wrap gap-3 items-center text-meta text-muted-foreground">
        <span>Low density</span>
        <span
          aria-hidden
          className="h-2 w-28 rounded bg-[linear-gradient(to_right,var(--pitch-density-low),var(--pitch-density-mid),var(--pitch-density-high))]"
        />
        <span>
          High density · {maximum.toFixed(2)} {mode === 'count' ? 'receptions' : '% per player'} /
          grid cell
        </span>
      </div>
      <p className="text-meta text-muted-foreground">
        {mode === 'count'
          ? 'Both maps share one reception-count density scale.'
          : 'Each player is normalized to 100% of their own receptions; both maps share the percentage density scale.'}{' '}
        Locations are smoothed for visual comparison. The maps represent recorded reception events
        in pitch coordinates.
      </p>
      <div className="rounded-lg border border-border bg-card p-4">
        <h3 className="font-semibold">Findings from the demo events</h3>
        <ul className="mt-3 space-y-2 text-body">
          {demoPlayers.map((player) => {
            const stats = receptionStats(player.receptions)
            return (
              <li key={player.name}>
                {player.name} received the ball {stats.total} times, including {stats.finalThird} in
                the attacking third ({Math.round((100 * stats.finalThird) / stats.total)}%).
              </li>
            )
          })}
          <li>
            {demoPlayers[0].name} recorded {receptionStats(demoPlayers[0].receptions).upperHalf}{' '}
            receptions on the upper half of the pitch compared with{' '}
            {receptionStats(demoPlayers[1].receptions).upperHalf} for {demoPlayers[1].name}.
          </li>
        </ul>
      </div>
      <p className="rounded-md border border-border bg-muted p-3 text-meta text-muted-foreground">
        Demonstration data only. These invented players and events carry no actual match performance
        or off-ball tracking evidence.
      </p>
    </section>
  )
}
