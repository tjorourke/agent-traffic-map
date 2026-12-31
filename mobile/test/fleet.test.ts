/// <reference types="node" />
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { statusUrl, toSnapshot } from '../src/shared/client'
import { DEMO_AGENTS, DEMO_STEPS, demoFleet, demoSnapshot } from '../src/shared/demo'
import { agentMatches, forWidget, groupAgents, minutesText, poolLabel, poolTotals, pressureTone } from '../src/shared/model'
import { sample, STATES } from '../src/shared/sample'

const NOW = Date.parse('2026-12-31T14:00:00Z')
const at = (id: string) => DEMO_STEPS.findIndex((s) => s.id === id)

test('the app asks for the fleet with the status', () => {
  assert.equal(statusUrl('h.example', { alerts: 30, fleet: true }), 'https://h.example/api/status?alerts=30&fleet=1')
  assert.equal(statusUrl('h.example'), 'https://h.example/api/status')
})

test('the server\'s agents and pools become the fleet', () => {
  const s = toSnapshot({
    mode: 'live', state: 'healthy', reason: '',
    fleet: {
      agents: [
        { name: 'bot', namespace: 'orchard', state: 'running', pool: 'orchard/p', worker: 'w1', sinceMinutes: 9, requests: 2, denied: 1, bypass: 0, series: [0, 2], link: '/?ctx=bot',
          events: [{ at: '2026-12-31T13:58:00Z', kind: 'denied', title: 'web · fetch denied', detail: 'Authorization' }, { kind: 'odd', title: 'x' }, { title: '' }] },
        { name: 'new', namespace: 'orchard', state: 'hibernating', sinceMinutes: -1 },
        { namespace: 'nameless' }, null,
      ] as never,
      pools: [{ id: 'orchard/p', runtimeClass: 'gvisor', slots: 4, used: 1, workers: [{ id: 'w1', slots: 4, used: 1, agents: ['bot', 7] }] }, { runtimeClass: 'no id' }] as never,
    },
  }, NOW)
  assert.equal(s.fleet?.agents.length, 2)
  const [bot, fresh] = s.fleet!.agents
  assert.deepEqual({ ...bot, events: bot.events.length }, { name: 'bot', namespace: 'orchard', state: 'running', pool: 'orchard/p', worker: 'w1', sinceMinutes: 9, requests: 2, denied: 1, bypass: 0, series: [0, 2], events: 2, link: '/?ctx=bot' })
  assert.equal(bot.events[0].kind, 'denied')
  assert.equal(bot.events[1].kind, 'allowed', 'an unknown kind of event reads as a plain call')
  assert.deepEqual([fresh.state, fresh.sinceMinutes, fresh.series, fresh.events], ['unknown', null, [], []])
  assert.deepEqual(s.fleet!.pools, [{ id: 'orchard/p', runtimeClass: 'gvisor', slots: 4, used: 1, workers: [{ id: 'w1', slots: 4, used: 1, agents: ['bot'] }] }])
})

test('an older server sends no fleet, and the snapshot says so', () => {
  assert.equal(toSnapshot({ mode: 'live', state: 'healthy', reason: '' }).fleet, undefined)
  assert.equal(toSnapshot({ mode: 'live', state: 'healthy', reason: '', fleet: 'yes' as never }).fleet, undefined)
})

test('the widgets are not given the fleet', () => {
  const s = sample('incident', NOW)
  assert.ok(s.fleet)
  assert.equal('fleet' in forWidget(s), false)
  assert.equal(forWidget(s).alerts.length, s.alerts.length)
})

test('every sample state fills the Agents and Workers tabs', () => {
  for (const state of STATES) {
    const s = sample(state, NOW)
    const f = s.fleet!
    assert.equal(f.agents.length, s.counts.agents, `${state}: as many agents as the status counts`)
    assert.equal(f.pools.length, 3)
    for (const p of f.pools) {
      assert.ok(p.used <= p.slots, `${state}: ${p.id} holds ${p.used} of ${p.slots}`)
      assert.equal(p.used, p.workers.reduce((n, w) => n + w.agents.length, 0))
    }
    // An agent named in an open alert shows what the alert is about.
    for (const a of s.alerts.filter((x) => !x.resolved)) {
      const agent = f.agents.find((x) => x.name === a.agent)
      if (!agent) continue
      assert.ok(a.kind === 'bypass' ? agent.bypass > 0 : agent.denied > 0, `${state}: ${a.agent} carries its ${a.kind}`)
      assert.ok(agent.events.some((e) => e.title === a.title))
    }
    assert.ok(f.agents.some((a) => a.series.some((v) => v > 0)), 'somebody has a sparkline')
    if (state !== 'incident') assert.ok(f.agents.some((a) => a.state === 'idle' && a.sinceMinutes === null))
  }
  assert.ok(poolTotals(sample('incident', NOW).fleet!.pools).used > poolTotals(sample('healthy', NOW).fleet!.pools).used)
})

test('the finance demo moves the agents and fills the pool', () => {
  const used = DEMO_STEPS.map((_, i) => poolTotals(demoFleet(i, NOW).pools).used)
  assert.deepEqual(used, [2, 3, 3, 4, 5, 5, 5, 5, 4, 3])
  assert.equal(poolTotals(demoFleet(at('bypass'), NOW).pools).free, 0)
  assert.equal(pressureTone(poolTotals(demoFleet(at('bypass'), NOW).pools).pressure), 'incident')
  const state = (step: string, agent: keyof typeof DEMO_AGENTS) => demoFleet(at(step), NOW).agents.find((a) => a.name === agent)!
  assert.equal(state('healthy', 'credit-analyst').state, 'suspended')
  assert.equal(state('budget-80', 'credit-analyst').state, 'running')
  assert.equal(state('budget-80', 'credit-analyst').sinceMinutes, 0)
  assert.equal(state('bypass', 'credit-analyst').bypass, 1)
  assert.equal(state('bypass', 'credit-analyst').events[0].kind, 'bypass')
  assert.equal(state('bypass-fixed', 'credit-analyst').state, 'starting')
  assert.equal(state('recovered', 'credit-analyst').state, 'running')
  assert.equal(state('recovered', 'credit-analyst').bypass, 0)
  assert.equal(state('budget-100', 'refund-assistant').denied, 6)
  assert.equal(state('healthy', 'ticket-router').state, 'idle')
  assert.equal(state('healthy', 'invoice-triage').sinceMinutes, 42)
  assert.equal(state('recovered', 'invoice-triage').sinceMinutes, 44)
})

test('the demo snapshot carries the same agents its status counts', () => {
  for (let i = 0; i < DEMO_STEPS.length; i++) {
    const s = demoSnapshot(i, NOW)
    assert.equal(s.fleet!.agents.length, s.counts.agents)
    assert.equal(s.fleet!.agents.reduce((n, a) => n + a.denied, 0), s.counts.denied, `${DEMO_STEPS[i].id}: denied adds up`)
    assert.equal(s.fleet!.agents.reduce((n, a) => n + a.bypass, 0), s.counts.bypass)
  }
})

test('filters, groups and labels', () => {
  const f = sample('incident', NOW).fleet!
  assert.deepEqual(groupAgents(f.agents).map((g) => g.namespace), ['payments', 'risk', 'support'])
  const finance = groupAgents(f.agents)[0]
  assert.ok(finance.agents[0].requests >= finance.agents[1].requests, 'busiest first')
  assert.deepEqual(f.agents.filter((a) => agentMatches(a, 'bypass', '')).map((a) => a.name).sort(), ['credit-analyst'])
  assert.ok(f.agents.filter((a) => agentMatches(a, 'all', 'SUPPORT')).every((a) => a.namespace === 'support'))
  assert.equal(sample('healthy', NOW).fleet!.agents.filter((a) => agentMatches(a, 'idle', '')).length, 1)
  assert.equal(poolLabel('payments/general', f.pools), 'payments/general', 'pools share the name, so the namespace stays')
  assert.equal(poolLabel('agent-substrate/finance', [{ id: 'agent-substrate/finance' }]), 'finance')
  assert.deepEqual(poolTotals([]), { slots: 0, used: 0, free: 0, pressure: 0 })
  assert.deepEqual([0.5, 0.75, 0.9].map(pressureTone), ['healthy', 'warning', 'incident'])
  assert.deepEqual([0, 42, 60, 185, 1500].map(minutesText), ['less than a minute', '42 min', '1 h 0 min', '3 h 5 min', '1 d 1 h'])
})
