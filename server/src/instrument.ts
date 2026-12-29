import * as Sentry from '@sentry/node'
import { envString } from './lib/env'

const nodeEnv = envString('NODE_ENV', 'development')

Sentry.init({
  dsn: envString('SENTRY_DSN') || undefined,
  environment: nodeEnv,
  tracesSampleRate: nodeEnv === 'development' ? 1.0 : 0.1,
  enableLogs: true,
  sendDefaultPii: false,
})
