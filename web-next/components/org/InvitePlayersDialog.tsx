'use client'

import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/9ui/ui/button'
import { Label } from '@/components/9ui/ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/9ui/ui/dialog'
import { Spinner } from './Spinner'

import { orgSendInvites } from '@/lib/org/email'
import type { CoachAIError } from '@/lib/data/errors'
import { EMAIL_RE } from '@/lib/email'

function parseEmails(raw: string): string[] {
  const parts = raw
    .split(/[\n,]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  return [...new Set(parts.filter((e) => EMAIL_RE.test(e)))]
}

export default function InvitePlayersDialog({
  auth0Id,
  open,
  onOpenChange,
  selectedEmails,
}: {
  auth0Id: string
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedEmails?: string[]
}) {
  const [raw, setRaw] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const prefilled = selectedEmails && selectedEmails.length > 0 ? selectedEmails.join('\n') : ''
  const display = raw ?? prefilled

  const emails = parseEmails(display)

  const handleSend = async () => {
    if (busy || !emails.length || emails.length > 25) return
    setBusy(true)
    try {
      const res = await orgSendInvites(auth0Id, {
        emails,
      })
      if (res.failed > 0) {
        toast.warning(
          `Emailed ${res.total - res.failed} of ${res.total} players. Retry the remaining addresses.`,
        )
        setRaw(
          res.sent
            .filter((result) => !result.ok)
            .map((result) => result.to)
            .join('\n'),
        )
      } else {
        toast.success(`Emailed ${res.total} player(s)`)
        setRaw(null)
        onOpenChange(false)
      }
    } catch (err) {
      const e = err as CoachAIError
      if (e.code === 'EMAIL_NOT_CONFIGURED') {
        toast.error('Email sending is not configured on the server.')
      } else {
        toast.error(e.message ?? 'Failed to send invites')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (busy) return
        if (!o) {
          setRaw(null)
          setBusy(false)
        }
        onOpenChange(o)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Invite players</DialogTitle>
          <DialogDescription>
            Enter email addresses below. Players will sign up via Neon Managed Better Auth and
            automatically link to the roster by email.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="invite_emails">Email addresses</Label>
            <textarea
              id="invite_emails"
              value={display}
              onChange={(e) => setRaw(e.target.value)}
              placeholder={'one@email.com\ntwo@email.com'}
              rows={5}
              disabled={busy}
              className="border-input bg-[var(--input-fill)] text-foreground placeholder:text-muted-foreground focus-visible:ring-ring/40 focus-visible:border-ring rounded-[6px] border px-3 py-2 text-body outline-none focus-visible:ring-2"
            />
            {emails.length > 25 ? (
              <p role="alert" className="text-meta text-destructive">
                Send up to 25 invitations at once.
              </p>
            ) : null}
            {emails.length > 0 && (
              <p className="text-muted-foreground text-meta tabular-nums">
                {emails.length} valid email{emails.length !== 1 && 's'} detected
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleSend}
            disabled={busy || emails.length === 0 || emails.length > 25}
            aria-busy={busy}
          >
            {busy ? <Spinner /> : null}
            {busy ? 'Sending…' : 'Send invites'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
