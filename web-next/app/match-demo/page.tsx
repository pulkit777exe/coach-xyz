import ReceptionComparison from '@/components/matches/ReceptionComparison'
import PageHeader from '@/components/org/PageHeader'

export const metadata = { title: 'Football match demo | CoachXYZ' }

export default function MatchDemoPage() {
  return (
    <main id="main" className="mx-auto max-w-[1100px] px-6 py-12 lg:px-8">
      <PageHeader
        title="Football match demo"
        description="Explore reception distribution from an invented match using two density maps and measured event counts."
      />
      <ReceptionComparison />
    </main>
  )
}
