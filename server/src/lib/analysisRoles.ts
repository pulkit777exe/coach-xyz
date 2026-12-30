// Mirrors engine/core/sports.py ROLE_PROFILES. Labels describe the chosen purpose.
export const ANALYSIS_ROLES = {
  football: {
    attacker: 'Attacker',
    midfielder: 'Midfielder',
    defender: 'Defender',
    goalkeeper: 'Goalkeeper',
    off_ball: 'Off-ball player',
  },
  basketball: {
    ball_handler: 'Ball handler',
    shooter: 'Shooter',
    defender: 'Defender',
    off_ball: 'Off-ball player',
    rebounder: 'Rebounder',
  },
  cricket: {
    batter: 'Batter',
    fast_bowler: 'Fast bowler',
    spin_bowler: 'Spin bowler',
    fielder: 'Fielder',
    catcher: 'Catcher',
    wicketkeeper: 'Wicketkeeper',
  },
  tennis: {
    server: 'Server',
    receiver: 'Receiver',
    baseline: 'Baseline player',
    net_player: 'Net player',
  },
  baseball: {
    batter: 'Batter',
    pitcher: 'Pitcher',
    fielder: 'Fielder',
    catcher: 'Catcher',
  },
  hockey: {
    attacker: 'Attacker',
    defender: 'Defender',
    goalkeeper: 'Goalkeeper',
  },
} as const

export function validAnalysisSelection(sport: unknown, role: unknown): boolean {
  if (sport === null || sport === undefined || sport === '')
    return role === null || role === undefined || role === ''
  if (typeof sport !== 'string' || !Object.hasOwn(ANALYSIS_ROLES, sport)) return false
  if (role === null || role === undefined || role === '') return true
  return (
    typeof role === 'string' &&
    Object.hasOwn(ANALYSIS_ROLES[sport as keyof typeof ANALYSIS_ROLES], role)
  )
}
