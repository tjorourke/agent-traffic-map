import { useEffect, useState } from 'react'

export const FLOWS = {
  substrate: 'Substrate',
  a2a: 'A2A',
  mcp: 'MCP',
  llm: 'LLM',
  cred: 'Credential',
  identity: 'Identity',
  egress_allow: 'Egress allow',
  egress_block: 'Egress block',
}

export const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-GB', { hour12: false }) : '')

export function ago(ts, now = Date.now()) {
  const t = new Date(ts).getTime()
  if (!ts || !(t > 0)) return 'never'
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export const num = (n) => (n === null || n === undefined ? '–' : Math.round(n).toLocaleString('en-GB'))

// The presentation name of an agent or tool. The Kubernetes name is unchanged
// and the inspector always shows it.
const ACRONYMS = new Set(['mcp', 'api', 'erp', 'ap', 'fx', 'kyc', 'aml', 'llm', 'ai', 'k8s'])
export const friendly = (name, on) => (on && !name.includes('.')
  ? name.replace(/^(bot|showcase|mcp)-/, '').split('-').map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ') : name)

// An admin's writes carry the session's CSRF token. Signed out there is none, and
// the server says what is missing.
const csrf = () => fetch('/api/auth/me', { cache: 'no-store' }).then((r) => r.json()).then((me) => (me.csrf ? { 'X-CSRF-Token': me.csrf } : {})).catch(() => ({}))

export async function api(path, body, signal) {
  const res = await fetch(path, body === undefined ? { signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...await csrf() }, body: JSON.stringify(body), signal,
  })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json
}

export function useTick(ms) {
  const [n, setN] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setN((x) => x + 1), ms)
    return () => clearInterval(t)
  }, [ms])
  return n
}

export const isBlocked = (e) => e.verdict === 'block'

// Background MCP discovery and keepalive: allowed calls that ran no tool.
const NOISE = /^(tools\/list|prompts\/list|resources(\/templates)?\/list|server\/discover|subscriptions\/listen|initialize|notifications\/initialized|ping)\b/
export const isNoise = (e) => e.flowType === 'mcp' && e.verdict === 'allow' && !e.tool && NOISE.test(e.detail || '')

// The flow toggle an event belongs to. A denied credential injection counts as
// a blocked egress; the credential switch only removes its credential hop.
export function flowKeys(e) {
  if (e.hop.startsWith('sandbox>egress')) {
    return [isBlocked(e) ? 'egress_block' : 'egress_allow']
  }
  // Identity checks share the credentials and identity switch.
  return [e.flowType === 'identity' ? 'cred' : e.flowType]
}

// A Substrate step is a lifecycle change, not an allow or block decision, so it
// shows the state the actor is left in. The names follow ateapi's ACTOR_STATE_*.
const LIFECYCLE = {
  starting: '◌ Starting', resuming: '⟲ Resuming from snapshot', snapshotting: '◉ Snapshotting',
  suspended: '❚❚ Suspended · snapshot saved', resumed: '▶ Running · resumed', created: '• Suspended · created',
  deleted: '• Deleted', triggered: '⟲ Resume triggered', event: '• Sandbox event',
}

// The six Substrate lifecycle states the views draw. The names a source uses
// (kagent agent states, ateapi ACTOR_STATE_*) are folded into them.
export const LIFE = {
  Starting: '◌', Running: '▶', Snapshotting: '◉', Suspended: '❚❚', Resuming: '⟲', Idle: '○',
}
const FOLD = {
  Pending: 'Starting', Initialising: 'Starting', Solving: 'Running', Ready: 'Idle', Removed: 'Idle',
  SUSPENDING: 'Snapshotting', SUSPENDED: 'Suspended', RESUMING: 'Resuming', RUNNING: 'Running',
}
export const lifeOf = (state) => (LIFE[state] ? state : FOLD[state] || (state === 'Failed' || state === 'CRASHED' ? 'Failed' : 'Idle'))
export const HOLDS_SLOT = new Set(['Starting', 'Resuming', 'Running', 'Snapshotting'])

// A live agent's state: what its sandbox says wins over the agent record.
export function agentLife(agent, pools = []) {
  if (agent.story) return agent.state
  const of = (list) => pools.flatMap((p) => p[list] || []).find((s) => s.agent === agent.name)?.state
  const held = of('using')
  if (held) return lifeOf(held === 'UNKNOWN' ? 'RUNNING' : held)
  const own = lifeOf(agent.state)
  return own === 'Idle' && of('recent') === 'SUSPENDED' ? 'Suspended' : own
}

export function lifecycle(e) {
  if (!e || (e.stage !== 'substrate' && e.flowType !== 'substrate') || e.verdict === 'block' || e.verdict === 'error') return ''
  const detail = e.detail || ''
  return LIFECYCLE[e.lifecycle || (/resume triggered/.test(detail) ? 'triggered'
    : /sandbox (suspended|resumed|created|deleted)$/.exec(detail)?.[1] || 'event')]
}

// The traffic an event is, or '' for a lifecycle step.
export const isTraffic = (e) => e.hop !== 'runtime>run' && e.flowType !== 'substrate' && e.stage !== 'substrate' && !e.hop.startsWith('runtime>')

export const secondsSince = (from, to) => {
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000))
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} m ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`
}

export const visible = (e, off) => flowKeys(e).every((k) => !off.has(k))

// The whole-trace panel belongs to the main page. Inside its frame, ask it to open; standing alone, open it in a new tab.
export function openWholeTrace(trace, span) {
  if (!trace && !span) return
  if (window.parent !== window) return window.parent.postMessage({ type: 'afui:wholetrace', trace: trace || '', span: span || '' }, window.location.origin)
  const q = new URLSearchParams()
  if (trace) q.set('trace', trace)
  if (span) q.set('span', span)
  window.open(`/?${q}`, '_blank', 'noopener')
}
