'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/9ui/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/9ui/ui/card'
import { acceptInvite } from '@/lib/meApi'
import { setOrgCookie } from '@/lib/orgCookie'

export default function AcceptInviteClient() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [needsAuth, setNeedsAuth] = useState(false)

  useEffect(() => {
    if (!token || state !== 'working') return
    let cancelled = false
    acceptInvite(token)
      .then((res) => {
        if (cancelled) return
        // The club just joined becomes the active org everywhere.
        setOrgCookie(res.org_auth0_id)
        setRole(res.role)
        setState('done')
      })
      .catch((e) => {
        if (cancelled) return
        const status = (e as { status?: number } | null)?.status
        const msg = e instanceof Error ? e.message : 'This invitation is invalid or expired.'
        setNeedsAuth(status === 401 || /unauthorized|sign in|log in/i.test(msg))
        setMessage(msg)
        setState('error')
      })
    return () => {
      cancelled = true
    }
  }, [token, state])

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-lead">Organization invitation</CardTitle>
          <CardDescription>
            {state === 'done'
              ? `Accepted — you joined as ${role}.`
              : 'Redeem your single-use invite link.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!token && (
            <p className="text-meta text-destructive">
              Missing invitation token. Ask your coach for a fresh link.
            </p>
          )}
          {token && state === 'idle' && (
            <div className="space-y-3">
              <p className="text-body text-muted-foreground">
                You&apos;ve been invited to join an organization. This invite link can be used once.
              </p>
              <Button
                onClick={() => {
                  setMessage(null)
                  setNeedsAuth(false)
                  setState('working')
                }}
              >
                Accept invitation
              </Button>
            </div>
          )}
          {state === 'working' && (
            <p className="text-body text-muted-foreground">Accepting invitation…</p>
          )}
          {state === 'error' && <p className="text-meta text-destructive">{message}</p>}
          {state === 'done' && (
            <Button nativeButton={false} render={<Link href="/dashboard" />}>
              Open dashboard
            </Button>
          )}
          {state === 'error' && token && (
            <div className="flex flex-wrap gap-2">
              {needsAuth ? (
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      href={`/auth/login?returnTo=${encodeURIComponent(`/invite?token=${token}`)}`}
                    />
                  }
                >
                  Log in to accept
                </Button>
              ) : (
                <Button
                  onClick={() => {
                    setMessage(null)
                    setNeedsAuth(false)
                    setState('working')
                  }}
                >
                  Try again
                </Button>
              )}
              <Button variant="outline" nativeButton={false} render={<Link href="/" />}>
                Go home
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
