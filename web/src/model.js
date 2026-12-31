// Pure selection: one function turns a snapshot and its events into what every
// view draws, so filters behave the same live, exploded, in replay and in Party
// Mode. Nothing here touches the DOM.
import { isBlocked } from './lib.js'

export const FREE = 0
export const RUNNING = 1
export const WARM = 2
export const ERROR = 3

export const ACTIVE_STATES = new Set(['Solving', 'Ready', 'Initialising', 'Running', 'Starting', 'Resuming', 'Snapshotting'])
const WEIGHT = { Running: 40, Starting: 38, Resuming: 38, Snapshotting: 36, Suspended: 10, Solving: 40, Ready: 24, Initialising: 18, Pending: 8, Failed: 6 }
export const TOP_CHOICES = [3, 5, 10, 25]
export const NO_FILTERS = { ns: '', pool: '', agent: '', top: 3 }

// The search text matches an agent's name or namespace, written namespace/name.
// Spaces read as hyphens, so a name as Present shows it is found too.
export const searchFor = (text) => text.trim().toLowerCase().replace(/\s+/g, '-')
export const matchesSearch = (a, needle) => !needle || `${a.namespace || ''}/${a.name}`.toLowerCase().includes(needle)

export const poolKey = (p) => `${p.namespace}/${p.name}`
export const pct = (used, capacity) => (capacity ? (100 * used) / capacity : 0)
export const pctText = (v) => `${v.toFixed(v > 0 && v < 10 ? 1 : 0)}%`

const unique = (l) => [...new Set(l)]
const cellCode = (state) => (state === 'CRASHED' || state === 'Failed' ? ERROR
  : state === 'SUSPENDED' || state === 'SUSPENDING' || state === 'Ready' || state === 'Initialising' ? WARM : RUNNING)

// One cell per slot. A live pool only says how many are used and names some of
// them, so unnamed used slots count as running.
function cellsFor(pool) {
  if (pool.cells) return pool.cells
  const capacity = pool.slots.known ? pool.slots.capacity : 0
  const cells = new Uint8Array(capacity)
  for (let i = 0; i < Math.min(capacity, pool.slots.used || 0); i++) cells[i] = pool.using[i] ? cellCode(pool.using[i].state) : RUNNING
  return cells
}

// Agents that ran a sandbox in this history but have since been deleted.
function removedAgents(snap, history) {
  const known = new Set(snap.agents.map((a) => a.name))
  return unique(history.filter((e) => e.flowType === 'substrate' && !known.has(e.actor) && !e.actor.startsWith('sandbox '))
    .map((e) => e.actor)).map((name) => {
    const p = snap.pools.find((x) => [...x.using, ...x.recent].some((s) => s.agent === name))
    return {
      namespace: history.find((e) => e.actor === name && e.atespace)?.atespace || '', name,
      pool: p ? poolKey(p) : '', state: 'Removed', lastSeen: history.findLast((e) => e.actor === name)?.ts,
    }
  })
}

export function filterOptions(snap) {
  if (!snap) return { namespaces: [], pools: [] }
  return {
    namespaces: unique([...snap.pools.map((p) => p.namespace), ...snap.agents.map((a) => a.namespace)]).filter(Boolean).sort(),
    pools: snap.pools.map(poolKey).sort(),
  }
}

export function select(snap, history, shown, filters) {
  const options = filterOptions(snap)
  // A stored choice that this data does not have (a live namespace during Party
  // Mode, say) is ignored rather than emptying the screen.
  const ns = options.namespaces.includes(filters.ns) ? filters.ns : ''
  const pool = options.pools.includes(filters.pool) ? filters.pool : ''
  const needle = searchFor(filters.agent)
  const top = filters.top || 3
  const filtered = !!(ns || pool || needle)

  const every = [...snap.agents, ...removedAgents(snap, history)]
  const agents = filtered
    ? every.filter((a) => (!ns || a.namespace === ns) && (!pool || a.pool === pool) && matchesSearch(a, needle))
    : every
  const names = new Set(agents.map((a) => a.name))
  const roster = new Map(every.map((a) => [a.name, a]))
  const keep = (e) => names.has(e.actor) || names.has(e.target) || (!pool && !needle && ns && e.atespace === ns)
  const past = filtered ? history.filter(keep) : history
  const now = filtered ? shown.filter(keep) : shown

  // Heat: how often an agent appears lately, weighted by what it is doing.
  const seen = new Map()
  past.slice(-400).forEach((e, i) => {
    for (const n of [e.actor, e.target]) seen.set(n, (seen.get(n) || 0) + 1 + i / 400)
  })
  const lit = new Set(now.flatMap((e) => [e.actor, e.target]))
  const heat = (a) => (lit.has(a.name) ? 100 : 0) + (WEIGHT[a.state] || 0) + Math.min(30, seen.get(a.name) || 0)
  const byName = new Map(agents.map((a) => [a.name, a]))
  const hottest = (list, n) => list.map((a) => [heat(a), a]).sort((x, y) => y[0] - x[0] || x[1].name.localeCompare(y[1].name)).slice(0, n).map((x) => x[1])

  const byPool = new Map()
  for (const a of agents) {
    if (!byPool.has(a.pool)) byPool.set(a.pool, [])
    byPool.get(a.pool).push(a)
  }
  const pools = snap.pools.filter((p) => (!ns || p.namespace === ns) && (!pool || poolKey(p) === pool)).map((p) => {
    const key = poolKey(p)
    const bound = byPool.get(key) || []
    // Live data: the sandboxes holding a slot say who is running. Party Mode
    // carries the state on each agent.
    const holding = p.cells ? null : unique(p.using.map((s) => s.agent).filter(Boolean))
    const running = holding
      ? holding.filter((n) => matchesSearch(roster.get(n) || { name: n, namespace: p.namespace }, needle)).map((n) => byName.get(n) || { name: n, namespace: p.namespace, pool: key, state: 'Solving' })
      : bound.filter((a) => ACTIVE_STATES.has(a.state))
    const named = hottest(running, top)
    const busy = new Set(running.map((a) => a.name))
    const past = unique(p.recent.map((s) => s.agent).filter((n) => n && !busy.has(n) && matchesSearch(roster.get(n) || { name: n, namespace: p.namespace }, needle)))
    const recent = past.slice(0, top)
    return {
      ...p, key, cells: cellsFor(p), named, recentNames: recent, recentCount: past.length,
      recentSuspended: past.every((n) => p.recent.find((s) => s.agent === n)?.state === 'SUSPENDED'), agentCount: bound.length,
      runningCount: running.length, more: Math.max(0, running.length - named.length),
    }
  })

  const capacity = pools.reduce((s, p) => s + (p.slots.known ? p.slots.capacity : 0), 0)
  const used = pools.reduce((s, p) => s + (p.slots.known ? p.slots.used : 0), 0)
  const known = pools.some((p) => p.slots.known)
  const k = snap.kpis || {}
  const scoped = !!(ns || pool || needle)
  return {
    ns, pool, needle, top, filtered: scoped, options,
    pools, agents, byName, history: past, shown: now,
    featured: hottest(agents, top * Math.max(1, pools.length)),
    stats: {
      active: scoped ? (needle ? pools.reduce((s, p) => s + p.runningCount, 0) : used) : k.activeSandboxes,
      free: known ? capacity - used : scoped ? null : k.capacityLeft,
      capacity: known ? capacity : null,
      // Counters from agentgateway and atenet-egress cover the whole cluster.
      rate: k.requestsPerMin,
      blocked: k.egressBlocked,
    },
  }
}

// Recordings made before the server named callers hold "user 1a2b3c4d".
const OLD_CALLER = /^user ([0-9a-z-]+)$/i
export const relabel = (e) => (OLD_CALLER.test(e.actor) || OLD_CALLER.test(e.identity || '')
  ? { ...e, actor: e.actor.replace(OLD_CALLER, 'OIDC client ($1)'), identity: e.identity?.replace(OLD_CALLER, 'OIDC client ($1)') } : e)

// The three gateway stages every gateway call passes through, and the policy
// categories that show a stage acted on it.
export const STAGES = ['auth', 'inject', 'guard']
export const STAGE_CATS = {
  auth: ['JWT', 'API key', 'Authorisation', 'Tool authorisation'],
  inject: ['Credential injection'],
  guard: ['Prompt guard', 'Rate limit', 'Budget'],
}
export const STAGE_NAMES = { auth: 'Auth / JWT', inject: 'Credential injection', guard: 'Guard & limits' }

// The stage that refused a blocked gateway call.
export const blockedAt = (e) => (/guard|rate.?limit|budget/i.test(`${e.detail || ''}`) ? 'guard' : 'auth')

// Where an event goes after its worker. Gateway calls always pass through all
// three stages (or stop at the one that refused them). Calls reported only from
// inside the sandbox have no gateway evidence, so no path is drawn for them.
export function route(e) {
  if (e.hop === 'runtime>run' || e.flowType === 'substrate') return { lane: 'none', nodes: [] }
  const blocked = isBlocked(e)
  const dest = e.flowType === 'a2a' ? 'a2a' : e.flowType === 'llm' ? 'llm' : 'mcp'
  if (e.hop.startsWith('runtime>')) return { lane: 'none', nodes: [dest] }
  if (e.stage === 'identity') return { lane: 'identity', nodes: [] }
  if (e.hop.startsWith('sandbox>egress')) {
    return { lane: 'egress', blocked, nodes: blocked ? ['block'] : e.external ? ['allow', 'ext'] : ['allow'] }
  }
  if (blocked) {
    const stop = blockedAt(e)
    return { lane: 'gateway', blocked, stop, nodes: STAGES.slice(0, STAGES.indexOf(stop) + 1) }
  }
  return { lane: 'gateway', blocked, dest, nodes: [...STAGES, dest] }
}

// The control-plane services an event relied on.
export function identities(e) {
  const out = []
  if (e.issuer) out.push(e.issuerType === 'signin' ? 'kc' : 'idp')
  if (e.flowType === 'cred') out.push('provider')
  return out
}

export const stations = (e) => [...identities(e), ...route(e).nodes]

// The policies attached to the route a call took, or null when the route is not
// one the snapshot lists.
function attached(e, snap) {
  if (e.flowType === 'a2a') {
    const names = snap.policies.filter((p) => e.route && p.scope?.includes('HTTPRoute/' + e.route)).map((p) => p.name)
    return names.length ? names : null
  }
  return (e.flowType === 'llm' ? snap.llmBackends : snap.mcpServers).find((t) => t.name === e.target)?.policies || null
}

// Which gateway stages left evidence on any of these calls: a verified issuer,
// a policy attached to the route that was taken, or a refusal. unknown holds the
// stages before a refusal that the records cannot settle either way.
export function evidence(events, snap) {
  const cats = new Map()
  for (const p of snap.policies || []) cats.set(p.name, [...(cats.get(p.name) || []), p.category])
  const has = (names, stage) => names.some((n) => cats.get(n)?.some((c) => STAGE_CATS[stage].includes(c)))
  const on = new Set()
  const unknown = new Set()
  for (const e of events) {
    if (route(e).lane !== 'gateway') continue
    if (e.issuer) on.add('auth')
    if (isBlocked(e)) {
      const stop = blockedAt(e)
      on.add(stop)
      if (stop !== 'guard') continue
      // The call got past authentication. It was never forwarded upstream, so
      // an attached upstream credential may or may not have been added.
      const names = attached(e, snap)
      if (!names) { unknown.add('auth'); unknown.add('inject'); continue }
      if (has(names, 'auth')) on.add('auth')
      if (has(names, 'inject')) unknown.add('inject')
      continue
    }
    const names = String(e.policy || '').split(', ')
    for (const stage of STAGES) if (has(names, stage)) on.add(stage)
  }
  return { on, unknown }
}

// How far back the held events reach, in words that stay true.
export function heldWindow(events, now = Date.now()) {
  let first = Infinity
  for (const e of events) first = Math.min(first, new Date(e.ts).getTime())
  const s = (now - first) / 1000
  if (!(s >= 0)) return 'in view'
  if (s < 3600) return `last ${Math.max(1, Math.ceil(s / 60))}m`
  if (s <= 86400) return `last ${Math.ceil(s / 3600)}h`
  return `last ${Math.ceil(s / 86400)}d`
}
