/// <reference types="node" />
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, clock, kindLabel, lastAlert, metrics, webLink, type Alert, type Snapshot } from '../src/shared/model'
import { alertsToNotify, change, dotsFor, MAX_NOTIFICATIONS, seenOf, sparksFor } from '../src/shared/rules'
import { sample, STATES } from '../src/shared/sample'

const alert = (seq: number, over: Partial<Alert> = {}): Alert => ({
  id: `a${seq}`, seq, at: '2026-01-01T10:00:00Z', severity: 'warning', kind: 'denied', title: 'Tool call denied', reason: 'r', agent: 'ticket-triage', namespace: 'support', gateway: 'agentgateway', ...over,
})
const snap = (alerts: Alert[], over: Partial<Snapshot> = {}): Snapshot => ({ ...sample('warning'), alerts, cursor: Math.max(0, ...alerts.map((a) => a.seq)), ...over })
const S = 'https://t.example.com'

test('the first refresh against a server raises nothing', () => {
  assert.deepEqual(alertsToNotify(null, snap([alert(4)]), S), [])
  assert.deepEqual(alertsToNotify({ cursor: 1, health: 'healthy', server: 'https://other.example.com' }, snap([alert(4)]), S), [])
})

test('only alerts issued since the last refresh are raised, and not resolved ones', () => {
  const prev = { cursor: 4, health: 'warning' as const, server: S }
  const got = alertsToNotify(prev, snap([alert(6), alert(5, { resolved: true }), alert(4), alert(3)]), S)
  assert.deepEqual(got.map((a) => a.seq), [6])
})

test('an unchanged reply raises nothing, however often it is read', () => {
  const s = snap([alert(6), alert(5)])
  let seen = seenOf(snap([alert(5)]), S)
  assert.equal(alertsToNotify(seen, s, S).length, 1)
  seen = seenOf(s, S)
  assert.equal(alertsToNotify(seen, s, S).length, 0)
  assert.equal(alertsToNotify(seen, s, S).length, 0)
})

test('incidents come first, and one refresh raises at most a few', () => {
  const prev = { cursor: 0, health: 'healthy' as const, server: S }
  const many = [alert(1), alert(2), alert(3, { severity: 'incident', kind: 'bypass' }), alert(4), alert(5)]
  const got = alertsToNotify(prev, snap(many), S)
  assert.equal(got.length, MAX_NOTIFICATIONS)
  assert.equal(got[0].seq, 3)
  assert.deepEqual(got.slice(1).map((a) => a.seq), [5, 4])
})

test('a server whose numbering restarted does not replay its list', () => {
  assert.deepEqual(alertsToNotify({ cursor: 90, health: 'warning', server: S }, snap([alert(2), alert(1)]), S), [])
})

test('state moves are named for the haptic', () => {
  assert.equal(change(undefined, 'incident'), 'none')
  assert.equal(change('healthy', 'healthy'), 'none')
  assert.equal(change('healthy', 'warning'), 'worse')
  assert.equal(change('warning', 'incident'), 'worse')
  assert.equal(change('incident', 'healthy'), 'better')
})

test('nothing moves on the traffic strip without traffic', () => {
  assert.equal(dotsFor(0), 0)
  assert.equal(dotsFor(1), 1)
  assert.equal(dotsFor(30), 3)
  assert.equal(dotsFor(5000), 6)
  assert.equal(sparksFor(0, 40), 0)
  assert.equal(sparksFor(3, 0), 0, 'a denial with no traffic in the minute is not drawn as live')
  assert.equal(sparksFor(1, 40), 1)
  assert.equal(sparksFor(9, 40), 2)
})

test('the samples are whole snapshots, one per state', () => {
  for (const state of STATES) {
    const s = sample(state, Date.parse('2026-01-01T10:00:00Z'))
    assert.equal(s.health, state)
    assert.equal(s.mode, 'sample')
    assert.ok(s.short.length <= 32, `${state} short line fits the small widget`)
    assert.ok(s.alerts.every((a) => a.seq > 0 && !Number.isNaN(Date.parse(a.at))))
    assert.equal(s.cursor, s.alerts.length)
    assert.equal(metrics(s.counts).length, 4)
  }
  assert.equal(sample('healthy').traffic.deniedLastMinute, 0)
  assert.equal(lastAlert(sample('incident'))?.severity, 'incident')
})

test('web links stay on the server', () => {
  assert.equal(webLink('https://t.example.com/', { link: '/?agent=a&namespace=n' }), 'https://t.example.com/?agent=a&namespace=n')
  assert.equal(webLink('https://t.example.com', {}), 'https://t.example.com/')
  assert.equal(webLink('https://t.example.com', { link: 'https://evil.example.com/' }), 'https://t.example.com/')
  assert.equal(webLink('https://t.example.com', { link: '//evil.example.com/' }), 'https://t.example.com/')
})

test('times and labels', () => {
  const now = Date.parse('2026-01-01T10:00:00Z')
  assert.equal(ago('2026-01-01T09:59:50Z', now), 'now')
  assert.equal(ago('2026-01-01T09:48:00Z', now), '12 min ago')
  assert.equal(ago('2026-01-01T07:00:00Z', now), '3 h ago')
  assert.match(clock('2026-01-01T09:05:00Z'), /^\d\d:05$/)
  assert.equal(kindLabel('bypass'), 'Bypass')
  assert.equal(kindLabel('unheard-of'), 'Alert')
})
