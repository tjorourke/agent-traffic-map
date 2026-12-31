// Sample snapshots for the mockup stage. One JSON file feeds the app, the
// Android widgets and (copied by scripts/sync-samples.mjs) the iOS widgets.
import raw from './samples.json'
import type { Health, Snapshot } from './model'

export const STATES: Health[] = ['healthy', 'warning', 'incident']

export function sample(state: Health, now = Date.now()): Snapshot {
  const s = raw[state] as unknown as Omit<Snapshot, 'generatedAt'>
  return {
    ...s,
    generatedAt: new Date(now).toISOString(),
    alerts: s.alerts.map((a) => ({ ...a, at: new Date(now - (a.minutesAgo ?? 0) * 60000).toISOString() })),
  }
}
