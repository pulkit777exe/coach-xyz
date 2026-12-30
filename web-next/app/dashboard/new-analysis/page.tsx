import { getSession } from '@/lib/session'
import { getOrgContext, orgStudents } from '@/lib/serverData'
import { redirect } from 'next/navigation'
import DashboardAnalyseClient from '@/components/dashboard/DashboardAnalyseClient'

export const metadata = {
  title: 'New Analysis | CoachXYZ',
}

export default async function NewAnalysisPage() {
  const session = await getSession()
  if (!session) redirect('/auth/login')

  const { auth0Id, role } = await getOrgContext()
  if (role === 'player') redirect('/player')
  const { students } = await orgStudents(auth0Id)
  return (
    <DashboardAnalyseClient
      auth0Id={auth0Id}
      students={students.map(({ id, full_name }) => ({ id, full_name }))}
    />
  )
}
