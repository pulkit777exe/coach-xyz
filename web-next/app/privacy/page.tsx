import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Privacy Policy | CoachXYZ',
  description: 'How CoachXYZ collects, uses and protects your data.',
}

const sections = [
  {
    title: 'Information we collect',
    body: [
      'Account information: your name, email address and profile picture when you sign in with Auth0. Player profiles: for athletes, we store the details your coach adds (name, sport, position) as well as any account you link when signing in.',
      'Content you upload: match and drill videos you submit for analysis, along with the resulting annotations, scores and reports.',
      'Usage data: basic telemetry such as pages visited, analyses run and feature usage, used to keep the service fast and reliable.',
    ],
  },
  {
    title: 'How we use it',
    body: [
      'To provide CoachXYZ: process uploads, generate analyses, track attendance, maintain rosters and deliver reports to you and the players you add.',
      'To operate and improve: fix bugs, measure performance and build features we have evidence coaches actually use.',
      'To communicate: send transactional emails such as invites, report notifications and service updates. We do not sell your data, and we do not use your content to train models for other customers.',
    ],
  },
  {
    title: 'Who we share it with',
    body: [
      'Service providers who help run CoachXYZ — including Auth0 for sign-in, Resend for transactional email, Google Gemini when model-based clip review is enabled, and our infrastructure hosts — under data-processing terms that only allow them to act on our instructions.',
      'Players you explicitly connect: when you invite an athlete to your roster, that athlete can see the analyses, scores and attendance records their coach shares with them.',
      'Authorities or legal process only where required by law and pursued through a validated request.',
    ],
  },
  {
    title: 'Retention',
    body: [
      'Upload sessions, rendered videos and analysis history have separate retention periods. An analysis summary may remain available after the source clip or rendered video expires. Deleting an analysis removes it from the workspace and queues removal of its rendered files.',
      'Attendance, roster and report history are part of your coaching record. Contact help@coachxyz.app for the retention settings that apply to your workspace or to ask about copies held in backups.',
    ],
  },
  {
    title: 'Security',
    body: [
      'Traffic is encrypted in transit (TLS). Videos and reports are stored separately from your identity, and scoped URLs are time-limited. Access to your organization’s data is restricted by your verified identity using your Auth0 account.',
    ],
  },
  {
    title: 'Your rights',
    body: [
      'Access and correction: your profile, player record, attendance, schedule, performance, analyses, reports, objectives, notifications and consent choices are all readable or editable from the Privacy section of your settings — or by writing to help@coachxyz.app.',
      'Consent: you choose, per purpose, whether your training data, health information and optional product emails may be used, and each choice is recorded against the policy version shown on screen. You can withdraw or change any of them yourself, and a withdrawal applies immediately.',
      'Portability: “Download my data” in that same section gives you every one of those records as one JSON file, immediately, with no request and no waiting period.',
      'Deletion: “Request account deletion” records a request that a person on our team reviews. It is not an instant deletion — nothing is removed until we have confirmed it to you by email. Where local law applies, you may also object to or restrict certain processing by writing to us.',
    ],
  },
  {
    title: 'Newsroom',
    body: [
      'The Newsroom displays headlines and links from publishers whose terms allow commercial display. Headlines are fetched by our server from the publisher’s RSS feed; that request does not send the publisher your CoachXYZ identity or analytics.',
      'We do not display publisher images or modified summaries unless a licence explicitly permits them. Clicking a headline opens the publisher’s site under that publisher’s privacy policy.',
    ],
  },
  {
    title: 'Cookies',
    body: [
      'We use strictly necessary cookies for sign-in sessions and minimal analytics. We do not run third-party advertising trackers on the site.',
    ],
  },
  {
    title: 'Changes to this policy',
    body: [
      'We will post any changes here and update the "Last updated" date. Material changes will also be announced through the product and to the primary email on file.',
    ],
  },
]

const hairline = 'border-border'

export default function PrivacyPage() {
  return (
    <main id="main" tabIndex={-1} className="bg-background text-foreground-strong antialiased">
      <section className={`border-b px-6 py-14 lg:px-8 ${hairline}`}>
        <div className="mx-auto max-w-[720px]">
          <p className="text-caption font-medium tracking-[0.08em] text-muted-foreground uppercase">
            Legal
          </p>
          <h1 className="mt-3 text-balance text-[32px] font-bold leading-[1.1] tracking-[-0.02em] sm:text-[40px]">
            Privacy Policy
          </h1>
          <p className="mt-3 text-body leading-5 text-muted-foreground tabular-nums">
            Last updated: December 11, 2026
          </p>
        </div>
      </section>
      <section className="px-6 py-12 lg:px-8">
        <div className="mx-auto max-w-[720px]">
          <p className="text-lead leading-[1.6] text-foreground-strong/80">
            CoachXYZ (&ldquo;we,&rdquo; &ldquo;us&rdquo;) provides AI-powered sports video analysis
            for coaches and their teams. This policy explains what we collect, why, and the choices
            you have. By using CoachXYZ you agree to the practices below.
          </p>
          <div className={`mt-10 border-t ${hairline}`}>
            {sections.map((s, i) => (
              <section
                key={s.title}
                className={`grid gap-4 py-8 sm:grid-cols-[56px_1fr] ${hairline} border-b`}
              >
                <span className="text-meta font-medium text-muted-foreground/60 tabular-nums">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <div>
                  <h2 className="text-lead font-semibold">{s.title}</h2>
                  <div className="mt-2.5 space-y-3">
                    {s.body.map((p) => (
                      <p
                        key={p.slice(0, 32)}
                        className="text-title leading-[1.6] text-foreground-strong/80"
                      >
                        {p}
                      </p>
                    ))}
                  </div>
                </div>
              </section>
            ))}
          </div>
          <div className={`mt-10 rounded-[8px] border bg-muted p-6 ${hairline}`}>
            <h2 className="text-lead font-semibold">Questions?</h2>
            <p className="mt-2 text-title leading-[1.6] text-foreground-strong/80">
              Email our Data Protection contact at{' '}
              <span className="font-medium text-foreground-strong">help@coachxyz.app</span> — we
              typically answer within one business day.
            </p>
          </div>
        </div>
      </section>
    </main>
  )
}
