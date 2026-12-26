// Account role records how the account was created; live memberships and a
// populated personal workspace determine whether a player also has coaching
// responsibilities. An empty auto-seeded owner row is not a staff workspace.
export type AppFace = 'dashboard' | 'player'

export type AppFaceInput = {
  /** Account-level `users.role` (`'coach' | 'player'`); null when unresolved. */
  accountRole: string | null | undefined
  /** Active memberships — the `/api/me/orgs` rows (`org_auth0_id` + `role`). */
  orgs: ReadonlyArray<{ org_auth0_id: string; role: string; has_workspace_data?: boolean }>
  /** The caller's own sub — identifies the auto-seeded owner-of-self row. */
  ownSub: string | null | undefined
}

export function appFace({ accountRole, orgs, ownSub }: AppFaceInput): AppFace {
  if (accountRole !== 'player') return 'dashboard'
  const holdsStaffMembership = orgs.some(
    (o) =>
      o.role !== 'player' &&
      (o.has_workspace_data === true ||
        (o.has_workspace_data === undefined && (ownSub == null || o.org_auth0_id !== ownSub))),
  )
  return holdsStaffMembership ? 'dashboard' : 'player'
}
