// Narrowing the agents by search, namespace and the same filter chips as the
// web app's Agents panel. Counts are faceted: each chip shows how many agents
// would match if that chip were added to the filters already on.
import type { Agent } from './model'

export type AgentChip =
  | 'running' | 'suspended' | 'idle' | 'denied' | 'bypass'
  | 'cred-inj' | 'cred-none' | 'cred-unk'
  | 'tools-yes' | 'tools-no'
  | 'egress-ok' | 'egress-den'

export const AGENT_CHIPS: { key: AgentChip; label: string; match: (a: Agent) => boolean }[] = [
  { key: 'running', label: 'Running', match: (a) => a.state === 'running' },
  { key: 'suspended', label: 'Suspended', match: (a) => a.state === 'suspended' },
  { key: 'idle', label: 'Idle', match: (a) => a.state === 'idle' },
  { key: 'denied', label: 'Denied', match: (a) => a.denied > 0 },
  { key: 'bypass', label: 'Bypass', match: (a) => a.bypass > 0 },
  { key: 'cred-inj', label: 'Cred injected', match: (a) => (a.credential ?? 'unknown') === 'injected' },
  { key: 'cred-none', label: 'Not injected', match: (a) => a.credential === 'not_injected' },
  { key: 'cred-unk', label: 'Cred unknown', match: (a) => (a.credential ?? 'unknown') === 'unknown' },
  { key: 'tools-yes', label: 'Used tools', match: (a) => a.toolsUsed === true },
  { key: 'tools-no', label: 'No tool calls', match: (a) => a.toolsUsed === false },
  { key: 'egress-ok', label: 'Egress allowed', match: (a) => !!a.egressAllowed },
  { key: 'egress-den', label: 'Egress denied', match: (a) => !!a.egressDenied },
]

const STATE_CHIPS: AgentChip[] = ['running', 'suspended', 'idle']
const CHIP_KEYS = new Set<string>(AGENT_CHIPS.map((c) => c.key))

export interface AgentFilterState {
  q: string
  namespaces: string[]
  chips: AgentChip[]
}

export const EMPTY_AGENT_FILTER: AgentFilterState = { q: '', namespaces: [], chips: [] }

export function agentFilterActive(f: AgentFilterState): boolean {
  return !!f.q.trim() || f.namespaces.length > 0 || f.chips.length > 0
}

function queryMatch(a: Agent, q: string): boolean {
  const s = q.trim().toLowerCase()
  return !s || a.name.toLowerCase().includes(s) || a.namespace.toLowerCase().includes(s)
}

function chipMatch(a: Agent, chips: AgentChip[], skip?: AgentChip): boolean {
  for (const k of chips) {
    if (k === skip) continue
    // State chips replace each other, so another state is not held against this one.
    if (skip && STATE_CHIPS.includes(skip) && STATE_CHIPS.includes(k)) continue
    const chip = AGENT_CHIPS.find((c) => c.key === k)
    if (chip && !chip.match(a)) return false
  }
  return true
}

/** Agents that match the search, the chosen namespaces and every chosen chip. */
export function filterAgents(agents: Agent[], f: AgentFilterState): Agent[] {
  return agents.filter((a) =>
    queryMatch(a, f.q)
    && (!f.namespaces.length || f.namespaces.includes(a.namespace))
    && chipMatch(a, f.chips))
}

/** How many agents would match if this chip were added, given the search, namespaces and the other chips. */
export function chipFacetCount(agents: Agent[], f: AgentFilterState, key: AgentChip): number {
  const chip = AGENT_CHIPS.find((c) => c.key === key)
  if (!chip) return 0
  return agents.filter((a) =>
    queryMatch(a, f.q)
    && (!f.namespaces.length || f.namespaces.includes(a.namespace))
    && chip.match(a)
    && chipMatch(a, f.chips, key)).length
}

/** Namespaces present, with how many of their agents match the search and the chips. */
export function namespaceFacets(agents: Agent[], f: AgentFilterState): { ns: string; count: number }[] {
  const names = [...new Set(agents.map((a) => a.namespace))].sort((a, b) => a.localeCompare(b))
  return names.map((ns) => ({
    ns,
    count: agents.filter((a) => a.namespace === ns && queryMatch(a, f.q) && chipMatch(a, f.chips)).length,
  }))
}

/** Choosing a state chip drops the other state chips, as the web Agents panel does. */
export function toggleChip(f: AgentFilterState, key: AgentChip): AgentFilterState {
  if (f.chips.includes(key)) return { ...f, chips: f.chips.filter((k) => k !== key) }
  const chips = STATE_CHIPS.includes(key) ? f.chips.filter((k) => !STATE_CHIPS.includes(k)) : f.chips
  return { ...f, chips: [...chips, key] }
}

export function toggleNamespace(f: AgentFilterState, ns: string): AgentFilterState {
  return { ...f, namespaces: f.namespaces.includes(ns) ? f.namespaces.filter((n) => n !== ns) : [...f.namespaces, ns] }
}

export function parseAgentFilter(raw: string | null): AgentFilterState {
  if (!raw) return EMPTY_AGENT_FILTER
  try {
    const v = JSON.parse(raw) as Partial<AgentFilterState>
    return {
      q: typeof v.q === 'string' ? v.q : '',
      namespaces: Array.isArray(v.namespaces) ? v.namespaces.filter((n): n is string => typeof n === 'string') : [],
      chips: Array.isArray(v.chips) ? v.chips.filter((k): k is AgentChip => typeof k === 'string' && CHIP_KEYS.has(k)) : [],
    }
  } catch {
    return EMPTY_AGENT_FILTER
  }
}
