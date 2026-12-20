'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { MAX_FILE_SIZE_BYTES } from '@/types'
import { Button } from '@/components/9ui/ui/button'
import { ArrowRight, Check, Play, ChevronDown, Globe } from 'lucide-react'

interface LandingPageProps {
  onFileSelected: (file: File) => void
}

/* ── Notion palette recipes (semantic Tailwind tokens — light/dark handled by the token) ── */
const surface = 'bg-background'
const band = 'bg-muted'
const hairline = 'border-border'
const textMain = 'text-foreground-strong'
const textMuted = 'text-muted-foreground'
const eyebrow = 'text-caption font-medium uppercase tracking-[0.08em] text-muted-foreground'
const sectionTitle =
  'text-[26px] font-medium tracking-[-0.025em] text-balance sm:text-[32px] text-foreground-strong'
const card =
  'rounded-[8px] border bg-background transition-colors duration-[var(--dur-base)] hover:bg-surface-hover border-border hover:border-border-hover'
const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40'
const statValue =
  'text-[30px] font-mono font-medium leading-none tracking-[-0.01em] tabular-nums text-foreground-strong'
const statLabel = 'text-label font-medium uppercase tracking-[0.08em] text-muted-foreground'
const footerLink = `block text-body leading-5 text-foreground transition-colors duration-[var(--dur-fast)] hover:text-primary hover:underline ${focusRing}`

const LIFECYCLE_STEPS = [
  { l: 'Upload', sub: 'MP4, MOV or AVI' },
  { l: 'Detect', sub: 'MediaPipe' },
  { l: 'Analyze', sub: 'Gemini AI' },
  { l: 'Deliver', sub: 'Video + report' },
]

const FEATURE_BLOCKS = [
  {
    eyebrow: 'Video review',
    previewTitle: 'Analysis report · example',
    previewRows: [['Detected attempts', 'Timestamped'], ['Pose measurements', 'Evidence coverage'], ['Technique finding', 'Coach review']],
    title: 'Review technique with timestamped evidence',
    bullets: ['Track one selected athlete', 'Review pose measurements', 'Share analysis results'],
    cta: 'Explore pipeline',
    href: '/features',
  },
  {
    eyebrow: 'Getting started',
    previewTitle: 'New analysis',
    previewRows: [['Training clip', 'Upload'], ['Athlete', 'Select candidate'], ['Camera view', 'Confirm']],
    title: 'Start with a training clip',
    bullets: ['Drag & drop 500 MB', 'Auto player detection', 'Shareable Links'],
    cta: 'See upload flow',
    href: '#analyze',
  },
  {
    eyebrow: 'Academy management',
    previewTitle: 'Coaching workspace',
    previewRows: [['Team roster', 'Players'], ['Training schedule', 'Sessions'], ['Player Hub', 'Objectives and reports']],
    title: 'Manage your academy in one workspace',
    bullets: ['Roster & attendance', 'Schedule & reports', 'Player hub'],
    cta: 'Discover org tools',
    href: '/features',
  },
  {
    eyebrow: 'Access and sharing',
    previewTitle: 'Workspace access',
    previewRows: [['Owner', 'Academy administration'], ['Coach', 'Review and feedback'], ['Player', 'Personal progress']],
    title: 'Manage access to athlete information',
    bullets: ['Role-based access', 'Audit-ready exports', 'Private video URLs'],
    cta: 'View security',
    href: '/privacy',
  },
]

const TIMELINE_STEPS = [
  { n: '1', t: 'Upload your clip', d: 'Drag MP4/MOV/AVI up to 500 MB. Auto-validated.' },
  {
    n: '2',
    t: 'Choose an athlete to track',
    d: 'Review detected candidates and select the athlete you want to analyse.',
  },
  {
    n: '3',
    t: 'Review detected attempts',
    d: 'See pose measurements and qualitative feedback where the footage supports them.',
  },
  { n: '4', t: 'You get annotated video', d: 'Pose overlays, HUD stats, coaching cues.' },
  { n: '5', t: 'Share & track progress', d: 'Link to roster, reports and trends.' },
]

const FAQS = [
  {
    q: 'What does a clip analysis cover?',
    a: 'The analysis follows one selected athlete and timestamps detected attempts. Coverage depends on the camera view and athlete visibility.',
  },
  {
    q: 'What can I manage in the coaching workspace?',
    a: 'Organize athletes by team, schedule sessions, take attendance and prepare reports.',
  },
  {
    q: 'How is feedback personal for the student?',
    a: 'Linked player hub shows only that athlete’s video, scores and reports.',
  },
]

const FOOTER_COLUMNS = [
  {
    title: 'Product',
    links: [
      { href: '/features', label: 'Workflow' },
      { href: '/features', label: 'Features' },
      { href: '/pricing', label: 'Pricing' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { href: '/blog', label: 'Blog' },
      { href: '/privacy', label: 'Privacy' },
      { href: '/terms', label: 'Terms' },
    ],
  },
  {
    title: 'Company',
    links: [
      { href: '/about', label: 'About' },
      { href: '/contact', label: 'Contact' },
    ],
  },
  {
    title: 'For teams',
    links: [
      { href: '/signup', label: 'Create a workspace' },
      { href: '/contact', label: 'Request a demo' },
      { href: '/#analyze', label: 'Analyze a video' },
    ],
  },
]

export default function LandingPage({ onFileSelected }: LandingPageProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [fileName, setFileName] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const [openFaq, setOpenFaq] = useState<number | null>(0)
  const [subscribeEmail, setSubscribeEmail] = useState('')
  const subscribe = (e: React.FormEvent) => {
    e.preventDefault()
    const query = new URLSearchParams({ subject: 'Newsletter signup', body: subscribeEmail.trim() })
    window.location.href = `mailto:hello@coachxyz.app?${query.toString()}`
  }

  const pick = (f?: File) => {
    if (!f) return
    setFileError(null)
    if (!f.type.startsWith('video/')) {
      setFileError('Please select a video file (MP4, MOV, AVI, MKV).')
      return
    }
    if (f.size > MAX_FILE_SIZE_BYTES) {
      setFileError('File exceeds 500 MB limit.')
      return
    }
    setFileName(f.name)
    onFileSelected(f)
  }
  const open = () => fileInputRef.current?.click()

  return (
    <main
      id="main"
      tabIndex={-1}
      className={`antialiased selection:bg-primary/15 ${surface} ${textMain}`}
    >
      {/* ── Hero — Notion: huge centered headline, plain surface ─────────── */}
      <section className={`${surface} px-6 pt-16 pb-12 lg:px-8 lg:pt-24`}>
        <div className="mx-auto max-w-[1120px]">
          <h1 className="max-w-[740px] text-[36px] font-medium leading-[1.12] tracking-[-0.035em] text-foreground-strong sm:text-[44px] lg:text-[48px]">
            Review training footage and manage your teams
          </h1>
          <p className="mt-4 max-w-[560px] text-lead leading-7 text-muted-foreground">
            Review one athlete at a time, link feedback to their roster profile, and manage
            schedules, attendance and reports in the same workspace.
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button
              variant="neutral"
              onClick={open}
              className="h-10 rounded-full px-6 text-body leading-5 font-medium"
            >
              Choose a training clip
            </Button>
            <Link
              href="/contact"
              className="inline-flex h-10 items-center rounded-full border border-input bg-transparent px-6 text-body leading-5 font-medium text-foreground hover:bg-muted transition-colors"
            >
              Discuss academy access
            </Link>
            <Link
              href="/match-demo"
              className="inline-flex h-10 items-center gap-2 rounded-md px-3 font-medium text-body text-link hover:underline"
            >
              Explore match analytics <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>

          <div className="mt-12 overflow-hidden rounded-xl border border-border bg-card text-left shadow-sm dark:shadow-none">
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <p className="text-title font-semibold">Training workspace</p>
              <span className="text-caption text-muted-foreground">Illustrative report</span>
            </div>
            <div className="grid md:grid-cols-[172px_1fr]">
              <div className="hidden border-r border-border bg-muted p-4 md:block">
                <p className="mb-4 text-caption font-medium text-muted-foreground">Academy</p>
                {['Overview', 'Teams', 'Schedule', 'Analysis', 'Reports'].map((item) => (
                  <div
                    key={item}
                    className={`mb-1 rounded-md px-3 py-2 text-meta ${item === 'Analysis' ? 'bg-card font-medium text-foreground' : 'text-muted-foreground'}`}
                  >
                    {item}
                  </div>
                ))}
              </div>
              <div className="p-5 sm:p-7">
                <h2 className="text-[22px] font-semibold tracking-tight">Review a training clip</h2>
                <p className="mt-1 text-body text-muted-foreground">
                  Football · Instep kick · Side view
                </p>
                <div className="mt-6 grid gap-4 lg:grid-cols-[1.2fr_1fr]">
                  <div className="rounded-lg border border-border bg-muted p-4 sm:p-5">
                    <div className="rounded-md border border-border bg-card px-4 py-3">
                      <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                        <span className="text-meta font-medium">Attempt timeline</span>
                        <span className="font-mono text-caption text-muted-foreground">Example</span>
                      </div>
                      <ol className="divide-y divide-border">
                        {[
                          ['00:00', 'Athlete selected'],
                          ['00:02', 'Approach'],
                          ['00:03', 'Foot plant'],
                          ['00:04', 'Ball contact'],
                          ['00:05', 'Follow through'],
                        ].map(([time, label]) => (
                          <li key={time} className="flex items-center gap-3 py-2.5 text-body">
                            <span className="font-mono text-caption text-muted-foreground">{time}</span>
                            <span>{label}</span>
                          </li>
                        ))}
                      </ol>
                    </div>

                  </div>
                  <div className="rounded-lg border border-border p-4 sm:p-5">
                    <p className="text-title font-semibold">Evidence and coaching feedback</p>
                    <div className="mt-4 border-b border-border pb-4">
                      <p className="text-caption font-medium text-link">Pose measurements</p>
                      <p className="mt-1 text-body">Inspect joint visibility and technique.</p>
                    </div>
                    <div className="mt-4 border-b border-border pb-4">
                      <p className="text-caption font-medium text-muted-foreground">
                        Model observation
                      </p>
                      <p className="mt-1 text-body">Review the moment behind a finding.</p>
                    </div>
                    <div className="mt-4 flex items-center gap-2 text-meta font-medium text-foreground">
                      <Check className="size-4 text-success" aria-hidden="true" /> Coach reviews the
                      evidence
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* scope — the three actions scoped by the research protocol */}
          <div
            className={`mx-auto mt-10 flex max-w-[900px] flex-wrap items-center justify-center gap-x-8 gap-y-3 border-t pt-6 text-label font-medium tracking-[0.12em] uppercase ${hairline} text-muted-foreground/70`}
          >
            <span>Research-scoped actions</span>
            {['Cricket off-drive', 'Football instep kick', 'Basketball free throw'].map((s) => (
              <span key={s} className="font-semibold tracking-widest">
                {s.toUpperCase()}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* ── Stats bar — label above, tabular value ───────────────────────── */}
      <section className={`border-y px-6 lg:px-8 ${band} ${hairline}`}>
        <div
          className={`mx-auto grid max-w-[1120px] grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0 divide-border `}
        >
          {[
            {
              k: '3',
              l: 'bounded actions',
              d: 'Cricket off-drive · football instep kick · basketball free throw',
            },
            {
              k: '33',
              l: 'paper criteria',
              d: 'CR/FB/BB IDs traced from manuscript to measurement',
            },
            {
              k: '2',
              l: 'evidence lanes',
              d: 'Measured vs judged — labelled separately, never blended',
            },
          ].map((s) => (
            <div key={s.k} className="px-6 py-7 text-center">
              <p className={statLabel}>{s.l}</p>
              <p className={`mt-2 ${statValue}`}>{s.k}</p>
              <p className={`mt-2 text-caption leading-4 ${textMuted}`}>{s.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── How analysis works ─────────────────── */}
      <section className={`px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <p className={eyebrow}>The pipeline</p>
          <h2 className={`mt-3 ${sectionTitle}`}>How analysis works</h2>
          <div
            className={`mx-auto mt-8 max-w-[720px] rounded-[8px] border p-8 ${hairline} ${surface}`}
          >
            <div className="relative mx-auto h-[180px] w-full max-w-[560px]">
              <div className="absolute inset-x-12 top-6 bottom-0 rounded-t-[280px] border border-b-0 border-foreground/12 bg-gradient-to-b from-primary/[0.08] to-transparent dark:from-primary/[0.10]" />
              <div className="absolute top-6 left-1/2 h-[140px] w-px -translate-x-1/2 bg-border" />
              <div className="absolute inset-0 flex items-end justify-between px-2">
                {LIFECYCLE_STEPS.map((s) => (
                  <div key={s.l} className="flex flex-col items-center gap-2">
                    <div
                      className={`grid size-10 place-items-center rounded-full border bg-background text-caption leading-4 font-bold text-foreground-strong ${hairline}`}
                    >
                      {s.l[0]}
                    </div>
                    <span className="text-caption leading-4 font-semibold text-foreground-strong">
                      {s.l}
                    </span>
                    <span className={`text-caption ${textMuted}`}>{s.sub}</span>
                  </div>
                ))}
              </div>
              <div className="absolute top-[22%] left-1/2 -translate-x-1/2 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-caption leading-4 font-semibold text-link">
                Pipeline
              </div>
            </div>
            <div className="mt-6 flex justify-center">
              <Link
                href="/features"
                className="inline-flex h-9 items-center rounded-[6px] bg-foreground px-4 text-body leading-5 font-medium text-background hover:bg-foreground/85 transition-colors"
              >
                Explore pipeline
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── 4 reasons — hairline cards on muted band ─────────────────────── */}
      <section className={`border-t border-border px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <h2 className={sectionTitle}>
            From analysis to academy coaching
          </h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                n: '1',
                t: 'Video review',
                d: 'Upload, review detected attempts and share the resulting report.',
              },
              {
                n: '2',
                t: 'Academy workspace',
                d: 'Roster, attendance, schedule and analysis in one place.',
              },
              {
                n: '3',
                t: 'Guided upload',
                d: 'Choose the athlete and camera view before starting analysis.',
              },
              {
                n: '4',
                t: 'Sport configurations',
                d: 'Basketball, football, cricket, tennis, baseball, hockey.',
              },
            ].map((c) => (
              <div key={c.n} className={`p-6 ${card}`}>
                <div className="grid size-7 place-items-center rounded-[6px] bg-primary/10 text-meta font-semibold text-link">
                  {c.n}
                </div>
                <p className="mt-4 text-title font-semibold text-foreground-strong">{c.t}</p>
                <p className={`mt-2 text-body leading-6 ${textMuted}`}>{c.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Feature blocks — alternating stacked cards ────────────────────── */}
      <section className={`px-6 pb-14 lg:px-8 ${surface}`}>
        <div className="mx-auto flex max-w-[1120px] flex-col gap-5">
          {FEATURE_BLOCKS.map((f) => (
            <div
              key={f.title}
              className={`grid items-center gap-6 border-t py-8 lg:grid-cols-[1fr_1.1fr] lg:gap-16 lg:py-12 ${hairline} ${surface}`}
            >
              <div>
                <p className={eyebrow}>{f.eyebrow}</p>
                <h3 className="mt-3 text-[20px] font-medium leading-tight tracking-[-0.01em] text-foreground-strong sm:text-[24px]">
                  {f.title}
                </h3>
                <ul className="mt-4 space-y-2 text-body leading-5 text-muted-foreground">
                  {f.bullets.map((b) => (
                    <li key={b} className="flex gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-check" />
                      {b}
                    </li>
                  ))}
                </ul>
                <Link
                  href={f.href}
                  className="mt-5 inline-flex h-9 items-center gap-2 rounded-[6px] border border-input bg-transparent px-4 text-body leading-5 font-medium text-link hover:bg-muted transition-colors"
                >
                  {f.cta} <ArrowRight className="size-3.5" />
                </Link>
              </div>
              <div className="flex flex-col justify-center rounded-lg border border-border bg-card p-5 sm:p-7">
                <p className="border-b border-border pb-3 text-meta font-medium text-muted-foreground">
                  {f.previewTitle}
                </p>
                <ul className="divide-y divide-border" aria-label={f.previewTitle}>
                  {f.previewRows.map(([label, value]) => (
                    <li key={label} className="flex items-center justify-between gap-3 py-4 text-body">
                      <span className="text-foreground">{label}</span>
                      <span className="text-right text-meta text-muted-foreground">{value}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ── Industries ───────────────────────────────────────────────────── */}
      <section className={`border-t border-border px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <h2 className={sectionTitle}>
            Six sport configurations. Evidence-led review.
          </h2>
          <div className="mt-5 flex flex-wrap gap-2">
            {['Basketball', 'Football', 'Cricket', 'Tennis', 'Baseball', 'Hockey'].map((s) => (
              <span
                key={s}
                className={`rounded-full border bg-background px-3 py-1 text-caption leading-4 font-medium text-foreground ${hairline}`}
              >
                {s}
              </span>
            ))}
          </div>
          <div
            className={`mt-8 grid gap-4 rounded-[8px] border p-6 lg:grid-cols-[280px_1fr] ${hairline} ${surface}`}
          >
            <div className={`rounded-[6px] border p-4 ${hairline} ${band}`}>
              <p className="text-label font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Featured
              </p>
              <p className="mt-2 text-body leading-5 font-semibold text-foreground-strong">
                Research-aligned engineering
              </p>
              <p className={`mt-1 text-caption leading-4 ${textMuted}`}>
                Every claim carries its source, validity state and confidence — and abstains when
                the footage cannot support it.
              </p>
              <div className="mt-3 flex gap-4 text-caption leading-4">
                <span className="text-muted-foreground">
                  <strong className="font-semibold text-primary">Measured vs judged</strong>,
                  labelled
                </span>
                <span className="text-muted-foreground">
                  <strong className="font-semibold text-primary">No score</strong> without coverage
                </span>
              </div>
            </div>
            <div className="rounded-[6px] border border-primary/20 bg-primary/[0.05] p-5 dark:bg-primary/[0.08]">
              <p className="text-label font-medium tracking-[0.08em] text-muted-foreground uppercase">
                What a coach reviews
              </p>
              <ul className="mt-3 space-y-2 text-body leading-5 text-muted-foreground">
                <li className="flex gap-2">
                  <Check className="size-4 shrink-0 text-check" /> Timeline of detected attempts
                </li>
                <li className="flex gap-2">
                  <Check className="size-4 shrink-0 text-check" /> Session summary with strengths
                  &amp; fixes
                </li>
                <li className="flex gap-2">
                  <Check className="size-4 shrink-0 text-check" /> Annotated video renders
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* ── Artifacts — what every job hands back ─────────────────────────── */}
      <section className={`px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <h2 className={sectionTitle}>Analysis outputs</h2>
          <div
            className={`mx-auto mt-8 max-w-[760px] overflow-hidden rounded-[8px] border ${hairline} ${band}`}
          >
            <div className={`flex items-center gap-2 border-b px-4 py-2.5 ${hairline}`}>
              <span className="size-2.5 rounded-full bg-destructive/60" />
              <span className="size-2.5 rounded-full bg-warning/60" />
              <span className="size-2.5 rounded-full bg-success/60" />
              <span className={`ml-3 font-mono text-caption leading-4 ${textMuted}`}>
                job artifacts · schema 5
              </span>
            </div>
            <pre className="overflow-x-auto p-4 font-mono text-caption leading-5 text-foreground-strong/80">
              <code>{`result.json        events + criterion-level measurements (state · source · confidence)
manifest.json      git commit · pack checksum · model IDs · video hash · camera
measurements.csv   criterion × value × state × source × frames
findings.csv       click-traceable evidence, review state per finding
session.csv        provenance, job status, experimental composite
analysis.mp4       annotated video + tracked-evidence overlay`}</code>
            </pre>
            <div className={`flex items-center gap-2 border-t px-4 py-2.5 ${hairline}`}>
              <span className="text-caption leading-4 text-muted-foreground">
                Composite scores are experimental and unvalidated; research exports strip them.
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ── Results ──────────────────────────────────────────────────────── */}
      <section className={`border-t border-border px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <h2 className={sectionTitle}>Research and measurement scope</h2>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { k: '33', d: 'paper criteria with permanent CR/FB/BB IDs, manuscript to report' },
              {
                k: '2',
                d: 'evidence lanes — measured values never blend with qualitative judgement',
              },
              {
                k: '≥65%',
                d: 'measured criterion coverage required to score an individual attempt',
              },
              {
                k: 'F01–F14',
                d: 'structured failure codes — missing evidence is never scored as zero',
              },
            ].map((s) => (
              <div key={s.k} className={`p-6 text-center ${card}`}>
                <p className={statLabel}>{s.d}</p>
                <p className={`mt-2 ${statValue}`}>{s.k}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── What happens after you upload — timeline ─────────────────────── */}
      <section className={`px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[1120px]">
          <h2 className={sectionTitle}>What happens after you upload</h2>
          <div className="relative mx-auto mt-8 max-w-[760px]">
            <div className="absolute top-0 bottom-0 left-4 w-px bg-border sm:left-1/2 sm:-translate-x-px " />
            {TIMELINE_STEPS.map((s, i) => (
              <div
                key={s.n}
                className={`relative flex gap-4 py-6 ${i % 2 === 0 ? 'sm:flex-row' : 'sm:flex-row-reverse'}`}
              >
                <div className={`flex-1 ${i % 2 === 0 ? 'sm:text-right' : ''}`}>
                  <div
                    className={`rounded-[8px] border p-4 ${hairline} ${surface} ${i % 2 === 0 ? 'sm:ml-auto' : ''} sm:max-w-[320px]`}
                  >
                    <p className="text-body leading-5 font-semibold text-foreground-strong">
                      {s.n}. {s.t}
                    </p>
                    <p className={`mt-1 text-caption leading-4 ${textMuted}`}>{s.d}</p>
                  </div>
                </div>
                <div className="absolute left-4 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-primary/20 bg-primary/10 text-caption leading-4 font-semibold text-link sm:left-1/2">
                  {s.n}
                </div>
                <div className="hidden flex-1 sm:block" />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── analyze dropzone ─────────────────────────────────────────────── */}
      <section id="analyze" className={`px-6 pb-14 lg:px-8 ${band}`}>
        <div className={`mx-auto max-w-[760px] rounded-[8px] border p-6 ${hairline} ${surface}`}>
          <h2 className={sectionTitle}>Drop your training video here</h2>
          <p className={`mt-3 text-center text-body leading-5 ${textMuted}`}>
            Six sport packs · Single-athlete review
          </p>
          <div
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragging(true)
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              setIsDragging(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragging(false)
              pick(e.dataTransfer.files[0])
            }}
            className={`mt-5 flex min-h-[200px] flex-col items-center justify-center rounded-[8px] border-2 border-dashed p-6 text-center transition-colors duration-150 ${
              isDragging
                ? 'border-primary bg-primary/5'
                : 'border-input bg-background hover:border-primary/50'
            }`}
          >
            <input
              ref={fileInputRef}
              id="analyze-file"
              type="file"
              accept="video/*"
              className="sr-only"
              // Visually hidden, but still in the tab order and still announced.
              // The visible `<Button>` opens it programmatically, so it carries the
              // affordance — but a keyboard or screen-reader user who tabs onto the
              // input itself reached a file field with no announced purpose, which is
              // the same defect class as the pointer-only rename affordance and the
              // unnamed dialog that previously shipped through here.
              aria-label="Upload a video to analyse"
              onChange={(e) => {
                pick(e.target.files?.[0])
                e.target.value = ''
              }}
            />
            <div className="grid size-12 place-items-center rounded-full bg-primary text-primary-foreground">
              <Play className="size-5 translate-x-[1px]" />
            </div>
            <p className="mt-3 text-sm font-semibold text-foreground-strong">
              {fileName || 'Drop video or click to browse'}
            </p>
            <p className={`text-xs ${textMuted}`}>MP4, MOV, AVI • 500 MB max</p>
            <Button
              variant="neutral"
              size="sm"
              onClick={open}
              className="mt-4 h-9 rounded-[6px] px-5 text-sm font-medium"
            >
              Choose video
            </Button>
            {fileError && (
              <p role="alert" className="mt-2 text-xs text-destructive">
                {fileError}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────────────────────────────── */}
      <section className={`border-t border-border px-6 py-14 lg:px-8 ${surface}`}>
        <div className="mx-auto max-w-[760px]">
          <h2 className={sectionTitle}>Frequently Asked Questions</h2>
          <div className={`mt-8 divide-y border-t ${hairline} divide-border `}>
            {FAQS.map((f, i) => (
              <div key={f.q} className="py-5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(openFaq === i ? null : i)}
                  aria-expanded={openFaq === i}
                  aria-controls={`faq-${i}`}
                  className={`flex w-full items-center justify-between gap-4 rounded-[6px] text-left ${focusRing}`}
                >
                  <span className="text-title font-medium text-foreground-strong">{f.q}</span>
                  <ChevronDown
                    className={`size-4 shrink-0 text-muted-foreground transition-transform duration-150 ${openFaq === i ? 'rotate-180' : ''}`}
                  />
                </button>
                {openFaq === i && (
                  <p id={`faq-${i}`} className={`mt-3 text-body leading-[1.6] ${textMuted}`}>
                    {f.a}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── final CTA — split ────────────────────────────────────────────── */}
      <section className={`px-6 pb-14 lg:px-8 ${surface}`}>
        <div className="mx-auto grid max-w-[1120px] gap-4 lg:grid-cols-2">
          <div className="rounded-[8px] border border-border bg-card p-8">
            <h2 className="text-[24px] font-medium leading-tight tracking-[-0.01em] text-balance text-foreground-strong sm:text-[28px]">
              Bring your coaching team together
            </h2>
            <Button
              variant="neutral"
              nativeButton={false}
              render={<Link href="/signup" />}
              className="mt-5 h-10 rounded-[6px] px-5 text-body leading-5 font-medium"
            >
              Create a workspace
            </Button>
          </div>
          <div
            className={`flex flex-col items-start justify-center rounded-[8px] border p-8 ${hairline} ${surface}`}
          >
            <p className="text-[18px] font-semibold text-foreground-strong">
              Have questions about academy access?
            </p>
            <p className={`mt-1 text-body leading-5 ${textMuted}`}>
              Discuss your academy’s workflow with us.
            </p>
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href="/contact" />}
              className="mt-4 h-10 rounded-[6px] border-input bg-transparent px-5 text-body leading-5 font-medium text-link hover:bg-muted"
            >
              Book a call
            </Button>
          </div>
        </div>
      </section>

      {/* ── Footer — Notion: 4 link columns + quote + bottom row ─────────── */}
      <footer className={`border-t px-6 py-12 lg:px-8 ${hairline} bg-muted dark:bg-background`}>
        <div className="mx-auto max-w-[1120px]">
          <div className="grid gap-10 md:grid-cols-[1.5fr_repeat(4,minmax(0,1fr))]">
            <div>
              <Link
                href="/"
                className={`inline-flex items-center gap-2 rounded-[6px] ${focusRing}`}
              >
                <span className="grid size-6 place-items-center rounded-[6px] bg-foreground font-pixel-circle text-title text-background">
                  C
                </span>
                <span className="text-body leading-5 font-semibold text-foreground-strong">
                  CoachXYZ
                </span>
              </Link>
            </div>

            {FOOTER_COLUMNS.map((col) => (
              <div key={col.title}>
                <p className="text-meta font-medium text-muted-foreground">{col.title}</p>
                <div className="mt-3 flex flex-col gap-2.5">
                  {col.links.map((l) => (
                    <Link key={l.label} href={l.href} className={footerLink}>
                      {l.label}
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* newsletter */}
          <div
            className={`mt-10 flex flex-col gap-3 border-t pt-6 sm:flex-row sm:items-center sm:justify-between ${hairline}`}
          >
            <p className="text-meta text-muted-foreground">
              Email us to ask about product updates.
            </p>
            <form onSubmit={subscribe} className="flex gap-2">
              <label htmlFor="footer-subscribe" className="sr-only">
                Email address
              </label>
              <input
                id="footer-subscribe"
                value={subscribeEmail}
                onChange={(e) => setSubscribeEmail(e.target.value)}
                type="email"
                required
                placeholder="you@academy.com"
                className={`h-9 w-full min-w-0 rounded-[6px] border bg-background px-3 text-body leading-5 text-foreground-strong transition-colors duration-150 placeholder:text-muted-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 ${hairline}`}
              />
              <Button
                variant="neutral"
                type="submit"
                size="sm"
                className="h-9 rounded-[6px] px-4 text-body leading-5 font-medium"
              >
                Open email draft
              </Button>
            </form>
          </div>

          {/* bottom row */}
          <div
            className={`mt-6 flex flex-col items-start justify-between gap-4 border-t pt-6 sm:flex-row sm:items-center ${hairline}`}
          >
            <div className="flex flex-wrap items-center gap-4 text-meta text-muted-foreground">
              <span>© {new Date().getFullYear()} CoachXYZ, Inc.</span>
            </div>
            <span
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border bg-background px-3 text-meta font-medium text-foreground dark:bg-transparent ${hairline}`}
            >
              <Globe className="size-3.5" aria-hidden />
              English
            </span>
          </div>
        </div>
      </footer>
    </main>
  )
}
