import { notFound, redirect } from 'next/navigation'
import { unstable_noStore as noStore } from 'next/cache'
import { isCoachAIError } from '@/lib/errors'
import { getSession } from '@/lib/session'
import { getMyAnalysis } from '@/lib/serverData'
import PlayerAnalysisDetail from '@/components/player/PlayerAnalysisDetail'

export default async function PlayerAnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  noStore()
  const { id } = await params
  const session = await getSession()
  if (!session) redirect('/auth/login')
  const { analysis } = await getMyAnalysis(id).catch((error) => {
    if (isCoachAIError(error) && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN'))
      notFound()
    throw error
  })
  if (!analysis) notFound()
  return <PlayerAnalysisDetail analysis={analysis} />
}
