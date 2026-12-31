// Browser checks for the agent filter: node e2e/filter.mjs <url> [screenshot dir] [agent] [agent for the 7 day tools]
// With no agent named, the busiest one on the page is used for both.
import { chromium } from 'playwright'
const base = process.argv[2] || 'http://localhost:5173/', out = process.argv[3] || ''
let AG = process.argv[4] || '', AG7 = process.argv[5] || ''
const browser = await chromium.launch()
const TOOLS = ['waterfall','diff','incident','alerts','cost','budgets','blast','whatif','egress','a2a','slots','fleet','ask','demo','share']
let bad = 0
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) bad++ }
const state = page => page.evaluate(() => ({
  ctx: CTX, mode, range: M.range, span: M.span, scoped: typeof liveScoped !== 'undefined' && liveScoped ? liveScoped.agentFilter : null,
  routeAgents: [...new Set(ROUTES.map(r => r.agent))], calls: callsOf(ROUTES), llm: callsOf(ROUTES.filter(isLLM)), mcp: callsOf(ROUTES.filter(r => r.kind === 'mcp')), denied: denOf(ROUTES),
  eventAgents: [...new Set(EVENTS.map(e => e[1]))], events: EVENTS.length,
  kpis: [...document.querySelectorAll('#page .kpi')].map(e => e.innerText.replace(/\s+/g, ' ').trim()),
  chips: document.querySelectorAll('[data-ctxchip]').length, chipText: document.querySelector('[data-ctxchip]')?.innerText.replace(/\s+/g, ' ').trim() || '',
  feed: [...document.querySelectorAll('#page [data-open^="event:"]')].map(e => e.innerText.replace(/\s+/g, ' ').trim()),
}))
const settle = async page => { await page.waitForTimeout(400); await page.waitForFunction(() => !CTX || mode !== 'live' || (liveScoped && liveScoped.agentFilter === CTX), null, { timeout: 30000 }); await page.waitForTimeout(700) }
const modalText = page => page.evaluate(() => { const l = stack[stack.length - 1]; return l ? l.el.innerText.replace(/\s+/g, ' ').trim() : '' })
for (const [name, w, h] of [['desktop', 1600, 900], ['phone', 390, 844]]) {
  console.log('=====', name)
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: name === 'phone' ? 2 : 1 })
  const page = await ctx.newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  const shot = n => out ? page.screenshot({ path: `${out}/${name}-${n}.png` }) : null
  await page.goto(base + '?oncall=0'); await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await page.waitForTimeout(1500)
  if (await page.evaluate(() => mode) !== 'live') { await page.evaluate(() => setMode('live')); await page.waitForTimeout(3000) }
  await page.evaluate(() => document.querySelector('[data-range="24h"]')?.click()); await page.waitForTimeout(2500)
  const all = await state(page)
  AG ||= await page.evaluate(() => [...realAgents()].sort((a, b) => callsOf(routesOf(b.id)) - callsOf(routesOf(a.id)))[0].id); AG7 ||= AG
  console.log('ALL', JSON.stringify({ range: all.range, calls: all.calls, llm: all.llm, mcp: all.mcp, events: all.events, agents: all.routeAgents, kpis: all.kpis }))
  await shot('01-all-agents')
  // one click on the agent sets the context and opens nothing; Open then shows its card
  await page.evaluate(a => document.querySelector(`#page [data-open="agent:${a}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), AG)
  await page.waitForTimeout(1200)
  ok(await page.evaluate(() => CTX) === AG && await page.evaluate(() => stack.length) === 0, 'a click on the agent sets the context to ' + AG + ' and opens no card')
  await page.evaluate(() => document.querySelector('#page .ctxbar [data-agent-open]').click()); await page.waitForTimeout(1200)
  ok(/Filtered: /.test(await modalText(page)), 'Open shows the agent card, with the Filtered chip')
  await shot('02-agent-card')
  await page.keyboard.press('Escape'); await settle(page)
  ok(await page.evaluate(() => CTX) === AG, 'closing the card keeps the context')
  const f = await state(page)
  console.log('FILTERED', JSON.stringify({ scoped: f.scoped, calls: f.calls, llm: f.llm, mcp: f.mcp, denied: f.denied, events: f.events, kpis: f.kpis, chip: f.chipText }))
  ok(f.routeAgents.every(a => a === AG), 'every route on the page is ' + AG + ': ' + f.routeAgents)
  ok(f.eventAgents.every(a => a === AG), 'every event is ' + AG + ': ' + f.eventAgents + ' (' + f.events + ' events)')
  ok(f.feed.length === 0 || f.feed.every(t => t.includes(AG)), 'events feed rows name only ' + AG + ' (' + f.feed.length + ' rows shown)')
  ok(f.chips >= 1 && f.chipText.includes(AG), 'page shows chip: ' + f.chipText)
  ok(f.scoped === AG, 'server answered for agent=' + AG)
  await shot('03-overview-filtered')
  // the agentgateway box
  await page.evaluate(() => document.querySelector('#page [data-open="gateway:gw-a"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))); await page.waitForTimeout(1200)
  let t = await modalText(page); console.log('GATEWAY', t.slice(0, 420))
  ok(/Filtered: /.test(t), 'gateway card shows the chip')
  await shot('04-agentgateway-box'); await page.keyboard.press('Escape'); await page.waitForTimeout(600)
  // a line the agent uses: its LLM destination
  const dests = await page.evaluate(() => ({ used: [...new Set(ROUTES.map(r => destKey(r.to)))], unused: [...document.querySelectorAll('#page g[data-open]')].map(e => e.dataset.open).filter(k => /^(mcp|llm|a2a):/.test(k) && !ROUTES.some(r => destKey(r.to) === k)) }))
  console.log('DESTS', JSON.stringify(dests))
  if (dests.used[0]) { await page.evaluate(k => openModal(k, document.querySelector(`#page [data-open="${k}"]`)), dests.used[0]); await page.waitForTimeout(1200); t = await modalText(page); console.log('LINE', t.slice(0, 420)); ok(/Filtered: /.test(t) && !/made no request/.test(t), 'line ' + dests.used[0] + ' shows the agent’s data'); await shot('05-line-used'); await page.keyboard.press('Escape'); await page.waitForTimeout(600) }
  const un = dests.unused[0] || await page.evaluate(() => { const d = Object.keys(DEST).find(d => DEST[d].type === 'mcp'); return d ? destKey(d) : '' })
  if (un) { await page.evaluate(k => openModal(k, null), un); await page.waitForTimeout(1200); t = await modalText(page); console.log('UNTOUCHED', un, t.slice(0, 300)); ok(await page.evaluate(() => !!stack[stack.length - 1]?.el.querySelector('[data-ctxempty]')), 'untouched ' + un + ' shows the empty state'); await shot('06-line-untouched'); await page.keyboard.press('Escape'); await page.waitForTimeout(600) }
  for (const k of ['kpi:requests', 'llm:all', 'kpi:mcp']) { await page.evaluate(k => openModal(k, null), k); await page.waitForTimeout(900); t = await modalText(page); console.log('CARD', k, t.slice(0, 260)); await shot('07-' + k.replace(':', '-')); await page.keyboard.press('Escape'); await page.waitForTimeout(500) }
  // Factory tools at 7 days with an agent whose traffic is older
  await page.evaluate(a => setContext(a), AG7); await settle(page)
  await page.evaluate(() => { window.FACTORY.state.range = '7d' })
  for (const tool of TOOLS) {
    await page.evaluate(n => window.FACTORY.open(n), tool)
    await page.waitForFunction(() => !document.querySelector('#fxbody').innerText.startsWith('Reading'), null, { timeout: 30000 }); await page.waitForTimeout(300)
    const r = await page.evaluate(() => { const d = window.FACTORY.data(), b = document.querySelector('#fxbody'); return { chip: !!b.querySelector('[data-fxctx] [data-ctxchip]'), agents: [...new Set(d.ix.calls.map(c => c.agent))], calls: d.ix.calls.length, llm: d.ix.calls.filter(c => c.kind === 'llm').length, a2a: d.ix.calls.filter(c => c.kind === 'a2a').length, mcp: d.ix.calls.filter(c => c.kind === 'mcp').length, traces: d.ix.traces.size, fullCalls: d.full.calls.length, text: b.innerText.replace(/\s+/g, ' ').slice(0, 330) } })
    ok(r.chip && r.agents.every(a => a === AG7), `tool ${tool}: chip shown, calls only ${AG7}`)
    if (tool === 'waterfall') console.log('TOOLS DATA', JSON.stringify({ calls: r.calls, llm: r.llm, a2a: r.a2a, mcp: r.mcp, traces: r.traces, fullCalls: r.fullCalls }))
    console.log('   ', tool, '|', r.text.slice(Math.max(0, r.text.indexOf('are hidden.') + 11)).slice(0, 200))
    await shot('10-tool-' + tool)
  }
  // clear from the chip in the drawer
  await page.click('#fxbody [data-ctx-clear]'); await page.waitForTimeout(2500)
  const c = await state(page)
  ok(c.ctx === null && c.chips === 0, 'clearing the chip returns to all agents')
  ok(c.routeAgents.length > 1 || all.routeAgents.length <= 1, 'all agents are back: ' + c.routeAgents)
  await page.evaluate(() => document.querySelector('#fx [data-fx=close]').click()); await page.waitForTimeout(500); await shot('11-cleared')
  // simulated mode
  await page.evaluate(() => setMode('party', 5)); await page.waitForTimeout(1500)
  await page.evaluate(() => document.querySelector('#page [data-open="agent:refund-assistant"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))); await page.waitForTimeout(1500)
  const s = await state(page)
  ok(s.ctx === 'refund-assistant' && s.routeAgents.every(a => a === 'refund-assistant') && s.eventAgents.every(a => a === 'refund-assistant'), 'simulated: page held to refund-assistant, kpis ' + JSON.stringify(s.kpis))
  await shot('12-simulated-filtered')
  await page.evaluate(() => window.FACTORY.open('incident')); await page.waitForTimeout(900); await shot('13-simulated-incident')
  ok(await page.evaluate(() => window.FACTORY.data().ix.calls.every(c => c.agent === 'refund-assistant')), 'simulated tools held to refund-assistant')
  if (errors.length) { bad++; console.log('PAGE ERRORS', errors.slice(0, 5)) }
  await ctx.close()
}
// on-call phone view with a context in the link
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); const page = await ctx.newPage()
  await page.goto(base + '?ctx=' + AG); await page.waitForSelector('#oncall .fx-tiles', { timeout: 60000 }); await page.waitForTimeout(2500)
  const t = await page.locator('#oncall').innerText(); ok(/Filtered: /.test(t), 'on-call view shows the chip from a ?ctx= link: ' + t.replace(/\s+/g, ' ').slice(0, 160))
  if (out) await page.screenshot({ path: `${out}/phone-20-oncall-filtered.png` }); await ctx.close()
}
await browser.close()
console.log(bad ? `${bad} FAILED` : 'ALL OK'); process.exit(bad ? 1 : 0)
