// Local-only upstream for the actual @neon/auth Next.js SDK in browser CI.
// No production application code accepts fixture sessions or raw identities.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const base = new URL(process.env.NEON_AUTH_BASE_URL || 'http://127.0.0.1:18003/auth')
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') {
  throw new Error('Managed-auth fixtures must use a loopback HTTP endpoint.')
}
const fixturePath = fileURLToPath(new URL('../.personas/auth-fixtures.json', import.meta.url))
const cookieName = '__Secure-neon-auth.session_token'

createServer((req, res) => {
  const pathname = new URL(req.url, base).pathname
  res.setHeader('content-type', 'application/json')
  if (pathname.endsWith('/health')) return res.end(JSON.stringify({ status: 'ok' }))
  if (!pathname.endsWith('/get-session')) {
    res.statusCode = 404
    return res.end(JSON.stringify({ message: 'Fixture endpoint unavailable' }))
  }
  const cookies = new Map(
    (req.headers.cookie || '').split(';').map((part) => {
      const [key, ...value] = part.trim().split('=')
      return [key, value.join('=')]
    }),
  )
  const token = cookies.get(cookieName)
  let user
  try {
    const fixtures = JSON.parse(readFileSync(fixturePath, 'utf8'))
    if (token && /^[a-f0-9]{64}$/.test(token)) user = fixtures[token]
  } catch {
    // The seeder creates the fixture file after the services start.
  }
  if (!user) return res.end('null')
  const now = new Date().toISOString()
  res.end(
    JSON.stringify({
      user: { ...user, createdAt: now, updatedAt: now },
      session: {
        id: token,
        token,
        userId: user.id,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
    }),
  )
}).listen(Number(base.port), base.hostname, () =>
  console.log('Loopback managed-auth fixture ready'),
)
