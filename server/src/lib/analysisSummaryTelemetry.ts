export type DrillCardTelemetry = {
  count: number
  validCount: number
  invalidCount: number
  hasStructuredFields: boolean
  fallbackLikely: boolean
  issues: string[]
}

const OPTIONAL_FIELDS = ['why', 'cue', 'reps', 'success_criteria'] as const

const empty = (): DrillCardTelemetry => ({
  count: 0,
  validCount: 0,
  invalidCount: 0,
  hasStructuredFields: false,
  fallbackLikely: false,
  issues: [],
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasStructuredValue = (card: Record<string, unknown>): boolean =>
  OPTIONAL_FIELDS.some((field) => {
    const value = card[field]
    return typeof value === 'string' && value.trim().length > 0
  })

export const inspectDrillCards = (summary: unknown): DrillCardTelemetry => {
  try {
    if (!isRecord(summary)) return empty()

    const rawCards = summary.drill_cards
    if (rawCards === undefined) return empty()

    if (!Array.isArray(rawCards)) {
      return {
        ...empty(),
        issues: ['drill_cards must be a list'],
      }
    }

    const issues: string[] = []
    let validCount = 0
    let invalidCount = 0
    let hasStructuredFields = false

    rawCards.forEach((card, i) => {
      if (!isRecord(card)) {
        invalidCount += 1
        issues.push(`drill_cards[${i}] must be an object`)
        return
      }

      let valid = true
      const title = card.title
      if (typeof title !== 'string' || title.trim().length === 0) {
        valid = false
        issues.push(`drill_cards[${i}].title must be a non-empty string`)
      }

      for (const field of OPTIONAL_FIELDS) {
        if (field in card && card[field] !== undefined) {
          const value = card[field]
          if (typeof value !== 'string' && value !== null) {
            valid = false
            issues.push(`drill_cards[${i}].${field} must be a string or null`)
          }
        }
      }

      if (hasStructuredValue(card)) hasStructuredFields = true
      if (valid) validCount += 1
      else invalidCount += 1
    })

    const priorityDrill =
      typeof summary.priority_drill === 'string' ? summary.priority_drill.trim() : ''
    const firstCard = rawCards[0]
    const fallbackLikely =
      rawCards.length === 1 &&
      isRecord(firstCard) &&
      typeof firstCard.title === 'string' &&
      firstCard.title.trim().length > 0 &&
      priorityDrill.length > 0 &&
      firstCard.title.trim().toLowerCase() === priorityDrill.toLowerCase() &&
      OPTIONAL_FIELDS.every((field) => {
        const value = firstCard[field]
        return (
          value === undefined ||
          value === null ||
          (typeof value === 'string' && value.trim().length === 0)
        )
      })

    return {
      count: rawCards.length,
      validCount,
      invalidCount,
      hasStructuredFields,
      fallbackLikely,
      issues,
    }
  } catch {
    return empty()
  }
}
