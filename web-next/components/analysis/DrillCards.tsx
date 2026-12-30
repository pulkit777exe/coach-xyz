import Link from 'next/link'
import DrillAssignment from './DrillAssignment'
import type { AnalysisSummaryDrillCard } from '@/lib/analysisSummary'

export default function DrillCards({
  cards,
  chatHref,
  assignment,
}: {
  cards: AnalysisSummaryDrillCard[]
  chatHref?: string
  assignment?: { auth0Id: string; jobId: string; studentId: string }
}) {
  if (cards.length === 0) return null

  return (
    <ul className="grid gap-3">
      {cards.slice(0, 4).map((card, index) => {
        const fields = [
          { label: 'Why', value: card.why },
          { label: 'Cue', value: card.cue },
          { label: 'Reps', value: card.reps },
          { label: 'Success criteria', value: card.successCriteria },
        ].filter(({ value }) => value)
        const prompt = `How should I practice "${card.title}"? Give me a short plan with cues, reps, and success criteria.`

        return (
          <li
            key={`${card.title}-${index}`}
            className="rounded-lg border border-border bg-background p-4"
          >
            <p className="text-body font-medium text-foreground">{card.title}</p>
            {fields.length > 0 ? (
              <dl className="mt-2 space-y-1.5 text-meta">
                {fields.map(({ label, value }) => (
                  <div key={label}>
                    <dt className="inline font-medium text-foreground">{label} · </dt>
                    <dd className="inline text-muted-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {assignment ? <DrillAssignment {...assignment} card={card} /> : null}
            {chatHref ? (
              <Link
                href={`${chatHref}?prompt=${encodeURIComponent(prompt)}`}
                className="mt-3 inline-flex rounded-sm text-meta font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                aria-label={`Ask AI Coach about ${card.title}`}
              >
                Ask AI Coach
              </Link>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
