import { createHash } from 'node:crypto'

// ── Release feature flags ────────────────────────────────────────────────────
// Small, dependency-free flag evaluator for staged rollouts and kill switches.
// Configuration is server-owned (env JSON) so a browser cannot opt itself into
// a flag. Evaluation fails closed: malformed configuration disables flags and
// percentage rollouts without a subject evaluate to false.

export const KNOWN_FEATURE_FLAGS = [
  'analysis.compare_beta',
  'reports.ai_v2',
  'notifications.outbox_v2',
] as const

export type FeatureFlagName = (typeof KNOWN_FEATURE_FLAGS)[number]

export type FeatureFlagRule = {
  enabled?: boolean
  /** Percentage (0-100) of subjects in the rollout. */
  rollout?: number
  /** Explicit subject allowlist (for internal testers / canaries). */
  allow?: string[]
}

export type FeatureFlagConfig = Partial<Record<FeatureFlagName, boolean | FeatureFlagRule>>

function parseConfig(raw: string | undefined): FeatureFlagConfig {
  if (!raw || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const config: FeatureFlagConfig = {}
    for (const name of KNOWN_FEATURE_FLAGS) {
      const value = (parsed as Record<string, unknown>)[name]
      if (typeof value === 'boolean') {
        config[name] = value
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const row = value as Record<string, unknown>
        // A malformed rollout must never turn an intended canary into a full release.
        if (
          ('enabled' in row && typeof row.enabled !== 'boolean') ||
          ('rollout' in row &&
            (typeof row.rollout !== 'number' ||
              !Number.isFinite(row.rollout) ||
              row.rollout < 0 ||
              row.rollout > 100)) ||
          ('allow' in row &&
            (!Array.isArray(row.allow) || row.allow.some((item) => typeof item !== 'string')))
        )
          continue
        const rule: FeatureFlagRule = {}
        if (typeof row.enabled === 'boolean') rule.enabled = row.enabled
        if (typeof row.rollout === 'number' && Number.isFinite(row.rollout)) {
          rule.rollout = Math.max(0, Math.min(100, row.rollout))
        }
        if (Array.isArray(row.allow)) {
          rule.allow = row.allow.filter((item): item is string => typeof item === 'string')
        }
        config[name] = rule
      }
    }
    return config
  } catch {
    return {}
  }
}

/** Deterministic bucket ticket in [0, 1) for a flag + subject. */
export function rolloutTicket(flag: string, subject: string): number {
  const digest = createHash('sha256').update(`${flag}:${subject}`).digest()
  return digest.readUInt32BE(0) / 0x1_0000_0000
}

export function evaluateFeatureFlag(
  flag: FeatureFlagName,
  rule: boolean | FeatureFlagRule | undefined,
  subject: string | null | undefined,
): boolean {
  if (rule === undefined) return false
  if (rule === true) return true
  if (rule === false) return false
  if (rule.enabled === false) return false
  if (subject && rule.allow?.includes(subject)) return true
  const rollout = rule.rollout
  if (rollout === undefined) return rule.enabled === true
  if (!subject || !Number.isFinite(rollout) || rollout < 0 || rollout > 100) return false
  if (rollout >= 100) return true
  if (rollout <= 0) return false
  return rolloutTicket(flag, subject) < rollout / 100
}

export function evaluateFeatureFlags(
  subject: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): Record<FeatureFlagName, boolean> {
  const result = {} as Record<FeatureFlagName, boolean>
  const disabled = env.FEATURE_FLAGS_DISABLED === '1' || env.FEATURE_FLAGS_DISABLED === 'true'
  const config = disabled ? {} : parseConfig(env.FEATURE_FLAGS)
  for (const flag of KNOWN_FEATURE_FLAGS) {
    result[flag] = disabled ? false : evaluateFeatureFlag(flag, config[flag], subject)
  }
  return result
}
