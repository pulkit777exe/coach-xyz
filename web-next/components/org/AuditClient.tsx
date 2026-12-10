'use client'

import { useMemo, useState } from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/9ui/ui/select'
import EmptyState from './EmptyState'
import Section from './Section'
import StatusPill from './StatusPill'
import type { AuditLog } from '@/lib/members'
import { formatDateTime } from '@/lib/date'

interface AuditClientProps {
  initialLogs: AuditLog[]
}

const ACTION_GROUPS = [
  'member.invited',
  'member.invite_accepted',
  'member.invite_revoked',
  'member.role_changed',
  'member.grants_changed',
  'member.removed',
  'ownership.transferred',
  'team.created',
  'team.renamed',
  'team.deleted',
  'team.member_added',
  'team.member_removed',
  'analysis.cancelled',
  'analysis.deleted',
  'analysis.reanalyzed',
  'video.exported',
  'video.viewed',
  'report.created',
  'report.updated',
  'report.deleted',
  'report.exported',
  'report.ai_enqueued',
  'attendance.marked',
  'attendance.deleted',
  'attendance.exported',
  'schedule.created',
  'schedule.updated',
  'schedule.deleted',
  'objective.created',
  'objective.updated',
  'objective.deleted',
  'plan.created',
  'plan.updated',
  'plan.deleted',
  'season.created',
  'season.deleted',
  'match.created',
  'match.updated',
  'match.deleted',
  'share.created',
  'share.revoked',
  'settings.changed',
  'player.created',
  'player.transferred',
  'health.record_viewed',
  'clip.created',
  'clip.deleted',
  'chat.message_created',
  'chat.cleared',
  'findings.exported',
] as const

export default function AuditClient({ initialLogs }: AuditClientProps) {
  const [filter, setFilter] = useState<string>('')

  const logs = useMemo(
    () => (filter ? initialLogs.filter((l) => l.action === filter) : initialLogs),
    [initialLogs, filter],
  )

  return (
    <Section
      title="Audit log"
      actions={
        <Select
          items={{ '': 'All actions', ...Object.fromEntries(ACTION_GROUPS.map((a) => [a, a])) }}
          value={filter}
          onValueChange={(v) => setFilter(typeof v === 'string' ? v : '')}
        >
          <SelectTrigger aria-label="Filter by action" className="w-56">
            <SelectValue placeholder="All actions" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">All actions</SelectItem>
            {ACTION_GROUPS.map((a) => (
              <SelectItem key={a} value={a}>
                {a}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    >
      <p className="mb-3 text-meta text-muted-foreground">
        Sensitive organization actions, newest first.{' '}
        <span className="tabular-nums">{logs.length}</span> shown.
      </p>
      <div>
        {logs.length === 0 && <EmptyState compact title="No audit entries yet" />}
        {logs.map((log) => (
          <div
            key={log.id}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-2.5 last:border-b-0 hover:bg-accent/50 transition-colors"
          >
            <div className="min-w-0">
              <p className="text-body font-medium text-foreground font-mono">{log.action}</p>
              <p className="mt-0.5 truncate text-meta text-muted-foreground tabular-nums">
                {log.actor_auth0_id ?? 'system'} · {log.resource_type}
                {log.resource_id ? ` · ${log.resource_id.slice(0, 8)}` : ''} ·{' '}
                {formatDateTime(log.created_at)}
              </p>
            </div>
            <StatusPill tone={log.result && log.result !== 'ok' ? 'red' : 'gray'}>
              {log.result ?? 'ok'}
            </StatusPill>
          </div>
        ))}
      </div>
    </Section>
  )
}
