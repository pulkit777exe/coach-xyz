'use client'

import { ANALYSIS_ROLES, roleOptions, type AnalysisSelection } from '@/lib/analysisRoles'

export default function AnalysisRolePicker({
  selection,
  onChange,
}: {
  selection: AnalysisSelection
  onChange: (value: AnalysisSelection) => void
}) {
  const sport = selection.sport ?? ''
  const roles = roleOptions(sport)
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1 text-body font-medium">
        Sport
        <select
          className="block w-full rounded-md border border-border bg-card px-3 py-2 text-body capitalize"
          value={sport}
          onChange={(event) => onChange({ sport: event.target.value || undefined })}
        >
          <option value="">Auto-detect sport</option>
          {Object.keys(ANALYSIS_ROLES).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-body font-medium">
        Analysis focus
        <select
          className="block w-full rounded-md border border-border bg-card px-3 py-2 text-body"
          disabled={!roles.length}
          value={selection.analysis_role ?? ''}
          onChange={(event) => onChange({ sport, analysis_role: event.target.value || undefined })}
        >
          <option value="">General technique</option>
          {roles.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
