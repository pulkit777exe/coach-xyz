import { redirect } from 'next/navigation'

export const metadata = { title: 'Sign up | CoachXYZ' }

export default function SignupPage() {
  redirect('/auth/signup')
}
