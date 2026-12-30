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

export type AnalysisSelection = { sport?: string; analysis_role?: string }
export function roleOptions(sport: string): [string, string][] {
  return Object.hasOwn(ANALYSIS_ROLES, sport)
    ? Object.entries(ANALYSIS_ROLES[sport as keyof typeof ANALYSIS_ROLES])
    : []
}
