/// <reference types="node" />
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baseUrl, fetchStatus, isLocal, sendsTokenInClear, StatusError, statusUrl, toSnapshot, type StatusResponse } from '../src/shared/client'

const reply = (over: Partial<StatusResponse> = {}): StatusResponse => ({
  mode: 'live', state: 'incident', reason: '2 calls went around the gateway in finance', short: 'Gateway bypass in finance',
  windowMinutes: 60, generatedAt: '2026-01-01T10:00:00Z',
  counts: { denied: 3, bypass: 2, budgetHits: 1, gatewaysDown: 1, gatewaysTotal: 2, agentsWithErrors: 1, agents: 14, calls: 900 },
  traffic: { callsLastMinute: 30, deniedLastMinute: 2 },
  alerts: [
    { seq: 7, id: 'bypass/finance/report-writer', at: '2026-01-01T09:58:00Z', severity: 'incident', kind: 'bypass', title: 'Gateway bypass', reason: 'r', agent: 'report-writer', namespace: 'finance', gateway: 'agentgateway', link: '/?agent=report-writer' },
    { seq: 5, id: 'denied/support/ticket-triage', at: '2026-01-01T09:50:00Z', severity: 'warning', kind: 'denied', resolved: true, title: 'Tool call denied', reason: 'r', agent: 'ticket-triage', namespace: 'support', gateway: 'agentgateway' },
  ],
  cursor: 7,
  ...over,
})

const server = (status: number, body: unknown, seen: { url?: string; auth?: string } = {}) =>
  async (url: string, init: { headers: Record<string, string> }) => {
    seen.url = url
    seen.auth = init.headers.Authorization
    return { status, json: async () => { if (body === undefined) throw new Error('not json'); return body } }
  }

test('the server state becomes the app health, with counts, traffic and alerts', () => {
  const s = toSnapshot(reply())
  assert.equal(s.health, 'incident')
  assert.equal(s.mode, 'live')
  assert.equal(s.short, 'Gateway bypass in finance')
  assert.deepEqual(s.counts, { denied: 3, bypass: 2, budgetHits: 1, gatewaysDown: 1, gatewaysTotal: 2, agentsWithErrors: 1, agents: 14, calls: 900 })
  assert.deepEqual(s.traffic, { callsLastMinute: 30, deniedLastMinute: 2 })
  assert.equal(s.alerts.length, 2)
  assert.equal(s.alerts[0].link, '/?agent=report-writer')
  assert.equal(s.alerts[1].resolved, true)
  assert.equal(s.cursor, 7)
})

test('each state and mode maps through', () => {
  for (const state of ['healthy', 'warning', 'incident']) assert.equal(toSnapshot(reply({ state })).health, state)
  for (const mode of ['live', 'simulated', 'replay']) assert.equal(toSnapshot(reply({ mode })).mode, mode)
  assert.equal(toSnapshot(reply({ mode: 'something-new' })).mode, 'live')
})

test('a reply without a known state is refused, not drawn as healthy', () => {
  for (const bad of [{}, { state: 'fine' }, null, 'ok', { error: 'nope' }]) {
    assert.throws(() => toSnapshot(bad as StatusResponse), (e: StatusError) => e.kind === 'invalid')
  }
})

test('missing fields get quiet defaults', () => {
  const s = toSnapshot({ mode: 'live', state: 'healthy', reason: '' })
  assert.equal(s.reason, 'All traffic is going through the gateway')
  assert.equal(s.short, s.reason)
  assert.equal(s.windowMinutes, 60)
  assert.equal(s.counts.denied, 0)
  assert.equal(s.traffic.callsLastMinute, 0)
  assert.deepEqual(s.alerts, [])
  assert.equal(s.cursor, 0)
})

test('odd alerts are tidied: unknown kind and severity, negative numbers, no id', () => {
  const s = toSnapshot(reply({
    counts: { denied: -4, bypass: 1.9 },
    alerts: [
      { seq: 9, id: 'x', title: 'New kind', severity: 'critical' as never, kind: 'quota' as never },
      { seq: 10, title: 'No id' },
    ],
    cursor: 3,
  }))
  assert.equal(s.counts.denied, 0)
  assert.equal(s.counts.bypass, 1)
  assert.equal(s.alerts.length, 1)
  assert.equal(s.alerts[0].severity, 'warning')
  assert.equal(s.alerts[0].kind, 'agent')
  assert.equal(s.cursor, 9, 'the cursor is never below an alert it carries')
})

test('state-change entries are left out, but still move the cursor', () => {
  const s = toSnapshot(reply({
    alerts: [
      { seq: 9, id: 's', title: 'Status is now healthy', severity: 'healthy' as never, kind: 'state' as never },
      { seq: 8, id: 'b', title: 'Gateway bypassed', severity: 'incident', kind: 'bypass', resolved: true },
    ],
    cursor: 9,
  }))
  assert.deepEqual(s.alerts.map((a) => a.id), ['b'])
  assert.equal(s.cursor, 9)
})

test('addresses: https by default, trailing slash dropped, query built', () => {
  assert.equal(baseUrl(' traffic.example.com/ '), 'https://traffic.example.com')
  assert.equal(baseUrl('http://127.0.0.1:8080//'), 'http://127.0.0.1:8080')
  assert.equal(baseUrl('  '), '')
  assert.equal(statusUrl('traffic.example.com'), 'https://traffic.example.com/api/status')
  assert.equal(statusUrl('https://t.example.com/', { alerts: 20, since: 0, windowMinutes: 60 }), 'https://t.example.com/api/status?window=60&alerts=20&since=0')
})

test('a clear-text address is flagged unless it is this device', () => {
  assert.equal(sendsTokenInClear('http://traffic.example.com'), true)
  assert.equal(sendsTokenInClear('https://traffic.example.com'), false)
  assert.equal(sendsTokenInClear('http://127.0.0.1:8080'), false)
  assert.equal(sendsTokenInClear('http://10.0.2.2:8080'), false)
  assert.equal(isLocal('http://localhost:8080/x'), true)
  assert.equal(isLocal('http://localhost.example.com'), false)
})

test('the token is sent as a bearer, to /api/status', async () => {
  const seen: { url?: string; auth?: string } = {}
  const s = await fetchStatus({ serverUrl: 'https://t.example.com/', token: ' abc ' }, { fetch: server(200, reply(), seen) })
  assert.equal(seen.url, 'https://t.example.com/api/status')
  assert.equal(seen.auth, 'Bearer abc')
  assert.equal(s.health, 'incident')
})

test('failures are named', async () => {
  const c = { serverUrl: 'https://t.example.com', token: 'abc' }
  const kind = (p: Promise<unknown>) => p.then(() => 'ok', (e: StatusError) => e.kind)
  assert.equal(await kind(fetchStatus({ serverUrl: '', token: 'abc' })), 'config')
  assert.equal(await kind(fetchStatus({ serverUrl: 'x.example.com', token: ' ' })), 'config')
  assert.equal(await kind(fetchStatus(c, { fetch: server(401, {}) })), 'unauthorized')
  assert.equal(await kind(fetchStatus(c, { fetch: server(500, {}) })), 'server')
  assert.equal(await kind(fetchStatus(c, { fetch: server(200, undefined) })), 'invalid')
  assert.equal(await kind(fetchStatus(c, { fetch: server(200, { hello: 'world' }) })), 'invalid')
  assert.equal(await kind(fetchStatus(c, { fetch: async () => { throw new Error('offline') } })), 'network')
})

test('a server that never answers is given up on', async () => {
  const hang = (_: string, init: { signal?: AbortSignal }) =>
    new Promise<never>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
  await assert.rejects(fetchStatus({ serverUrl: 'https://t.example.com', token: 'abc' }, { fetch: hang, timeoutMs: 20 }), (e: StatusError) => e.kind === 'network')
})
