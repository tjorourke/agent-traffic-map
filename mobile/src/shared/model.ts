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

/** The badge the web app's Agents panel shows. */
export type AgentState = 'running' | 'suspended' | 'idle' | 'starting' | 'pending' | 'unknown'
export type AgentEventKind = 'allowed' | 'denied' | 'bypass' | 'lifecycle'
export type CredentialState = 'injected' | 'not_injected' | 'unknown'

export interface AgentEvent {
  at: string
  kind: AgentEventKind
  title: string
  detail: string
}

export interface Agent {
  /** kagent instance the agent belongs to, when recorded. */
  kagentInstance?: string
  name: string
  namespace: string
  state: AgentState
  /** The worker pool it is bound to, as `namespace/name`. */
  pool?: string
  worker?: string
  /** Minutes since its last resume or suspend was recorded. Null when none was. */
  sinceMinutes: number | null
  requests: number
  denied: number
  bypass: number
  /** Requests over the window, oldest first. Empty when the source has none. */
  series: number[]
  /** Newest first. */
  events: AgentEvent[]
  credential?: CredentialState
  toolsUsed?: boolean | null
  egressAllowed?: boolean
  egressDenied?: boolean
  /** Path in the web app that shows this agent, relative to the server URL. */
  link?: string
}

export interface PoolWorker {
  id: string
  slots: number
  used: number
  /** Names of the agents holding a slot. Can be fewer than `used`. */
  agents: string[]
}

export interface Pool {
  id: string
  runtimeClass: string
  slots: number
  used: number
  workers: PoolWorker[]
}

/** Every agent and the worker pools: the Agents and Workers tabs. Current values only. */
export interface Fleet {
  agents: Agent[]
  pools: Pool[]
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
  /** Absent when the server is too old to send it. */
  fleet?: Fleet
}

/** A snapshot as the widgets need it: they draw no agents or pools, so those are not stored for them. */
export function forWidget(s: Snapshot): Snapshot {
  const { fleet: _fleet, ...rest } = s
  return rest
}

export const AGENT_STATE_LABEL: Record<AgentState, string> = {
  running: 'Running',
  suspended: 'Suspended',
  idle: 'Idle',
  starting: 'Starting',
  pending: 'Pending',
  unknown: 'Unknown',
}

export interface PoolTotals {
  slots: number
  used: number
  free: number
  /** 0 to 1. */
  pressure: number
}

export function poolTotals(pools: Pick<Pool, 'slots' | 'used'>[]): PoolTotals {
  const slots = pools.reduce((n, p) => n + p.slots, 0)
  const used = Math.min(slots, pools.reduce((n, p) => n + p.used, 0))
  return { slots, used, free: slots - used, pressure: slots ? used / slots : 0 }
}

/** The web dial's thresholds: red from 90% of the slots in use, amber from 75%. */
export function pressureTone(pressure: number): Health {
  return pressure >= 0.9 ? 'incident' : pressure >= 0.75 ? 'warning' : 'healthy'
}

/** A pool id is `namespace/name`. The name alone is shown unless two pools share it. */
export function poolLabel(id: string, all: Pick<Pool, 'id'>[] = []): string {
  const name = id.split('/').pop() ?? id
  return all.filter((p) => p.id.split('/').pop() === name).length > 1 ? id : name
}

/** "12 min", "3 h 5 min": how long, for "running for …". */
export function minutesText(m: number): string {
  if (m < 1) return 'less than a minute'
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`
}

export type AgentFilter = 'all' | 'running' | 'suspended' | 'idle' | 'denied' | 'bypass'
export const AGENT_FILTERS: { value: AgentFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'suspended', label: 'Suspended' },
  { value: 'idle', label: 'Idle' },
  { value: 'denied', label: 'Denied' },
  { value: 'bypass', label: 'Bypass' },
]

export function agentMatches(a: Agent, filter: AgentFilter, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (q && !a.name.toLowerCase().includes(q) && !a.namespace.toLowerCase().includes(q) && !a.kagentInstance?.toLowerCase().includes(q)) return false
  switch (filter) {
    case 'all': return true
    case 'denied': return a.denied > 0
    case 'bypass': return a.bypass > 0
    default: return a.state === filter
  }
}

export interface AgentGroup {
  namespace: string
  agents: Agent[]
  running: number
  denied: number
}

/** Agents by namespace, namespaces in name order, the busiest agent first within each. */
export function groupAgents(agents: Agent[]): AgentGroup[] {
  const by = new Map<string, AgentGroup>()
  for (const a of agents) {
    let g = by.get(a.namespace)
    if (!g) by.set(a.namespace, (g = { namespace: a.namespace, agents: [], running: 0, denied: 0 }))
    g.agents.push(a)
    g.denied += a.denied
    if (a.state === 'running') g.running++
  }
  const out = [...by.values()].sort((x, y) => x.namespace.localeCompare(y.namespace))
  for (const g of out) g.agents.sort((x, y) => y.requests - x.requests || x.name.localeCompare(y.name))
  return out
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

export interface AgentSheetFilter {
  credential: CredentialState | null
  tools: 'yes' | 'no' | null
  egress: 'allowed' | 'denied' | null
}

export const EMPTY_SHEET_FILTER: AgentSheetFilter = { credential: null, tools: null, egress: null }

export function sheetFilterCount(f: AgentSheetFilter): number {
  return (f.credential ? 1 : 0) + (f.tools ? 1 : 0) + (f.egress ? 1 : 0)
}

export function agentMatchesSheet(a: Agent, f: AgentSheetFilter): boolean {
  if (f.credential && (a.credential ?? 'unknown') !== f.credential) return false
  if (f.tools === 'yes' && a.toolsUsed !== true) return false
  if (f.tools === 'no' && a.toolsUsed !== false) return false
  if (f.egress === 'allowed' && !a.egressAllowed) return false
  if (f.egress === 'denied' && !a.egressDenied) return false
  return true
}
