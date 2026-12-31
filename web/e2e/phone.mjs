// "Connect a phone": the QR panel is offered to a signed-in visitor only, asks the server with the
// session's CSRF token, and drops the code when it closes.
// Built page, mocked API, no cluster: npm run build && node e2e/phone.mjs
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { preview } from 'vite'
const W = fileURLToPath(new URL('..', import.meta.url))
const srv = await preview({ root: W, preview: { port: 0, host: '127.0.0.1' } }), base = srv.resolvedUrls.local[0]
const b = await chromium.launch()
const TOKEN = 'status-token-FAKE-not-real'
const answer = { server: 'https://flow.test', host: 'flow.test', link: `agenttraffic://connect?token=${TOKEN}&url=https%3A%2F%2Fflow.test`, qr: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect width="9" height="9" fill="#fff"/><path d="M4 4h1v1h-1z"/></svg>' }
let bad = 0; const ok = (n, c, x = '') => { if (!c) bad++; console.log(c ? 'PASS' : 'FAIL', n, c ? '' : x) }
for (const [who, me] of [['not configured', { configured: false }], ['visitor', { configured: true, signedIn: false }], ['viewer', { configured: true, signedIn: true, name: 'Vic Viewer', admin: false, csrf: 'c-viewer' }], ['admin', { configured: true, signedIn: true, name: 'Ada Admin', admin: true, csrf: 'c-admin' }]]) {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } }), p = await ctx.newPage(), errs = [], asks = [], logs = []
  p.on('pageerror', e => errs.push(e.message))
  p.on('console', m => logs.push(m.text()))
  await ctx.route('**/api/**', r => {
    const u = new URL(r.request().url()).pathname
    if (u === '/api/auth/me') return r.fulfill({ json: { name: '', signedIn: false, admin: false, ...me } })
    if (u === '/api/phone/connect') {
      asks.push(r.request().headers()['x-csrf-token'])
      return me.signedIn ? r.fulfill({ json: answer }) : r.fulfill({ status: 401, json: { error: 'sign in required' } })
    }
    return r.fulfill({ status: 503, json: { error: 'none' } })
  })
  await p.goto(base); await p.waitForFunction(() => window.ready); await waitSettled(p, 500)
  const offered = await p.locator('[data-phone]').count()
  if (!me.signedIn) {
    ok(who + ': no Connect a phone', offered === 0 && await p.locator('#phonepanel').count() === 0)
    ok(who + ': the server was not asked for the code', asks.length === 0)
  } else {
    ok(who + ': Connect a phone is in the account menu', offered === 1)
    ok(who + ': nothing is asked before the panel opens', asks.length === 0 && await p.locator('.phoneqr').count() === 0)
    await p.click('#auth'); await p.click('[data-phone]'); await p.waitForSelector('.phoneqr')
    ok(who + ': the request carries the CSRF token', asks.length === 1 && asks[0] === me.csrf, JSON.stringify(asks))
    const src = await p.locator('.phoneqr').getAttribute('src')
    ok(who + ': the code is the server\'s picture', src === 'data:image/svg+xml;base64,' + Buffer.from(answer.qr).toString('base64'))
    ok(who + ': it names the server', /flow\.test/.test(await p.locator('#phonepanel').innerText()))
    ok(who + ': the token is not written into the page', !(await p.content()).includes(TOKEN))
    await p.keyboard.press('Escape')
    ok(who + ': closing drops the code', await p.locator('.phoneqr').count() === 0 && await p.evaluate(() => PHONE.data === null))
    await p.click('#auth'); await p.click('[data-phone]'); await p.waitForSelector('.phoneqr')
    await p.mouse.click(300, 500)
    ok(who + ': a click outside drops it too', await p.locator('.phoneqr').count() === 0 && await p.evaluate(() => PHONE.data === null))
    ok(who + ': the token is not logged', !logs.some(l => l.includes(TOKEN)))
  }
  ok(who + ': no page error', !errs.length, errs.join())
  await ctx.close()
}
await b.close(); await srv.close?.(); process.exit(bad ? 1 : 0)
