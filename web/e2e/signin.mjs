// Signing in through the identity provider, in a browser, at tablet, phone and desktop sizes.
// Usage: node e2e/signin.mjs <base url> [screenshot dir]        (ENGINE=webkit|chromium, default chromium)
//        e2e/wk.sh e2e/signin.mjs <base url> [screenshot dir]   runs it in the Playwright image, for WebKit
// It needs a real account with the admin role: E2E_ADMIN_ENV names a file with E2E_ADMIN_USER and
// E2E_ADMIN_PASSWORD (scripts/e2e-admin-user.sh create <file> makes a temporary one, delete removes it).
// Neither value is printed. Without the file only the unreachable-provider checks run.
import { webkit, chromium } from 'playwright'
import { existsSync, readFileSync } from 'node:fs'
const base = (process.argv[2] || process.env.BASE || 'http://localhost:8080/').replace(/\/?$/, '/')
const shots = process.argv[3] || ''
const engine = process.env.ENGINE || (process.env.PLAYWRIGHT_BROWSERS_PATH === '/ms-playwright' ? 'webkit' : 'chromium')
const envFile = process.env.E2E_ADMIN_ENV || '/tmp/afui-e2e-admin.env'
const cred = existsSync(envFile) ? Object.fromEntries(readFileSync(envFile, 'utf8').trim().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : null
const SIZES = process.env.WIDTH ? [[+process.env.WIDTH, +(process.env.HEIGHT || 900), 'asked for']] : [[768, 1024, 'tablet portrait'], [1024, 768, 'tablet landscape'], [820, 1180, 'tablet portrait, large'], [720, 1000, 'unfolded phone'], [390, 844, 'phone'], [1440, 900, 'desktop']]
// How long every panel may take to be on screen after the browser is back from the identity provider.
const RENDER_MS = +(process.env.RENDER_MS || 5000)
const fails = [], passes = []
const ok = (name, cond, extra = '') => { (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`)); if (!cond) console.log('  FAIL ' + name + (extra ? ': ' + extra : '')) }
const browser = await (engine === 'webkit' ? webkit : chromium).launch()
const PANELS = ['.kpi', '.poolcard', '.agents', '.topo', '.events']
const panels = page => page.evaluate(sel => Object.fromEntries(sel.map(s => { const all = [...document.querySelectorAll('#page > ' + s)]; return [s, { n: all.length, ok: all.length > 0 && all.every(e => e.getBoundingClientRect().height > 40 && e.innerText.trim().length > 3) }] })), PANELS)
const open = async (w, h) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, deviceScaleFactor: 2 })
  const page = await ctx.newPage(), errors = []
  page.on('pageerror', e => errors.push('page error: ' + e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)) })
  return { ctx, page, errors }
}
const ready = page => page.waitForFunction(() => window.ready, null, { timeout: 30000 })
const q = w => (w <= 600 ? '?oncall=0' : '')

const me = await (await fetch(base + 'api/auth/me')).json()
if (!me.configured) { console.log('sign-in is not configured on this server: nothing to check'); await browser.close(); process.exit(0) }
ok('the server names the identity provider for the page to ask first', /^https?:\/\//.test(me.issuer || ''))
const issuer = new URL(me.issuer).origin

// 1. A provider that does not answer: the page says so and keeps working, instead of waiting on it.
for (const [kind, how] of [['refuses the connection', r => r.abort('connectionrefused')], ['never answers', () => {}]]) {
  const { ctx, page, errors } = await open(768, 1024), P = n => `provider ${kind}: ${n}`
  await page.route(issuer + '/**', how)
  await page.goto(base); await ready(page)
  const t0 = Date.now()
  await page.click('#auth')
  if (kind === 'never answers') ok(P('the chip says sign-in is opening'), await page.locator('#auth.busy').count() === 1 && /Opening/.test(await page.locator('#auth').innerText()))
  await page.waitForSelector('#authnote', { timeout: 12000 }).catch(() => {})
  const waited = Date.now() - t0
  ok(P('the page says sign-in did not start, within 10 seconds'), await page.locator('#authnote').count() === 1 && waited < 10000, `${waited} ms`)
  ok(P('the note names the provider and nothing secret'), (await page.locator('#authnote').innerText().catch(() => '')).includes(new URL(issuer).host))
  ok(P('the browser stayed on the app'), page.url().startsWith(base))
  ok(P('the page still renders every panel'), Object.values(await panels(page)).every(p => p.ok))
  const frames = await page.evaluate(() => new Promise(done => { let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t < 1000 ? requestAnimationFrame(f) : done(n) }; requestAnimationFrame(f) }))
  ok(P('the page keeps drawing frames'), frames >= 2, String(frames))
  await page.click('[data-signin-dismiss]')
  ok(P('the note closes and Sign in is offered again'), await page.locator('#authnote').count() === 0 && /Sign in/.test(await page.locator('#auth').innerText()))
  ok(P('no error in the console'), errors.filter(e => !/openid-configuration|Failed to load resource|net::ERR|could not connect|cancelled/i.test(e)).length === 0, errors.join(' | '))
  await ctx.close()
}

// 2. The whole sign-in with a real account, at each size.
if (!cred) console.log(`no account file at ${envFile}: the full sign-in was not run`)
else for (const [w, h, label] of SIZES) {
  const { ctx, page, errors } = await open(w, h), P = n => `${engine} ${w}x${h} (${label}): ${n}`
  const hops = []
  page.on('framenavigated', f => { if (f === page.mainFrame()) hops.push(f.url().replace(/[?#].*/, '')) })
  await page.goto(base + q(w)); await ready(page)
  await page.click('#auth')
  await page.waitForSelector('#username', { timeout: 30000 })
  ok(P('Sign in reaches the identity provider'), page.url().startsWith(issuer))
  await page.fill('#username', cred.E2E_ADMIN_USER); await page.fill('#password', cred.E2E_ADMIN_PASSWORD)
  const t0 = Date.now()
  await page.click('#kc-login')
  await page.waitForURL(u => u.href.startsWith(base) && !u.pathname.startsWith('/auth/'), { timeout: 30000 }).catch(() => {})
  ok(P('the browser comes back to the app'), page.url().startsWith(base) && !new URL(page.url()).pathname.startsWith('/auth/'), page.url().replace(/[?#].*/, ''))
  ok(P('it comes back to the address it left'), new URL(page.url()).search === q(w), new URL(page.url()).search)
  let state = {}, took = 0
  for (;;) {
    state = await page.evaluate(() => ({ ready: !!window.ready, loading: !!document.getElementById('loading'), chip: document.getElementById('auth')?.getAttribute('aria-label') || '' })).catch(() => ({}))
    state.panels = state.ready ? await panels(page) : {}
    took = Date.now() - t0
    if ((state.ready && !state.loading && /admin/.test(state.chip) && Object.values(state.panels).every(p => p.ok)) || took > RENDER_MS + 10000) break
    await page.waitForTimeout(100)
  }
  ok(P(`every panel is on screen within ${RENDER_MS / 1000} seconds of signing in`), took <= RENDER_MS && Object.values(state.panels).every(p => p.ok), `${took} ms ${JSON.stringify(state.panels)}`)
  ok(P('five figures, the worker pool, agents, topology and events'), state.panels['.kpi']?.n === 5 && PANELS.slice(1).every(s => state.panels[s]?.n === 1), JSON.stringify(state.panels))
  ok(P('the chip shows the account as an admin'), /Signed in as .*admin/.test(state.chip), state.chip.replace(cred.E2E_ADMIN_USER, '<user>'))
  ok(P('the loading screen is gone'), !state.loading)
  ok(P('no redirect loop'), hops.length <= 8, String(hops.length))
  await page.waitForTimeout(1500)
  ok(P('the page did not navigate again'), page.url().startsWith(base) && hops.filter(u => u.includes('/auth/')).length <= 2)
  const check = await page.evaluate(() => window.selfCheck().failed)
  ok(P('the figures on screen agree'), check.length === 0, check.join('; '))
  ok(P('nothing is wider than the screen'), await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  ok(P('no error in the console'), errors.length === 0, errors.join(' | '))
  if (shots) await page.screenshot({ path: `${shots}/signed-in-${engine}-${w}x${h}.png` })
  // Sign out, so the temporary account leaves no session behind.
  await page.click('#auth'); await page.click('[data-signout]')
  // The provider may ask to confirm before it ends its own session.
  await page.waitForSelector('#kc-logout, #auth[href]', { timeout: 15000 }).catch(() => {})
  if (await page.locator('#kc-logout').count()) await page.click('#kc-logout')
  await page.waitForFunction(() => window.ready && /Sign in/.test(document.getElementById('auth')?.textContent || ''), null, { timeout: 30000 }).catch(() => {})
  ok(P('Sign out returns to the app, signed out'), /Sign in/.test(await page.locator('#auth').innerText().catch(() => '')), page.url().replace(/[?#].*/, '') + ' ' + (await page.locator('body').innerText().catch(() => '')).slice(0, 120).replace(/\s+/g, ' '))
  await ctx.close()
}
await browser.close()
console.log(`${engine}: ${passes.length} passed, ${fails.length} failed`)
for (const f of fails) console.log('FAIL ' + f)
process.exit(fails.length ? 1 : 0)
