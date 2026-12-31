/// <reference types="node" />
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEMO_AGENTS, DEMO_SECONDS, DEMO_STEPS, demoAhead, demoFinished, demoNotices, demoPlan, demoSnapshot, demoTime, healthOf,
  speedClock, startClock, stepIndexAt, toggleClock,
} from '../src/shared/demo'
import { lastAlert, metrics, MODE_LABEL } from '../src/shared/model'
import { alertsToNotify, seenOf, sparksFor } from '../src/shared/rules'

const NOW = Date.parse('2026-12-31T14:00:00Z')
const at = (id: string) => DEMO_STEPS.findIndex((s) => s.id === id)
const snap = (id: string) => demoSnapshot(at(id), NOW)
const ids = DEMO_STEPS.map((s) => s.id)

test('the story is told in order and takes two to three minutes', () => {
  assert.deepEqual(ids, ['healthy', 'budget-80', 'budget-100', 'injection', 'card-data', 'bypass', 'egress', 'identity', 'bypass-fixed', 'recovered'])
  assert.equal(DEMO_STEPS[0].at, 0)
  for (let i = 1; i < DEMO_STEPS.length; i++) assert.ok(DEMO_STEPS[i].at - DEMO_STEPS[i - 1].at >= 10, `${ids[i]} has time to be read`)
  assert.ok(DEMO_SECONDS >= 120 && DEMO_SECONDS <= 180)
  assert.ok(DEMO_SECONDS - DEMO_STEPS[DEMO_STEPS.length - 1].at >= 10, 'the green ending is held')
  assert.deepEqual([...new Set(DEMO_STEPS.map((s) => s.chapter))], ['Healthy', 'Budget', 'Security', 'Recovery'])
})

test('the step on screen follows the time', () => {
  assert.equal(stepIndexAt(-5), 0)
  assert.equal(stepIndexAt(0), 0)
  assert.equal(stepIndexAt(13.9), 0)
  assert.equal(stepIndexAt(14), 1)
  assert.equal(stepIndexAt(75), at('bypass'))
  assert.equal(stepIndexAt(9999), DEMO_STEPS.length - 1)
  assert.equal(demoFinished(DEMO_SECONDS - 0.1), false)
  assert.equal(demoFinished(DEMO_SECONDS), true)
})

test('state mapping: green, amber at the budget warning, red at the bypass, amber when it is fixed, green at the end', () => {
  const health = DEMO_STEPS.map((_, i) => demoSnapshot(i, NOW).health)
  assert.deepEqual(health, ['healthy', 'warning', 'warning', 'warning', 'warning', 'incident', 'incident', 'incident', 'warning', 'healthy'])
  assert.equal(healthOf([]), 'healthy')
  assert.equal(healthOf([{ severity: 'incident', resolved: true }, { severity: 'warning' }]), 'warning')
  assert.equal(healthOf([{ severity: 'warning' }, { severity: 'incident' }]), 'incident')
})

test('healthy: steady traffic, nothing refused, nothing open', () => {
  const s = snap('healthy')
  assert.equal(s.mode, 'demo')
  assert.equal(MODE_LABEL[s.mode], 'Demo')
  assert.deepEqual(s.alerts, [])
  assert.ok(s.traffic.callsLastMinute > 0)
  assert.equal(s.traffic.deniedLastMinute, 0)
  assert.equal(s.counts.agents, 6)
  assert.ok(metrics(s.counts).every((m) => m.value === 0))
})

test('budget: a warning at 80% with nothing refused, then the hit with 429s', () => {
  const warn = snap('budget-80')
  assert.equal(warn.alerts.length, 1)
  assert.equal(warn.alerts[0].agent, 'refund-assistant')
  assert.equal(warn.alerts[0].kind, 'budget')
  assert.match(warn.alerts[0].title, /80%/)
  assert.equal(warn.counts.budgetHits, 0, '80% is not a hit')
  assert.equal(warn.counts.denied, 0)
  assert.equal(sparksFor(warn.traffic.deniedLastMinute, warn.traffic.callsLastMinute), 0)

  const hit = snap('budget-100')
  assert.equal(hit.alerts.length, 1, 'the hit replaces the 80% warning')
  assert.equal(hit.counts.budgetHits, 1)
  assert.ok(hit.counts.denied > 0)
  assert.match(hit.alerts[0].reason, /429/)
  assert.ok(sparksFor(hit.traffic.deniedLastMinute, hit.traffic.callsLastMinute) > 0, 'refused calls spark red on the traffic strip')
})

test('security: each block names the agent and the policy that stopped it', () => {
  const got = (id: string) => snap(id).alerts[0]
  assert.deepEqual([got('injection').agent, got('injection').policy], ['ticket-router', 'prompt-guard'])
  assert.deepEqual([got('card-data').agent, got('card-data').policy], ['fraud-screener', 'pii-secret-guard'])
  assert.match(got('card-data').reason, /card numbers/)
  assert.deepEqual([got('egress').kind, got('egress').policy, got('egress').target], ['denied', 'egress-allowlist', 'paste.example.net'])
  assert.match(got('identity').reason, /403/)
  assert.equal(got('identity').policy, 'jwt-auth')
  // Each one adds to the denied count while it is open.
  const denied = ['budget-100', 'injection', 'card-data', 'bypass', 'egress', 'identity'].map((id) => snap(id).counts.denied)
  assert.deepEqual(denied, [6, 7, 8, 8, 9, 10])
})

test('security: the bypass is the incident, and stays the reason while later warnings arrive', () => {
  const s = snap('bypass')
  assert.equal(s.counts.bypass, 1)
  const a = lastAlert(s)!
  assert.deepEqual([a.kind, a.severity, a.agent, a.namespace], ['bypass', 'incident', 'credit-analyst', 'risk'])
  assert.match(s.reason, /credit-analyst.*round the gateway/)
  const later = snap('identity')
  assert.equal(later.alerts[0].id, 'demo-identity', 'the newest alert is first in the list')
  assert.equal(lastAlert(later)?.kind, 'bypass')
  assert.match(later.reason, /credit-analyst/)
})

test('recovery: the bypass is fixed first, then the budget resets and everything closes', () => {
  const fixed = snap('bypass-fixed')
  assert.equal(fixed.counts.bypass, 0)
  assert.equal(fixed.alerts.find((a) => a.id === 'demo-bypass')?.resolved, true)
  assert.equal(fixed.counts.budgetHits, 1, 'the budget is still out')

  const end = snap('recovered')
  assert.ok(end.alerts.length >= 6 && end.alerts.every((a) => a.resolved), 'the alerts stay in the list as earlier ones')
  assert.ok(metrics(end.counts).every((m) => m.value === 0))
  assert.equal(end.counts.agentsWithErrors, 0)
  assert.equal(end.traffic.deniedLastMinute, 0)
  assert.equal(end.reason, snap('healthy').reason)
})

test('every snapshot is whole: finance agents, their namespaces, one gateway, lines that fit the widgets', () => {
  DEMO_STEPS.forEach((step, i) => {
    const s = demoSnapshot(i, NOW)
    assert.equal(s.cursor, i, 'the cursor goes up each step, which re-runs the ring pulses')
    assert.ok(s.short.startsWith('Demo: ') && s.short.length <= 32, `${step.id}: "${s.short}" says it is the demo and fits the small widget`)
    assert.equal(s.counts.gatewaysDown, 0)
    for (const a of s.alerts) {
      assert.equal(a.namespace, DEMO_AGENTS[a.agent as keyof typeof DEMO_AGENTS], `${a.agent} is in its own namespace`)
      assert.equal(a.gateway, 'agentgateway')
      assert.ok(Date.parse(a.at) <= NOW)
    }
    assert.equal(new Set(s.alerts.map((a) => a.id)).size, s.alerts.length)
    if (step.caption.length > 110) assert.fail(`${step.id}: the caption will not fit two lines`)
  })
  // An alert is timed by how long ago in the story it opened.
  const bypass = snap('identity').alerts.find((a) => a.id === 'demo-bypass')!
  assert.equal(NOW - Date.parse(bypass.at), 30000)
})

test('each step that changes something raises one notification, marked as the demo', () => {
  const notes = demoNotices()
  assert.deepEqual(notes.map((n) => DEMO_STEPS[n.step].id), ids.slice(1), 'every step but the healthy opening')
  assert.equal(new Set(notes.map((n) => n.id)).size, notes.length)
  for (const n of notes) assert.ok(n.title.startsWith('Demo · '), n.title)
  assert.equal(notes[0].title, 'Demo · Token budget at 80%: refund-assistant')
  assert.equal(notes[0].subtitle, 'payments · agentgateway')
  assert.equal(notes.find((n) => DEMO_STEPS[n.step].id === 'bypass')?.alertId, 'demo-bypass')
  assert.equal(notes[notes.length - 1].title, 'Demo · All healthy')
  // The app's own rule for a real server agrees: stepping forward one step is one new alert.
  const seen = seenOf(snap('budget-100'), 'demo')
  assert.deepEqual(alertsToNotify(seen, snap('injection'), 'demo').map((a) => a.id), ['demo-injection'])
})

test('the clock: play, pause, speed and restart', () => {
  let c = startClock(1, NOW)
  assert.equal(demoTime(c, NOW), 0)
  assert.equal(demoTime(c, NOW + 20000), 20)

  c = toggleClock(c, NOW + 20000)
  assert.equal(c.paused, true)
  assert.equal(demoTime(c, NOW + 90000), 20, 'a paused story does not move')

  c = toggleClock(c, NOW + 90000)
  assert.equal(c.paused, false)
  assert.equal(demoTime(c, NOW + 95000), 25)

  c = speedClock(c, 2, NOW + 95000)
  assert.equal(demoTime(c, NOW + 95000), 25, 'changing speed does not jump')
  assert.equal(demoTime(c, NOW + 100000), 35)
  assert.equal(demoTime(c, NOW + 9e6), DEMO_SECONDS, 'it stops at the end')

  // Play on a finished story starts it again, at the speed it had.
  const done = toggleClock(c, NOW + 9e6)
  assert.equal(done.paused, true)
  assert.equal(demoFinished(done.t), true)
  const again = toggleClock(done, NOW + 9e6 + 1000)
  assert.deepEqual(again, { t: 0, wall: NOW + 9e6 + 1000, speed: 2, paused: false })
})

test('what is handed to the system: the notifications and widget states still to come', () => {
  const fresh = demoPlan(startClock(1, NOW), NOW)
  assert.equal(fresh.notices.length, DEMO_STEPS.length - 1)
  assert.deepEqual(fresh.notices.map((n) => n.inSeconds), DEMO_STEPS.slice(1).map((s) => s.at))
  assert.equal(fresh.entries.length, DEMO_STEPS.length)
  assert.equal(fresh.entries[0].at, new Date(NOW).toISOString())
  // The widget flips amber, then red, then back, on these times.
  assert.deepEqual(fresh.entries.map((e) => e.snapshot.health), DEMO_STEPS.map((_, i) => demoSnapshot(i).health))
  assert.equal(Date.parse(fresh.entries[5].at) - NOW, 70000)
  assert.ok(Date.parse(fresh.until) > Date.parse(fresh.entries[9].at))

  // At 2x, part way through: only what is left, in half the time.
  const fast = speedClock(startClock(1, NOW), 2, NOW + 60000)
  const rest = demoPlan(fast, NOW + 60000)
  assert.equal(DEMO_STEPS[rest.notices[0].notice.step].id, 'bypass')
  assert.equal(rest.notices[0].inSeconds, 5)
  assert.equal(rest.entries[0].snapshot.health, 'warning')
  assert.equal(rest.entries.length, 1 + rest.notices.length)

  // Paused: nothing is scheduled, and the widget holds the step that is showing.
  const held = toggleClock(startClock(1, NOW), NOW + 75000)
  assert.deepEqual(demoAhead(held, NOW + 80000), [])
  const plan = demoPlan(held, NOW + 80000)
  assert.deepEqual(plan.notices, [])
  assert.deepEqual(plan.entries.map((e) => e.snapshot.health), ['incident'])
})
