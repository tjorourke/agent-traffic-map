// Adding, changing and removing an external gateway from the website, and who may.
// Usage: node e2e/gateways.mjs <base url> [screenshot dir]
// The base URL has to be the one sign-in is configured for (AUTH_REDIRECT_URL), and the
// machine needs kubectl access to the current context: the test reads three Secrets to act as
//   a visitor     no session: every write is refused,
//   a user        a real sign-in through Keycloak's own page as the demo user, who does
//                 not hold the role: signed in, and still refused,
//   an admin      a session cookie signed with the server's own session key, for a
//                 made-up subject. Keycloak is not involved in that one; it proves the
//                 write path (ConfigMap and Secret), not the role mapping.
// It adds one gateway named e2e-<random>, changes it and removes it. No secret is printed.
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
const base = (process.argv[2] || process.env.APP_URL).replace(/\/?$/, '/')
const shots = process.argv[3] || ''
const KUBE = ['-n', 'agent-flow-ui']
const kubectl = (...a) => execFileSync('kubectl', [...KUBE, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const secret = (name, key) => Buffer.from(kubectl('get', 'secret', name, '-o', `jsonpath={.data.${key}}`), 'base64').toString()
const fails = [], passes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
const shot = async name => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const ready = async () => { await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await waitSettled(page, 600) }
const settings = async () => { await page.evaluate(() => { closeAll(); closeSettings(true); openSettings() }); await page.waitForSelector('#gwadmin'); await page.waitForFunction(() => GWA.list !== null); await page.locator('#gwadmin').scrollIntoViewIfNeeded(); await waitSettled(page, 300) }
const api = (method, path, { body = {}, headers = {} } = {}) => page.evaluate(async ([method, path, body, headers]) => {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body) })
  return { status: r.status, text: await r.text() }
}, [method, path, body, headers])
const name = 'e2e-' + randomBytes(3).toString('hex')
const good = { name, trafficUrls: ['http://e2e-gateway.invalid:19999'], listeners: ['e2e-none'], keys: [], adminUrl: 'http://e2e-gateway.invalid:19998', adminToken: 'sk-FAKE-e2e-not-a-real-token' }

try {
  // ---- a visitor ----
  await page.goto(base); await ready()
  let me = JSON.parse((await api('GET', 'api/auth/me')).text)
  ok('visitor: sign-in is configured and nobody is signed in', me.configured && !me.signedIn && !me.csrf, JSON.stringify(me))
  ok('visitor: the header offers Sign in', /Sign in/.test(await page.locator('#auth').innerText()))
  const list = await api('GET', 'api/gateways')
  ok('visitor: the list is readable', list.status === 200 && JSON.parse(list.text).some(g => g.hasToken && g.adminUrl))
  for (const [m, p] of [['POST', 'api/gateways'], ['POST', 'api/gateways/test'], ['PUT', 'api/gateways/' + name], ['DELETE', 'api/gateways/' + name]]) {
    const r = await api(m, p, { body: good })
    ok(`visitor: ${m} ${p} is refused with 401`, r.status === 401, `${r.status} ${r.text.slice(0, 80)}`)
  }
  const cross = await page.request.post(base + 'api/gateways', { headers: { 'Content-Type': 'application/json', Origin: 'https://elsewhere.example' }, data: good })
  ok('visitor: a cross-origin write is refused', cross.status() === 403, String(cross.status()))
  const formPost = await page.request.post(base + 'api/gateways', { form: { name } })
  ok('visitor: a form post is refused', formPost.status() === 415, String(formPost.status()))
  await settings()
  let r
  let text = await page.locator('#gwadmin').innerText()
  ok('visitor: Settings lists the gateway and asks for sign-in', text.includes(JSON.parse(list.text).find(g => g.hasToken && g.adminUrl).name) && /Sign in to add, change or remove/.test(text) && !(await page.locator('[data-gw="add"]').count()), text.slice(0, 200))
  await shot('gateways-sign-in-required')

  // ---- a user without the role, through Keycloak's own sign-in page ----
  await page.evaluate(() => closeSettings(true))
  // Keycloak sends the browser back to the address sign-in is configured for. Through any other base URL (a dev server in front
  // of the same API) the sign-in would land on another site, so this part is left out there and says so.
  const redirectTo = await (async () => { const r = await page.request.get(base + 'auth/login?return=/', { maxRedirects: 0 }).catch(() => null); try { return new URL(r.headers().location).searchParams.get('redirect_uri') || '' } catch { return '' } })()
  if (redirectTo && !redirectTo.startsWith(base)) console.log(`SKIP  the Keycloak sign-in as the demo user: sign-in returns to ${new URL(redirectTo).origin}, not to ${base}`)
  else {
    await page.click('#auth')
    await page.waitForSelector('#username', { timeout: 20000 })
    ok('user: Keycloak offers Google as well as a password', (await page.locator('#social-google, a[id*="google"]').count()) > 0)
    await page.fill('#username', secret('agent-flow-ui-demo', 'DEMO_USERNAME'))
    await page.fill('#password', secret('agent-flow-ui-demo', 'DEMO_PASSWORD'))
    await Promise.all([page.waitForURL(u => u.href.startsWith(base), { timeout: 30000 }), page.click('#kc-login')])
    await ready()
    me = JSON.parse((await api('GET', 'api/auth/me')).text)
    ok('user: signed in, without the admin role', me.signedIn && !me.admin && !!me.csrf, JSON.stringify({ ...me, csrf: !!me.csrf }))
    ok('user: the header says who is signed in, read only', /Signed in as /.test(await page.locator('#auth').getAttribute('title')) && /read only/.test(await page.locator('#auth').innerText()), await page.locator('#auth').innerText())
    const cookies = await ctx.cookies()
    const sc = cookies.find(c => c.name === 'afui_session')
    ok('user: the session cookie is HttpOnly, Secure and SameSite=Lax', !!sc && sc.httpOnly && sc.secure === base.startsWith('https') && sc.sameSite === 'Lax', JSON.stringify(sc && { h: sc.httpOnly, s: sc.secure, ss: sc.sameSite }))
    r = await api('POST', 'api/gateways', { body: good, headers: { 'X-CSRF-Token': me.csrf } })
    ok('user: a write with the right CSRF token is still refused with 403', r.status === 403 && /requires an administrator/.test(r.text), `${r.status} ${r.text.slice(0, 100)}`)
    await settings()
    text = await page.locator('#gwadmin').innerText()
    ok('user: Settings says the account may not change gateways', /may not change gateways/.test(text) && !(await page.locator('[data-gw="add"]').count()), text.slice(-200))
    await shot('signed-in-header-read-only')
    await page.evaluate(() => closeSettings(true))
    // The chip is a menu button: the name, the role and Sign out are in its menu, and the bare x is gone.
    ok('user: the chip is a menu button with no sign-out of its own', await page.locator('#auth[data-authmenu]').count() === 1 && await page.locator('#auth [data-signout]').count() === 0 && await page.locator('#authmenu').isHidden())
    await page.click('#auth')
    ok('user: the menu opens with the name, the role and Sign out', await page.locator('#authmenu').isVisible() && await page.locator('#auth').getAttribute('aria-expanded') === 'true' && /read only/.test(await page.locator('#authmenu .who').innerText()) && (await page.locator('#authmenu [data-signout]').innerText()).trim() === 'Sign out', await page.locator('#authmenu').innerText())
    await page.click('#authmenu [data-signout]')
    await page.waitForURL(u => u.href.startsWith(base), { timeout: 30000 }); await ready()
    me = JSON.parse((await api('GET', 'api/auth/me')).text)
    ok('user: signed out', !me.signedIn, JSON.stringify(me))
  }

  // ---- an admin session ----
  const key = createHash('sha256').update(secret('agent-flow-ui-auth', 'AUTH_SESSION_KEY')).digest()
  const csrf = randomBytes(16).toString('hex')
  const payload = Buffer.from(JSON.stringify({ sub: 'e2e-test', name: 'E2E Admin (test session)', admin: true, csrf, exp: Math.floor(Date.now() / 1000) + 900 })).toString('base64url')
  const value = payload + '.' + createHmac('sha256', key).update('session.' + payload).digest('base64url')
  const u = new URL(base)
  await ctx.addCookies([{ name: 'afui_session', value, domain: u.hostname, path: '/', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' }])
  // A cookie signed with another key is not a session.
  const forged = payload + '.' + createHmac('sha256', randomBytes(32)).update('session.' + payload).digest('base64url')
  const bad = await (await browser.newContext()).request.get(base + 'api/auth/me', { headers: { Cookie: 'afui_session=' + forged } })
  ok('a cookie signed with another key is not a session', (await bad.json()).signedIn === false)
  await page.goto(base); await ready()
  ok('admin: the header shows the signed-in admin', /Signed in as /.test(await page.locator('#auth').getAttribute('title')) && /admin/.test(await page.locator('#auth').innerText()), await page.locator('#auth').innerText())
  const box = await page.locator('#auth').boundingBox(), nav = await page.locator('nav.seg').first().boundingBox()
  ok('admin: the sign-in chip does not overlap the page tabs', box.x >= nav.x + nav.width, JSON.stringify([box, nav]))
  const right = await page.evaluate(() => { const a = document.getElementById('auth').getBoundingClientRect(); return [...document.querySelectorAll('#page .tb > *, #page .tb button, #page .tb a')].filter(e => e.offsetParent && !e.contains(document.getElementById('auth'))).every(e => e.getBoundingClientRect().right <= a.right + 1) })
  ok('admin: the chip is the last thing on the right of the header', right)
  ok('admin: the chip is a menu button, with no bare x to sign out', await page.locator('#auth[data-authmenu]').count() === 1 && await page.locator('#auth [data-signout]').count() === 0 && await page.locator('#authmenu').isHidden())
  await page.click('#auth')
  ok('admin: the menu opens with the name, the role and Sign out', await page.locator('#authmenu').isVisible() && await page.locator('#auth').getAttribute('aria-expanded') === 'true' && /E2E Admin/.test(await page.locator('#authmenu .who').innerText()) && /admin/.test(await page.locator('#authmenu .who').innerText()) && (await page.locator('#authmenu [data-signout]').innerText()).trim() === 'Sign out', await page.locator('#authmenu').innerText().catch(() => ''))
  await page.keyboard.press('Escape')
  ok('admin: Esc closes the menu', await page.locator('#authmenu').isHidden() && await page.locator('#auth').getAttribute('aria-expanded') === 'false')
  await page.screenshot({ path: shots ? `${shots}/signed-in-header.png` : undefined, clip: shots ? { x: 0, y: 0, width: 1440, height: 120 } : undefined }).catch(() => {})
  r = await api('POST', 'api/gateways', { body: good })
  ok('admin: a write without the CSRF token is refused', r.status === 403 && /CSRF/.test(r.text), `${r.status} ${r.text.slice(0, 80)}`)
  r = await api('POST', 'api/gateways', { body: { ...good, name: 'Bad Name' }, headers: { 'X-CSRF-Token': csrf } })
  ok('admin: an invalid name is refused', r.status === 400, `${r.status} ${r.text.slice(0, 80)}`)
  r = await api('POST', 'api/gateways', { body: { ...good, adminUrl: 'http://user:pw@host.example' }, headers: { 'X-CSRF-Token': csrf } })
  ok('admin: an admin URL with a password in it is refused', r.status === 400, `${r.status} ${r.text.slice(0, 80)}`)

  // The form: test before save, with the real gateway's admin proxy.
  const real = JSON.parse(list.text).find(g => g.hasToken && g.adminUrl)
  const token = secret(real.tokenSecret.name, real.tokenSecret.key).trim()
  await settings()
  await page.click('[data-gw="add"]')
  await page.fill('[data-gwf="name"]', name)
  await page.fill('[data-gwf="traffic"]', 'http://e2e-gateway.invalid:19999\nhttp://e2e-gateway.invalid:19997')
  await page.fill('[data-gwf="listeners"]', 'e2e-none')
  await page.fill('[data-gwf="adminUrl"]', real.adminUrl)
  await page.fill('[data-gwf="token"]', 'sk-FAKE-wrong-token')
  ok('form: Save is off until a test has passed', await page.locator('[data-gw="save"]').isDisabled())
  await page.click('[data-gw="test"]'); await page.waitForSelector('.gwtest')
  ok('form: a wrong token fails the test and Save stays off', /Not connected/.test(await page.locator('.gwtest').innerText()) && await page.locator('[data-gw="save"]').isDisabled(), await page.locator('.gwtest').innerText())
  await page.fill('[data-gwf="token"]', token)
  await page.click('[data-gw="test"]'); await page.waitForSelector('.gwtest.ok')
  const tested = await page.locator('.gwtest.ok').innerText()
  ok('form: the right token connects and lists the listeners', /Connected/.test(tested) && tested.length > 10, tested.slice(0, 160))
  ok('form: Save is on after a passed test', !(await page.locator('[data-gw="save"]').isDisabled()))
  ok('form: the token field is a password field', (await page.locator('[data-gwf="token"]').getAttribute('type')) === 'password')
  await page.locator('#gwform').scrollIntoViewIfNeeded(); await shot('add-gateway-form')
  await page.fill('[data-gwf="adminUrl"]', real.adminUrl + '/')
  ok('form: changing the admin URL after a test turns Save off again', await page.locator('[data-gw="save"]').isDisabled())
  await page.fill('[data-gwf="adminUrl"]', real.adminUrl)
  const posted = page.waitForResponse(x => x.url().endsWith('/api/gateways') && x.request().method() === 'POST')
  await page.click('[data-gw="save"]')
  const created = await posted, createdText = await created.text()
  ok('save: created', created.status() === 201, `${created.status()} ${createdText.slice(0, 120)}`)
  ok('save: the answer does not carry the token', !createdText.includes(token))
  await page.waitForFunction(n => !GWA.form && GWA.list.some(g => g.name === n), name)
  const after = await api('GET', 'api/gateways'), mine = JSON.parse(after.text).find(g => g.name === name)
  ok('saved: listed with its URLs and listeners, token held and not shown', mine && mine.trafficUrls.length === 2 && mine.listeners[0] === 'e2e-none' && mine.hasToken && mine.managed && mine.tokenSecret.name === 'agw-gw-' + name && !after.text.includes(token), JSON.stringify(mine))
  const cm = JSON.parse(JSON.parse(kubectl('get', 'configmap', 'external-gateways', '-o', 'json')).data['gateways.json'])
  ok('saved: an entry in the ConfigMap, in the existing format, with no token in it', cm.some(g => g.name === name && g.trafficUrl === 'http://e2e-gateway.invalid:19999' && g.trafficUrls.length === 1 && g.tokenSecret.name === 'agw-gw-' + name) && !JSON.stringify(cm).includes(token), JSON.stringify(cm.find(g => g.name === name)))
  ok('saved: the first entry is untouched', JSON.stringify(cm[0].tokenSecret) === JSON.stringify(real.tokenSecret) && cm[0].name === real.name)
  const sec = JSON.parse(kubectl('get', 'secret', 'agw-gw-' + name, '-o', 'json'))
  ok('saved: the token is in a labelled Secret', sec.metadata.labels['agent-flow-ui/gateway-token'] === 'true' && Buffer.from(sec.data.token, 'base64').toString() === token)
  r = await api('POST', 'api/gateways', { body: { ...good, adminToken: '' }, headers: { 'X-CSRF-Token': csrf } })
  ok('a second gateway of the same name is refused', r.status === 409, `${r.status}`)

  // Both gateways are on the map once the registry has been reread, and no answer carries the token.
  await page.waitForFunction(async n => { const v = await (await fetch('api/v5?range=1h')).json(); return v.gateways.some(g => g.name === n) }, name, { timeout: 60000, polling: 3000 })
  const v5 = await api('GET', 'api/v5?range=1h'), gws = JSON.parse(v5.text).gateways
  ok('live: /api/v5 lists both gateways, the first still gw-a, and no token', gws.length === 2 && gws[0].id === 'gw-a' && gws[0].name === real.name && gws[1].name === name && !gws[1].error && !v5.text.includes(token), JSON.stringify(gws.map(g => [g.id, g.name, g.error])))
  const routes = JSON.parse(v5.text).routes.filter(x => x.via.length)
  ok('live: every recorded call stays on the gateway that handled it', routes.length > 0 && routes.every(x => x.via[0] === 'gw-a'), JSON.stringify(routes.filter(x => x.via[0] !== 'gw-a').slice(0, 3)))

  // Change: the token field starts empty, and leaving it empty keeps the stored one.
  await page.goto(base); await ready(); await settings()
  await page.click(`[data-gw="edit:${name}"]`)
  ok('change: the token is not shown again', (await page.locator('[data-gwf="token"]').inputValue()) === '' && !(await page.locator('#gwform').innerHTML()).includes(token))
  await page.fill('[data-gwf="keys"]', 'e2e-key')
  await page.click('[data-gw="test"]'); await page.waitForSelector('.gwtest.ok')
  ok('change: the stored token is used for a test of the same admin host', /Connected/.test(await page.locator('.gwtest.ok').innerText()))
  await page.click('[data-gw="save"]')
  await page.waitForFunction(n => !GWA.form && GWA.list.some(g => g.name === n && g.keys[0] === 'e2e-key'), name)
  const kept = JSON.parse(kubectl('get', 'secret', 'agw-gw-' + name, '-o', 'json'))
  ok('change: saved, and the Secret still holds the token', Buffer.from(kept.data.token, 'base64').toString() === token)
  r = await api('POST', 'api/gateways/test', { body: { name, adminUrl: 'http://e2e-elsewhere.invalid:1', adminToken: '' }, headers: { 'X-CSRF-Token': csrf } })
  ok('the stored token is never sent to another admin host', r.status === 200 && /enter the token again/.test(r.text), r.text.slice(0, 120))
  r = await api('PUT', 'api/gateways/' + name, { body: { ...good, adminUrl: 'http://e2e-elsewhere.invalid:1', adminToken: '' }, headers: { 'X-CSRF-Token': csrf } })
  ok('moving the admin URL to another host needs the token again', r.status === 400, `${r.status} ${r.text.slice(0, 100)}`)
  r = await api('DELETE', 'api/gateways/unknown-gateway-fixture', { headers: { 'X-CSRF-Token': csrf } })
  ok('removing something that is not a gateway is a 404', r.status === 404, `${r.status}`)

  // Remove.
  await page.click(`[data-gw="ask:${name}"]`)
  ok('remove: asks first', /Yes, remove/.test(await page.locator(`[data-gwname="${name}"]`).innerText()))
  await page.click(`[data-gw="remove:${name}"]`)
  await page.waitForFunction(n => !GWA.list.some(g => g.name === n), name)
  const cm2 = JSON.parse(JSON.parse(kubectl('get', 'configmap', 'external-gateways', '-o', 'json')).data['gateways.json'])
  let gone = false
  try { kubectl('get', 'secret', 'agw-gw-' + name) } catch { gone = true }
  ok('remove: the entry and its Secret are gone, the first gateway and its Secret are not', !cm2.some(g => g.name === name) && gone && cm2.length === cm.length - 1 && secret(real.tokenSecret.name, real.tokenSecret.key).trim() === token)
  ok('no page error', errors.length === 0, errors.join(' | '))
} finally {
  // Whatever happened, nothing of the test stays behind.
  try {
    const cm = JSON.parse(kubectl('get', 'configmap', 'external-gateways', '-o', 'json'))
    const reg = JSON.parse(cm.data['gateways.json'])
    if (reg.some(g => g.name === name)) {
      execFileSync('kubectl', [...KUBE, 'patch', 'configmap', 'external-gateways', '--type', 'merge', '-p', JSON.stringify({ data: { 'gateways.json': JSON.stringify(reg.filter(g => g.name !== name), null, 2) + '\n' } })], { stdio: 'ignore' })
      fails.push('cleanup: the test entry was still registered and was removed by kubectl')
    }
    execFileSync('kubectl', [...KUBE, 'delete', 'secret', 'agw-gw-' + name, '--ignore-not-found'], { stdio: 'ignore' })
  } catch (e) { fails.push('cleanup failed: ' + e.message.slice(0, 120)) }
  await browser.close()
}
console.log(passes.map(p => 'PASS  ' + p).join('\n'))
if (fails.length) { console.log(fails.map(f => 'FAIL  ' + f).join('\n')); process.exit(1) }
console.log(`\n${passes.length} checks passed`)
