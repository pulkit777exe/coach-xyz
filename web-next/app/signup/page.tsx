import Link from 'next/link'
import BrandMark from '@/components/BrandMark'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/session'
import { Button } from '@/components/9ui/ui/button'

export const metadata = { title: 'Sign up | CoachXYZ' }

export default async function SignupPage() {
  const session = await getSession()
  if (session) {
    redirect('/dashboard')
  }

  return (
    <main
      id="main"
      tabIndex={-1}
      className="grid min-h-[calc(100dvh-56px)] place-items-center bg-background px-6 py-10"
    >
      <div className="w-full max-w-[360px] py-8 text-body leading-5 text-foreground-strong">
        <div className="mb-6 flex items-center justify-center gap-2">
          <BrandMark className="size-7 shrink-0" />
          <span className="text-[22px] font-medium tracking-tight">
            Coach<span className="font-pixel-circle">XYZ</span>
          </span>
        </div>
        <h1 className="text-center text-lead font-medium leading-tight tracking-[-0.025em]">
          Create your coaching workspace
        </h1>
        <p className="mt-1.5 text-center text-body leading-5 text-muted-foreground">
          Set up a workspace for your coaching team. If your academy invited you, open that
          invitation to join its workspace.
        </p>
        <div className="mt-6">
          <Button
            variant="neutral"
            nativeButton={false}
            render={<a href="/auth/login?screen_hint=signup&returnTo=/dashboard" />}
            className="h-10 w-full rounded-[6px] text-body leading-5 font-medium"
          >
            Create account
          </Button>
          <p className="mt-4 text-center text-caption leading-4 text-muted-foreground">
            Already have an account?{' '}
            <Link
              href="/login"
              className="rounded-[4px] font-medium text-link transition-colors duration-[var(--dur-fast)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              Log in
            </Link>
          </p>
        </div>
        <p className="mt-6 text-center text-caption leading-5 text-muted-foreground">
          By continuing you agree to our{' '}
          <Link href="/terms" className="text-link hover:underline">
            Terms
          </Link>{' '}
          and{' '}
          <Link href="/privacy" className="text-link hover:underline">
            Privacy
          </Link>
          .
        </p>
      </div>
    </main>
  )
}
