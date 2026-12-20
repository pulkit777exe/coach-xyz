import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@/components/9ui/ui/button'

export const metadata: Metadata = {
  title: 'Academy access | CoachXYZ',
  description: 'Discuss onboarding and pricing for your coaching academy or team.',
}

const workflows = [
  {
    title: 'Manage teams',
    description: 'Organize rosters, schedule sessions and record attendance.',
  },
  {
    title: 'Review training clips',
    description: 'Select an athlete and review timestamped attempts and pose evidence.',
  },
  {
    title: 'Share athlete feedback',
    description: 'Link analyses to athletes and prepare reports for coaching follow-up.',
  },
]

export default function PricingPage() {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="min-h-[70vh] bg-background text-foreground-strong"
    >
      <section className="mx-auto max-w-[1120px] px-6 py-16 lg:px-8">
        <div className="max-w-2xl">
          <h1 className="text-balance text-[36px] font-medium leading-[1.1] tracking-tight sm:text-[48px]">
            CoachXYZ for your academy
          </h1>
          <p className="mt-4 max-w-xl text-pretty text-[18px] leading-7 text-muted-foreground">
            Tell us how many teams and coaches you manage and how often you review footage.
            Contact us to discuss onboarding, usage limits and pricing.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Button variant="neutral" nativeButton={false} render={<Link href="/contact" />}>
              Discuss academy access
            </Button>
            <Button nativeButton={false} render={<Link href="/signup" />} variant="outline">
              Create a workspace
            </Button>
          </div>
        </div>

        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {workflows.map(({ title, description }) => (
            <li key={title} className="rounded-lg border border-border bg-card p-5">
              <h2 className="text-title font-semibold">{title}</h2>
              <p className="mt-2 text-body leading-6 text-muted-foreground">{description}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}
