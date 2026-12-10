'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { getDashboardAnalyses, renameAnalysis } from '@/lib/library'
import { Button } from '@/components/9ui/ui/button'
import { Input } from '@/components/9ui/ui/input'

type AnalysisListItem = {
  server_job_id: string
  display_name?: string | null
  file_name?: string | null
  requested_at?: string | null
  complete?: boolean | null
  stage_name?: string | null
  sport?: string | null
}

export default function ConversationHistorySidebar({
  auth0Id,
  currentJobId,
  analyses,
  canManageAnalysis = true,
}: {
  auth0Id: string
  currentJobId: string
  analyses: AnalysisListItem[]
  canManageAnalysis?: boolean
}) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'complete' | 'active'>('all')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [items, setItems] = useState(analyses)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [listLoading, setListLoading] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const requestIdRef = useRef(0)
  const didMountRef = useRef(false)

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    const id = ++requestIdRef.current
    const timer = setTimeout(async () => {
      setListLoading(true)
      try {
        const res = await getDashboardAnalyses(auth0Id, 30, 0, {
          ...(query.trim() ? { q: query.trim() } : {}),
          ...(filter !== 'all' ? { status: filter } : {}),
        })
        if (requestIdRef.current !== id) return
        const next = (res.analyses ?? [])
          .map((a) => {
            const rec = a as unknown as Record<string, unknown>
            const summary = rec.summary_json as Record<string, unknown> | null | undefined
            return {
              server_job_id: String(rec.server_job_id ?? ''),
              display_name: typeof rec.display_name === 'string' ? rec.display_name : null,
              file_name: typeof rec.file_name === 'string' ? rec.file_name : null,
              requested_at: typeof rec.requested_at === 'string' ? rec.requested_at : null,
              complete: Boolean(rec.complete),
              stage_name: typeof rec.stage_name === 'string' ? rec.stage_name : null,
              sport:
                typeof summary?.sport === 'string'
                  ? summary.sport
                  : typeof rec.sport === 'string'
                    ? rec.sport
                    : null,
            } as AnalysisListItem
          })
          .filter((a) => a.server_job_id)
        setItems(next)
        setTotal(typeof res.total === 'number' ? res.total : null)
      } catch (e) {
        if (requestIdRef.current !== id) return
        setError(e instanceof Error ? e.message : 'Failed to load analyses.')
      } finally {
        if (requestIdRef.current === id) setListLoading(false)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [auth0Id, filter, query])

  const filtered = useMemo(() => items, [items])

  const startRename = (a: AnalysisListItem) => {
    setEditingId(a.server_job_id)
    setDraft(a.display_name || a.file_name || '')
    setError(null)
  }

  const submitRename = (jobId: string) => {
    const name = draft.trim()
    if (!name) return
    setError(null)
    startTransition(async () => {
      try {
        const res = await renameAnalysis(auth0Id, jobId, name)
        setItems((prev) =>
          prev.map((p) =>
            p.server_job_id === jobId ? { ...p, display_name: res.analysis.display_name } : p,
          ),
        )
        setEditingId(null)
        router.refresh()
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to rename analysis.')
      }
    })
  }

  const loadMore = async () => {
    if (listLoading) return
    const id = ++requestIdRef.current
    setListLoading(true)
    setError(null)
    try {
      const res = await getDashboardAnalyses(auth0Id, 30, items.length, {
        ...(query.trim() ? { q: query.trim() } : {}),
        ...(filter !== 'all' ? { status: filter } : {}),
      })
      if (requestIdRef.current !== id) return
      const next = (res.analyses ?? [])
        .map((a) => {
          const rec = a as unknown as Record<string, unknown>
          const summary = rec.summary_json as Record<string, unknown> | null | undefined
          return {
            server_job_id: String(rec.server_job_id ?? ''),
            display_name: typeof rec.display_name === 'string' ? rec.display_name : null,
            file_name: typeof rec.file_name === 'string' ? rec.file_name : null,
            requested_at: typeof rec.requested_at === 'string' ? rec.requested_at : null,
            complete: Boolean(rec.complete),
            stage_name: typeof rec.stage_name === 'string' ? rec.stage_name : null,
            sport:
              typeof summary?.sport === 'string'
                ? summary.sport
                : typeof rec.sport === 'string'
                  ? rec.sport
                  : null,
          } as AnalysisListItem
        })
        .filter((a) => a.server_job_id)
      setItems((prev) => {
        const seen = new Set(prev.map((p) => p.server_job_id))
        return [...prev, ...next.filter((n) => !seen.has(n.server_job_id))]
      })
      setTotal(typeof res.total === 'number' ? res.total : items.length + next.length)
    } catch (e) {
      if (requestIdRef.current !== id) return
      setError(e instanceof Error ? e.message : 'Failed to load more analyses.')
    } finally {
      if (requestIdRef.current === id) setListLoading(false)
    }
  }

  return (
    <aside className="rounded-[6px] border border-border bg-card p-3 lg:h-[calc(100vh-140px)] lg:overflow-y-auto">
      <div className="mb-3 space-y-2 px-1">
        <p className="text-meta font-medium uppercase tracking-[0.08em] text-muted-foreground">
          Conversations
        </p>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search analyses..."
          aria-label="Search analyses"
          className="h-8"
        />
        <div className="flex gap-1">
          {(['all', 'complete', 'active'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`rounded-[6px] px-2 py-1 text-meta capitalize transition-colors ${
                filter === f
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
        {error ? <p className="text-meta text-destructive">{error}</p> : null}
        {listLoading ? <p className="text-meta text-muted-foreground">Loading...</p> : null}
      </div>

      <div className="space-y-1">
        {filtered.length === 0 && !listLoading ? (
          <p className="px-2 py-2 text-meta text-muted-foreground">No matching analyses.</p>
        ) : (
          filtered.map((a) => {
            const jobId = a.server_job_id
            const active = jobId === currentJobId
            const title = a.display_name || a.file_name || 'Analysis'
            const when = a.requested_at ? String(a.requested_at).slice(0, 10) : ''
            const editing = editingId === jobId
            return (
              <div
                key={jobId}
                className={`rounded-[6px] px-2 py-2 ${active ? 'bg-accent' : 'hover:bg-accent/60'}`}
              >
                {editing ? (
                  <div className="space-y-2">
                    <Input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      aria-label="Analysis name"
                      className="h-8"
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        type="button"
                        disabled={pending || !draft.trim()}
                        onClick={() => submitRename(jobId)}
                      >
                        Save
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        disabled={pending}
                        onClick={() => setEditingId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <Link
                      href={`/dashboard/analysis/${encodeURIComponent(jobId)}/chat`}
                      className="block text-meta"
                    >
                      <div className="truncate font-medium text-foreground">{title}</div>
                      <div className="truncate text-muted-foreground">
                        {when}
                        {a.complete ? '' : a.stage_name ? ` · ${a.stage_name}` : ' · In progress'}
                      </div>
                    </Link>
                    {canManageAnalysis ? (
                      <div className="mt-1 flex gap-2">
                        <button
                          type="button"
                          onClick={() => startRename(a)}
                          className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          Rename
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            )
          })
        )}
        {total !== null && items.length < total ? (
          <div className="px-2 pt-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              disabled={listLoading}
              onClick={() => void loadMore()}
            >
              {listLoading ? 'Loading…' : 'Load more'}
            </Button>
          </div>
        ) : null}
      </div>
    </aside>
  )
}
