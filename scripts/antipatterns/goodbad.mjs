// Run demo, Good vs Bad: the toggle, a real run against the agw-antipatterns sample
// (scripts/quick.sh up), and what the map shows afterwards.
// Usage: node e2e/goodbad.mjs <base url> [screenshot dir] [--no-run]
//   --no-run   check the toggle and the map from the last run, without starting one
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright')
import { signInAdmin } from '../../web/e2e/admin.mjs'
const base = (process.argv[2] || process.env.APP_URL).replace(/\/?$/, '/')
const shots = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : ''
const noRun = process.argv.includes('--no-run')
const fails = [], passes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: +(process.env.WIDTH || 1440), height: +(process.env.HEIGHT || 900) } })
await page.context().addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
if (!noRun) await signInAdmin(page.context(), base)
const errors = []
page.on('pageerror', e => errors.push(e.message))
const shot = async (name, full = false) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: full }) }
const ready = async () => { await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await page.waitForTimeout(700) }
const say = t => console.log(new Date().toTimeString().slice(0, 8) + '  ' + t)
const top = () => page.evaluate(() => stack.length ? stack[stack.length - 1].el.querySelector('.modal').innerText : '')
const openKey = async key => { await page.evaluate(k => { closeAll(); closeSettings(true); openModal(k, null) }, key); await page.waitForTimeout(700) }

await page.goto(base + '?fx=demo'); await ready()
await page.waitForSelector('.fx-seg')
const seg = await page.locator('.fx-seg button').allInnerTexts()
ok('Run demo has a Five steps | Good vs Bad toggle', seg.join('|') === 'Five steps|Good vs Bad', seg.join('|'))
// The panel opens on whichever run happened last, so pick Five steps before checking it.
await page.click('[data-fx="demomode:steps"]'); await page.waitForTimeout(300)
ok('Five steps keeps its own button', await page.locator('.fx-seg button').first().getAttribute('aria-pressed') === 'true' && /Run demo now|Running/.test(await page.locator('[data-fx="rundemo"]').last().innerText()))
await page.click('[data-fx="demomode:goodbad"]')
ok('Good vs Bad has its own run button and says what it does', /Run Good vs Bad now|Running/.test(await page.locator('[data-fx="rundemo:goodbad"]').innerText()) && /sample agents/.test(await page.locator('#fxbody').innerText().catch(() => page.locator('body').innerText())))
await page.click('[data-fx="demomode:steps"]')
ok('switching back shows the five steps again', await page.locator('[data-fx="rundemo:goodbad"]').count() === 0)
await page.click('[data-fx="demomode:goodbad"]')

let run
if (!noRun) {
  say('starting a Good vs Bad run (the looping agent takes about two minutes)')
  await page.click('[data-fx="rundemo:goodbad"]')
  const started = Date.now()
  for (;;) {
    await page.waitForTimeout(10000)
    run = await (await page.request.get(base + 'api/factory/demo')).json()
    say(`steps finished: ${run.steps.filter(s => s.state === 'ok' || s.state === 'failed').length} of ${run.steps.length}${run.error ? ' error: ' + run.error : ''}`)
    if (!run.running) break
    if (Date.now() - started > 9 * 60000) { fails.push('the run did not finish in nine minutes'); break }
  }
} else run = await (await page.request.get(base + 'api/factory/demo')).json()
ok('the run is a Good vs Bad run with every pair', run.mode === 'goodbad' && new Set(run.steps.map(s => s.group)).size === 6 && run.steps.length === 15, `${run.mode} ${run.steps.length} ${run.error || ''}`)
ok('every step showed what it should', run.steps.length > 0 && run.steps.every(s => s.state === 'ok'), JSON.stringify(run.steps.filter(s => s.state !== 'ok').map(s => [s.name, s.state, s.note])))
ok('each pair has a good and a bad twin', [...new Set(run.steps.map(s => s.group))].every(g => ['good', 'bad'].every(t => run.steps.some(s => s.group === g && s.twin === t))))
ok('no token in the answer', !/eyJ[\w-]{20,}/.test(JSON.stringify(run)))
await page.waitForTimeout(1500)
const rows = await page.locator('.fx-t tbody tr').count()
ok('the panel lists every step with its twin', rows === run.steps.length && (await page.locator('.fx-t .fx-chip.bad').count()) >= 9, `${rows} rows`)
await shot('good-vs-bad-run-demo')

if (!noRun) { say('waiting 50s for the records to reach the app'); await page.waitForTimeout(50000) }
const v = await (await page.request.get(base + 'api/v5?range=1h')).json()
const R = v.routes, has = f => R.some(f)
ok('bypass: bypass-bad reached the model and the MCP server directly', has(r => r.agent === 'bypass-bad' && r.bypass && r.kind === 'llm') && has(r => r.agent === 'bypass-bad' && r.bypass && r.kind === 'mcp'), JSON.stringify(R.filter(r => r.agent === 'bypass-bad')))
ok('bypass: bypass-good went through the gateway and never round it', has(r => r.agent === 'bypass-good' && r.via.length) && !has(r => r.agent === 'bypass-good' && r.bypass))
const adv = v.advisories
const holds = who => adv.filter(a => a.who === who && a.title === 'Holds a key in its environment').map(a => a.before).join(' ')
ok('detector: secret-bad holds a provider key in its environment', /UPSTREAM_PROVIDER_API_KEY/.test(holds('secret-bad')), holds('secret-bad'))
ok('detector: bypass-bad holds the provider key of the model it calls directly', /OPENAI_API_KEY/.test(holds('bypass-bad')), holds('bypass-bad'))
// The good twins call with their actor token: none holds a gateway key, and none is flagged for sharing a ModelConfig.
const note = who => adv.filter(a => a.who === who && a.title === 'Shared gateway key')
ok('detector: secret-good has no key warning', holds('secret-good') === '' && !adv.some(a => a.who === 'secret-good' && a.title === 'Holds a key in its environment'), holds('secret-good'))
ok('detector: no good twin is warned about a key', !adv.some(a => /-good$/.test(a.who) && a.title === 'Holds a key in its environment'), JSON.stringify(adv.filter(a => /-good$/.test(a.who) && /key/i.test(a.title)).map(a => [a.who, a.title])))
ok('detector: a good twin holds no gateway key and resolves to its own identity', note('secret-good').length === 0 && v.agents.find(a => a.id === 'secret-good')?.identity?.subject === 'agw-antipatterns/secret-good', JSON.stringify(note('secret-good')))
ok('detector: secret-bad is warned for the provider key only', /UPSTREAM_PROVIDER_API_KEY/.test(holds('secret-bad')) && !/x-agw-api-key/.test(holds('secret-bad')), holds('secret-bad'))
ok('detector: upstream secret held by MCP server pods names leaky-mcp', adv.some(a => /upstream secrets? held by MCP server pods/.test(a.title) && /leaky-mcp/.test(JSON.stringify(a))), JSON.stringify(adv.filter(a => /upstream/.test(a.title))))
ok('429: limit-bad stopped by the rate limit', has(r => r.agent === 'limit-bad' && r.denied?.policy === 'localRateLimit'), JSON.stringify(R.filter(r => r.agent === 'limit-bad').map(r => [r.to, r.calls, r.denied])))
ok('429: limit-bad stopped by the budget', has(r => r.agent === 'limit-bad' && r.denied?.policy === 'enterpriseBudget'))
ok('429: limit-good was never refused', !has(r => r.agent === 'limit-good' && r.denied))
const limited = adv.find(a => a.who === 'limit-bad' && /stopped by a limit/.test(a.title))
ok('detector: limit-bad stopped by a limit, with a real count', !!limited && parseInt(limited.title) >= 2, JSON.stringify(adv.filter(a => a.who === 'limit-bad').map(a => a.title)))
ok('detector: the open MCP route is named', adv.some(a => /with no tool rules/.test(a.title) && /antipatterns-open/.test(JSON.stringify(a))), JSON.stringify(adv.filter(a => /tool rules|rate limit/.test(a.title)).map(a => [a.title, a.before])))
ok('detector: the open MCP route has no rate limit either', adv.some(a => /with no rate limit/.test(a.title) && /antipatterns-open/.test(JSON.stringify(a))))
ok('open route: openroute-bad called delete_all_orders and nothing stopped it', has(r => r.agent === 'openroute-bad' && r.to === 'mcp-antipatterns-open' && r.item === 'delete_all_orders' && !r.denied))
ok('egress: egress-bad blocked by atenet-egress', has(r => r.agent === 'egress-bad' && r.kind === 'egress' && r.denied?.at === 'egress'), JSON.stringify(R.filter(r => r.agent === 'egress-bad')))
const egress = await (await page.request.get(base + 'api/egress?range=1h&namespace=agw-antipatterns')).json()
ok('egress: authorised internal HTTP request', egress.namespaces.some(ns => ns.destinations.some(d => d.host === 'egress-probe.agw-antipatterns.svc.cluster.local' && d.allowed > 0 && d.agents.includes('egress-good'))))
ok('only the intentional bypass is present', has(r => r.bypass) && R.every(r => !r.bypass || r.agent === 'bypass-bad'))
ok('guardrail: guard-bad denied by promptGuard', has(r => r.agent === 'guard-bad' && r.denied?.policy === 'promptGuard' && r.calls >= 3), JSON.stringify(R.filter(r => r.agent === 'guard-bad').map(r => [r.to, r.calls, r.denied])))
ok('guardrail: guard-good passed', has(r => r.agent === 'guard-good' && r.kind === 'llm' && !r.denied) && !has(r => r.agent === 'guard-good' && r.denied))

// The map itself.
await page.goto(base + '?range=1h'); await ready()
const selfCheck = await page.evaluate(() => selfCheck())
ok(`the page's own sums agree (${selfCheck.checked})`, !selfCheck.failed.length, selfCheck.failed.join(' | '))
const topo = await page.locator('#topo').evaluate(e => e.textContent)
const drawn = await page.evaluate(() => ({ dashed: document.querySelectorAll('#topo path.trunk.bypass[stroke-dasharray], #topo path.ln[stroke-dasharray]').length, pills: [...document.querySelectorAll('#topo g.linepill')].map(g => g.textContent.trim()) }))
ok('map: a live bypass line is drawn', drawn.dashed > 0 && drawn.pills.some(t => /^bypass · /.test(t)), JSON.stringify(drawn))
ok('map: the blocked egress is drawn', /egress blocked/.test(topo))
await shot('map-bypass-and-egress-live')
for (const [agent, name, re] of [['bypass-bad', 'bypass-line-live', /bypass|direct/i], ['egress-bad', 'egress-blocked', /atenet-egress/], ['guard-bad', 'guardrail-denials', /promptGuard/], ['limit-bad', 'real-429s', /localRateLimit|enterpriseBudget/]]) {
  await page.goto(base + '?range=1h&ctx=' + agent); await ready()
  await openKey('agent:' + agent)
  const t = await top()
  ok(`agent card of ${agent} shows it`, re.test(t) && !/undefined|NaN|\[object/.test(t), t.slice(0, 240))
  await shot(name)
}
await page.goto(base + '?range=1h'); await ready()
await page.click('[data-view="advisor"]'); await page.waitForTimeout(900)
const advText = await page.locator('#stage').innerText()
ok('Advisor lists the key held by secret-bad', /Holds a key in its environment/.test(advText) || adv.some(a => a.who === 'secret-bad'), advText.slice(0, 200))
await shot('secret-detectors')
ok('Advisor lists the MCP route with no tool rules', /MCP routes? with no tool rules/.test(advText), advText.slice(0, 200))
await page.getByText(/MCP routes? with no tool rules/).first().click(); await page.waitForTimeout(900)
const openText = await page.locator('body').innerText()
ok('the open route card names antipatterns-open', /antipatterns-open/.test(openText), openText.slice(-300))
await shot('open-route')
ok('no page error', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(passes.map(p => 'PASS  ' + p).join('\n'))
if (fails.length) { console.log(fails.map(f => 'FAIL  ' + f).join('\n')); process.exit(1) }
console.log(`\n${passes.length} checks passed`)
