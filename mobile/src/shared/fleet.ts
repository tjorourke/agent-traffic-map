// Builds made-up agents and worker pools for the sample states and the finance
// demo, in the shape the server sends them. Plain TypeScript, no randomness:
// the same input always draws the same screen, so screenshots and tests hold.
import type { Agent, AgentEvent, AgentState, CredentialState, Pool } from './model'

export interface AgentSeed {
  kagentInstance?: string
  name: string
  namespace: string
  state: AgentState
  pool: string
  sinceMinutes: number | null
  requests: number
  denied?: number
  bypass?: number
  /** Events worth showing first: what was refused or went round the gateway. Newest first. */
  credential?: CredentialState
  toolsUsed?: boolean | null
  egressAllowed?: boolean
  egressDenied?: boolean
  events?: AgentEvent[]
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/** Twenty-four buckets that add up to about `requests`, with a shape of the agent's own. */
export function seedSeries(name: string, requests: number, n = 24): number[] {
  if (requests <= 0) return Array.from({ length: n }, () => 0)
  const h = hash(name)
  const phase = (h % 628) / 100
  const weights = Array.from({ length: n }, (_, i) => 1 + 0.55 * Math.sin(i * (0.35 + (h % 7) * 0.06) + phase) + 0.3 * Math.sin(i * 1.3 + phase * 2))
  const total = weights.reduce((a, b) => a + b, 0)
  return weights.map((w) => Math.max(0, Math.round((w / total) * requests)))
}

const iso = (now: number, minutesAgo: number) => new Date(now - minutesAgo * 60000).toISOString()

export function seedAgent(s: AgentSeed, now: number): Agent {
  const events: AgentEvent[] = [...(s.events ?? [])]
  if (s.state === 'running' && s.requests > 0) {
    events.push({ at: iso(now, 1), kind: 'allowed', title: 'LLM call · model-small', detail: '418 tokens' })
    events.push({ at: iso(now, 3), kind: 'allowed', title: `${s.namespace}-mcp · lookup`, detail: '212 ms' })
  }
  if (s.sinceMinutes !== null) {
    const title = s.state === 'suspended' ? 'suspended, snapshot taken' : s.state === 'starting' ? 'resuming from snapshot' : 'resumed from snapshot'
    events.push({ at: iso(now, s.sinceMinutes), kind: 'lifecycle', title, detail: 'Agent Substrate' })
  }
  events.sort((a, b) => b.at.localeCompare(a.at))
  return {
    ...(s.kagentInstance ? { kagentInstance: s.kagentInstance } : {}),
    name: s.name, namespace: s.namespace, state: s.state, pool: s.pool, sinceMinutes: s.sinceMinutes,
    requests: s.requests, denied: s.denied ?? 0, bypass: s.bypass ?? 0,
    series: seedSeries(s.name, s.requests), events,
    credential: s.credential ?? (s.bypass ? 'not_injected' : s.requests > 0 ? 'injected' : 'unknown'),
    toolsUsed: s.toolsUsed !== undefined ? s.toolsUsed : s.requests > 0,
    egressAllowed: s.egressAllowed !== undefined ? s.egressAllowed : (s.requests > 0 && !s.bypass),
    egressDenied: s.egressDenied !== undefined ? s.egressDenied : events.some((e) => e.title.toLowerCase().includes('egress') && e.kind === 'denied'),
  }
}

export interface PoolSeed {
  id: string
  runtimeClass: string
  /** Slots on each worker. */
  workers: number[]
}

/** Puts each running agent on a worker of its pool, first worker first, and counts the slots. */
export function seedPools(pools: PoolSeed[], agents: Agent[]): Pool[] {
  return pools.map((p) => {
    const running = agents.filter((a) => a.pool === p.id && a.state === 'running').map((a) => a.name)
    const workers = p.workers.map((slots, i) => {
      const mine = running.splice(0, slots)
      return { id: `${p.id.split('/').pop()}-worker-${i}`, slots, used: mine.length, agents: mine }
    })
    for (const a of agents) {
      const w = workers.find((x) => x.agents.includes(a.name))
      if (w) a.worker = w.id
    }
    return { id: p.id, runtimeClass: p.runtimeClass, slots: workers.reduce((n, w) => n + w.slots, 0), used: workers.reduce((n, w) => n + w.used, 0), workers }
  })
}
