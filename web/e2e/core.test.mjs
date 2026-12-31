// Unit tests for the sums behind the Factory tools: node --test e2e/core.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import '../public/v5/factory-core.js'
const FX = globalThis.FX

const span = (o) => ({ scope: 'agentgateway', svc: 'east.example', route: 'mcp-web', protocol: 'mcp', status: 200, ms: 10, ...o })
const records = {
  sessions: { 'session-1': 'alpha' },
  spans: [
    span({ t: 1000, trace: 'a', span: '1', tool: 'fetch_page', target: 'web', sub: 'actor/ns/session-1' }),
    span({ t: 2000, trace: 'b', span: '2', tool: 'web_search', target: 'web', sub: 'actor/ns/session-1' }),
    span({ t: 3000, trace: 'c', span: '3', tool: 'x', status: 403 }),
    { t: 4000, trace: 'd', span: 'r', svc: 'alpha', scope: 'agent', name: 'invoke_agent alpha', ms: 100 },
    span({ t: 4005, trace: 'd', span: 'g', parent: 'r', svc: 'west.example', route: 'llm-v1', protocol: 'llm', model: 'm', in: 100, out: 50, ms: 90 }),
    span({ t: 4010, trace: 'd', span: 's', parent: 'g', route: 'internal/llm:request', protocol: 'llm', model: 'm', in: 100, out: 50, cost: 0.5, ms: 80 }),
    { t: 4020, trace: 'd', span: 'k', parent: 's', svc: 'beta', scope: 'agent', name: 'invoke_agent beta', ms: 5 },
    // Today's path: the agent's model call goes to the one gateway and nowhere else.
    { t: 6000, trace: 'e', span: 'r2', svc: 'alpha', scope: 'agent', name: 'invoke_agent alpha', ms: 100 },
    span({ t: 6005, trace: 'e', span: 'g2', parent: 'r2', route: 'internal/llm:request', protocol: 'llm', model: 'm', in: 10, out: 5, cost: 0.1, key: 'test-key', ms: 80 }),
  ],
  events: [{ t: 5000, kind: 'egress', agent: 'alpha', space: 'ns', host: 'api.example.com:443', verdict: 'allow' }],
}
const ix = FX.index(records)

test('a model call observed at two gateways is counted once', () => {
  const s = FX.spend(ix, 0, 5000)
  assert.equal(s.rows.find(r => r.agent === 'alpha').tokens, 150)
  assert.equal(s.priced, true)
  const hops = ix.calls.filter(c => c.trace === 'd')
  assert.deepEqual(hops.map(c => [c.gw, c.counted]), [['west.example', false], ['east.example', true]])
  // With today's call as well: 150 + 15, nothing doubled.
  assert.equal(FX.spend(ix, 0, 10000).rows.find(r => r.agent === 'alpha').tokens, 165)
})
test('every call is labelled with one gateway, and only old rows name the removed one', () => {
  assert.equal(ix.calls[0].gw, 'east.example')
  assert.deepEqual([...new Set(ix.calls.filter(c => c.trace !== 'd').map(c => c.gw))], ['east.example'])
  assert.deepEqual(FX.waterfall(ix, 'e').gateways, ['east.example'])
  assert.equal(ix.calls.find(c => c.trace === 'e').agent, 'alpha', 'a call with only a key is placed by its trace')
})
test('an old two-hop trace stays readable, and the waterfall marks denial and slowest step', () => {
  const w = FX.waterfall(ix, 'd')
  assert.deepEqual(w.gateways.sort(), ['east.example', 'west.example'].sort())
  assert.deepEqual(w.rows.map(r => r.span), ['r', 'g', 's', 'k'])
  assert.equal(w.rows.find(r => r.span === 'g').gw, 'west.example')
  assert.equal(w.slowest, 's')
  assert.ok(FX.waterfall(ix, 'c').deniedAt)
  assert.equal(FX.traceList(ix)[0].id, 'e', 'newest first, not two-hop traces first')
})
test('what-if narrows a tool list', () => {
  const rule = FX.parseFix(`kind: AgentgatewayPolicy\nmetadata:\n  name: p\nspec:\n  x:\n    - 'mcp.tool.name in ["web_search"]'\n  targetRefs:\n    - kind: HTTPRoute\n      name: mcp-web\n`)
  assert.deepEqual(rule.allow, ['web_search'])
  const r = FX.whatIf(ix.calls, rule, 0)
  assert.deepEqual(r.newlyDenied.map(c => c.tool), ['fetch_page'])
  // The second record of an old two-hop call is not replayed twice.
  const rate = FX.whatIf(ix.calls, { type: 'rate', targets: [], limit: 1000, unit: 'Minutes' }, 0)
  assert.equal(rate.checked, ix.calls.filter(c => c.counted).length)
  assert.equal(rate.checked, ix.calls.length - 1)
})
test('diff, loops, egress yaml', () => {
  assert.deepEqual(FX.diff({ 'Agent/n/a': '1', 'Agent/n/b': '1' }, { 'Agent/n/a': '2', 'Agent/n/c': '1' }).map(c => c.change), ['changed', 'removed', 'added'])
  const d = FX.delegation(FX.index({ spans: [
    { t: 1, trace: 't', span: '1', svc: 'a', scope: 'agent', name: 'n' }, { t: 2, trace: 't', span: '2', parent: '1', svc: 'b', scope: 'agent', name: 'n' },
    { t: 3, trace: 't', span: '3', parent: '2', svc: 'a', scope: 'agent', name: 'n' }] }))
  assert.equal(d.loops.length, 1)
  const y = FX.egressYaml(FX.destinations(ix, () => 'ns'))
  assert.match(y, /kind: EgressPolicy[\s\S]*origin: "https:\/\/api.example.com"/)
})
test('zip is readable by size of its directory', () => {
  const z = FX.zip([['a.txt', 'hello']])
  assert.equal(new DataView(z.buffer).getUint32(0, true), 0x04034b50)
})
test('scope holds the index to one agent', () => {
  const a = FX.scope(ix, 'alpha')
  assert.equal(a.agent, 'alpha')
  assert.ok(a.calls.length && a.calls.every(c => c.agent === 'alpha'))
  assert.ok(a.calls.some(c => c.gw === 'east.example' && c.trace === 'd'), 'a gateway hop that names only a key is placed by its trace id')
  assert.ok(a.traces.has('d') && !a.traces.has('c'))
  assert.equal(a.events.length, 1)
  assert.equal(a.full, ix)
  const none = FX.scope(ix, 'nobody')
  assert.equal(none.calls.length, 0)
  assert.equal(none.traces.size, 0)
  assert.equal(none.events.length, 0)
  assert.equal(FX.scope(ix, ''), ix)
  // The denied call carries no subject and shares no trace, so no agent can be named for it.
  assert.equal(FX.unplaced(ix).total, ix.calls.filter(c => !c.identified).length)
  assert.ok(FX.unplaced(ix).total >= 1)
  assert.equal(FX.unplaced(ix).keyed, ix.calls.filter(c => !c.identified && c.key).length)
  assert.ok(FX.delegationOf(ix, 'alpha').edges.every(e => e.from === 'alpha' || e.to === 'alpha'))
})
