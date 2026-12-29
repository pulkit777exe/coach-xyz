import { redirect } from 'next/navigation'

export const metadata = { title: 'Log in | CoachXYZ' }

export default function LoginPage() {
  redirect('/auth/login')
}
