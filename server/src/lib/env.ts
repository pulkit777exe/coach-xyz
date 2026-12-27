// ── Numeric environment settings ────────────────────────────────────────────
// One clamped reader for every numeric env knob. `Number('')` is 0 and
// `parseInt('abc')` is NaN, and comparisons against NaN are always false —
// which silently disables limits. Never read a numeric env var directly.

export const boundedInt = (
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.floor(value), min), max)
}

export const envInt = (
  name: string,
  fallback: number,
  min: number,
  max: number,
  source: NodeJS.ProcessEnv = process.env,
): number => {
  return boundedInt(source[name], fallback, min, max)
}
