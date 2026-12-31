// The links out of the page: "Open in kagent" on an agent and "Open in agentgateway UI" on a gateway.
// Usage: node e2e/links.mjs <base url> [screenshot dir]
// Live (/) has to have KAGENT_UI_URL set on the server. The gateway link needs a uiUrl on a registered
// gateway; when the registry has none yet, the test adds one to the /api/v5 answer in the browser only
// (nothing is written anywhere) and says so. It follows no link beyond the first request and signs in nowhere.
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
const base = (process.argv[2] || 'http://localhost:5203/').replace(/\/?$/, '/')
const shots = process.argv[3] || ''
const fails = [], passes = [], notes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: +(process.env.WIDTH || 1440), height: +(process.env.HEIGHT || 900) }, ignoreHTTPSErrors: true })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const ready = async () => { await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await waitSettled(page, 600) }
const FAKE_UI = 'https://gateway-ui.example.test:41637/ui/'
// What a link is, read off the element.
const linkIn = (scope, kind) => page.evaluate(([scope, kind]) => {
  const a = document.querySelector(`${scope} a[data-extlink="${kind}"]`)
  return a && { href: a.getAttribute('href'), target: a.getAttribute('target'), rel: a.getAttribute('rel') || '', text: a.textContent.trim(), shown: a.getBoundingClientRect().width > 0 }
}, [scope, kind])
const right = (l, href, text) => !!l && l.href === href && l.target === '_blank' && /\bnoopener\b/.test(l.rel) && l.shown && (!text || l.text === text)

try {
  // ---- Live ----
  await page.goto(base); await ready()
  const v5 = await page.evaluate(() => ({ live: isLive(), kagent: liveData?.kagentUiUrl || '', agents: AGENTS.filter(a => a.id !== OUTSIDERS).map(a => ({ id: a.id, name: a.name, namespace: a.namespace })), outsiders: AGENTS.some(a => a.id === OUTSIDERS), gw: D.gateways.map(g => ({ id: g.id, name: g.name, kind: g.kind, uiUrl: g.uiUrl || '' })) }))
  ok('live: the page is Live and has agents', v5.live && v5.agents.length > 0, JSON.stringify(v5).slice(0, 120))
  ok('live: /api/v5 carries the kagent UI address', /^https?:\/\/[^/]+/.test(v5.kagent) && !v5.kagent.endsWith('/'), v5.kagent || 'kagentUiUrl is empty: set KAGENT_UI_URL on the server')
  const a = v5.agents.find(x => x.id === 'egress-good') || v5.agents[0]
  const want = `${v5.kagent}/agents/${encodeURIComponent(a.namespace)}/${encodeURIComponent(a.name)}`
  ok('live: kagentUrl is <base>/agents/<namespace>/<name>', await page.evaluate(id => kagentUrl(id), a.id) === want, want)
  ok('live: every agent of the cluster has a link', await page.evaluate(() => AGENTS.filter(x => x.id !== OUTSIDERS).every(x => kagentLink(x).includes('target="_blank"'))))
  ok('live: callers that are not agents have none', await page.evaluate(() => kagentLink(OUTSIDERS) === '' && kagentLink({ id: 'x', name: 'x', namespace: 'outside' }) === '' && kagentLink({ id: 'x', name: 'x', namespace: '' }) === '' && kagentLink('no-such-agent') === ''))

  // The agent's card.
  await page.evaluate(id => openModal('agent:' + id), a.id); await waitSettled(page, 500)
  let l = await linkIn('#layers', 'kagent')
  ok('live: the agent card has Open in kagent, new tab, noopener', right(l, want, 'Open in kagent'), JSON.stringify(l))
  await shot('08-open-in-kagent')
  // A click goes to that address in a new tab and leaves this page as it was.
  const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 10000 }), page.click('#layers a[data-extlink="kagent"]')])
  const first = await popup.waitForRequest(r => r.isNavigationRequest(), { timeout: 10000 }).then(r => r.url()).catch(() => popup.url())
  ok('live: a click opens that address in a new tab', first === want || popup.url().startsWith(v5.kagent), `${first} ${popup.url()}`)
  ok('live: the new tab cannot reach this page (noopener)', await popup.evaluate(() => window.opener === null).catch(() => true))
  await popup.close()
  ok('live: the card is still open after the click', await page.evaluate(() => stack.length === 1))
  await page.evaluate(() => closeAll()); await waitSettled(page, 300)

  // The selected agent: beside Open details, and beside the Open pill in the Topology.
  await page.evaluate(id => setContext(id), a.id); await waitSettled(page, 1500)
  l = await linkIn('.ctxbar', 'kagent')
  ok('live: the selected agent has Open in kagent beside Open details', right(l, want, 'Open in kagent'), JSON.stringify(l))
  await shot('08-open-in-kagent-selected')
  await page.evaluate(() => setContext('')); await waitSettled(page, 800)
  // The Open pill is only drawn when the Topology shows single agents. A big fleet is grouped by namespace,
  // so the answer is cut down to one namespace in the browser to see the pill.
  const patch = fn => page.route('**/api/v5*', async route => { const r = await route.fetch(), j = await r.json(); fn(j); await route.fulfill({ response: r, json: j }) })
  if (await page.evaluate(() => lodOn())) {
    notes.push(`the Topology groups a fleet this size by namespace, so the canvas pill was checked with /api/v5 cut down to namespace ${a.namespace} in the browser`)
    await patch(j => { const keep = new Set(j.agents.filter(x => x.namespace === a.namespace).map(x => x.id)); j.agents = j.agents.filter(x => keep.has(x.id)); j.routes = j.routes.filter(r => keep.has(r.agent)); j.events = j.events.filter(e => keep.has(e.agent)) })
    await page.goto(base); await ready()
  }
  await page.evaluate(id => setContext(id), a.id); await waitSettled(page, 1500)
  l = await linkIn('#topo', 'kagent')
  ok('live: the Topology has a kagent pill beside the Open pill', await page.evaluate(() => !!document.querySelector('#topo .openpill')) && right(l, want), JSON.stringify(l))
  await shot('08-open-in-kagent-pill')
  await page.unroute('**/api/v5*'); await page.goto(base); await ready()

  // The gateway's card.
  const ext = v5.gw.find(g => g.kind === 'external')
  ok('live: there is an external gateway', !!ext)
  let uiUrl = ext?.uiUrl || ''
  if (ext && !uiUrl) {
    notes.push(`no registered gateway has a uiUrl yet, so ${FAKE_UI} was added to the /api/v5 answer in the browser for the gateway checks`)
    uiUrl = FAKE_UI
    await patch(j => { for (const g of j.gateways) if (g.kind === 'external') g.uiUrl = FAKE_UI })
    await page.goto(base); await ready()
  }
  if (ext) {
    await page.evaluate(id => openModal('gateway:' + id), ext.id); await waitSettled(page, 500)
    l = await linkIn('#layers', 'agentgateway')
    ok('live: the gateway card has Open in agentgateway UI, new tab, noopener', right(l, uiUrl, 'Open in agentgateway UI'), JSON.stringify(l))
    ok('live: the gateway link is never the admin port', !/:15000\b/.test(l?.href || ''))
    await shot('08-open-in-agentgateway-ui')
    await page.evaluate(() => closeAll())
    // Without a uiUrl, or with one that is not http(s), there is no link.
    await page.unroute('**/api/v5*')
    for (const [what, value] of [['no uiUrl', ''], ['a javascript: uiUrl', 'javascript:alert(1)'], ['a uiUrl with a password', 'https://u:p@gateway-ui.example.test/']]) {
      await patch(j => { for (const g of j.gateways) { if (value) g.uiUrl = value; else delete g.uiUrl } })
      await page.goto(base); await ready()
      await page.evaluate(id => openModal('gateway:' + id), ext.id); await waitSettled(page, 400)
      ok(`live: a gateway with ${what} has no link`, await page.evaluate(() => stack.length === 1 && !document.querySelector('#layers a[data-extlink]')))
      await page.evaluate(() => closeAll()); await page.unroute('**/api/v5*')
    }
    // No kagent address: no kagent link either.
    await patch(j => { delete j.kagentUiUrl })
    await page.goto(base); await ready()
    await page.evaluate(id => openModal('agent:' + id), a.id); await waitSettled(page, 400)
    ok('live: with no kagent address the agent card has no link', await page.evaluate(id => stack.length === 1 && !document.querySelector('#layers a[data-extlink]') && kagentLink(id) === '', a.id))
    await page.evaluate(() => closeAll()); await page.unroute('**/api/v5*')
  }

  // The Add gateway form. The form is the page's own; an admin session is pretended in the page only, and nothing is saved.
  await page.goto(base); await ready()
  await page.evaluate(() => { closeAll(); closeSettings(true); openSettings() })
  await page.waitForSelector('#gwadmin'); await page.waitForFunction(() => GWA.list !== null)
  await page.evaluate(() => { AUTH = { configured: true, signedIn: true, name: 'E2E Admin', admin: true, csrf: '' }; drawGateways(); return gwAct('add') })
  await page.waitForSelector('#gwform')
  const field = await page.evaluate(() => { const i = document.querySelector('#gwform [data-gwf="uiUrl"]'), lab = i?.closest('label'); return i && { label: lab.querySelector('span').textContent, hint: lab.querySelector('small').textContent, required: i.required, value: i.value } })
  ok('form: Add gateway has the optional field Gateway UI address', !!field && field.label === 'Gateway UI address' && /^Optional/.test(field.hint) && !field.required && field.value === '', JSON.stringify(field))
  await page.locator('#gwform [data-gwf="uiUrl"]').scrollIntoViewIfNeeded()
  await page.fill('#gwform [data-gwf="uiUrl"]', '  ' + FAKE_UI + ' ')
  ok('form: what is typed there is sent as uiUrl, trimmed', await page.evaluate(() => formBody(GWA.form).uiUrl) === FAKE_UI)
  ok('form: left empty it is sent empty', await page.evaluate(() => formBody({ ...GWA.form, uiUrl: '' }).uiUrl) === '')
  await shot('08-add-gateway-ui-address')
  await page.evaluate(() => { gwAct('cancel'); closeSettings(true) })

  // ---- Simulated ----
  await page.goto(base + '?fleet=5'); await ready()
  ok('simulated: the page is not Live', await page.evaluate(() => !isLive() && AGENTS.length > 0))
  ok('simulated: no agent has a kagent link', await page.evaluate(() => AGENTS.every(x => kagentLink(x) === '' && kagentUrl(x.id) === '' && kagentPill(x.id, 0, 0, 20) === '')))
  ok('simulated: no gateway has a UI link', await page.evaluate(() => D.gateways.every(g => gatewayUiLink({ ...g, uiUrl: 'https://gateway-ui.example.test/ui/' }) === '')))
  const sim = await page.evaluate(() => AGENTS[0].id)
  await page.evaluate(id => openModal('agent:' + id), sim); await waitSettled(page, 400)
  ok('simulated: the agent card has no link out', await page.evaluate(() => stack.length === 1 && !document.querySelector('a[data-extlink]')))
  await page.evaluate(() => closeAll())
  await page.evaluate(id => setContext(id), sim); await waitSettled(page, 1000)
  ok('simulated: the selected agent has Open details and no link out', await page.evaluate(() => !!document.querySelector('.ctxbar .openbtn') && !document.querySelector('a[data-extlink]')))
  await page.evaluate(() => { setContext(''); openModal('gateway:' + D.gateways[0].id) }); await waitSettled(page, 400)
  ok('simulated: the gateway card has no link out', await page.evaluate(() => stack.length === 1 && !document.querySelector('a[data-extlink]')))
  ok('no page errors', errors.length === 0, errors.join(' | ').slice(0, 300))
} catch (e) {
  fails.push('the run stopped: ' + e.message.split('\n')[0].slice(0, 300))
} finally {
  await browser.close()
}
console.log(passes.map(p => 'PASS  ' + p).join('\n'))
if (notes.length) console.log(notes.map(n => 'NOTE  ' + n).join('\n'))
if (fails.length) { console.log(fails.map(f => 'FAIL  ' + f).join('\n')); console.log(`\n${passes.length} passed, ${fails.length} failed`); process.exit(1) }
console.log(`\n${passes.length} checks passed`)
