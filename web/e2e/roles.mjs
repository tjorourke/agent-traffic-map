// What each visitor is offered: Run demo, Ask and Fix it's Verify are for a signed-in admin, everyone else is told why.
// Built page, mocked API, no cluster: npm run build && node e2e/roles.mjs
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { preview } from 'vite'
const W = fileURLToPath(new URL('..', import.meta.url))
const srv = await preview({ root: W, preview: { port: 0, host: '127.0.0.1' } }), base = srv.resolvedUrls.local[0]
const b = await chromium.launch()
const now = new Date().toISOString()
const route = (item, policy, reason) => ({ agent: 'a1', to: 'github', kind: 'mcp', item, calls: 3, via: ['gw-a'], denied: { at: 'gw-a', policy, reason }, last: now })
const v5 = { generatedAt: now, discovery: [], cluster: 'c', range: '7d', agents: [{ id: 'a1', name: 'a1', namespace: 'n1', runtime: 'r', running: false, state: 'Ready', since: -1, series: Array(24).fill(0), offers: { github: ['x'] }, env: [], gatewayKey: [], gatewayOf: [], credentialResolutions: 0 }], pools: [], servers: [{ id: 'github', name: 'github', viaGateway: true, tools: ['x', 'y'], allowed: null }], llms: [], gateways: [{ id: 'gw-a', name: 'g', kind: 'in-cluster', detail: 'd', carries: ['mcp'], policies: [{ name: 'slow', type: 'Rate limit', denied: 3 }] }], routes: [route('x', 'slow', 'limit'), route('y', 'rules', '')], events: [], eventTotal: 0, series: { requests: Array(24).fill(0), mcp: Array(24).fill(0), denied: Array(24).fill(0) }, p95Ms: 0, p95Calls: 0, p95By: {}, tokens: { total: 0, input: 0, output: 0, calls: 0 }, models: [], advisories: [{ who: 'wide', kind: 'Credentials', title: '1 upstream secret held by MCP server pods', desc: 'd', loc: 'both', before: 'b', after: 'a', evidence: 'e', sev: 2 }], identityChecks: [], traces: [], unavailable: [], sources: {} }
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : x) }
for (const [who, me] of [['not configured', { configured: false }], ['visitor', { configured: true, signedIn: false }], ['viewer', { configured: true, signedIn: true, name: 'V', admin: false, csrf: 'c', adminRole: 'ops' }], ['admin', { configured: true, signedIn: true, name: 'A', admin: true, csrf: 'tok' }]]) {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } }), p = await ctx.newPage(), errs = [], posts = []
  p.on('pageerror', e => errs.push(e.message))
  let polls = 0
  await ctx.route('**/api/**', r => {
    const u = new URL(r.request().url()).pathname, m = r.request().method()
    if (m === 'POST') posts.push([u, r.request().headers()['x-csrf-token']])
    if (u === '/api/v5') return r.fulfill({ json: v5 })
    if (u === '/api/auth/me') return r.fulfill({ json: { name: '', signedIn: false, admin: false, ...me } })
    if (u === '/api/factory/demo') return r.fulfill({ json: { running: false, configured: true, steps: [], mode: '' } })
    if (u === '/api/factory/ask') return r.fulfill({ json: { answer: 'There was 1 recorded call.', columns: ['n'], rows: [{ n: 1 }] } })
    if (u === '/api/fixit/plan') return r.fulfill({ json: { issue: 'x', where: 'cluster-gateway', whereLabel: 'in-cluster', summary: 'PLAN', notes: [], dryRun: {} } })
    if (u === '/api/fixit/check') return r.fulfill({ json: { fixed: true, detail: 'd' } })
    if (u === '/api/fixit/verify') { polls++; return m === 'POST' ? r.fulfill({ status: 202, json: { agent: 'a1', running: true, phase: 'p', steps: [] } }) : r.fulfill({ json: { agent: 'a1', running: polls < 5, phase: 'p', steps: [] } }) }
    return r.fulfill({ status: 503, json: { error: 'none' } })
  })
  await p.goto(base + '?fx=demo'); await p.waitForFunction(() => window.ready && window.FACTORY); await waitSettled(p, 700)
  const admin = who === 'admin', t = await p.locator('#fxbody').innerText()
  ok(who + ': demo button', await p.locator('#fxbody [data-fx="rundemo"]').isDisabled() === !admin)
  ok(who + ': demo says why', admin || /Sign-in is not set up|Sign in as an admin|needs the Keycloak role ops/.test(t), t)
  await p.click('#fxbody [data-fx="demomode:goodbad"]'); if (admin) await p.click('#fxbody [data-fx="rundemo:goodbad"]')
  await p.evaluate(() => FACTORY.open('ask')); await waitSettled(p, 300)
  await p.fill('#fxbody [data-fxset="q"]', 'q')
  ok(who + ': ask button', await p.locator('#fxask button').isDisabled() === !admin)
  if (admin) { await p.click('#fxask button'); await waitSettled(p, 400); ok('ask answers', /There was 1 recorded call/.test(await p.locator('#fxbody').innerText())) }
  await p.evaluate(() => { FACTORY.state.open && document.querySelector('#fx [data-fx=close]').click(); openFixit({ ns: 'n1', step: 2 }) })
  const ids = await p.locator('#fixit [data-issue]').evaluateAll(l => l.map(e => e.dataset.issue))
  ok(who + ': limit by reason, tool by the rest', ids.includes('limit') && ids.filter(x => x === 'tool').length === 1, ids.join())
  await p.check('#fixit [data-fixagent="wide"]'); await p.click('#fixit [data-fixnext]'); await waitSettled(p, 400)
  ok(who + ': the gateway-wide issue has a plan', /Gateway-wide/.test(await p.locator('#fixit').innerText()) && /PLAN/.test(await p.locator('#fixit').innerText()))
  await p.click('#fixit [data-fixstep="2"]'); await p.check('#fixit [data-fixagent="a1"]'); await p.click('#fixit [data-fixnext]'); await p.click('#fixit [data-fixnext]')
  ok(who + ': verify button', await p.locator('#fixit [data-fixrun="a1"]').isDisabled() === !admin && await p.locator('#fixit [data-fixrun="wide"]').count() === 0)
  if (admin) {
    await p.click('#fixit [data-fixrun="a1"]'); await waitSettled(p, 300)
    await p.evaluate(() => { closeFixit(); openFixit({ ns: 'n1', agents: ['a1'], step: 4 }) })
    await p.waitForFunction(() => !document.querySelector('#fixit [data-fixrun="a1"]').disabled, null, { timeout: 20000 }).then(() => ok('a run is followed again after the panel was closed', true), () => ok('a run is followed again after the panel was closed', false))
    const need = posts.filter(x => /demo|ask|verify$/.test(x[0]))
    ok('admin POSTs carry CSRF', need.length === 3 && need.every(x => x[1] === 'tok'), JSON.stringify(posts))
  } else ok(who + ': no admin POST was sent', !posts.some(x => /demo|ask|verify$/.test(x[0])), JSON.stringify(posts))
  ok(who + ': no page error', !errs.length, errs.join())
  await ctx.close()
}
await b.close(); await srv.close?.(); process.exit(bad ? 1 : 0)
