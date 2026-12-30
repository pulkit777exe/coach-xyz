'use client'

import { usePreferences, type ThemeChoice } from '@/lib/preferences'

export default function ThemeToggle() {
  const { prefs, setTheme } = usePreferences()

  return (
    <select
      aria-label="Appearance theme"
      value={prefs.theme}
      onChange={(event) => setTheme(event.target.value as ThemeChoice)}
      className="h-8 rounded-md border border-border bg-background px-2 text-meta text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  )
}
