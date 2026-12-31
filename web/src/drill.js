// What each KPI and component box says when it is opened: the records behind
// it, the agents to highlight and the components on the canvas. Built only from
// the events and snapshot already on screen. Names, scopes and metadata only,
// never a secret value.
import { blockedAt, route, STAGE_CATS } from './model.js'
import { HOLDS_SLOT, clock, isBlocked, num } from './lib.js'
import { ms } from './steps.js'

const egress = (blocked) => (e) => e.hop.startsWith('sandbox>egress') && isBlocked(e) === blocked
const gateway = (e) => route(e).lane === 'gateway'
const verdict = (e) => (isBlocked(e) ? '✕ Blocked' : e.verdict === 'error' ? '! Error' : e.verdict === 'info' ? '• Recorded' : '✓ Allowed')
const tone = (e) => (isBlocked(e) ? 'block' : e.verdict === 'error' ? 'warn' : 'ok')
const took = (e) => (e.latencyMs ? ms(e.latencyMs) : '–')
const reason = (e) => e.reason || e.detail || '–'
const policyNames = (snap, stage) => new Set(snap.policies.filter((p) => STAGE_CATS[stage].includes(p.category)).map((p) => p.name))
export const injected = (snap) => {
  const names = policyNames(snap, 'inject')
  return (e) => e.flowType === 'cred' || (gateway(e) && !isBlocked(e) && String(e.policy || '').split(', ').some((p) => names.has(p)))
}
export const credential = (e) => e.credential?.name || (e.flowType === 'cred' ? e.target : 'upstream credential')
const scope = (e) => e.credential?.scope || '–'
const counted = (events, key) => [...events.reduce((m, e) => m.set(key(e), (m.get(key(e)) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1])

// node is the component highlighted on the canvas; match picks its events.
const DEFS = {
  blocked: {
    title: 'Egress blocked', nodes: ['block'], match: () => egress(true),
    intro: 'Every connection atenet-egress refused. Nothing left the sandbox.',
    columns: ['Time', 'Agent', 'Target host or IP', 'Policy', 'Reason'],
    row: (e) => [clock(e.ts), e.actor, e.target, e.policy || 'egress policy', reason(e)],
  },
  requests: {
    title: 'Gateway requests', nodes: ['auth'], match: () => gateway,
    intro: 'Every call through agentgateway.',
    columns: ['Time', 'Agent', 'Destination', 'Kind', 'Latency', 'Verdict'],
    row: (e) => [clock(e.ts), e.actor, e.target, e.flowType.toUpperCase(), took(e), verdict(e)],
    chips: (list) => counted(list, (e) => e.flowType.toUpperCase()),
  },
  mcp: {
    title: 'MCP tools', nodes: ['mcp'], match: () => (e) => e.flowType === 'mcp' && !e.hop.startsWith('sandbox>'),
    intro: 'Which agent called which MCP server and tool.',
    columns: ['Time', 'Agent', 'MCP server', 'Tool', 'Latency', 'Verdict'],
    row: (e) => [clock(e.ts), e.actor, e.target, e.tool || '–', took(e), verdict(e)],
    chips: (list) => counted(list, (e) => e.target),
  },
  inject: {
    title: 'Credential injection', nodes: ['inject', 'provider'], match: injected,
    intro: 'Credentials added for an agent. Names and scopes only, never a secret value.',
    columns: ['Injected', 'Agent', 'Credential', 'Scope', 'For', 'Where'],
    row: (e) => [clock(e.ts), e.actor, credential(e), scope(e), e.flowType === 'cred' ? 'sandbox session' : e.target, e.flowType === 'cred' ? 'k8s-credential-provider' : 'agentgateway'],
  },
  provider: {
    title: 'k8s-credential-provider', nodes: ['provider'], match: () => (e) => e.flowType === 'cred',
    intro: 'Short-lived credentials issued. Names and scopes only, never a secret value.',
    columns: ['Issued', 'Agent', 'Credential', 'Scope', 'Lifetime'],
    row: (e) => [clock(e.ts), e.actor, credential(e), scope(e), e.credential?.ttl || '–'],
  },
  idp: {
    title: 'workload-issuer', nodes: ['idp'], match: () => (e) => e.issuer && e.issuerType !== 'signin',
    intro: 'Workload identities verified.',
    columns: ['Verified', 'Agent', 'Identity', 'Used for'],
    row: (e) => [clock(e.ts), e.actor, e.identity || 'sandbox workload', e.flowType === 'identity' ? 'sandbox session' : e.target],
  },
  kc: {
    title: 'sign-in-issuer', nodes: ['kc'], match: () => (e) => e.issuerType === 'signin',
    intro: 'Sign-ins verified against Keycloak.',
    columns: ['Verified', 'Agent', 'Identity', 'Used for'],
    row: (e) => [clock(e.ts), e.actor, e.identity || 'OIDC token', e.flowType === 'identity' ? 'sandbox session' : e.target],
  },
  auth: {
    title: 'Auth / JWT', nodes: ['auth'], match: () => gateway,
    intro: 'Authentication and authorisation decisions at agentgateway.',
    columns: ['Time', 'Agent', 'Destination', 'Policies', 'Verdict'],
    row: (e) => [clock(e.ts), e.actor, e.target, e.policy || '–', isBlocked(e) && blockedAt(e) === 'auth' ? `✕ ${reason(e)}` : '✓ Allowed'],
  },
  guard: {
    title: 'Guard & limits', nodes: ['guard'],
    match: (snap) => { const names = policyNames(snap, 'guard'); return (e) => gateway(e) && (isBlocked(e) ? blockedAt(e) === 'guard' : String(e.policy || '').split(', ').some((p) => names.has(p))) },
    intro: 'Prompt guard, rate limit and token budget decisions.',
    columns: ['Time', 'Agent', 'Destination', 'Outcome'],
    row: (e) => [clock(e.ts), e.actor, e.target, isBlocked(e) ? `✕ ${reason(e)}` : '✓ Within limits'],
  },
  llm: {
    title: 'LLMs', nodes: ['llm'], match: () => (e) => e.flowType === 'llm',
    intro: 'Model calls through agentgateway.',
    columns: ['Time', 'Agent', 'Model', 'Tokens', 'Latency', 'Verdict'],
    row: (e) => [clock(e.ts), e.actor, e.model || e.target, e.tokens ? num(e.tokens) : '–', took(e), verdict(e)],
    chips: (list) => counted(list, (e) => e.model || e.target),
  },
  a2a: {
    title: 'A2A agents', nodes: ['a2a'], match: () => (e) => e.flowType === 'a2a',
    intro: 'Agent to agent calls, with the callee’s lifecycle state now.',
    columns: ['Time', 'Caller', 'Callee', 'Task', 'Latency', 'Callee now'],
    row: (e, stateOf) => [clock(e.ts), e.actor, e.target, [e.method, e.task].filter(Boolean).join(' · ') || e.detail || '–', took(e), stateOf(e.target)],
    also: (e) => e.target,
  },
  allow: {
    title: 'Egress allowed', nodes: ['allow'], match: () => egress(false),
    intro: 'Connections atenet-egress let through.',
    columns: ['Time', 'Agent', 'Host', 'Policy', 'Latency'],
    row: (e) => [clock(e.ts), e.actor, e.target, e.policy || 'egress policy', took(e)],
  },
  ext: {
    title: 'External APIs', nodes: ['ext', 'allow'], match: () => (e) => route(e).nodes.includes('ext'),
    intro: 'Calls that left the cluster.',
    columns: ['Time', 'Agent', 'Host', 'Latency', 'Verdict'],
    row: (e) => [clock(e.ts), e.actor, e.target, took(e), verdict(e)],
    chips: (list) => counted(list, (e) => e.target),
  },
}

// The Egress BLOCKED box opens the same list as the KPI, under its own name.
DEFS.block = { ...DEFS.blocked, title: 'Egress blocked' }

// What an opened record shows beyond its columns.
const extra = (e) => [['Tool', e.tool], ['Detail', e.detail], ['Policy', e.policy], ['Auth', e.auth], ['Identity', e.identity], ['Trace', e.traceId]]
  .filter(([, v]) => v)

function slotsDrill(id, snap, agents) {
  const holders = agents.filter((a) => HOLDS_SLOT.has(a.state) || (!snap.party && a.sandboxes))
  const names = new Set(holders.map((a) => a.name))
  if (id === 'active') {
    return {
      id, title: 'Active sandboxes', intro: 'The actors holding a worker slot now.', nodes: ['substrate'], agents: names, events: [],
      columns: ['Agent', 'State', 'Worker pool'],
      total: holders.length, rows: holders.map((a) => ({ key: a.name, agent: a.name, cells: [a.name, a.state, a.pool || '–'] })),
    }
  }
  return {
    id, title: 'Sandbox slots free', intro: 'Capacity on each worker pool.', nodes: ['substrate'], agents: names, events: [],
    columns: ['Worker pool', 'Capacity', 'In use', 'Free'],
    rows: snap.pools.map((p) => ({
      key: `${p.namespace}/${p.name}`, cells: [`${p.namespace}/${p.name}`,
        p.slots.known ? num(p.slots.capacity) : '–', p.slots.known ? num(p.slots.used) : '–', p.slots.known ? num(p.slots.free) : '–'],
    })),
  }
}

export default function buildDrill(sel, { events, snap, agents, stateOf }) {
  if (!sel) return null
  if (sel.id === 'active' || sel.id === 'free') return slotsDrill(sel.id, snap, agents)
  const def = DEFS[sel.id]
  if (!def) return null
  const match = def.match(snap)
  const list = events.filter((e) => match(e) && (!sel.name || e.target === sel.name)).reverse()
  const names = new Set(list.flatMap((e) => [e.actor, ...(def.also ? [def.also(e)] : [])]))
  return {
    view: sel.view,
    id: sel.id, title: sel.name ? `${def.title}: ${sel.name}` : def.title, intro: def.intro, nodes: def.nodes, columns: def.columns, agents: names, events: list,
    callees: def.also ? new Set(list.map(def.also)) : null, total: list.length,
    chips: def.chips?.(list),
    find: sel.find,
    rows: list.map((e) => ({ key: e.id, agent: e.actor, tone: tone(e), cells: def.row(e, stateOf), extra: extra(e).filter(([k]) => !def.columns.includes(k)) })),
  }
}
