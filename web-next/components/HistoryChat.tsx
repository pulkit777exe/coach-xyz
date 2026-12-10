'use client'

import { useCallback, useState } from 'react'
import {
  clearHistoryChatMessages,
  getHistoryChatMessages,
  sendHistoryChatMessage,
} from '@/lib/chat'
import { SPORT_EMOJI } from '@/lib/sports'
import { toCoachAIError } from '@/lib/errors'
import {
  makeChatMessage,
  makeErrorMessage,
  makeUserMessage,
  useChatThread,
} from '@/lib/useChatThread'
import { Button } from '@/components/9ui/ui/button'
import { readAnalysisSummary } from '@/lib/analysisSummary'

export default function HistoryChat({
  auth0Id,
  jobId,
  summary,
  initialAnalysis,
  initialPrompt,
}: {
  auth0Id: string
  jobId?: string
  summary?: Record<string, unknown> | null
  initialAnalysis?: {
    server_job_id: string
    summary_json?: unknown
  }
  initialPrompt?: string
}) {
  const actualJobId = jobId ?? initialAnalysis?.server_job_id ?? ''
  const actualSummary =
    summary !== undefined
      ? summary
      : initialAnalysis?.summary_json && typeof initialAnalysis.summary_json === 'object'
        ? (initialAnalysis.summary_json as Record<string, unknown>)
        : null

  return (
    <HistoryChatPanel
      auth0Id={auth0Id}
      jobId={actualJobId}
      summary={actualSummary}
      initialPrompt={initialPrompt}
    />
  )
}

function HistoryChatPanel({
  auth0Id,
  jobId,
  summary,
  initialPrompt,
}: {
  auth0Id: string
  jobId: string
  summary: Record<string, unknown> | null
  initialPrompt?: string
}) {
  const [input, setInput] = useState(() => initialPrompt ?? '')
  const [loading, setLoading] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmClearKey, setConfirmClearKey] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const scopeKey = `${auth0Id}:${jobId}`
  const confirmClear = confirmClearKey === scopeKey
  const {
    messages,
    setMessages,
    isLoading: initialLoading,
    hasError: historyError,
    messagesEndRef,
  } = useChatThread({
    scopeKey: `${auth0Id}:${jobId}:${reloadKey}`,
    load: () => getHistoryChatMessages(auth0Id, jobId).then((res) => res.messages || []),
  })

  const handleSend = useCallback(
    async (override?: unknown) => {
      const raw = typeof override === 'string' ? override : input
      const text = raw.trim()
      if (!text || loading) return

      const userMsg = makeUserMessage(text)
      setMessages((prev) => [...prev, userMsg])
      if (typeof override !== 'string') setInput('')
      setLoading(true)

      try {
        const res = await sendHistoryChatMessage(auth0Id, jobId, text)
        const assistantMsg = makeChatMessage('assistant', res.message)
        setMessages((prev) => [...prev, assistantMsg])
      } catch (err) {
        const errorMsg = makeErrorMessage(toCoachAIError(err).message)
        setMessages((prev) => [...prev, errorMsg])
      } finally {
        setLoading(false)
      }
    },
    [input, loading, auth0Id, jobId, setMessages],
  )

  const handleClear = useCallback(async () => {
    if (clearing || loading || messages.length === 0) return
    if (!confirmClear) {
      setConfirmClearKey(scopeKey)
      return
    }
    setClearing(true)
    setConfirmClearKey(null)
    try {
      await clearHistoryChatMessages(auth0Id, jobId)
      setMessages([])
    } catch {
      setMessages((prev) => [
        ...prev,
        makeErrorMessage('Failed to clear chat history. Please try again.'),
      ])
    } finally {
      setClearing(false)
    }
  }, [auth0Id, clearing, confirmClear, jobId, loading, messages.length, scopeKey, setMessages])

  return (
    <div className="flex flex-col h-full">
      {summary &&
        (() => {
          const view = readAnalysisSummary(summary)
          return (
            <div className="border-b border-border p-4">
              <div className="flex items-center gap-3 mb-2">
                <span className="text-2xl">{SPORT_EMOJI[view.sport || 'unknown'] ?? '🎯'}</span>
                <div>
                  <p className="text-body font-medium text-foreground capitalize">
                    {view.sport || 'Sport'} Analysis
                  </p>
                  <p className="text-meta text-muted-foreground tabular-nums">
                    Experimental score: {view.formScore ?? '—'}/10
                    {view.overallRating ? ` · ${view.overallRating}` : ''}
                  </p>
                  <p className="text-meta text-muted-foreground">Analysis {jobId.slice(0, 8)}</p>
                </div>
              </div>
              {view.drillCards.length > 0 && (
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {view.drillCards.slice(0, 2).map((card, idx) => (
                    <div
                      key={`${card.title}-${idx}`}
                      className="rounded-[6px] border border-border bg-background px-3 py-2"
                    >
                      <p className="text-meta font-medium text-foreground">{card.title}</p>
                      {card.cue ? (
                        <p className="text-meta text-muted-foreground">Cue: {card.cue}</p>
                      ) : null}
                      <button
                        type="button"
                        className="mt-2 text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-disabled"
                        disabled={loading}
                        onClick={() =>
                          void handleSend(
                            `How should I practice "${card.title}"? Give me a short plan with cues, reps, and success criteria.`,
                          )
                        }
                      >
                        Practice this
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })()}

      <div className="flex items-center justify-end gap-2 border-b border-border px-4 py-2">
        {confirmClear ? (
          <>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleClear}
              disabled={clearing || loading}
            >
              {clearing ? 'Clearing…' : 'Confirm clear'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setConfirmClearKey(null)}
              disabled={clearing}
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleClear}
            disabled={clearing || loading || initialLoading || messages.length === 0}
          >
            Clear chat
          </Button>
        )}
      </div>

      <div
        className="flex-1 overflow-y-auto p-4 space-y-4"
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Chat messages"
      >
        {initialLoading && (
          <div className="text-center text-muted-foreground py-8">Loading chat history...</div>
        )}

        {historyError && (
          <div className="py-8 text-center">
            <p className="text-destructive">Failed to load chat history.</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => setReloadKey((k) => k + 1)}
            >
              Retry
            </Button>
          </div>
        )}

        {!initialLoading && !historyError && messages.length === 0 && (
          <div className="text-center text-muted-foreground py-8">
            <p>No messages yet. Ask questions about this analysis!</p>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[80%] rounded-[6px] p-3 ${
                msg.role === 'user'
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-card border border-border text-foreground'
              }`}
            >
              <p className="text-body whitespace-pre-wrap">{msg.content}</p>
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      <div className="p-4 border-t border-border">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSend()
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about your analysis..."
            aria-label="Ask about your analysis"
            disabled={loading}
            className="flex-1 rounded-[6px] border border-input bg-background px-3 py-2 text-body focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-disabled"
          />
          <Button type="submit" disabled={loading || !input.trim()}>
            {loading ? 'Sending...' : 'Send'}
          </Button>
        </form>
      </div>
    </div>
  )
}
