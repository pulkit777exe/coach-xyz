'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/9ui/ui/button'
import { Label } from '@/components/9ui/ui/label'
import Section from './Section'
import { formatDateMed } from '@/lib/date'
import {
  getPrivacyRequests,
  getPersonalExport,
  submitPrivacyRequest,
  type PrivacyRequest,
  type PrivacyRequestKind,
} from '@/lib/meApi'
import { toCoachAIError } from '@/lib/errors'

const REQUEST_LABELS: Record<PrivacyRequestKind, string> = {
  access: 'Request a full copy of my data',
  correction: 'Request correction of data',
  deletion: 'Request account deletion',
  processing_preferences: 'Review or withdraw processing permissions',
}

export default function PrivacySettings() {
  const [requests, setRequests] = useState<PrivacyRequest[] | null>(null)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [kind, setKind] = useState<PrivacyRequestKind>('access')
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirmDeletion, setConfirmDeletion] = useState(false)

  useEffect(() => {
    let active = true
    void getPrivacyRequests()
      .then(({ requests }) => {
        if (active) {
          setRequests((previous) => {
            const byId = new Map(requests.map((request) => [request.id, request]))
            for (const request of previous ?? []) byId.set(request.id, request)
            return [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at))
          })
        }
      })
      .catch(() => {
        if (active) setHistoryFailed(true)
      })
    return () => {
      active = false
    }
  }, [])

  const download = async () => {
    setExporting(true)
    setError('')
    try {
      const data = await getPersonalExport()
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = 'coachxyz-personal-records.json'
      link.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(toCoachAIError(err).message)
    } finally {
      setExporting(false)
    }
  }

  const send = async () => {
    if (busy || (kind === 'deletion' && !confirmDeletion)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { request } = await submitPrivacyRequest(kind)
      setRequests((prev) => [request, ...(prev ?? []).filter((item) => item.id !== request.id)])
      setMessage('Request recorded. Our team will review it before taking action.')
      setConfirmDeletion(false)
    } catch (err) {
      setError(toCoachAIError(err).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Privacy">
      <div className="space-y-5">
        <div className="space-y-2">
          <h3 className="font-medium text-body">Personal records</h3>
          <p className="text-meta text-muted-foreground">
            Download basic account, membership, linked player, attendance, performance and activity
            records. For a complete copy, including media or records requiring review, submit a data
            request.
          </p>
          <Button variant="outline" disabled={exporting} onClick={download}>
            {exporting ? 'Preparing download…' : 'Download basic account data'}
          </Button>
        </div>
        <div className="space-y-2">
          <Label htmlFor="privacy-request-type">Privacy request</Label>
          <select
            id="privacy-request-type"
            value={kind}
            disabled={busy}
            className="w-full rounded-md border border-border bg-background p-2 text-body"
            onChange={(event) => {
              setKind(event.target.value as PrivacyRequestKind)
              setConfirmDeletion(false)
              setMessage('')
            }}
          >
            {Object.entries(REQUEST_LABELS).map(([key, label]) => (
              <option value={key} key={key}>
                {label}
              </option>
            ))}
          </select>
          {kind === 'deletion' ? (
            <label className="flex items-start gap-2 text-meta">
              <input
                type="checkbox"
                checked={confirmDeletion}
                onChange={(event) => setConfirmDeletion(event.target.checked)}
                disabled={busy}
              />
              I want a person to review deletion of my account. Submitting this request does not
              delete records immediately.
            </label>
          ) : null}
          <Button onClick={send} disabled={busy || (kind === 'deletion' && !confirmDeletion)}>
            {busy ? 'Submitting…' : 'Submit privacy request'}
          </Button>
          {message ? (
            <p role="status" className="text-meta">
              {message}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-meta text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <div>
          <h3 className="font-medium text-body">Request history</h3>
          {historyFailed ? (
            <p role="status" className="text-meta text-muted-foreground">
              Previous request history could not be loaded. Reload to try again.
            </p>
          ) : null}
          {requests === null ? (
            historyFailed ? null : (
              <p className="text-meta text-muted-foreground">Loading request history…</p>
            )
          ) : requests.length === 0 ? (
            <p className="text-meta text-muted-foreground">No privacy requests yet.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {requests.map((request) => (
                <li key={request.id} className="rounded-md border border-border p-3 text-meta">
                  <p className="font-medium">{REQUEST_LABELS[request.kind]}</p>
                  <p className="text-muted-foreground">
                    {formatDateMed(request.created_at)} · {request.status.replace('_', ' ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  )
}
