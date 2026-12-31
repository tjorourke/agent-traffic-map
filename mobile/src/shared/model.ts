// The status model the phone app and both widgets read. Plain TypeScript with no
// React Native imports, so the web UI can share it.

export type Health = 'healthy' | 'warning' | 'incident'
export type AlertKind = 'denied' | 'bypass' | 'budget' | 'gateway' | 'agent'
/** Where the figures come from. `sample` is the app's own sample data and `demo` its scripted story: no server was asked. */
export type Mode = 'live' | 'simulated' | 'replay' | 'sample' | 'demo'

export interface Counts {
  denied: number
  bypass: number
  budgetHits: number
  gatewaysDown: number
  gatewaysTotal: number
  agentsWithErrors: number
  agents: number
  calls: number
}

/** The last minute, which is what the traffic animation shows. Zero means idle: nothing moves. */
export interface Traffic {
  callsLastMinute: number
  deniedLastMinute: number
}

export interface Alert {
  id: string
  /** The server's outbox number. It only goes up, so "new" means "above the last one seen". */
  seq: number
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
  /** Path in the web app that shows this alert's agent, relative to the server URL. */
  link?: string
}

export interface Snapshot {
  mode: Mode
  health: Health
  reason: string
  /** The reason in a few words, for the small widget and the Lock Screen. */
  short: string
  windowMinutes: number
  generatedAt: string
  counts: Counts
  traffic: Traffic
  alerts: Alert[]
  /** Highest outbox number the server has issued. */
  cursor: number
}

export const HEALTH_LABEL: Record<Health, string> = {
  healthy: 'All healthy',
  warning: 'Warning',
  incident: 'Incident',
}

export const MODE_LABEL: Record<Mode, string> = {
  live: 'Live',
  simulated: 'Simulated',
  replay: 'Replay',
  sample: 'Sample data',
  demo: 'Demo',
}

const KIND: Record<AlertKind, string> = {
  denied: 'Denied',
  bypass: 'Bypass',
  budget: 'Budget',
  gateway: 'Gateway',
  agent: 'Agent',
}

/** A kind this build has not heard of still gets a readable label. */
export const kindLabel = (k: string): string => KIND[k as AlertKind] ?? 'Alert'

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
  // The open alert that explains the state: an incident before a warning, the newest of each.
  return s.alerts.find((a) => !a.resolved && a.severity === 'incident') ?? s.alerts.find((a) => !a.resolved) ?? s.alerts[0]
}

export function ago(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000))
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`
}

/**
 * Where an alert opens in the web app. The server says which path; only a path
 * is accepted, so a reply can never send the phone to another site.
 */
export function webLink(serverUrl: string, a?: Pick<Alert, 'link'>): string {
  const base = serverUrl.trim().replace(/\/+$/, '')
  const path = a?.link && /^\/(?!\/)/.test(a.link) ? a.link : '/'
  return base + path
}

/** Clock time, for widgets: unlike "2 min ago" it is still true when the widget is next looked at. */
export function clock(iso: string): string {
  const d = new Date(iso)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
