// The Part 7 hardening checks and the credential posture, worked out from the
// events and snapshot already on screen. Each finding says why, at one of four
// levels: fail (a control is missing or bypassed), warn (the gateway key is in
// the agent's environment), held (a control stopped it) and seen (worth a look).
import { route } from './model.js'
import { isBlocked, isNoise, isTraffic } from './lib.js'
import { injected, credential } from './drill.js'
import { destOf } from './flow.js'

export const CHECKS = [
  { id: 'bypass', short: 'Gateway bypass', label: 'Gateway bypass', about: 'Calls to a model, MCP server or external destination that left the sandbox without going through agentgateway, so no JWT check, tool rule, prompt guard or budget applied.' },
  { id: 'mcpjwt', short: 'No JWT', label: 'MCP without JWT', about: 'MCP calls made with an API key, or with no jwt.sub.' },
  { id: 'tools', short: 'MCP tool rules', label: 'Unrestricted / denied MCP tools', about: 'MCP calls on a route with no tool rules, and calls the tool rules refused.' },
  { id: 'guard', short: 'Guard / limits', label: 'No prompt guard / hit limits', about: 'Model calls with no agw.ai.guardrails pass, guard rejections, and rate or budget limits hit.' },
  { id: 'egress', short: 'Direct egress', label: 'Direct egress (bypassing gateway)', about: 'atenet-egress connections that skip agentgateway, allowed or blocked. The map excludes recognised gateway and internal service traffic.' },
  { id: 'key', short: 'Gateway key in agent environment', label: 'Gateway key in agent environment', about: "Each agent's ModelConfig mounts agentgateway's key as OPENAI_API_KEY in the pod. It is the gateway key, not the model provider key." },
  { id: 'upstream', short: 'Upstream secrets in MCP servers', label: 'Upstream secret in MCP server', about: 'MCP server pods that hold the secret for the service behind them.' },
  { id: 'creds', short: 'Other keys and workload ID', label: 'Other keys and missing workload ID', about: 'Agents with a key other than the gateway key, or with no workload-issuer identity or injected credential.' },
]
export const GATEWAY_KEY_NOTE = CHECKS.find((c) => c.id === 'key').about
export const serverName = (pod) => pod.replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, '')
// The route an MCP server pod answers on: "github-live-mcp" the pod is
// "mcp-github-live" the route.
export const serverFor = (snap, pod) => snap.mcpServers.map((s) => s.name).find((n) => n === `mcp-${serverName(pod).replace(/-mcp$/, '')}`)

// The agents with agentgateway's key in their environment, out of all of them.
export function gatewayKeyCount(snap) {
  const names = new Set(snap.agents.filter((a) => !snap.party || a.story).map((a) => a.name))
  const n = new Set(exposuresOf(snap).filter((x) => x.gatewayOnly && names.has(x.name)).map((x) => x.name)).size
  return { n, total: names.size, label: `Gateway key in agent environment: ${n} of ${names.size}` }
}
export const upstreamCount = (snap) => new Set(exposuresOf(snap, 'mcp').map((x) => serverName(x.name))).size
const RANK = { fail: 4, warn: 3, held: 2, seen: 1 }
export const flagged = (level) => level === 'fail' || level === 'warn'


export const isGatewayCall = (e) => isTraffic(e) && route(e).lane === 'gateway'
const authOf = (e) => e.auth || (e.issuer || e.identity ? 'JWT' : '')
const why = (e) => `${e.detail || ''} ${e.reason || ''}`

function categories(snap) {
  const out = new Map()
  for (const p of snap.policies || []) out.set(p.name, [...(out.get(p.name) || []), p.category])
  return (e, ...wanted) => String(e.policy || '').split(', ').some((n) => out.get(n)?.some((c) => wanted.includes(c)))
}

export const exposuresOf = (snap, role = 'agent') => (snap.posture?.exposures || []).filter((x) => x.role === role)
const holds = (x) => `${x.source} puts ${x.via.replace(/^(env|volume) /, '')} in the pod`

export function runAudit(events, snap) {
  const has = categories(snap)
  const out = Object.fromEntries(CHECKS.map((c) => [c.id, new Map()]))
  const add = (check, name, level, reason, e) => {
    const found = out[check].get(name) || { name, level, reasons: new Map(), events: [] }
    if (RANK[level] > RANK[found.level]) found.level = level
    const r = found.reasons.get(reason) || { level, n: 0 }
    if (e) r.n++
    found.reasons.set(reason, r)
    if (e && flagged(level)) found.events.push(e)
    out[check].set(name, found)
  }
  const gatewayKey = new Set(exposuresOf(snap).filter((x) => x.gatewayOnly).map((x) => x.name))
  const callers = new Map() // name -> its gateway calls and whether it ever proved who it is
  for (const e of events) {
    if (!isTraffic(e)) continue
    const c = callers.get(e.actor) || { calls: [], identified: false }
    callers.set(e.actor, c)
    if (e.issuer || e.flowType === 'cred' || e.flowType === 'identity' || e.auth === 'JWT') c.identified = true

    if (e.hop.startsWith('sandbox>egress') && e.flowType !== 'cred') {
      const host = String(e.target)
      if (e.bypass && !isBlocked(e)) {
        const kind = {llm: 'model', mcp: 'MCP server', external: 'external destination'}[e.bypass]
        add('bypass', e.actor, 'fail', `called the ${kind} at ${host} without agentgateway`, e)
      }
      if (!e.bypass && !e.external && !isBlocked(e)) continue
      if (e.bypass === 'llm' && !isBlocked(e)) add('egress', e.actor, 'fail', `went to the model provider ${host} directly`, e)
      else if (isBlocked(e)) add('egress', e.actor, 'held', `atenet-egress blocked ${host}`, e)
      else add('egress', e.actor, 'seen', `atenet-egress allowed ${host}`, e)
      continue
    }
    if (!isGatewayCall(e)) continue
    c.calls.push(e)
    const blocked = isBlocked(e)
    if (blocked && /rate.?limit|budget/i.test(why(e))) add('guard', e.actor, 'held', /budget/i.test(why(e)) ? 'hit its token budget' : 'hit a rate limit', e)
    if (e.flowType === 'mcp') {
      const auth = authOf(e)
      if (auth !== 'JWT') {
        add('mcpjwt', e.actor, blocked ? 'held' : 'fail', blocked ? `refused at ${e.target}: no valid JWT` : auth === 'API key' ? `called ${e.target} with an API key, not a JWT` : `called ${e.target} with no jwt.sub`, e)
      }
      if (blocked && /authori[sz]/i.test(why(e))) add('tools', e.actor, 'held', `denied ${e.tool || 'a tool'} on ${e.target}`, e)
      else if (!blocked && !isNoise(e) && e.policy && !has(e, 'Tool authorisation', 'Authorisation')) add('tools', e.actor, 'fail', `called ${e.target}${e.tool ? ` · ${e.tool}` : ''}, a route with no tool rules`, e)
    }
    if (e.flowType === 'llm') {
      if (e.guardrail === 'reject' || (blocked && /guard/i.test(why(e)))) add('guard', e.actor, 'held', 'the prompt guard rejected a request', e)
      else if (!blocked && e.guardrail !== 'passed') add('guard', e.actor, 'fail', `called ${e.target} with no agw.ai.guardrails pass recorded`, e)
    }
    if (e.auth === 'API key' && !blocked) {
      if (gatewayKey.has(e.actor)) add('key', e.actor, 'warn', `sends that key to ${e.target}`, e)
      else add('creds', e.actor, 'fail', `sends an API key to ${e.target}`, e)
    }
  }

  for (const x of exposuresOf(snap)) {
    if (x.gatewayOnly) add('key', x.name, 'warn', `${x.source} mounts agentgateway's key as ${x.via.replace(/^env /, '')} in the pod`)
    else add('creds', x.name, 'fail', holds(x))
  }
  for (const x of exposuresOf(snap, 'mcp')) add('upstream', serverName(x.name), 'warn', `${x.via.replace(/^env /, '')} is set in the server pod`)
  for (const [name, c] of callers) {
    if (c.calls.length && !c.identified) add('creds', name, 'fail', 'no workload-issuer identity and no k8s-credential-provider injection on any call', c.calls.at(-1))
  }
  return out
}

export const sorted = (findings) => [...findings.values()].sort((a, b) => RANK[b.level] - RANK[a.level] || a.name.localeCompare(b.name))

// The worst thing to say about each agent on its card: only missing or bypassed
// controls and keys in its environment earn a shield.
export function shields(audit) {
  const out = new Map()
  for (const check of CHECKS) {
    if (check.id === 'upstream') continue // MCP servers, not agents
    for (const f of audit[check.id].values()) {
      if (!flagged(f.level)) continue
      const s = out.get(f.name) || { level: f.level, reasons: [] }
      if (RANK[f.level] > RANK[s.level]) s.level = f.level
      for (const [reason, r] of f.reasons) if (flagged(r.level)) s.reasons.push(`${check.label}: ${reason}`)
      out.set(f.name, s)
    }
  }
  return out
}

// Which of MCP and A2A each agent has called.
export function badges(events) {
  const out = new Map()
  for (const e of events) {
    if ((e.flowType !== 'mcp' && e.flowType !== 'a2a') || e.stage === 'substrate' || e.hop.startsWith('sandbox>') || e.hop === 'runtime>run') continue
    const b = out.get(e.actor) || { mcp: false, a2a: false }
    b[e.flowType] = true
    out.set(e.actor, b)
  }
  return out
}

// A check switched on lights the canvas the way a drill-down does: the agents
// that failed it, and the components their offending calls went through.
export function auditSelection(checkId, audit, events) {
  if (!checkId || checkId === 'upstream') return null
  const hit = sorted(audit[checkId]).filter((f) => flagged(f.level))
  const offending = hit.flatMap((f) => f.events)
  const nodes = new Set()
  for (const e of offending) {
    const dest = destOf(e)
    if (dest) nodes.add(dest)
    if (route(e).lane === 'gateway') nodes.add('auth')
    if (route(e).nodes.includes('ext')) nodes.add('ext')
  }
  return {
    id: 'audit', audit: checkId, title: CHECKS.find((c) => c.id === checkId).label, nodes: [...nodes], columns: [], rows: [], events: offending.length ? offending : events.slice(0, 0),
    agents: new Set(hit.map((f) => f.name)), levels: new Map(hit.map((f) => [f.name, f.level])), callees: null,
  }
}

// Per agent: what it holds itself and what is injected for it at a gateway.
export function credentialPosture(events, snap) {
  const isInjected = injected(snap)
  const rows = new Map()
  const row = (name) => rows.get(name) || rows.set(name, { name, gatewayKey: false, sees: new Set(), injected: new Set() }).get(name)
  for (const x of exposuresOf(snap)) {
    if (x.gatewayOnly) row(x.name).gatewayKey = true
    else row(x.name).sees.add(holds(x))
  }
  for (const e of events) {
    if (!isTraffic(e) || isBlocked(e)) continue
    if (isInjected(e)) row(e.actor).injected.add(`${credential(e)} by ${e.flowType === 'cred' ? 'k8s-credential-provider' : 'agentgateway'}`)
    if (e.auth === 'API key' && !row(e.actor).gatewayKey) row(e.actor).sees.add(`sends an API key to ${e.target}`)
  }
  const rank = { fail: 0, warn: 1, ok: 2 }
  return [...rows.values()].map((r) => ({ ...r, level: r.sees.size ? 'fail' : r.gatewayKey ? 'warn' : 'ok' }))
    .sort((a, b) => rank[a.level] - rank[b.level] || a.name.localeCompare(b.name))
}

// Whether each kind of evidence is arriving. Nothing here is assumed: a signal
// that has not been seen says so.
export function captureStatus(events, snap, mode) {
  const posture = snap.posture || {}
  const synced = posture.synced || {}
  const loki = snap.sources?.['loki:egress']
  const unsynced = ['egresspolicies', 'entegresspolicies'].filter((k) => synced[k] === false)
  const egress = events.filter((e) => e.hop.startsWith('sandbox>egress') && e.flowType !== 'cred')
  const hosts = new Map()
  for (const e of egress) {
    if (!e.external) continue
    const h = hosts.get(e.target) || { host: e.target, allowed: 0, blocked: 0 }
    h[isBlocked(e) ? 'blocked' : 'allowed']++
    hosts.set(e.target, h)
  }
  const sourceOk = mode === 'party' || loki?.ok !== false
  const llm = events.filter((e) => e.flowType === 'llm' && isGatewayCall(e))
  const limited = (re) => events.filter((e) => isBlocked(e) && re.test(why(e))).length
  const guard = {
    passed: llm.filter((e) => e.guardrail === 'passed').length,
    rejected: llm.filter((e) => e.guardrail === 'reject').length,
    missing: llm.filter((e) => !isBlocked(e) && e.guardrail !== 'passed' && e.guardrail !== 'reject').length,
    rate: limited(/rate.?limit/i), budget: limited(/budget/i),
    configured: (category) => snap.policies.filter((p) => p.category === category).length,
  }
  guard.emitting = guard.passed + guard.rejected + guard.rate + guard.budget > 0
  return {
    egress: {
      unsynced, sourceOk, error: loki?.error || '', records: egress.length, policies: snap.egressPolicies.length,
      capturing: sourceOk && !unsynced.length && egress.length > 0,
      hosts: [...hosts.values()].sort((a, b) => b.allowed + b.blocked - a.allowed - a.blocked),
    },
    guard,
    mcpPods: exposuresOf(snap, 'mcp'),
    checked: posture.checked || [], unread: posture.unread || [],
  }
}
