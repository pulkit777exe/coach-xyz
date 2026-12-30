'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import BrandMark from '@/components/BrandMark'
import Image from 'next/image'
import {
  ArrowDownRight,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  CirclePlay,
  ClipboardList,
  Focus,
  Upload,
  Users,
  Video,
} from 'lucide-react'
import { ANON_MAX_FILE_SIZE_BYTES, MAX_FILE_SIZE_BYTES } from '@/lib/uploadLimits'
import { Button } from '@/components/9ui/ui/button'

interface LandingPageProps {
  onFileSelected: (file: File) => void
  isAuthenticated?: boolean
}

const workflows = [
  {
    title: 'Review training footage',
    description:
      'Select the athlete and camera angle. Inspect the moments that matter with timestamped evidence and pose measurements.',
    href: '#analyze',
    label: 'Analyze a video',
    kind: 'video',
  },
  {
    title: 'Turn feedback into practice',
    description:
      'Review findings, assign a drill with a target, and use a follow-up clip to assess progress.',
    href: '/features',
    label: 'Explore coaching tools',
    kind: 'drill',
  },
  {
    title: 'Run your academy',
    description:
      'Bring rosters, sessions, attendance, reports and each athlete’s objectives into one shared workspace.',
    href: '/features',
    label: 'Explore the workspace',
    kind: 'academy',
  },
]

const questions = [
  [
    'Which sports can I analyze?',
    'The engine has configurations for football, basketball, cricket, tennis, hockey and baseball. Measurement coverage depends on the camera angle, athlete visibility and action.',
  ],
  [
    'What happens after I upload a clip?',
    'Choose the athlete and camera view, then queue the analysis. Review detected events and their evidence, and reopen your analysis later from your history.',
  ],
  [
    'Can athletes see their own feedback?',
    'Yes. An invited player can use their Player Hub to view their linked analyses, reports, attendance, schedule and training objectives.',
  ],
  [
    'What if the footage is insufficient?',
    'The report flags missing evidence and findings that need review. Research-scoped measurements and model observations are presented separately.',
  ],
]

const footer: { title: string; links: [string, string][] }[] = [
  {
    title: 'Product',
    links: [
      ['Video analysis', '/#analyze'],
      ['Features', '/features'],
      ['Match demo', '/match-demo'],
      ['Pricing', '/pricing'],
    ],
  },
  {
    title: 'Academies',
    links: [
      ['Create a workspace', '/signup'],
      ['Request a demo', '/contact'],
      ['Player Hub', '/player'],
    ],
  },
  {
    title: 'Resources',
    links: [
      ['Blog', '/blog'],
      ['About', '/about'],
      ['Contact', '/contact'],
    ],
  },
  {
    title: 'Company',
    links: [
      ['Terms', '/terms'],
      ['Privacy', '/privacy'],
    ],
  },
]

function AnalysisPreview() {
  return (
    <div className="landing-preview">
      <div className="landing-preview-header">
        <div className="flex items-center gap-2">
          <BrandMark className="size-7 shrink-0" />
          <span className="font-medium">Analysis workspace</span>
        </div>
        <span className="text-caption text-muted-foreground">Illustrative training clip</span>
      </div>
      <div className="landing-preview-body">
        <aside className="landing-preview-sidebar">
          <p className="text-caption text-muted-foreground">Training library</p>
          {[
            ['Instep kick', 'Football'],
            ['Free throw', 'Basketball'],
            ['Off-drive', 'Cricket'],
          ].map(([title, sport], i) => (
            <div
              key={title}
              className={`landing-preview-row ${i === 0 ? 'landing-preview-selected' : ''}`}
            >
              <Video className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0">
                <p className="truncate text-meta font-medium">{title}</p>
                <p className="text-caption text-muted-foreground">{sport}</p>
              </div>
            </div>
          ))}
          <div className="mt-auto border-t border-border pt-3 text-caption text-muted-foreground">
            One athlete · Side view
          </div>
        </aside>
        <div className="landing-preview-main">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lead font-medium tracking-tight">Football · Instep kick</h2>
              <p className="mt-1 text-caption text-muted-foreground">Session review</p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
              <span className="size-2 rounded-full bg-success" /> Ready to review
            </span>
          </div>
          <div className="landing-preview-film">
            <Image
              src="/images/football-review.webp"
              alt="Illustrative side-on view of a football athlete practicing a kick"
              fill
              sizes="(max-width: 640px) 100vw, 640px"
              priority
              className="object-cover"
            />
            <span className="landing-film-label font-mono">SIDE VIEW · EXAMPLE</span>
            <span className="landing-film-play">
              <CirclePlay className="size-9" aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-center gap-3 py-3 font-mono text-caption text-muted-foreground">
            <span>00:03</span>
            <span className="h-1 flex-1 rounded-full bg-border">
              <span className="block h-full w-2/5 rounded-full bg-foreground" />
            </span>
            <span>00:08</span>
          </div>
          <div className="grid grid-cols-3 divide-x divide-border border-t border-border pt-3">
            {['Approach', 'Foot plant', 'Ball contact'].map((label, i) => (
              <div key={label} className="px-2 first:pl-0">
                <span className="font-mono text-caption text-muted-foreground">00:0{i + 2}</span>
                <p className="mt-1 text-caption font-medium">{label}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="landing-preview-review">
          <div className="flex items-center gap-2 text-caption font-medium text-muted-foreground">
            <Focus className="size-4" aria-hidden="true" /> Evidence
          </div>
          <h3 className="mt-3 text-lead font-medium">Review the technique</h3>
          <p className="mt-2 text-meta leading-5 text-muted-foreground">
            Inspect the plant foot and body position around contact.
          </p>
          <div className="mt-5 divide-y divide-border border-y border-border">
            <div className="py-3">
              <p className="text-caption text-muted-foreground">Measurement</p>
              <p className="mt-1 text-meta font-medium">Joint visibility</p>
              <p className="mt-1 text-caption text-muted-foreground">
                Check evidence before scoring
              </p>
            </div>
            <div className="py-3">
              <p className="text-caption text-muted-foreground">Model observation</p>
              <p className="mt-1 text-meta font-medium">Plant-foot placement</p>
              <p className="mt-1 flex items-center gap-1.5 text-caption text-muted-foreground">
                <span className="size-2 rounded-full bg-warning" /> Needs coach review
              </p>
            </div>
          </div>
          <div className="mt-4 flex items-center gap-2 text-caption font-medium">
            <Check className="size-4 text-success" aria-hidden="true" /> Assign a follow-up drill
          </div>
        </div>
      </div>
    </div>
  )
}

export default function LandingPage({ onFileSelected, isAuthenticated = false }: LandingPageProps) {
  const input = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [email, setEmail] = useState('')

  function pick(file?: File) {
    if (!file) return
    if (!file.type.startsWith('video/')) {
      setFileError('Please select a video file (MP4, MOV, AVI, MKV).')
      return
    }
    const limit = isAuthenticated ? MAX_FILE_SIZE_BYTES : ANON_MAX_FILE_SIZE_BYTES
    if (file.size > limit) {
      setFileError(
        isAuthenticated
          ? 'Video uploads are limited to 150 MB.'
          : 'Guest uploads are limited to 20 MB. Sign in for up to 150 MB.',
      )
      return
    }
    setFileError(null)
    onFileSelected(file)
  }

  return (
    <main id="main" tabIndex={-1} className="landing-site bg-background text-foreground">
      <section className="landing-frame landing-hero">
        <div className="landing-hero-copy">
          <h1>
            See the game differently.
            <br />
            <span>Coach what matters.</span>
          </h1>
          <p>
            CoachXYZ gives your team a place to review training footage, turn evidence into better
            practice, and follow every athlete’s development.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <button type="button" className="landing-action" onClick={() => input.current?.click()}>
              Analyze a clip <ArrowRight className="size-4" aria-hidden="true" />
            </button>
            <Link href="/contact" className="landing-secondary">
              Request a demo
            </Link>
          </div>
        </div>
        <div className="landing-hero-note">
          <span className="font-pixel-circle text-[32px] leading-none">↗</span>
          <div>
            <p className="text-body font-medium">Explore Match Center</p>
            <p className="mt-1 text-caption text-muted-foreground">
              Compare reception patterns from a synthetic fixture.
            </p>
            <Link
              className="mt-2 inline-flex items-center gap-1 text-caption font-medium text-link hover:underline"
              href="/match-demo"
            >
              Open the demo <ArrowRight className="size-3" aria-hidden="true" />
            </Link>
          </div>
        </div>
        <div className="landing-hero-visual">
          <AnalysisPreview />
        </div>
      </section>

      <section className="landing-frame landing-sports" aria-label="Sport configurations">
        <p className="text-caption text-muted-foreground">Available sport configurations</p>
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          {['Football', 'Basketball', 'Cricket', 'Tennis', 'Hockey', 'Baseball'].map((sport) => (
            <span key={sport} className="text-body font-medium">
              {sport}
            </span>
          ))}
        </div>
      </section>

      <section className="landing-frame landing-section">
        <h2 className="landing-heading">One workspace, from film to field.</h2>
        <div className="landing-workflows">
          {workflows.map(({ title, description, href, label, kind }) => (
            <article key={title} className="landing-workflow">
              <div className="landing-workflow-art">
                {kind === 'video' ? (
                  <div className="relative h-full w-full overflow-hidden rounded-md">
                    <Image
                      src="/images/football-review.webp"
                      alt="Illustrative football technique review"
                      fill
                      sizes="(max-width: 640px) 100vw, 340px"
                      className="object-cover"
                    />
                    <span className="landing-film-label font-mono">00:03 · EXAMPLE</span>
                  </div>
                ) : kind === 'drill' ? (
                  <div className="landing-mini-panel">
                    <p className="text-caption text-muted-foreground">
                      Training objective · example
                    </p>
                    <p className="mt-2 text-body font-medium text-foreground">Plant-foot control</p>
                    <p className="mt-1 text-caption text-muted-foreground">
                      Repeat the drill with a side-view clip.
                    </p>
                    <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-caption">
                      <span>Follow-up video</span>
                      <span className="text-foreground">Requested</span>
                    </div>
                  </div>
                ) : (
                  <div className="landing-mini-panel">
                    <p className="text-caption text-muted-foreground">
                      Training schedule · example
                    </p>
                    <div className="mt-2 flex items-center gap-3 border-b border-border py-2">
                      <CalendarDays className="size-4" aria-hidden="true" />
                      <span className="text-body font-medium text-foreground">
                        Technical session
                      </span>
                    </div>
                    <div className="flex items-center gap-3 py-2">
                      <Users className="size-4" aria-hidden="true" />
                      <span className="text-body font-medium text-foreground">Team roster</span>
                    </div>
                  </div>
                )}
              </div>
              <div>
                <h3 className="text-lead font-medium">{title}</h3>
                <p className="mt-2 text-body leading-6 text-muted-foreground">{description}</p>
                <Link
                  href={href}
                  className="mt-4 inline-flex items-center gap-1.5 text-meta font-medium text-link hover:underline"
                >
                  {label}
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-frame landing-section landing-editorial">
        <div>
          <h2 className="landing-heading">Every finding starts with evidence.</h2>
          <p className="mt-4 max-w-md text-body leading-6 text-muted-foreground">
            See measured results, model observations and findings requiring a coach’s judgment.
            Review what the footage supports before giving feedback.
          </p>
          <Link
            href="/features"
            className="mt-5 inline-flex items-center gap-2 text-meta text-link hover:underline"
          >
            See how analysis works <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
        <div className="landing-editorial-panel">
          {[
            ['Measured', 'Pose measurements and timestamps', 'success'],
            ['Observation', 'Technique feedback for coach review', 'warning'],
            ['Insufficient evidence', 'Coverage required before scoring', 'muted-foreground'],
          ].map(([label, description, tone]) => (
            <div
              key={label}
              className="flex items-start gap-3 border-b border-border py-4 last:border-b-0"
            >
              <span
                className={`mt-1.5 size-2 shrink-0 rounded-full ${tone === 'success' ? 'bg-success' : tone === 'warning' ? 'bg-warning' : 'bg-muted-foreground'}`}
              />
              <div>
                <p className="text-body font-medium">{label}</p>
                <p className="mt-1 text-meta text-muted-foreground">{description}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="landing-frame landing-section landing-editorial">
        <div className="landing-editorial-panel order-2 md:order-1">
          <p className="mb-3 text-caption font-medium text-muted-foreground">Academy workspace</p>
          {[
            [CalendarDays, 'Training schedule', 'Upcoming sessions'],
            [ClipboardList, 'Training objectives', 'Assignments and follow-up clips'],
            [Users, 'Player Hub', 'Personal feedback and progress'],
          ].map(([Icon, label, description]) => {
            const RowIcon = Icon as typeof CalendarDays
            return (
              <div
                key={String(label)}
                className="flex items-center gap-3 border-b border-border py-4 last:border-b-0"
              >
                <RowIcon className="size-5 text-muted-foreground" aria-hidden="true" />
                <div>
                  <p className="text-body font-medium">{String(label)}</p>
                  <p className="mt-1 text-caption text-muted-foreground">{String(description)}</p>
                </div>
              </div>
            )
          })}
        </div>
        <div className="order-1 md:order-2">
          <h2 className="landing-heading">Keep the next training session in view.</h2>
          <p className="mt-4 max-w-md text-body leading-6 text-muted-foreground">
            Give athletes a clear next step, and give coaches a weekly view of reviews, drills and
            upcoming sessions.
          </p>
          <Link
            href="/signup"
            className="mt-5 inline-flex items-center gap-2 text-meta text-link hover:underline"
          >
            Create an academy workspace <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </section>

      <section id="analyze" className="landing-frame landing-section landing-editorial">
        <div>
          <h2 className="landing-heading">Start with one clip.</h2>
          <p className="mt-4 max-w-md text-body leading-6 text-muted-foreground">
            Use a clear view of the athlete and keep their full body visible. You can choose the
            athlete and camera view before analysis begins.
          </p>
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(e) => {
            e.preventDefault()
            setDragging(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            pick(e.dataTransfer.files[0])
          }}
          className={`landing-upload ${dragging ? 'border-primary bg-muted' : 'border-border bg-card'}`}
        >
          <Upload className="size-6 text-muted-foreground" aria-hidden="true" />
          <p className="mt-4 text-lead font-medium">Drop your training video here</p>
          <p className="mt-2 text-meta text-muted-foreground">
            MP4, MOV, AVI, MKV · Up to {isAuthenticated ? 150 : 20} MB
          </p>
          <input
            ref={input}
            type="file"
            accept="video/*"
            id="analyze-file"
            aria-label="Upload a video to analyse"
            hidden
            onChange={(e) => {
              pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <Button variant="neutral" className="mt-5" onClick={() => input.current?.click()}>
            Choose video
          </Button>
          {fileError ? (
            <p role="alert" className="mt-3 text-meta text-destructive">
              {fileError}
            </p>
          ) : null}
        </div>
      </section>

      <section className="landing-frame landing-section landing-editorial">
        <h2 className="landing-heading self-start">Questions about CoachXYZ?</h2>
        <div className="border-t border-border">
          {questions.map(([question, answer]) => (
            <details key={question} className="group border-b border-border py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-body font-medium">
                {question}
                <ChevronDown
                  className="size-4 shrink-0 text-muted-foreground group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>
              <p className="mt-3 text-body leading-6 text-muted-foreground">{answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="landing-frame landing-close">
        <h2 className="landing-heading">
          Better feedback.
          <br />
          <span className="text-muted-foreground">A better next session.</span>
        </h2>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link href="/signup" className="landing-action">
            Create a workspace <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          <Link href="/contact" className="landing-secondary">
            Talk to us
          </Link>
        </div>
      </section>
      <footer className="landing-frame landing-footer">
        <Link href="/" className="flex items-center gap-2 text-lead font-medium">
          <BrandMark className="size-7 shrink-0" />
          <span>
            Coach<span className="font-pixel-circle">XYZ</span>
          </span>
        </Link>
        <div className="mt-9 grid grid-cols-2 gap-8 sm:grid-cols-4">
          {footer.map((section) => (
            <div key={section.title}>
              <p className="text-caption font-medium">{section.title}</p>
              <ul className="mt-3 space-y-2">
                {section.links.map(([label, href]) => (
                  <li key={label}>
                    <Link
                      href={href}
                      className="text-meta text-muted-foreground hover:text-foreground"
                    >
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5">
          <p className="text-caption text-muted-foreground">
            © {new Date().getFullYear()} CoachXYZ
          </p>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              window.location.href =
                'mailto:hello@coachxyz.app?' +
                new URLSearchParams({ subject: 'Product updates', body: email.trim() }).toString()
            }}
          >
            <label htmlFor="footer-email" className="sr-only">
              Email address
            </label>
            <input
              id="footer-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email for updates"
              className="h-8 min-w-0 rounded-md border border-input bg-background px-3 text-meta"
            />
            <button
              type="submit"
              aria-label="Open email draft"
              className="landing-secondary h-8 px-3"
            >
              <ArrowDownRight className="size-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </footer>
    </main>
  )
}
