// Browser checks for the v5 views, Live (real data) and Party (simulated).
// Usage: node e2e/v5.mjs [base url] [screenshot dir]
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { waitSettled } from './settled.mjs'
const base = process.argv[2] || 'http://localhost:5173/'
const shots = process.argv[3] || ''
const fails = [], passes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => m.type() === 'error' && errors.push(m.text()))
const settle = () => waitSettled(page, 700)
const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const openKey = async key => { await page.evaluate(k => { closeAll(); closeSettings(true); openModal(k, null) }, key); await settle() }
const top = () => page.evaluate(() => stack.length ? stack[stack.length - 1].el.querySelector('.modal').innerText : '')
const modalOk = async (name, key, re) => {
  const before = errors.length
  await openKey(key)
  const t = await top()
  ok(name, t.length > 20 && errors.length === before && !/undefined|NaN|\[object/.test(t) && (!re || re.test(t)), errors.slice(before).join(' | ') || t.slice(0, 200))
}
const clean = async name => {
  const t = await page.evaluate(() => document.getElementById('stage').innerText)
  ok(name, !/undefined|NaN|\[object|\bnull\b/.test(t), (t.match(/.{0,60}(undefined|NaN|\[object|\bnull\b).{0,60}/) || [''])[0])
}
const self = async name => { const r = await page.evaluate(() => selfCheck()); ok(`${name}: ${r.checked} sums agree`, !r.failed.length, r.failed.join(' | ')) }

for (const mode of ['live', 'party']) {
  await page.goto(mode === 'live' ? base : base + '?fleet=5')
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 })
  await settle()
  const P = s => `${mode}: ${s}`
  const inventory = await page.evaluate(() => ({
    gateways: D.gateways.map(g => ({id:g.id, policies:g.policies.map(p=>p.name)})),
    grounded: ROUTES.every(r=>r.bypass ? !r.via.length : r.via.every(id=>D.gateways.some(g=>g.id===id))),
    drawn: [...document.querySelectorAll('#topo > g[data-open^="gateway:"]')].map(g=>g.dataset.open.slice(8)),
  }))
  ok(P('the topology draws each discovered gateway'), inventory.drawn.sort().join() === inventory.gateways.map(g=>g.id).sort().join())
  ok(P('all paths have valid gateway references'), inventory.grounded)
  if (mode === 'party') ok(P('one simulated gateway'), inventory.gateways.length===1)
  ok(P('source label'), (await page.locator('#status').innerText()).includes(mode === 'live' ? 'Live data' : 'Simulated data'))
  await clean(P('overview has no broken text'))
  for (const g of inventory.gateways) {
    await modalOk(P('gateway details'), 'gateway:' + g.id, /agentgateway/i)
    if (g.policies.length) await modalOk(P('policy details'), 'policy:' + g.id + ':' + g.policies[0])
  }
  await page.evaluate(() => closeAll())
  if (inventory.gateways.length) {
    await page.keyboard.press('Meta+k')
    await page.locator('#palette input').fill('agentgateway')
    ok(P('palette finds a gateway'), await page.locator('#palette [data-go^="gateway:"]').count() > 0)
    await page.keyboard.press('Escape'); await settle()
  }
  await self(P('overview'))
  if (mode === 'live') {
    await shot('live-overview-light')
    await page.click('[data-theme-set="dark"]'); await settle(); await shot('live-overview-dark')
    ok(P('dark theme'), await page.evaluate(() => document.documentElement.classList.contains('dark')))
    await page.click('[data-theme-set="light"]')
  }
  const k = await page.evaluate(() => {
    const by = [...AGENTS].sort((a, b) => b.calls - a.calls)
    const s = [...SERVERS].sort((a, b) => callsOf(routesTo(b)) - callsOf(routesTo(a)))
    const den = EVENTS.findIndex(e => e[4] === 1)
    return { agent: by[0].id, idle: by[by.length - 1].id, server: s[0], tool: D.tools[s[0]][0], pool: SUB.pools[0]?.id, worker: SUB.workers[0]?.id,
      llm: Object.keys(DEST).find(d => DEST[d].type === 'llm'), model: Object.keys(M.models)[0], gw: D.gateways.map(g => g.id),
      policy: D.gateways.flatMap(g => g.policies.map(p => `${g.id}:${p.name}`))[0], den, fix: Object.keys(FIXES)[0], wide: WIDE.length, dests: Object.keys(DEST) }
  })
  for (const key of ['requests', 'tokens', 'mcp', 'denied', 'latency']) await modalOk(P(`KPI ${key}`), 'kpi:' + key)
  await modalOk(P('agent modal'), 'agent:' + k.agent)
  await modalOk(P('idle agent modal'), 'agent:' + k.idle)
  // Opening an agent makes it the context for the whole page; the chip clears it.
  ok(P('opening an agent filters the page to it'), await page.evaluate(id => CTX === id && ROUTES.every(r => r.agent === id) && EVENTS.every(e => e[1] === id) && !!document.querySelector('#page [data-ctxchip]'), k.idle))
  await page.evaluate(() => { closeAll(); document.querySelector('#page [data-ctx-clear]').click() }); await settle()
  ok(P('the chip clears the filter'), await page.evaluate(() => CTX === null && !document.querySelector('[data-ctxchip]')))
  await modalOk(P('MCP server modal'), 'mcp:' + k.server)
  const rows = await page.locator('.layer .tlrow').count()
  ok(P('tool list has rows'), rows > 0, String(rows))
  for (const f of ['all', 'allowed', 'denied', 'unused']) {
    await page.locator(`.layer [data-tlf="${f}"]`).click()
    const want = +(await page.locator(`.layer [data-tlf="${f}"] b`).innerText())
    ok(P(`tool filter ${f}`), await page.locator('.layer .tlrow').count() === want)
  }
  await page.locator('.layer [data-tlf="all"]').click()
  await page.locator('.layer [data-tls="name"]').click()
  const names = await page.locator('.layer .tlrow .c-name b').allInnerTexts()
  ok(P('tool sort by name'), names.join() === [...names].sort((a, b) => a.localeCompare(b)).join())
  await page.locator('.layer [data-tlq]').fill(k.tool)
  ok(P('tool search'), (await page.locator('.layer .tlrow').count()) >= 1)
  await page.locator('.layer [data-tlq]').fill('zzzz-none')
  ok(P('tool search empty'), (await page.locator('.layer .tlrow').count()) === 0)
  await modalOk(P('tool modal'), `tool:${k.server}:${k.tool}`)
  // Nested: from a server card open a tool, then go back.
  await openKey('mcp:' + k.server)
  await page.locator('.layer .tlrow').first().click(); await settle()
  ok(P('nested modal with back'), await page.locator('[data-back]').count() === 1)
  await page.keyboard.press('Escape'); await settle()
  ok(P('Escape returns to the card below'), await page.evaluate(() => stack.length) === 1)
  await modalOk(P('LLM modal'), 'llm:all')
  if (k.llm) await modalOk(P('LLM route modal'), 'llm:' + k.llm)
  if (k.model) await modalOk(P('model modal'), 'model:' + k.model)
  for (const g of k.gw) await modalOk(P(`gateway ${g}`), 'gateway:' + g)
  if (k.policy) await modalOk(P('policy modal'), 'policy:' + k.policy)
  if (k.den >= 0) await modalOk(P('event modal'), 'event:' + k.den)
  for (const d of k.dests.filter(d => d.startsWith('a2a') || d.startsWith('bypass') || d === 'kyc-agent').slice(0, 2)) await modalOk(P('destination ' + d), await page.evaluate(x => destKey(x), d))
  if (k.pool) {
    await modalOk(P('all pools'), 'pool:all', /Worker pools/)
    await modalOk(P('pool modal'), 'pool:' + k.pool)
    await modalOk(P('worker modal'), 'worker:' + k.worker, /slots used/)
    ok(P('worker slots are bounded'), await page.locator('.layer .slot').count() <= 60)
    ok(P('pressure dial'), (await openKey('pool:all'), await page.locator('.layer svg.dial').count()) >= 1)
    await openKey('agent:' + k.agent)
    ok(P('Hosted on'), await page.locator('.layer [data-hosted]').innerText().then(t => /Hosted on|Suspended|Not an agent/.test(t)))
  }
  await page.evaluate(() => { closeAll(); setContext(null) })

  // Card-origin animation and the palette.
  await page.locator('.kpi').first().click()
  ok(P('card-origin animation'), await page.waitForFunction(() => stack.length && stack[0].origin, null, { timeout: 3000 }).then(() => true, () => false))
  await page.keyboard.press('Escape'); await settle()
  await page.keyboard.press('Meta+k')
  await page.locator('#palette input').fill(k.tool)
  ok(P('palette finds a tool'), await page.locator('#palette [role=option]').count() > 0)
  await page.keyboard.press('Enter'); await settle()
  ok(P('palette opens it'), await page.evaluate(() => stack.length) === 1)
  await page.evaluate(() => closeAll())

  // Agents panel: the type-ahead search, its chips, and namespace grouping.
  const agq = page.locator('.agents [data-ta="agpanel"] input[data-taq]'), agopt = page.locator('.agents .talist [role=group][aria-label="Agents"] [data-taopt]')
  ok(P('the old agent search box is gone'), await page.locator('[data-agq]').count() === 0 && await agq.count() === 1)
  await agq.fill(k.agent.slice(0, 5)); await waitSettled(page, 250)
  ok(P('agent search'), await page.locator('.agentrow').count() >= 1 && await page.evaluate(q => AG.q === q, k.agent.slice(0, 5)))
  ok(P('agent search offers matches as you type'), await page.locator('.agents .talist').isVisible() && await agopt.count() >= 1)
  await agopt.first().click(); await waitSettled(page, 250)
  const picked1 = await page.evaluate(() => ({ sel: AG.sel.map(x => x.type + ':' + x.id), q: AG.q, rows: [...document.querySelectorAll('.agents .agentrow')].map(r => r.dataset.id) }))
  ok(P('a picked match becomes a chip and filters the list to it'), await page.locator('.agents .tachip').count() === 1 && picked1.sel.length === 1 && picked1.sel[0].startsWith('agent:') && picked1.q === '' && picked1.rows.length === 1 && 'agent:' + picked1.rows[0] === picked1.sel[0], JSON.stringify(picked1))
  await page.locator('.agents [data-taclear]').click(); await waitSettled(page, 250)
  ok(P('clear empties the search'), await page.locator('.agents .tachip').count() === 0 && await page.evaluate(() => !AG.q && !AG.sel.length) && await agq.inputValue() === '')
  await page.evaluate(() => document.activeElement?.blur())
  // The list is grouped by namespace to begin with; the button switches it off and on again.
  const grp = page.locator('[data-aggroup]')
  ok(P('namespace grouping'), await grp.getAttribute('aria-pressed') === 'true' && await page.locator('.agents .grouprow[data-group]').count() >= 1)
  await grp.click(); await waitSettled(page, 250)
  ok(P('By namespace switches the grouping off'), await grp.getAttribute('aria-pressed') === 'false' && await page.locator('.agents .grouprow').count() === 0 && await page.locator('.agents .agentrow').count() >= 1)
  await grp.click(); await waitSettled(page, 250)
  ok(P('and on again'), await grp.getAttribute('aria-pressed') === 'true' && await page.locator('.agents .grouprow[data-group]').count() >= 1)

  // Settings.
  await page.locator('button[data-settings]').click(); await settle()
  for (const v of ['bgLight:neutral', 'art:icons', 'accent:teal', 'glass:strong', 'motion:reduced']) await page.locator(`[data-set="${v}"]`).click()
  ok(P('settings apply'), await page.evaluate(() => { const d = document.documentElement.dataset; return d.accent === 'teal' && d.glass === 'strong' && d.art === 'icons' && d.motion === 'reduced' }))
  if (mode === 'live') {
    ok(P('external gateway listed'), await page.evaluate(() => D.gateways.filter(g => g.kind === 'external').every(g => document.querySelector('#extgw').innerText.includes(g.name))))
    await page.locator('#extgw').scrollIntoViewIfNeeded(); await shot('live-settings-gateways')
  }
  await page.locator('[data-settings-reset]').click()
  await page.keyboard.press('Escape'); await settle()

  // Advisor.
  await page.locator('[data-view="advisor"]').click(); await settle()
  ok(P('advisor cards'), await page.locator('.advcard').count() > 0)
  await clean(P('advisor has no broken text'))
  if (mode === 'live') await shot('live-advisor')
  await page.locator('[data-advloc="kagent"]').click(); await settle()
  ok(P('advisor location pill'), await page.locator('.advitem:not([data-loc="kagent"])').count() === 0)
  await page.locator('[data-advclear]').first().click()
  await page.locator('[data-advview="list"]').click(); await settle()
  ok(P('advisor list'), await page.locator('.advrow[data-kind]').count() > 0)
  await page.locator('[data-advq]').fill('zzzz-none')
  ok(P('advisor search'), await page.locator('.advempty').count() === 1)
  await page.locator('[data-advq]').fill('')
  await page.locator('[data-advview="cards"]').click()
  const fix = await page.evaluate(() => advisories()[0]?.key)
  if (fix) { await modalOk(P('advisory preview'), 'fix:' + fix, /evidence/i); await modalOk(P('advisory detail'), 'advice:' + fix) }
  await page.evaluate(() => closeAll())
  await page.locator('[data-view="overview"]').click(); await settle()

  if (mode === 'live') {
    // The server whose tools were called most, so the list shows real rows.
    await openKey('mcp:' + await page.evaluate(() => [...SERVERS].sort((a, b) => callsOf(routesTo(b).filter(r => r.item !== '(no tool)' && !r.denied)) - callsOf(routesTo(a).filter(r => r.item !== '(no tool)' && !r.denied)))[0])); await shot('live-mcp-tools')
    await openKey('pool:all'); await shot('live-worker-pools')
    if (inventory.gateways.length) { await openKey('gateway:' + inventory.gateways[0].id); await shot('live-gateway') }
    await modalOk(P('trace join'), 'trace:0'); await shot('live-trace-join')
    ok(P('trace has both services'), await page.evaluate(() => new Set(M.traces[0]?.spans.map(s => s.service)).size) >= 2)
    await modalOk(P('unavailable list'), 'gaps')
    await page.evaluate(() => closeAll())
    for (const r of ['1h', '24h', '7d']) { await page.locator(`[data-range="${r}"]`).click(); await waitSettled(page, 2500); ok(P('range ' + r), await page.evaluate(x => M.range === x, r)) }
  }
}

// A gateway whose admin summary cannot be read still draws, and says its policies are unknown.
await page.route('**/api/v5*', async route => {
  const v = await (await route.fetch()).json()
  v.gateways = [{ ...v.gateways[0], policies: [], summary: undefined, error: 'admin URL not reachable' }]
  await route.fulfill({ json: v })
})
await page.goto(base); await page.waitForFunction(() => window.ready); await settle()
const one = await page.locator('#topo > g[data-open^="gateway:"]').allTextContents()
ok('a gateway that cannot be read still draws as one box and says so', one.length === 1 && /policies unknown/.test(one[0]), one.join(' | '))
await page.unroute('**/api/v5*')

// Mode switching and Replay.
await page.goto(base); await page.waitForFunction(() => window.ready)
await page.locator('button[data-mode="party"]').click(); await settle()
ok('switch to Party', (await page.locator('#status').innerText()).includes('Simulated'))
await page.locator('button[data-mode="live"]').click(); await waitSettled(page, 2500)
ok('switch back to Live', (await page.locator('#status').innerText()).includes('Live data'))
await page.locator('button[data-mode="replay"]').click(); await waitSettled(page, 1500)
ok('Replay stays on the home page, under its header', !page.url().includes('classic.html') && new URL(page.url()).searchParams.get('mode') === 'replay' && await page.locator('#embed').count() === 1 && await page.locator('#page nav.seg').isVisible() && await page.locator('button[data-mode="replay"]').getAttribute('aria-pressed') === 'true', page.url())
await page.locator('button[data-mode="live"]').click(); await waitSettled(page, 2500)
ok('Live closes Replay and the overview is back', await page.locator('#embed').count() === 0 && await page.locator('#topo').isVisible())

// Scale.
for (const fleet of ['50', '1k', '10k']) {
  await page.goto(`${base}?fleet=${fleet}`); await page.waitForFunction(() => window.ready, null, { timeout: 60000 }); await waitSettled(page, 1500)
  await clean(`party ${fleet}: no broken text`); await self(`party ${fleet}`)
  ok(`party ${fleet}: virtualised agents`, await page.locator('.agents .vl .agentrow, .agents .vl .grouprow').count() < 40)
  // Up to 60 agents are drawn one by one (the canvas scrolls); past that the Topology is always by namespace.
  if (fleet === '50') ok('party 50: every agent has its own box, none grouped', await page.locator('.nsnode').count() === 0 && await page.locator('#topo [data-open^="agent:"]').count() === 50)
  else ok(`party ${fleet}: topology grouped`, await page.locator('.nsnode').count() > 0 && await page.locator('[data-topogroup="agents"][disabled]').count() === 1)
}
const fps = await page.evaluate(() => new Promise(done => { let n = 0; const t0 = performance.now(); const tick = t => { n++; t - t0 < 4000 ? requestAnimationFrame(tick) : done(n / (t - t0) * 1000) }; requestAnimationFrame(tick) }))
console.log(`fps at 10k in Party: ${fps.toFixed(1)}; first render ${Math.round(await page.evaluate(() => window.firstRenderMs))} ms`)

ok('no page errors', !errors.length, [...new Set(errors)].slice(0, 6).join(' | '))
await browser.close()
console.log(`${passes.length} passed, ${fails.length} failed`)
fails.forEach(f => console.log('FAIL', f))
process.exit(fails.length ? 1 : 0)
