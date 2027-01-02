import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EMPTY_AGENT_FILTER, chipFacetCount, filterAgents, namespaceFacets, parseAgentFilter, toggleChip, toggleNamespace } from '../src/shared/agent-filters'
import { sample } from '../src/shared/sample'

const NOW = Date.parse('2027-01-02T12:00:00Z')
const agents = sample('healthy', NOW).fleet!.agents

test('sample finance agents can be narrowed by namespace and chip', () => {
  assert.equal(agents.length, 6)
  const payments = toggleNamespace(EMPTY_AGENT_FILTER, 'payments')
  assert.deepEqual(filterAgents(agents, payments).map((a) => a.name).sort(), ['invoice-triage', 'invoice-triage', 'refund-assistant'])
  const both = toggleNamespace(payments, 'risk')
  assert.equal(filterAgents(agents, both).length, 5)
  const running = toggleChip(EMPTY_AGENT_FILTER, 'running')
  assert.ok(filterAgents(agents, running).every((a) => a.state === 'running'))
})

test('state chips replace each other and facet counts follow the other filters', () => {
  const running = toggleChip(EMPTY_AGENT_FILTER, 'running')
  const suspended = toggleChip(running, 'suspended')
  assert.deepEqual(suspended.chips, ['suspended'])
  const payments = toggleNamespace(EMPTY_AGENT_FILTER, 'payments')
  const ns = namespaceFacets(agents, toggleChip(EMPTY_AGENT_FILTER, 'running'))
  const pay = ns.find((n) => n.ns === 'payments')!
  assert.equal(pay.count, filterAgents(agents, toggleChip(payments, 'running')).length)
  const deniedAfterRunning = chipFacetCount(agents, running, 'denied')
  assert.equal(deniedAfterRunning, filterAgents(agents, toggleChip(running, 'denied')).length)
})

test('saved filters ignore unknown chips', () => {
  const saved = parseAgentFilter(JSON.stringify({ q: 'pay', namespaces: ['payments'], chips: ['running', 'nope'] }))
  assert.deepEqual(saved, { q: 'pay', namespaces: ['payments'], chips: ['running'] })
  assert.deepEqual(parseAgentFilter('not json'), EMPTY_AGENT_FILTER)
})
