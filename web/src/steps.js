// One model for Party and Replay: an ordered list of hops. Each hop names the
// components it passed through ("refs"), so both views can draw it. Hops are
// built only from recorded events and spans; nothing is invented.
import { blockedAt, route } from './model.js'
import { isBlocked, lifecycle } from './lib.js'

export const ms = (v) => (v == null ? '' : v < 1 ? `${v.toFixed(2)} ms` : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(1)} s`)

const PLAIN = { idp: 'workload-issuer', kc: 'sign-in-issuer', provider: 'k8s-credential-provider', auth: 'agentgateway', guard: 'agentgateway', allow: 'atenet-egress', block: 'atenet-egress' }
export const refName = (ref) => PLAIN[ref] || ref.slice(ref.indexOf(':') + 1)

// Exploded floor (0 bottom) that holds a component. The identity services sit
// inside agentgateway, on the middle floor.
export function floorOf(ref) {
  if (ref.startsWith('tray:')) return 0
  if (['auth', 'guard', 'inject', 'allow', 'block', 'idp', 'kc', 'provider'].includes(ref)) return 1
  return 2
}
export const MISSING = ['No sandbox span recorded', 'No gateway span recorded', 'No agent span recorded']
const IDENTITY = ['idp', 'kc', 'provider']

const issuerRef = (e) => (e.issuerType === 'signin' ? 'kc' : 'idp')

export function stepsFromEvents(events, spans = [], poolOf = () => '') {
  const bySpan = new Map()
  for (const s of spans) if (s.eventId) bySpan.set(s.eventId, [...(bySpan.get(s.eventId) || []), s])
  // An event is stamped when it finished, so hops are ordered by when they began.
  const began = (e) => new Date(e.ts).getTime() - (e.latencyMs || 0)
  const sorted = [...events].sort((a, b) => began(a) - began(b))
  const verified = new Set()
  const out = []
  const add = (e, ref, caption, more = {}) => {
    const own = bySpan.get(e.id) || []
    out.push({
      key: `${e.id}:${out.length}`, chapter: e.traceId || e.id, agent: e.actor, ts: e.ts, points: ref, caption, events: [e],
      outcome: lifecycle(e) ? 'lifecycle' : isBlocked(e) ? 'blocked' : e.verdict === 'error' ? 'error' : e.verdict === 'info' ? 'info' : 'ok',
      durMs: e.latencyMs || own[0]?.durMs || null, spanIds: own.map((s) => s.spanId), ...more,
    })
  }
  for (const e of sorted) {
    if (e.hop.startsWith('runtime>')) continue
    const me = `agent:${e.actor}`
    if (e.flowType === 'substrate' || e.stage === 'substrate') {
      // atenet-router requests name the router as the actor, so prefer the sandbox's agent.
      const name = e.flowType === 'substrate' ? e.actor : e.agent || e.actor
      const pool = poolOf(name)
      add(e, [...(pool ? [`tray:${pool}`] : []), `agent:${name}`], `${name} · ${e.detail || 'sandbox event'}`)
    } else if (e.hop.startsWith('sandbox>egress')) {
      const blocked = isBlocked(e)
      add(e, [me, ...(e.flowType === 'cred' ? ['provider'] : []), blocked ? 'block' : 'allow'],
        `${e.actor} → ${e.target} · egress ${blocked ? 'blocked' : 'allowed'}${e.flowType === 'cred' ? ', credential injected' : ''}`)
    } else if (e.stage === 'identity' || e.flowType === 'cred') {
      add(e, [me, 'provider'], `${e.actor} → k8s-credential-provider · credential resolved, metadata only`)
    } else {
      const trace = e.traceId || e.id
      const who = e.issuer && `${trace}|${e.actor}|${e.issuer}`
      if (who && !verified.has(who)) {
        verified.add(who)
        add(e, [me, issuerRef(e)], `${e.actor} → ${refName(issuerRef(e))} · identity verified`, { durMs: null, spanIds: [], outcome: 'ok' })
      }
      const r = route(e)
      const kind = e.flowType === 'a2a' ? 'a2a' : e.flowType === 'llm' ? 'llm' : 'mcp'
      if (r.blocked) {
        const stop = blockedAt(e)
        add(e, [me, 'auth', ...(stop === 'guard' ? ['guard'] : [])], `${e.actor} → ${e.target} · refused by agentgateway`)
      } else {
        add(e, [me, 'auth', ...(kind === 'llm' ? ['guard'] : []), `${kind}:${e.target}`], `${e.actor} → ${e.target} · authorised at agentgateway`)
      }
    }
  }
  if (out.length) return out
  // Spans with no matching event: one hop for each, on what reported it.
  return [...spans].sort((a, b) => a.startMs - b.startMs).map((s, i) => {
    const agent = s.agent || s.service
    return {
      key: `span:${s.spanId}:${i}`, chapter: s.traceId, agent, ts: new Date(s.startMs).toISOString(), caption: `${s.service} · ${s.name}`,
      points: s.attrs?.gateway ? [`agent:${agent}`, 'auth'] : [`agent:${agent}`], events: [],
      outcome: s.status === 'Error' ? 'error' : 'ok', durMs: s.durMs, spanIds: [s.spanId],
    }
  })
}

// What the views draw at one position: the hops of the current trace so far,
// everything that trace touches, and the floors it left no record on.
export function pathAt(steps, index) {
  const current = steps[index]
  if (!current) return null
  const same = steps.filter((s) => s.chapter === current.chapter)
  const participants = new Set(same.flatMap((s) => s.points))
  const seen = new Set([...participants].map(floorOf))
  const upTo = same.slice(0, same.indexOf(current) + 1)
  return {
    current, participants,
    hops: upTo.map((s, i) => ({ ...s, n: i + 1 })).slice(-5),
    active: new Set(current.points),
    missing: MISSING.map((words, f) => (!seen.has(f) ? words : f === 1 && !IDENTITY.some((r) => participants.has(r)) ? 'No identity span recorded' : '')),
  }
}
