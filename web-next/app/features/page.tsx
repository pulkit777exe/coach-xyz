import Link from 'next/link'
import {
  ArrowRight,
  CalendarDays,
  ClipboardList,
  Film,
  Focus,
  ShieldCheck,
  Users,
} from 'lucide-react'

export const metadata = { title: 'Features | CoachXYZ' }

const features = [
  {
    icon: Film,
    title: 'Video analysis',
    description:
      'Upload a training clip, choose an athlete and camera view, and review detected attempts on the timeline.',
  },
  {
    icon: Focus,
    title: 'Evidence and technique',
    description:
      'Inspect pose measurements, model observations and findings requiring coach review. Coverage depends on the footage.',
  },
  {
    icon: ClipboardList,
    title: 'Training objectives',
    description:
      'Review a finding, assign a drill with a target, and request a follow-up clip. Compare comparable analyses.',
  },
  {
    icon: Users,
    title: 'Roster and Player Hub',
    description:
      'Link reports and analyses to the correct athlete. Give each player access to their personal progress.',
  },
  {
    icon: CalendarDays,
    title: 'Academy planning',
    description:
      'Manage teams, staff invitations, attendance, sessions and reports within one workspace.',
  },
  {
    icon: ShieldCheck,
    title: 'Workspace access',
    description: 'Manage role-based permissions and share analysis results through expiring links.',
  },
]

export default function FeaturesPage() {
  return (
    <main id="main" tabIndex={-1} className="landing-site bg-background">
      <section className="landing-frame landing-section">
        <h1 className="landing-heading max-w-xl">The tools for your next training session.</h1>
        <p className="mt-5 max-w-xl text-lead leading-7 text-muted-foreground">
          From selecting the athlete in a clip to reviewing feedback and tracking a team's progress.
        </p>
        <div className="mt-7 flex flex-wrap gap-2">
          <Link href="/#analyze" className="landing-action">
            Start an analysis <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          <Link href="/contact" className="landing-secondary">
            Request a demo
          </Link>
        </div>
        <div className="mt-12 grid border-t border-border sm:grid-cols-2 lg:grid-cols-3">
          {features.map(({ icon: Icon, title, description }) => (
            <article key={title} className="border-b border-border py-8 sm:pr-8">
              <Icon className="mb-5 size-6 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-lead font-medium">{title}</h2>
              <p className="mt-2 max-w-[300px] text-body leading-6 text-muted-foreground">
                {description}
              </p>
            </article>
          ))}
        </div>
      </section>
      <section className="landing-frame landing-section landing-editorial">
        <h2 className="landing-heading">Sports and evidence coverage.</h2>
        <div>
          <p className="text-body leading-6 text-muted-foreground">
            Football, basketball, cricket, tennis, hockey and baseball have engine configurations.
            Research-scoped actions include football instep kicks, basketball free throws and
            cricket off-drives. Scoring requires sufficient measured coverage.
          </p>
          <Link
            href="/match-demo"
            className="mt-4 inline-flex items-center gap-2 text-meta text-link hover:underline"
          >
            Explore the football Match Center demo{' '}
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </section>
    </main>
  )
}
