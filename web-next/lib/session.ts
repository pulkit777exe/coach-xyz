import { cache } from 'react'
import { readSession } from './neonAuth'

/** Verified managed-auth session, memoized within a Server Component request. */
export const getSession = cache(readSession)
