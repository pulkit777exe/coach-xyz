import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/session'
import { Button } from '@/components/9ui/ui/button'

export const metadata = { title: 'Log in | CoachXYZ' }

export default async function LoginPage() {
  const session = await getSession()
  if (session) {
    redirect('/dashboard')
  }

  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-[calc(100vh-56px)] place-items-center bg-background px-6 py-10"
    >
      <div className="w-full max-w-[384px] py-8 text-body leading-5 text-foreground-strong">
        <div className="flex items-center justify-center gap-2">
          <span className="grid size-7 place-items-center rounded-[6px] bg-foreground font-pixel-circle text-title leading-4 text-background">
            C
          </span>
          <span className="text-body leading-5 font-semibold">CoachXYZ</span>
        </div>
        <h1 className="mt-8 text-center text-[24px] font-medium tracking-[-0.025em]">
          Welcome back
        </h1>
        <p className="mt-1.5 text-center text-body leading-5 text-muted-foreground">
          Log in to your coaching workspace.
        </p>
        <div className="mt-6">
          <Button
            variant="neutral"
            nativeButton={false}
            render={<a href="/auth/login?returnTo=/dashboard" />}
            className="h-10 w-full rounded-[6px] text-body leading-5 font-medium"
          >
            Log in
          </Button>
          <p className="mt-4 text-center text-meta text-muted-foreground">
            New to CoachXYZ?{' '}
            <Link href="/signup" className="font-medium text-foreground underline underline-offset-4">
              Create an account
            </Link>
          </p>
        </div>
        <p className="mt-5 text-center text-caption leading-5 text-muted-foreground">
          By continuing you agree to our{' '}
          <Link
            href="/terms"
            className="rounded-[4px] text-link transition-colors duration-[var(--dur-fast)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            Terms
          </Link>{' '}
          and{' '}
          <Link
            href="/privacy"
            className="rounded-[4px] text-link transition-colors duration-[var(--dur-fast)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            Privacy
          </Link>
          .
        </p>
      </div>
    </main>
  )
}
