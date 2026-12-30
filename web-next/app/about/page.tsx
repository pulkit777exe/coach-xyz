import type { Metadata } from 'next'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowRight } from 'lucide-react'

export const metadata: Metadata = {
  title: 'About | CoachXYZ',
  description:
    'Why we built CoachXYZ — a workspace for sports training, video review and athlete development.',
}

const principles = [
  [
    'Coaching comes first',
    'The product should make it easier for a coach to find the relevant moment, explain a correction and plan the next session.',
  ],
  [
    'Evidence matters',
    'Measured results and model observations are presented separately, with review flags and explicit limits when footage cannot support a finding.',
  ],
  [
    'Athletes need a clear next step',
    'Players have a personal hub with linked analysis, reports and objectives, so feedback carries into training.',
  ],
]

export default function AboutPage() {
  return (
    <main id="main" tabIndex={-1} className="landing-site bg-background">
      <section className="landing-frame landing-section landing-editorial">
        <div>
          <h1 className="landing-heading">Built for people who coach.</h1>
          <p className="mt-5 text-lead leading-7 text-muted-foreground">
            CoachXYZ helps teams review footage, turn feedback into practice, and follow athlete
            development in one workspace.
          </p>
          <Link
            href="/features"
            className="mt-6 inline-flex items-center gap-2 text-meta text-link hover:underline"
          >
            Explore the product <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
        <div className="relative aspect-video overflow-hidden rounded-md">
          <Image
            src="/images/football-review.webp"
            alt="Illustrative football training photograph"
            fill
            sizes="(max-width: 768px) 100vw, 600px"
            className="object-cover"
          />
        </div>
      </section>
      <section className="landing-frame landing-section landing-editorial">
        <h2 className="landing-heading self-start">How we approach coaching technology.</h2>
        <div className="divide-y divide-border border-y border-border">
          {principles.map(([title, description]) => (
            <div key={title} className="py-5">
              <h3 className="text-lead font-medium">{title}</h3>
              <p className="mt-2 text-body leading-6 text-muted-foreground">{description}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="landing-frame landing-close">
        <h2 className="landing-heading">Bring your coaching team together.</h2>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link href="/signup" className="landing-action">
            Create a workspace
          </Link>
          <Link href="/contact" className="landing-secondary">
            Talk to us
          </Link>
        </div>
      </section>
    </main>
  )
}
