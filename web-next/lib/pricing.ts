export const STARTER_PLAN = {
  name: 'Starter',
  maxAthletes: 5,
  analysesPerMonth: 10,
  sports: 1,
} as const

export const STARTER_PLAN_SUMMARY = `Free for up to ${STARTER_PLAN.maxAthletes} athletes. No credit card required.`

export const STARTER_PLAN_FEATURES = [
  `Up to ${STARTER_PLAN.maxAthletes} athletes`,
  `${STARTER_PLAN.analysesPerMonth} analyses / month`,
  `${STARTER_PLAN.sports} sport`,
  'Community support',
] as const
