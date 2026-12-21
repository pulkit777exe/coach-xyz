import ReceptionComparison from '@/components/matches/ReceptionComparison'

export const metadata = { title: 'Football match demo | CoachXYZ' }

export default function MatchDemoPage() {
  return (
    <main id="main" tabIndex={-1} className="landing-site bg-background">
      <section className="landing-frame landing-section">
        <h1 className="landing-heading">Football match demo</h1>
        <p className="mt-4 max-w-xl text-lead leading-7 text-muted-foreground">
          Explore reception distribution from an invented match using two density maps and measured
          event counts.
        </p>
        <div className="mt-8">
          <ReceptionComparison />
        </div>
      </section>
    </main>
  )
}
