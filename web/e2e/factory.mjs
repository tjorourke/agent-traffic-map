// Browser checks for the Explore drawer (the Factory tools) against a running app.
// Usage: node e2e/factory.mjs <base url> <batch 1-5> [screenshot dir]
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { mkdirSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { signInAdmin } from './admin.mjs'
import { mockAnalystOnly } from './mockonly.mjs'

const base = (process.argv[2] || 'http://localhost:5173/').replace(/\/?$/, '/')
const batch = Number(process.argv[3] || 1)
const shots = process.argv[4] || ''
if (shots) mkdirSync(shots, { recursive: true })
const fails = [], passes = [], info = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true })
const page = await context.newPage()
// Run demo (batch 1) and Ask (batch 4) call the analyst's model: mock only. They are for a signed-in admin.
if (batch === 1 || batch === 4) info.push(await mockAnalystOnly(context.request, base))
const csrf = batch === 1 || batch === 4 ? await signInAdmin(context, base) : ''
const errors = []
page.on('pageerror', e => errors.push(e.message))
// The egress tab is being rebuilt as an editor with its own endpoints. A server that does not have them yet answers 404, the tab says so
// itself, and the browser's note of that 404 is set aside here (and reported) instead of counted as a page error.
const egress404 = new Set()
page.on('console', m => { if (m.type() !== 'error') return; if (/404/.test(m.text()) && /\/api\/egress/.test(m.location().url || '')) egress404.add(new URL(m.location().url).pathname); else errors.push(m.text()) })
// Behind a dev server (vite's proxy) the API sees its own Host next to the browser's Origin and refuses every POST as cross-origin, which
// stops Run demo and Ask. Found by one empty question (refused with 400 before anything runs, or 403 by the origin check); the page's
// POSTs are then sent on without the Origin header, as a same-origin page's would pass.
const proxied = (await context.request.post(base + 'api/factory/ask', { headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin, 'X-CSRF-Token': csrf }, data: { question: '' } }).catch(() => null))?.status() === 403
if (proxied) await context.route(u => u.href.startsWith(base + 'api/'), r => { const { origin, ...headers } = r.request().headers(); return r.request().method() === 'GET' ? r.fallback() : r.continue({ headers }) })
const wait = ms => waitSettled(page, ms)
const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const go = async (q = '') => { await page.goto(base + q); await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await wait(900) }
const bodyText = () => page.locator('#fxbody').innerText()
// The header toggle is the only sign of Simulated: no banner, chip or overlay says it.
const banners = () => page.evaluate(() => (document.body.innerText.match(/SIMULATED/g) || []).length + document.querySelectorAll('.fx-banner.sim,.fx-chip.sim,#fxsim').length + (getComputedStyle(document.querySelector('#stage'), '::after').content.includes('SIMULATED') ? 1 : 0))
const tool = async name => {
  await page.evaluate(n => window.FACTORY.open(n), name)
  await page.waitForFunction(() => document.querySelector('#fxbody') && !document.querySelector('#fxbody').innerText.startsWith('Reading'), null, { timeout: 45000 })
  await wait(300)
}
const panel = async (name, file, re) => {
  await tool(name)
  const t = await bodyText()
  ok(name + ' panel', re.test(t) && !/undefined|NaN|\[object|SIMULATED/.test(t), t.replace(/\s+/g, ' ').slice(0, 300))
  await shot(file)
  return t
}
const mode = async m => {
  if (await page.locator('#fx').isVisible()) await page.click('#fx [data-fx="close"]')
  await page.click(`[data-mode="${m}"]`)
}
const download = async selector => {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click(selector)])
  return { name: d.suggestedFilename(), path: await d.path() }
}

if (batch === 1) {
  await go()
  ok('Live / Simulated toggle', (await page.locator('[data-mode="live"]').innerText()).trim() === 'Live' && /Simulated/.test(await page.locator('[data-mode="party"]').innerText()))
  ok('Live has no SIMULATED banner', await banners() === 0)
  await page.click('#fxbar [data-fx="rundemo"]')
  // The panel opens on whichever demo ran last, so pick Five steps before starting it.
  await page.click('#fxbody [data-fx="demomode:steps"]')
  await page.click('#fxbody [data-fx="rundemo"]')
  await page.waitForFunction(() => /as expected|not as expected/.test(document.querySelector('#fxbody').innerText) && !/running…|waiting/.test(document.querySelector('#fxbody').innerText), null, { timeout: 240000 })
  const demo = await (await page.request.get(base + 'api/factory/demo')).json()
  ok('demo: every step as expected', demo.steps.length === 5 && demo.steps.every(s => s.state === 'ok'), JSON.stringify(demo.steps.map(s => [s.name, s.state, s.status])))
  ok('demo: no token in the answer', !/eyJ[\w-]{20,}/.test(JSON.stringify(demo)))
  await shot('demo-run')
  await wait(20000) // spans are exported when they end, then batched
  await page.evaluate(() => { window.FACTORY.state.range = '24h'; window.FACTORY.state.trace = '' })
  await page.evaluate(() => window.FACTORY.load())
  const agentTrace = demo.steps[4].traceId
  await page.evaluate(id => { window.FACTORY.state.trace = id }, agentTrace)
  await panel('waterfall', 'waterfall-agent-run', /End to end/)
  const wf = await page.evaluate(id => window.FX.waterfall(window.FACTORY.data().ix, id), agentTrace)
  // One gateway: the A2A call in and the agent's model call out are both its spans, and no other gateway is in the trace.
  const kinds = await page.evaluate(id => window.FACTORY.data().ix.calls.filter(c => c.trace === id).map(c => [c.gw, c.kind]), agentTrace)
  ok('waterfall of the demo agent run goes through the one agentgateway', wf?.gateways.length === 1 && kinds.every(k => k[0] === wf.gateways[0]) && kinds.some(k => k[1] === 'a2a') && kinds.some(k => k[1] === 'llm'), JSON.stringify(wf && [wf.gateways, kinds]))
  ok('waterfall opens', await page.locator('#fxbody h2').isVisible())
  await page.evaluate(id => { window.FACTORY.state.trace = id }, demo.steps[0].traceId)
  await panel('waterfall', 'waterfall-denied', /denied:/i)
  await page.locator('#fxbody [data-fx^="pick:"]').first().click(); await wait(500)
  ok('deep link carries tool and trace', /fx=waterfall/.test(page.url()) && /wf=/.test(page.url()), page.url())
  const link = page.url()
  await page.goto(link); await page.waitForFunction(() => window.ready); await wait(2500)
  ok('deep link reopens the same trace', page.url().includes('wf=') && /End to end/.test(await bodyText()))
  await go('?open=' + encodeURIComponent('kpi:denied'))
  ok('deep link reopens an open card', await page.locator('.layer .modal').count() === 1)
  await panel('share', 'share', /Frozen snapshot/i)
  const snap = await download('#fxbody [data-fx="export"]')
  const html = readFileSync(snap.path, 'utf8')
  ok('snapshot holds no token', !/eyJ[\w-]{20,}\.eyJ/.test(html))
  const offline = await context.newPage()
  const offlineErrors = [], requests = []
  offline.on('pageerror', e => offlineErrors.push(e.message))
  offline.on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()) })
  const copy = `${shots || '/tmp'}/snapshot.html`
  await (await import('node:fs/promises')).copyFile(snap.path, copy)
  await offline.goto(pathToFileURL(copy).href); await offline.waitForFunction(() => window.ready, null, { timeout: 30000 })
  await offline.evaluate(() => window.FACTORY.open('waterfall')); await waitSettled(offline, 1200)
  ok('snapshot opens without the server', /Frozen snapshot/.test(await offline.locator('#fxbody').innerText()) && !requests.length && !offlineErrors.length, [...offlineErrors, ...requests].slice(0, 3).join(' | '))
  if (shots) await offline.screenshot({ path: `${shots}/snapshot-offline.png` })
  await offline.close()
  await go()
  await panel('diff', 'time-travel', /Added[\s\S]*Removed[\s\S]*Changed/i)
  // The panel has to show what the snapshots say, whatever they hold today. This used to look for one agent
  // as "added", which was only true while the oldest snapshot was older than that agent.
  const snaps = (await (await page.request.get(base + 'api/factory/snapshots')).json()).snapshots
  const tilesNow = () => page.evaluate(() => Object.fromEntries(['added', 'removed', 'changed'].map(k => [k, +document.querySelector('#fxbody .fx-tile.chg-' + k + ' b').textContent.replace(/\D/g, '')])))
  const count = l => ({ added: l.filter(c => c.change === 'added').length, removed: l.filter(c => c.change === 'removed').length, changed: l.filter(c => c.change === 'changed').length })
  if (snaps.length > 1) {
    const [from, to] = await page.evaluate(() => [...document.querySelectorAll('#fxbody [data-fxset="a"],#fxbody [data-fxset="b"]')].map(e => e.value))
    const last = (await (await page.request.get(base + 'api/factory/snapshots')).json()).snapshots.at(-1)
    const want = await page.evaluate(([a, b]) => window.FX.diff(a, b), [snaps[0].items, last.items])
    ok('time travel defaults to the oldest snapshot against now', from === snaps[0].at && to === 'now', from + ' -> ' + to)
    ok('time travel shows the difference between the two snapshots', JSON.stringify(await tilesNow()) === JSON.stringify(count(want)), JSON.stringify([await tilesNow(), count(want)]))
    const t = await bodyText(), named = want.filter(c => c.kind !== 'Credential').slice(0, 5)
    ok('time travel lists the changed objects by name', named.every(c => t.includes(c.name)), named.map(c => c.name).join(', '))
    info.push(`time travel: ${snaps.length} snapshots, oldest ${snaps[0].at}, ${JSON.stringify(count(want))}`)
  } else info.push('time travel: fewer than two snapshots, the snapshot comparison was not checked')
  // Before the oldest snapshot only the objects' own dates are left to go on.
  const early = await page.evaluate(() => [...document.querySelectorAll('#fxbody [data-fxset="a"] option')].map(o => [o.value, o.textContent]).find(o => o[1] === '7 days ago')[0])
  await page.selectOption('#fxbody [data-fxset="a"]', early); await wait(600)
  const since = await page.evaluate(([a]) => { const d = window.FACTORY.data(); return window.FX.sinceObjects(d.config.objects, Date.parse(a), d.now) }, [early])
  if (!snaps.length || Date.parse(snaps[0].at) > Date.parse(early)) {
    ok('time travel before the first snapshot says so and uses object dates', /No snapshot reaches back/.test(await bodyText()) && JSON.stringify(await tilesNow()) === JSON.stringify(count(since)), JSON.stringify([await tilesNow(), count(since)]))
  } else info.push('time travel: snapshots now reach back 7 days, so the fallback was not checked')
  await mode('party'); await wait(1200)
  ok('Simulated is shown by the header toggle alone', await banners() === 0 && await page.locator('[data-mode="party"]').getAttribute('aria-pressed') === 'true')
  await panel('diff', 'time-travel-simulated', /legacy-route/i)
  ok('Simulated panel has no SIMULATED banner', await banners() === 0)
}

if (batch === 2) {
  await go()
  await page.keyboard.press('i'); await wait(3000)
  ok('incident mode', await page.evaluate(() => document.documentElement.classList.contains('incident')) && /Failing agents/i.test(await bodyText()))
  await shot('incident')
  await page.keyboard.press('i'); await page.keyboard.press('Escape'); await wait(500)
  const who = await page.evaluate(() => window.FACTORY.load().then(d => d.ix.calls.find(c => c.identified && c.sub.startsWith('actor/'))?.agent || d.ix.calls.find(c => c.identified)?.agent))
  info.push('identity agent: ' + who)
  // Above 26 agents the map is grouped and the list is windowed, so find the agent's row first.
  const agq = page.locator('.agents [data-ta="agpanel"] input[data-taq]')
  await agq.fill(who || await page.evaluate(() => realAgents()[0]?.id)); await wait(600)
  // The list of matches drops over the rows while the box has the focus.
  await page.evaluate(() => document.activeElement.blur()); await wait(200)
  await page.locator(`#page [data-open="agent:${who || await page.evaluate(() => realAgents()[0]?.id)}"]`).first().hover(); await wait(1500)
  ok('identity path on hover', /sign-in-issuer[\s\S]*workload-issuer[\s\S]*k8s-credential-provider[\s\S]*tool/i.test(await page.locator('#fxid').innerText()))
  await page.locator('.agents [data-taclear]').click(); await page.evaluate(() => document.activeElement.blur())
  ok('the agent search is cleared again', await page.evaluate(() => !AG.q && !AG.sel.length))
  await shot('identity-path')
  await page.mouse.move(5, 890)
  await page.keyboard.press('h'); await wait(2500)
  ok('heat layer recolours the page', await page.locator('#stage .fx-hot').count() > 0 && /\/min/.test(await page.locator('#fxheat').innerText()))
  await shot('cost-heat')
  await page.keyboard.press('h')
  await page.keyboard.press('?'); await wait(600)
  ok('? opens the help panel, not the drawer', await page.locator('#helppanel [role=dialog]').isVisible() && !await page.locator('#fx').isVisible())
  await shot('help')
  await page.keyboard.press('Escape'); await wait(300)
  ok('Esc closes the help panel', await page.locator('#helppanel').count() === 0)
  await tool('keys')
  ok('Shortcuts is still a tab of the drawer', /Previous or next floor/.test(await bodyText()) && await page.locator('#fx [data-fx="tool:keys"][role=tab]').getAttribute('aria-selected') === 'true')
  await shot('shortcuts')
  await page.click('#fx [data-fx="close"]'); await wait(300)
  await page.evaluate(() => document.activeElement.blur())
  const focused = () => page.evaluate(() => { const e = document.activeElement, r = e.getBoundingClientRect(); return { key: e.getAttribute('data-open') || e.getAttribute('data-view'), x: Math.round(r.x), y: Math.round(r.y) } })
  await page.keyboard.press('ArrowRight'); const a = await focused()
  await page.keyboard.press('ArrowRight'); const b = await focused()
  await page.keyboard.press(']'); const c = await focused()
  ok('arrows move right and ] moves down a floor', a.key && b.x > a.x && c.y > b.y + 50, JSON.stringify([a, b, c]))
  await page.keyboard.press('Enter'); await wait(900)
  ok('Enter opens the focused card', await page.locator('.layer').count() === 1)
  await page.keyboard.press('Escape'); await wait(600)
  // Present story is gone: no button, no key, no panel.
  await page.keyboard.press('s'); await wait(500)
  ok('Present story is removed (no button, no panel, s does nothing)', await page.locator('[data-fx="present"]').count() === 0 && await page.locator('#fxstory').count() === 0 && await page.locator('.layer').count() === 0 && !/Present story/.test(await page.evaluate(() => document.body.innerText)))
}

if (batch === 3) {
  await go()
  await page.keyboard.press('x'); await wait(1500)
  const a = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('a11y'), motion: document.documentElement.dataset.motion, dashes: new Set([...document.querySelectorAll('.ln[data-a]')].map(e => e.style.strokeDasharray)).size, labelled: [...document.querySelectorAll('#stage [data-open]:not([aria-hidden="true"])')].every(e => e.getAttribute('aria-label') || e.textContent.trim()), lines: document.querySelectorAll('.ln[data-a]').length }))
  ok('accessibility: reduced motion and solid panels', a.cls && a.motion === 'reduced', JSON.stringify(a))
  ok('accessibility: every control has a name', a.labelled)
  info.push('line patterns on the real overview: ' + a.lines + ' lines, ' + a.dashes + ' patterns')
  await shot('accessibility-real')
  await mode('party'); await wait(2000)
  ok('accessibility: line patterns differ by agent', await page.evaluate(() => new Set([...document.querySelectorAll('.ln[data-a]')].map(e => e.style.strokeDasharray)).size) >= 3)
  await shot('accessibility-simulated')
  await page.keyboard.press('x'); await wait(800)
  await mode('live'); await wait(2500)
  const phone = await context.newPage()
  await phone.setViewportSize({ width: 390, height: 844 })
  phone.on('pageerror', e => errors.push(e.message))
  await phone.goto(base); await phone.waitForSelector('#oncall .fx-tiles', { timeout: 60000 })
  const t = await phone.locator('#oncall').innerText()
  ok('phone view: KPIs, alerts, affected agent', /Requests, 24 h[\s\S]*Affected agent[\s\S]*Active alerts/i.test(t) && !/undefined|NaN/.test(t), t.slice(0, 300))
  ok('phone view: no sideways scroll', await phone.evaluate(() => document.querySelector('#oncall').scrollWidth <= 390))
  if (shots) await phone.screenshot({ path: `${shots}/phone.png`, fullPage: true })
  await phone.close()
  await tool('whatif')
  const t2 = await bodyText()
  ok('what-if panel', /Newly denied/i.test(t2), t2.slice(0, 400))
  info.push('what-if fixes: ' + await page.locator('#fxbody [data-fxset="fix"] option').allInnerTexts())
  await shot('whatif')
  info.push('what-if default replayed: ' + (/Requests replayed\s*([\d,]+)/i.exec(await bodyText()) || [])[1])
  await page.fill('#fxbody [data-fxset="approver"]', 'platform-lead')
  const zip = await download('#fxbody [data-fx="bundle"]')
  const bytes = readFileSync(zip.path)
  ok('PR bundle holds the diff, simulation and approver', bytes.readUInt32LE(0) === 0x04034b50 && ['proposed.yaml', 'change.diff', 'simulation.json', 'PULL_REQUEST.md', 'Approver: platform-lead'].every(n => bytes.includes(n)))
  if (shots) await (await import('node:fs/promises')).copyFile(zip.path, `${shots}/pr-bundle.zip`)
}

if (batch === 4) {
  await go()
  await panel('blast', 'blast-radius', /Holders/i)
  const secrets = await page.locator('#fxbody [data-fxset="secret"] option').evaluateAll(o => o.map(x => x.value))
  const key = secrets.find(Boolean)
  if (key) { await page.selectOption('#fxbody [data-fxset="secret"]', key); await wait(600) }
  const bt = await bodyText()
  ok('blast radius: gateway key reaches agents', /Holders/i.test(bt) && !!key, bt.slice(0, 500))
  await shot('blast-radius-gateway-key')
  const config = await (await page.request.get(base + 'api/factory/config')).text()
  ok('config endpoint holds no literal credential', !/eyJ[\w-]{20,}\.|sk-[A-Za-z0-9]{16,}|"Bearer [A-Za-z0-9]/.test(config))
  await panel('budgets', 'budgets', /Month-end forecast/i)
  await page.locator('#fxbody [data-fxbudget]').first().fill('10'); await page.locator('#fxbody [data-fxbudget]').first().press('Tab'); await wait(600)
  ok('budgets: a planning figure flags a forecast over it', /forecast over by/.test(await bodyText()))
  await page.evaluate(() => localStorage.removeItem('afx.budgets'))
  await panel('alerts', 'alerts', /Webhook delivery: off/)
  await tool('ask')
  await page.fill('#fxbody [data-fxset="q"]', 'How many requests did each gateway service handle in the last 24 hours?')
  await page.click('#fxask button')
  await page.waitForFunction(() => !!document.querySelector('#askanswer, .fx-ask-error'), null, { timeout: 130000 })
  const answer = await bodyText()
  ok('ask: answered in plain words without the database statement', !/\bSELECT\b|\bFROM\b|\bSQL\b/.test(answer) && await page.locator('#askanswer').count() === 1 && await page.locator('#askresult table tbody tr, #askresult .fx-ask-chart li').count() > 0, answer.slice(0, 700))
  await shot('ask')
  await wait(20000)
  // The link to the question's own waterfall is there when the answer carries a trace id.
  if (await page.locator('#fxbody [data-fxfresh]').count()) {
    await page.locator('#fxbody [data-fxfresh]').click(); await wait(3000)
    ok('ask: its own model call shows in the UI', /LLM call|model/i.test(await bodyText()))
    await shot('ask-own-waterfall')
  } else ok('ask: its own model call shows in the UI', false, 'the answer has no link to its own waterfall: ' + answer.replace(/\s+/g, ' ').slice(-300))
  await panel('a2a', 'delegation', /Delegations seen/i)
  await mode('party'); await wait(1500)
  await panel('a2a', 'delegation-simulated', /Delegations seen/i)
  await panel('alerts', 'alerts-simulated', /new egress destination/i)
}

if (batch === 5) {
  await go()
  await tool('egress')
  const et = await bodyText()
  info.push('egress (real): ' + (await page.locator('#egressyaml').count() ? await page.locator('#egressyaml').innerText() : 'no destinations recorded'))
  ok('egress panel', /Destination/i.test(et) && !/undefined|NaN/.test(et), et.slice(0, 300))
  await shot('egress')
  if (shots && await page.locator('#egressyaml').count()) await (await import('node:fs/promises')).writeFile(`${shots}/real-egress.yaml`, await page.locator('#egressyaml').innerText())
  await panel('slots', 'slot-sizing', /Recommended pool size/i)
  await panel('fleet', 'fleet', /Discovered environment/i)
  await mode('party'); await wait(1200)
  await tool('egress')
  await panel('fleet', 'fleet-simulated', /Sample environment/i)
  await tool('egress')
  ok('egress yaml from simulated destinations', /kind: EgressPolicy/.test(await bodyText()))
  await shot('egress-simulated')
  if (shots) await (await import('node:fs/promises')).writeFile(`${shots}/simulated-egress.yaml`, await page.locator('#egressyaml').innerText())
}

// Party mode has to stay fluid in every batch.
await go('?fleet=10k')
await wait(2000)
const fps = await page.evaluate(() => new Promise(done => { let n = 0; const t0 = performance.now(); const tick = t => { n++; t - t0 < 5000 ? requestAnimationFrame(tick) : done(n / (t - t0) * 1000) }; requestAnimationFrame(tick) }))
ok('party 10k at 30 fps or more', fps >= 30, fps.toFixed(1))
ok('party 10k has no SIMULATED banner', await banners() === 0)
await shot('party-10k')
ok('no page errors', !errors.length, [...new Set(errors)].slice(0, 6).join(' | '))
await browser.close()
if (proxied) info.push('the API refuses this base URL as an origin (a dev proxy), so the page\'s POSTs were sent without the Origin header')
if (egress404.size) info.push('this server has no egress editor endpoints yet (404, not counted as a page error): ' + [...egress404].join(', '))
info.forEach(i => console.log('INFO', i))
console.log(`fps at 10k: ${fps.toFixed(1)}`)
console.log(`${passes.length} passed, ${fails.length} failed`)
passes.forEach(p => console.log('PASS', p))
fails.forEach(f => console.log('FAIL', f))
process.exit(fails.length ? 1 : 0)
