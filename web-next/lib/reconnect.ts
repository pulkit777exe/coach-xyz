// ── Reconnect nudge ─────────────────────────────────────────────────────────
// Browsers pause timers and drop sockets when a laptop sleeps, a tab is
// backgrounded or the network flaps. Polling loops should re-check status
// immediately when the browser reports it is online again or the tab becomes
// visible, instead of waiting for the next backoff tick.
//
// Kept tiny and dependency-free so hooks can call it in one effect and tests
// can drive the events directly in jsdom.

export function subscribeReconnect(onReconnect: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onOnline = () => onReconnect()
  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      onReconnect()
    }
  }
  window.addEventListener('online', onOnline)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  return () => {
    window.removeEventListener('online', onOnline)
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }
}
