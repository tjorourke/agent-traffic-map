// The client for GET /api/status. Plain TypeScript: the app, the background task
// and the Android widget task all call it, and so can the web UI.
import type { Alert, AlertKind, Health, Mode, Snapshot } from './model'

/** The reply, as the server sends it. */
export interface StatusResponse {
  mode: string
  state: string
  reason: string
  short?: string
  reasons?: { severity: string; kind: string; text: string; count?: number }[]
  windowMinutes?: number
  generatedAt?: string
  counts?: Partial<Record<keyof Snapshot['counts'], number>>
  traffic?: Partial<Snapshot['traffic']>
  alerts?: Partial<Alert>[]
  cursor?: number
}

export type StatusErrorKind = 'config' | 'unauthorized' | 'network' | 'server' | 'invalid'

export class StatusError extends Error {
  constructor(public kind: StatusErrorKind, message: string) {
    super(message)
    this.name = 'StatusError'
  }
}

/** What to tell the person, in the app's words rather than the network stack's. */
export const ERROR_TEXT: Record<StatusErrorKind, string> = {
  config: 'Add the server URL and token in Settings.',
  unauthorized: 'The server refused the token. Check it in Settings.',
  network: 'Could not reach the server.',
  server: 'The server answered with an error.',
  invalid: 'The server answered, but not with a status. Check the URL.',
}

/** A typed address becomes a base URL: no trailing slash, https unless a scheme was given. */
export function baseUrl(input: string): string {
  const s = input.trim().replace(/\/+$/, '')
  if (!s) return ''
  return /^https?:\/\//i.test(s) ? s : `https://${s}`
}

/** True when the token would cross a network in the clear. A loopback address never leaves the device. */
export function sendsTokenInClear(input: string): boolean {
  const u = baseUrl(input)
  return /^http:\/\//i.test(u) && !isLocal(u)
}

/** This device, or the host machine as an Android emulator sees it. */
export function isLocal(input: string): boolean {
  const host = baseUrl(input).replace(/^https?:\/\//i, '').replace(/[:/].*$/, '').toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '10.0.2.2'
}

export interface StatusQuery {
  windowMinutes?: number
  alerts?: number
  since?: number
}

export function statusUrl(serverUrl: string, q: StatusQuery = {}): string {
  const params: string[] = []
  if (q.windowMinutes) params.push(`window=${q.windowMinutes}`)
  if (q.alerts) params.push(`alerts=${q.alerts}`)
  if (q.since !== undefined) params.push(`since=${q.since}`)
  return `${baseUrl(serverUrl)}/api/status${params.length ? `?${params.join('&')}` : ''}`
}

type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>

export interface Connection {
  serverUrl: string
  token: string
}

export async function fetchStatus(
  c: Connection,
  opts: StatusQuery & { fetch?: Fetch; timeoutMs?: number } = {},
): Promise<Snapshot> {
  if (!baseUrl(c.serverUrl) || !c.token.trim()) throw new StatusError('config', ERROR_TEXT.config)
  const doFetch = opts.fetch ?? (globalThis.fetch as unknown as Fetch)
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), opts.timeoutMs ?? 10000)
  let res: Awaited<ReturnType<Fetch>>
  try {
    res = await doFetch(statusUrl(c.serverUrl, opts), {
      headers: { Authorization: `Bearer ${c.token.trim()}`, Accept: 'application/json' },
      signal: abort.signal,
    })
  } catch {
    throw new StatusError('network', ERROR_TEXT.network)
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 401 || res.status === 403) throw new StatusError('unauthorized', ERROR_TEXT.unauthorized)
  if (res.status < 200 || res.status > 299) throw new StatusError('server', `${ERROR_TEXT.server} (${res.status})`)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new StatusError('invalid', ERROR_TEXT.invalid)
  }
  return toSnapshot(body as StatusResponse)
}

const HEALTHS: Health[] = ['healthy', 'warning', 'incident']
const MODES: Mode[] = ['live', 'simulated', 'replay']
const KINDS: AlertKind[] = ['denied', 'bypass', 'budget', 'gateway', 'agent']
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * The server's reply as the app's snapshot. The overall state must be one the
 * app knows; anything else missing is filled with a quiet default, so an older
 * or newer server still draws.
 */
export function toSnapshot(r: StatusResponse, now = Date.now()): Snapshot {
  if (!r || typeof r !== 'object' || !HEALTHS.includes(r.state as Health)) {
    throw new StatusError('invalid', ERROR_TEXT.invalid)
  }
  const health = r.state as Health
  const c = r.counts ?? {}
  const alerts = (Array.isArray(r.alerts) ? r.alerts : [])
    // The server also logs each change of overall state. The alert that caused it is in the list too, so those are left out.
    .filter((a) => a && text(a.id) && text(a.title) && (a.kind as string) !== 'state')
    .map((a): Alert => ({
      id: text(a.id),
      seq: num(a.seq),
      at: text(a.at) || new Date(now).toISOString(),
      // An alert is never "healthy". An unknown severity is shown as the milder one.
      severity: a.severity === 'incident' ? 'incident' : 'warning',
      kind: KINDS.includes(a.kind as AlertKind) ? (a.kind as AlertKind) : 'agent',
      resolved: a.resolved === true,
      title: text(a.title),
      reason: text(a.reason),
      agent: text(a.agent),
      namespace: text(a.namespace),
      gateway: text(a.gateway),
      target: text(a.target) || undefined,
      policy: text(a.policy) || undefined,
      link: text(a.link) || undefined,
    }))
  const reason = text(r.reason) || (health === 'healthy' ? 'All traffic is going through the gateway' : 'See the alerts')
  return {
    mode: MODES.includes(r.mode as Mode) ? (r.mode as Mode) : 'live',
    health,
    reason,
    short: text(r.short) || reason,
    windowMinutes: num(r.windowMinutes) || 60,
    generatedAt: text(r.generatedAt) || new Date(now).toISOString(),
    counts: {
      denied: num(c.denied), bypass: num(c.bypass), budgetHits: num(c.budgetHits),
      gatewaysDown: num(c.gatewaysDown), gatewaysTotal: num(c.gatewaysTotal),
      agentsWithErrors: num(c.agentsWithErrors), agents: num(c.agents), calls: num(c.calls),
    },
    traffic: { callsLastMinute: num(r.traffic?.callsLastMinute), deniedLastMinute: num(r.traffic?.deniedLastMinute) },
    alerts,
    cursor: Math.max(num(r.cursor), ...alerts.map((a) => a.seq), 0),
  }
}
