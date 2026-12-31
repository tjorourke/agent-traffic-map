// Sample snapshots: the app's demo mode, and what a widget shows before it has
// been given anything. One JSON file feeds the app, the Android widgets and
// (copied by scripts/sync-samples.mjs) the iOS widgets.
import raw from './samples.json'
import { seedAgent, seedPools, type AgentSeed } from './fleet'
import type { AgentEvent, AgentState, Alert, Fleet, Health, Snapshot } from './model'

export const STATES: Health[] = ['healthy', 'warning', 'incident']

type Raw = Omit<Snapshot, 'generatedAt' | 'mode' | 'cursor' | 'alerts'> & { alerts: (Omit<Snapshot['alerts'][number], 'at' | 'seq'> & { minutesAgo?: number })[] }

export function sample(state: Health, now = Date.now()): Snapshot {
  const s = raw[state] as unknown as Raw
  const alerts = s.alerts.map((a, i) => ({ ...a, seq: s.alerts.length - i, at: new Date(now - (a.minutesAgo ?? 0) * 60000).toISOString() }))
  return { ...s, mode: 'sample', generatedAt: new Date(now).toISOString(), alerts, cursor: alerts.length, fleet: sampleFleet(state, alerts, now) }
}

/** The fourteen sample agents: [name, namespace, requests an hour when busy, minutes in its state]. */
const AGENTS: [string, string, number, number][] = [
  ['report-writer', 'finance', 212, 48], ['invoice-analyst', 'finance', 187, 33], ['data-loader', 'finance', 164, 21],
  ['ledger-recon', 'finance', 131, 77], ['expense-audit', 'finance', 96, 12], ['forecast-builder', 'finance', 58, 140],
  ['payroll-check', 'finance', 0, 0], ['close-helper', 'finance', 44, 9],
  ['ticket-triage', 'support', 241, 52], ['kb-search', 'support', 176, 27], ['customer-reply', 'support', 149, 18],
  ['chat-summariser', 'support', 88, 64], ['escalation-router', 'support', 37, 95], ['survey-reader', 'support', 0, 0],
]
/** How many of each namespace's agents are running in each sample state. The rest are suspended, the last one idle. */
const RUNNING: Record<Health, Record<string, number>> = {
  healthy: { finance: 4, support: 3 },
  warning: { finance: 5, support: 5 },
  incident: { finance: 7, support: 4 },
}

/** Agents and pools to go with a sample state. An agent named in an open alert carries its denials or its bypass. */
export function sampleFleet(state: Health, alerts: Alert[], now = Date.now()): Fleet {
  const left = { ...RUNNING[state] }
  const seeds = AGENTS.map(([name, namespace, busy, mins]): AgentSeed => {
    const mine = alerts.filter((a) => a.agent === name && !a.resolved)
    const never = busy === 0
    const s: AgentState = never ? 'idle' : left[namespace]-- > 0 || mine.length ? 'running' : 'suspended'
    const events = mine.map((a): AgentEvent => ({ at: a.at, kind: a.kind === 'bypass' ? 'bypass' : 'denied', title: a.title, detail: a.policy ?? a.target ?? '' }))
    return {
      name, namespace, state: s, pool: `${namespace}/general`, sinceMinutes: never ? null : mins,
      requests: s === 'running' ? busy : Math.round(busy / 6),
      denied: mine.filter((a) => a.kind !== 'bypass').length * 2, bypass: mine.filter((a) => a.kind === 'bypass').length, events,
    }
  })
  const agents = seeds.map((x) => seedAgent(x, now))
  const pools = seedPools([
    { id: 'finance/general', runtimeClass: 'gvisor', workers: [4, 4] },
    { id: 'support/general', runtimeClass: 'gvisor', workers: [3, 3] },
  ], agents)
  return { agents, pools }
}
