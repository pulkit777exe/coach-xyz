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
      <div className="w-full max-w-[360px] px-2 py-8 text-body leading-5 text-foreground-strong">
        <div className="flex items-center justify-center gap-2">
          <span className="grid size-7 place-items-center rounded-[6px] bg-primary font-pixel-circle text-title leading-4 text-primary-foreground">
            C
          </span>
          <span className="text-body leading-5 font-semibold">CoachXYZ</span>
        </div>
        <h1 className="mt-8 text-center text-[24px] font-semibold tracking-[-0.01em]">
          Welcome back
        </h1>
        <p className="mt-1.5 text-center text-body leading-5 text-muted-foreground">
          Log in to your coaching workspace.
        </p>
        <div className="mt-6">
          <Button
            nativeButton={false}
            render={<a href="/auth/login?returnTo=/dashboard" />}
            className="h-10 w-full rounded-[6px] bg-primary text-body leading-5 font-medium text-primary-foreground hover:bg-primary-hover"
          >
            Log in
          </Button>
          {/* hairline "or" divider */}
          <div className="my-4 flex items-center gap-3 text-caption leading-4 text-muted-foreground">
            <span className="h-px flex-1 bg-border " />
            or
            <span className="h-px flex-1 bg-border " />
          </div>
          <Button
            nativeButton={false}
            render={<a href="/signup" />}
            variant="outline"
            className="h-10 w-full rounded-[6px] border-input bg-transparent text-body leading-5 font-medium text-link hover:bg-muted"
          >
            Create an account →
          </Button>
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
