// What one step says: who, to what, the verdict, and how far through the gateway
// it got. The caption band and the Flow view both read this, so they never
// disagree.
import { blockedAt, evidence, route, STAGES } from './model.js'
import { destOf } from './flow.js'
import { isBlocked, lifecycle } from './lib.js'

const REFUSED_BY = [
  [/budget/i, ['Budget']], [/rate.?limit/i, ['Rate limit']], [/guard/i, ['Prompt guard']],
  [/authori[sz]/i, ['Tool authorisation', 'Authorisation']], [/./, ['JWT', 'API key', 'Authorisation']],
]

// The policy that refused a call. The record names every policy on the route, so
// the reason picks which kind it was.
export function refusingPolicy(e, snap) {
  if (e.hop.startsWith('sandbox>egress')) return e.policy || 'egress policy'
  const why = `${e.reason || ''} ${e.detail || ''}`
  const wanted = REFUSED_BY.find(([re]) => re.test(why))?.[1] || []
  const names = String(e.policy || '').split(', ').filter(Boolean)
  const named = names.find((n) => snap?.policies.some((p) => p.name === n && wanted.includes(p.category)))
  return named || names.join(', ') || wanted[0] || 'gateway policy'
}

export const plainReason = (e) => String(e.reason || e.detail || 'refused').replace(/^simulated: /, '')

// Which of the three gateway rows this call passed, was stopped at, or never
// needed. A row with no entry was not needed (or never reached).
export function stagesOf(e, snap) {
  const dest = destOf(e)
  if (dest === 'idp' || dest === 'kc') return { auth: 'pass' }
  if (dest === 'provider') return { inject: 'pass' }
  if (route(e).lane !== 'gateway') return {}
  const { on } = evidence([e], snap)
  if (!isBlocked(e)) return Object.fromEntries([['auth', 'pass'], ...STAGES.filter((s) => on.has(s)).map((s) => [s, 'pass'])])
  const stop = blockedAt(e)
  return Object.fromEntries(STAGES.slice(0, STAGES.indexOf(stop) + 1)
    .filter((s) => s === stop || s === 'auth' || on.has(s)).map((s) => [s, s === stop ? 'stop' : 'pass']))
}

// Component names are never prettified.
const IDENTITY = { idp: 'workload-issuer', kc: 'sign-in-issuer', provider: 'k8s-credential-provider' }

export const VERBATIM = new Set(Object.values(IDENTITY))

export function beat(e, snap, caption) {
  if (!e) return null
  const state = lifecycle(e)
  const substrate = e.flowType === 'substrate' || e.stage === 'substrate'
  const agent = substrate && e.flowType !== 'substrate' ? e.agent || e.actor : e.actor
  const said = caption ? caption.replace(new RegExp(`^${agent}:? `), '') : ''
  if (substrate) return { agent, target: '', phrase: said || e.detail || 'sandbox event', verdict: state || 'Recorded', outcome: 'lifecycle', dest: '', stages: {} }
  const dest = destOf(e)
  const blocked = isBlocked(e)
  const target = IDENTITY[dest] || e.target
  const phrase = said || e.tool || e.task || e.method || (e.flowType === 'llm' ? e.model : '') || (dest === 'allow' || dest === 'block' ? 'egress' : e.detail || '')
  const verdict = blocked ? 'Denied' : e.verdict === 'error' ? 'Error' : dest === 'idp' || dest === 'kc' ? 'Verified' : dest === 'provider' ? 'Issued' : 'Allowed'
  return {
    agent, target, phrase, verdict, outcome: blocked ? 'blocked' : e.verdict === 'error' ? 'error' : 'ok', dest, external: !!e.external, bypass: e.bypass || '', stages: stagesOf(e, snap), policies: String(e.policy || '').split(', ').filter(Boolean),
    ...(blocked ? { policy: refusingPolicy(e, snap), reason: plainReason(e).replace(` ${refusingPolicy(e, snap)} `, ' ') } : {}),
  }
}
