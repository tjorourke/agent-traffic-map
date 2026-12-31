// The status model the phone app and both widgets read. Plain TypeScript with no
// React Native imports, so the web UI can share it.

export type Health = 'healthy' | 'warning' | 'incident'
export type AlertKind = 'denied' | 'bypass' | 'budget' | 'gateway'

export interface Counts {
  denied: number
  bypass: number
  budgetHits: number
  gatewaysDown: number
  gatewaysTotal: number
  agents: number
  calls: number
}

export interface Alert {
  id: string
  /** ISO time. Sample data carries minutesAgo and is given a time when loaded. */
  at: string
  minutesAgo?: number
  severity: Exclude<Health, 'healthy'>
  kind: AlertKind
  resolved?: boolean
  title: string
  reason: string
  agent: string
  namespace: string
  gateway: string
  target?: string
  policy?: string
}

export interface Snapshot {
  health: Health
  reason: string
  /** The reason in a few words, for the small widget and the Lock Screen. */
  short: string
  windowMinutes: number
  generatedAt: string
  counts: Counts
  alerts: Alert[]
}

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: 'All healthy',
  warning: 'Warning',
  incident: 'Incident',
}

export const KIND_LABEL: Record<AlertKind, string> = {
  denied: 'Denied',
  bypass: 'Bypass',
  budget: 'Budget',
  gateway: 'Gateway',
}

export interface Metric {
  key: 'denied' | 'bypass' | 'budgetHits' | 'gatewaysDown'
  label: string
  value: number
  /** What a non-zero value means for the overall state. */
  tone: Exclude<Health, 'healthy'>
}

export function metrics(c: Counts): Metric[] {
  return [
    { key: 'denied', label: 'Denied', value: c.denied, tone: 'warning' },
    { key: 'bypass', label: 'Bypass', value: c.bypass, tone: 'incident' },
    { key: 'budgetHits', label: 'Budget hits', value: c.budgetHits, tone: 'warning' },
    { key: 'gatewaysDown', label: 'Gateways down', value: c.gatewaysDown, tone: 'incident' },
  ]
}

export function lastAlert(s: Snapshot): Alert | undefined {
  return s.alerts.find((a) => !a.resolved) ?? s.alerts[0]
}

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000))
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`
}

/** Where an alert opens in the web app. The server URL comes from settings. */
export function webLink(serverUrl: string, a: Alert): string {
  const base = serverUrl.replace(/\/+$/, '')
  return `${base}/?namespace=${encodeURIComponent(a.namespace)}&agent=${encodeURIComponent(a.agent)}`
}

/** Clock time, for widgets: unlike "2 min ago" it is still true when the widget is next looked at. */
export function clock(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
