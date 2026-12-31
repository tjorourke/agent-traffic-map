// Exercise the actual view functions without a browser. Layout and live API coverage
// belong to generic.mjs. Only the drawer's DOM boundary is stubbed here.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { AGENTS as participants, financeSteps } from '../src/finance.js'

test('each finance step supplies the data needed by the story panels', () => {
  const steps = financeSteps(Date.now())
  assert(steps.length > 1)
  for (const step of steps) {
    assert(step.sim.slots.length && step.events[0] && step.caption)
    assert(participants.every(agent => step.sim.life[agent].state))
  }
})

test('all Explore views render simulated records or their explicit Live-only state', async () => {
  const noop = () => {}
  const elements = new Map()
  const find = selector => {
    if (!elements.has(selector)) elements.set(selector, {
      dataset: {}, hidden: true, innerHTML: '', querySelector: find, querySelectorAll: () => [],
      addEventListener: noop, focus: noop, insertBefore: noop, setAttribute: noop, contains: () => false,
      replaceChildren() { this.innerHTML = '' },
    })
    return elements.get(selector)
  }
  const agents = [{ id: 'alpha', namespace: 'orchard' }, { id: 'beta', namespace: 'orchard' }]
  const routes = [{ kind: 'llm', agent: 'alpha', item: 'test', to: 'model', calls: 20 },
    { kind: 'mcp', agent: 'beta', item: 'inspect', to: 'tools', calls: 2 }]
  const ctx = vm.createContext({
    URL, URLSearchParams, TextEncoder, queueMicrotask, clearTimeout, setInterval: noop, addEventListener: noop,
    location: new URL('https://example.test'), document: { body: { appendChild: noop },
      addEventListener: noop, createElement: find, getElementById: () => null },
    stage: find('stage'), show: noop, enterLive: noop, enterParty: noop, setMode: noop, closeAll: noop,
    AGENTS: agents, A: Object.fromEntries(agents.map(a => [a.id, a])), FLEET: agents.length,
    ROUTES: routes, ALLROUTES: routes, D: { tools: { tools: ['inspect'] }, gateways: [{}] },
    FIXES: {}, WIDE: [], SUB: { pools: [] }, CTX: null, M: { span: 'last hour' },
    mode: 'party', callsOf: () => 22, denOf: () => 0, realAgents: () => agents, esc: String,
  })
  ctx.window = ctx
  for (const file of ['data', 'factory-core', 'factory-sim', 'egressui', 'factory']) {
    vm.runInContext(readFileSync(new URL('../public/v5/' + file + '.js', import.meta.url), 'utf8'), ctx, { filename: file })
  }
  const tabs = Array.from(find('div').innerHTML.matchAll(/role="tab" data-fx="tool:(\w+)"/g), m => m[1])
  assert.equal(tabs.length, 16)
  const failures = []
  for (const tab of tabs) {
    await ctx.FACTORY.open(tab)
    const body = find('#fxbody').innerHTML
    if (!body.startsWith('<h2>') || /role="alert"|Loading records|\bNaN\b|\bundefined\b/.test(body)) failures.push([tab, body.slice(0, 140)])
  }
  assert.deepEqual(failures, [])
})
