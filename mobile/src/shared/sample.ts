// Sample snapshots: the app's offline sample data, and what a widget shows
// before it has been given anything. Based on the Finance story (the same five
// agents, namespaces, gateway and destinations as the finance demo and the web
// Finance story). One JSON file feeds the app, the Android widgets and (copied
// by scripts/sync-samples.mjs) the iOS widgets.
import raw from './samples.json'
import { seedAgent, seedPools, type AgentSeed } from './fleet'
import { sampleInstance } from './instances'
import type { AgentEvent, AgentState, Alert, Fleet, Health, Snapshot } from './model'

export const STATES: Health[] = ['healthy', 'warning', 'incident']

type Raw = Omit<Snapshot, 'generatedAt' | 'mode' | 'cursor' | 'alerts'> & { alerts: (Omit<Snapshot['alerts'][number], 'at' | 'seq'> & { minutesAgo?: number })[] }

export function sample(state: Health, now = Date.now()): Snapshot {
  const s = raw[state] as unknown as Raw
  const alerts = s.alerts.map((a, i) => ({ ...a, seq: s.alerts.length - i, at: new Date(now - (a.minutesAgo ?? 0) * 60000).toISOString() }))
  return { ...s, mode: 'sample', counts: { ...s.counts, agents: s.counts.agents + 1 }, generatedAt: new Date(now).toISOString(), alerts, cursor: alerts.length, fleet: sampleFleet(state, alerts, now) }
}

/** The five finance story agents: [name, namespace, requests an hour when busy, minutes in its state]. */
const AGENTS: [string, string, number, number][] = [
  ['invoice-triage', 'payments', 412, 42],
  ['refund-assistant', 'payments', 388, 18],
  ['credit-analyst', 'risk', 201, 95],
  ['fraud-screener', 'risk', 164, 31],
  ['ticket-router', 'support', 119, 14],
]

/** How each finance agent sits in each sample state. */
const STATE_OF: Record<Health, Record<string, AgentState>> = {
  healthy: {
    'invoice-triage': 'running',
    'refund-assistant': 'running',
    'credit-analyst': 'suspended',
    'fraud-screener': 'suspended',
    'ticket-router': 'idle',
  },
  warning: {
    'invoice-triage': 'running',
    'refund-assistant': 'running',
    'credit-analyst': 'suspended',
    'fraud-screener': 'idle',
    'ticket-router': 'running',
  },
  incident: {
    'invoice-triage': 'running',
    'refund-assistant': 'running',
    'credit-analyst': 'running',
    'fraud-screener': 'running',
    'ticket-router': 'running',
  },
}

/** Agents and pools to go with a sample state. An agent named in an open alert carries its denials or its bypass. */
export function sampleFleet(state: Health, alerts: Alert[], now = Date.now()): Fleet {
  const seeds = AGENTS.map(([name, namespace, busy, mins]): AgentSeed => {
    const mine = alerts.filter((a) => a.agent === name && !a.resolved)
    const s: AgentState = mine.length ? 'running' : STATE_OF[state][name]
    const idle = s === 'idle'
    const events = mine.map((a): AgentEvent => ({ at: a.at, kind: a.kind === 'bypass' ? 'bypass' : 'denied', title: a.title, detail: a.policy ?? a.target ?? '' }))
    return {
      name,
      kagentInstance: sampleInstance(name),
      namespace,
      state: s,
      pool: namespace + '/general',
      sinceMinutes: idle ? null : mins,
      requests: s === 'running' ? busy : idle ? 0 : Math.round(busy / 6),
      denied: mine.filter((a) => a.kind !== 'bypass').length * 2,
      bypass: mine.filter((a) => a.kind === 'bypass').length,
      events,
    }
  })
  // A second kagent instance runs an agent with the same name in the same namespace.
  seeds.push({ name: 'invoice-triage', kagentInstance: 'cluster-b', namespace: 'payments', state: 'suspended', pool: 'payments/general', sinceMinutes: 7, requests: 6, events: [] })
  const agents = seeds.map((x) => seedAgent(x, now))
  const pools = seedPools([
    { id: 'payments/general', runtimeClass: 'gvisor', workers: [2, 1] },
    { id: 'risk/general', runtimeClass: 'gvisor', workers: [2, 1] },
    { id: 'support/general', runtimeClass: 'gvisor', workers: [2] },
  ], agents)
  return { agents, pools }
}
