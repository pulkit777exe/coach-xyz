'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/9ui/ui/button'
import { Input } from '@/components/9ui/ui/input'
import { Label } from '@/components/9ui/ui/label'
import { Textarea } from '@/components/9ui/ui/textarea'
import { orgCreateObjective } from '@/lib/org/objectives'
import type { AnalysisSummaryDrillCard } from '@/lib/analysisSummary'

export default function DrillAssignment({
  auth0Id,
  jobId,
  studentId,
  card,
}: {
  auth0Id: string
  jobId: string
  studentId: string
  card: AnalysisSummaryDrillCard
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(card.title)
  const [instructions, setInstructions] = useState([card.cue, card.reps].filter(Boolean).join('\n'))
  const [target, setTarget] = useState(card.successCriteria ?? '')
  const [dueOn, setDueOn] = useState('')
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')
  if (status === 'done')
    return (
      <p className="text-success mt-3 text-meta">
        Assigned.{' '}
        <Link href={`/dashboard/students/${studentId}`} className="underline">
          View athlete objectives
        </Link>
      </p>
    )
  if (!open)
    return (
      <Button className="mt-3" size="sm" variant="outline" onClick={() => setOpen(true)}>
        Assign drill
      </Button>
    )
  return (
    <form
      className="mt-4 space-y-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (status === 'saving') return
        setStatus('saving')
        setError('')
        try {
          await orgCreateObjective(auth0Id, {
            student_id: studentId,
            analysis_job_id: jobId,
            title,
            description: `${instructions}\nTarget: ${target}\nSubmit a follow-up video after practice.`,
            due_on: dueOn,
          })
          setStatus('done')
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Could not assign this drill.')
          setStatus('idle')
        }
      }}
    >
      <Label>
        Drill name
        <Input required value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </Label>
      <Label>
        Instructions and repetitions
        <Textarea
          required
          value={instructions}
          maxLength={1400}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </Label>
      <Label>
        Success target
        <Input
          required
          value={target}
          maxLength={400}
          onChange={(e) => setTarget(e.target.value)}
        />
      </Label>
      <Label>
        Due date
        <Input required value={dueOn} type="date" onChange={(e) => setDueOn(e.target.value)} />
      </Label>
      {error ? (
        <p role="alert" className="text-destructive text-meta">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={status === 'saving'}>
          Assign and request follow-up
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
