'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Button } from '@/components/9ui/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/9ui/ui/card'
import { acceptInvite } from '@/lib/meApi'
import { setOrgCookie } from '@/lib/orgCookie'
import { toCoachAIError } from '@/lib/errors'

export default function AcceptInviteClient() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle')
  const [message, setMessage] = useState<string | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [needsAuth, setNeedsAuth] = useState(false)

  const accepting = useRef(false)

  async function redeem() {
    if (!token || accepting.current) return
    accepting.current = true
    setMessage(null)
    setNeedsAuth(false)
    setState('working')
    try {
      const res = await acceptInvite(token)
      setOrgCookie(res.org_auth0_id)
      setRole(res.role)
      setState('done')
    } catch (e) {
      const status = (e as { status?: number } | null)?.status
      const msg = e instanceof Error ? e.message : toCoachAIError(e).message
      setNeedsAuth(
        status === 401 ||
          toCoachAIError(e).code === 'UNAUTHORIZED' ||
          /unauthorized|sign in|log in/i.test(msg),
      )
      setMessage(msg)
      setState('error')
    } finally {
      accepting.current = false
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="text-lead">Organization invitation</CardTitle>
          <CardDescription>
            {state === 'done'
              ? `Accepted — you joined as ${role?.replace(/_/g, ' ')}.`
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
              <Button onClick={redeem}>Accept invitation</Button>
            </div>
          )}
          {state === 'working' && (
            <p className="text-body text-muted-foreground">Accepting invitation…</p>
          )}
          {state === 'error' && (
            <p role="alert" className="text-meta text-destructive">
              {message}
            </p>
          )}
          {state === 'done' && (
            <Button nativeButton={false} render={<Link href="/dashboard" />}>
              {role === 'player' ? 'Open Player Hub' : 'Open coaching workspace'}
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
                <Button onClick={redeem}>Try again</Button>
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
