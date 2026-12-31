// Sample snapshots: the app's demo mode, and what a widget shows before it has
// been given anything. One JSON file feeds the app, the Android widgets and
// (copied by scripts/sync-samples.mjs) the iOS widgets.
import raw from './samples.json'
import type { Health, Snapshot } from './model'

export const STATES: Health[] = ['healthy', 'warning', 'incident']

type Raw = Omit<Snapshot, 'generatedAt' | 'mode' | 'cursor' | 'alerts'> & { alerts: (Omit<Snapshot['alerts'][number], 'at' | 'seq'> & { minutesAgo?: number })[] }

export function sample(state: Health, now = Date.now()): Snapshot {
  const s = raw[state] as unknown as Raw
  const alerts = s.alerts.map((a, i) => ({ ...a, seq: s.alerts.length - i, at: new Date(now - (a.minutesAgo ?? 0) * 60000).toISOString() }))
  return { ...s, mode: 'sample', generatedAt: new Date(now).toISOString(), alerts, cursor: alerts.length }
}
