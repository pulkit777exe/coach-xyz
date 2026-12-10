'use client'

import { useId, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

interface HoldToConfirmProps {
  onConfirm: () => void | Promise<void>
  confirmLabel: string
  children: React.ReactNode
  className?: string
  holdMs?: number
  /** Accessible name for the control when the visible children are not descriptive enough. */
  'aria-label'?: string
}

export function HoldToConfirm({
  onConfirm,
  confirmLabel,
  children,
  className,
  holdMs = 900,
  'aria-label': ariaLabel,
}: HoldToConfirmProps) {
  const [armed, setArmed] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // useId, not a literal: the analysis page renders a Cancel AND a Delete
  // hold-to-confirm side by side, and two elements sharing one id made the
  // second button's aria-describedby point at the first button's hint.
  const hintId = useId()
  const statusId = useId()

  const start = () => {
    setArmed(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setArmed(false)
      timer.current = null
      void Promise.resolve(onConfirm()).catch((err) => {
        console.error('HoldToConfirm action failed', err)
      })
    }, holdMs)
  }

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setArmed(false)
  }

  return (
    <button
      type="button"
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      // Keyboard hold-to-confirm: holding Enter/Space mirrors pointer hold.
      // Prevent key-repeat re-arming and release activation.
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        if (!e.repeat && !timer.current) start()
      }}
      onKeyUp={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        cancel()
      }}
      onBlur={cancel}
      aria-label={ariaLabel}
      aria-describedby={`${hintId} ${statusId}`}
      aria-busy={armed || undefined}
      className={cn(
        'inline-flex cursor-pointer select-none items-center gap-2 rounded-[6px] border border-destructive/20 bg-transparent px-3 py-1.5 text-[13px] font-medium text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
        armed && 'border-destructive bg-destructive text-destructive-foreground',
        className,
      )}
    >
      {children}
      {armed && <span className="animate-pulse">{confirmLabel}</span>}
      <span id={hintId} className="sr-only">
        Press and hold to confirm.
      </span>
      <span id={statusId} className="sr-only" aria-live="polite">
        {armed ? `Holding to confirm: ${confirmLabel}` : ''}
      </span>
    </button>
  )
}
