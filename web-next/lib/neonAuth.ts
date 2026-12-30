import type { createNeonAuth } from '@neon/auth/next/server'
import { managedUserIdentity } from './authIdentity'

let instance: ReturnType<typeof createNeonAuth> | undefined

/** A missing configuration leaves public pages available and protected calls closed. */
export async function getNeonAuth() {
  const baseUrl = process.env.NEON_AUTH_BASE_URL
  const secret = process.env.NEON_AUTH_COOKIE_SECRET
  if (!baseUrl || !secret || secret.length < 32) return null
  if (!instance) {
    const { createNeonAuth } = await import('@neon/auth/next/server')
    instance = createNeonAuth({ baseUrl, cookies: { secret } })
  }
  return instance
}

export async function readSession() {
  const auth = await getNeonAuth()
  if (!auth) return null
  const { data, error } = await auth.getSession()
  if (error || !data?.user) return null
  const user = managedUserIdentity(data.user)
  return user ? { user } : null
}
