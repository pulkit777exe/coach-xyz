import type { Metadata } from 'next'
import Link from 'next/link'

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
      className="landing-site min-h-[70vh] bg-background text-foreground-strong"
    >
      <section className="landing-frame landing-section">
        <div className="max-w-2xl">
          <h1 className="landing-heading">CoachXYZ for your academy</h1>
          <p className="mt-4 max-w-xl text-pretty text-[18px] leading-7 text-muted-foreground">
            Tell us how many teams and coaches you manage and how often you review footage. Contact
            us to discuss onboarding, usage limits and pricing.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/contact" className="landing-action">
              Discuss academy access
            </Link>
            <Link href="/signup" className="landing-secondary">
              Create a workspace
            </Link>
          </div>
        </div>

        <ul className="mt-12 grid border-y border-border md:grid-cols-3">
          {workflows.map(({ title, description }) => (
            <li
              key={title}
              className="border-b border-border py-7 pr-5 last:border-b-0 md:border-b-0"
            >
              <h2 className="text-title font-semibold">{title}</h2>
              <p className="mt-2 text-body leading-6 text-muted-foreground">{description}</p>
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}
