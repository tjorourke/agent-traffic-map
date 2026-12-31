// Egress allow and deny from the page: the Egress builder tab of the Factory drawer.
// Usage: node e2e/egresspolicy.mjs <base url> [screenshot dir] [--apply]
//
// Without --apply nothing is written anywhere. It checks, signed out: the list of reached and
// blocked destinations per namespace against GET /api/egress, the toggles, the preview (the
// server's diff and dry run, which need no sign-in), that Apply is off before a preview and
// while signed out, that a repaint of the drawer keeps what was chosen, the Simulated demo and
// a 390 px wide screen.
//
// With --apply it also does the live proof in namespace agw-antipatterns, policy allow-example,
// and needs kubectl access to the active context:
//   deny egress-probe.agw-antipatterns.svc.cluster.local, apply, run the Good vs Bad demo, show egress-good no longer gets out,
//   revert from History, run the demo again, show it gets out again, and compare the policy's
//   spec with what it was at the start (it is put back with kubectl if anything went wrong).
// The admin session is made the way e2e/gateways.mjs makes one: a session cookie signed with the
// server's own session key for a made-up subject. The key is read from the Secret
// agent-flow-ui/agent-flow-ui-auth, or from E2E_SESSION_KEY when the server under test runs
// locally with its own AUTH_SESSION_KEY. It is never printed.
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright')
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'

const args = process.argv.slice(2), flags = args.filter(a => a.startsWith('--')), pos = args.filter(a => !a.startsWith('--'))
const base = (pos[0] || 'http://localhost:5202/').replace(/\/?$/, '/')
const shots = pos[1] || `${homedir()}/agent-flow-ui-shots/stage2`
const APPLY = flags.includes('--apply')
const NS = 'agw-antipatterns', POLICY = 'allow-example', HOST = 'egress-probe.agw-antipatterns.svc.cluster.local', AGENT = 'egress-good'
mkdirSync(shots, { recursive: true })
const kubectl = (...a) => execFileSync('kubectl', [...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const liveSpec = () => JSON.stringify(JSON.parse(kubectl('-n', NS, 'get', 'egresspolicy', POLICY, '-o', 'jsonpath={.spec}')))
const fails = [], passes = [], info = []
const ok = (name, cond, extra = '') => { (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`)); return !!cond }
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
const wait = ms => page.waitForTimeout(ms)
const shot = async name => { await page.screenshot({ path: `${shots}/${name}.png` }) }
const go = async (q = '') => { await page.goto(base + q); await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await wait(700) }
const egress = async () => {
  await page.evaluate(() => window.FACTORY.open('egress'))
  await page.waitForSelector('#egroot .eg-ns', { timeout: 45000 })
  await wait(300)
}
const api = (method, path, body, headers = {}) => page.evaluate(async ([method, path, body, headers]) => {
  const r = await fetch(path, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
  const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: r.status, text, json }
}, [method, path, body, headers])
const card = ns => page.locator(`#egroot [data-egns="${ns}"]`)
const row = (ns, host) => card(ns).locator(`tr[data-eghost="${host}"]`)
const toggle = (ns, host, v) => row(ns, host).locator(`[data-eg="set"][data-v="${v}"]`)
const pendingText = ns => card(ns).locator('[data-egpending]').innerText()
const centre = async loc => { await loc.evaluate(e => e.scrollIntoView({ block: 'center' })); await wait(250) }

let original = ''
try {
  // ---------- the list, signed out ----------
  await go(); await egress()
  const me = (await api('GET', 'api/auth/me')).json
  ok('nobody is signed in', me && !me.signedIn, JSON.stringify(me && { ...me, csrf: !!me.csrf }))
  const rep = (await api('GET', 'api/egress?range=24h')).json
  ok('GET /api/egress answers with namespaces', !!rep && Array.isArray(rep.namespaces) && rep.namespaces.length > 0)
  const shown = await page.locator('#egroot [data-egns]').evaluateAll(l => l.map(e => e.dataset.egns))
  ok('every namespace of the report has its own section', rep.namespaces.every(n => shown.includes(n.namespace)), `${shown.join(',')} vs ${rep.namespaces.map(n => n.namespace).join(',')}`)
  ok('several namespaces come with a namespace select', rep.namespaces.length < 2 || await page.locator('#egroot [data-egset="ns"] option').count() === rep.namespaces.length + 1)
  const n = rep.namespaces.find(x => x.namespace === NS)
  ok(`${NS} is in the report and editable`, !!n && n.editable)
  const reached = n.destinations.filter(d => d.allowed > 0), blocked = n.destinations.filter(d => d.blocked > 0)
  info.push(`${NS}: ${reached.length} reached, ${blocked.length} blocked destination(s) in the last 24 hours`)
  ok('the report has reached and blocked destinations', reached.length > 0 && blocked.length > 0)
  const heads = await card(NS).locator('table.eg-t').first().locator('th').allInnerTexts()
  ok('columns: destination, allowed, blocked, agents, last seen, state, change', heads.join('|') === 'Destination|Allowed|Blocked|Agents|Last seen|State|Change', heads.join('|'))
  let listed = true
  for (const d of n.destinations) {
    const key = d.port ? `${d.host}:${d.port}` : d.host, cells = await row(NS, key).locator('td').allInnerTexts().catch(() => [])
    const num = s => Number(String(s || '').replace(/[^\d].*$/, '').replace(/,/g, '') || NaN)
    // Counts move while the page is open, so only their presence and kind are compared.
    if (cells.length !== 7 || !(num(cells[1].replace(/,/g, '')) >= 0) || (d.blocked > 0 && !(num(cells[2]) > 0)) || !d.agents.every(a => cells[3].includes(a))) { listed = false; info.push(`row ${key}: ${JSON.stringify(cells)}`) }
  }
  ok('every reached and blocked destination is a row with its counts and agents', listed)
  const g = n.destinations.find(d => d.host === HOST)
  ok(`${HOST} is granted by ${POLICY} and can be denied`, !!g && g.granted && g.canDeny && g.grantedBy.some(x => x.policy === POLICY), JSON.stringify(g && { granted: g.granted, canDeny: g.canDeny }))
  ok(`${HOST} reads "Allowed by ${POLICY}"`, (await row(NS, HOST).locator('[data-egstate]').innerText()).includes(`Allowed by ${POLICY}`))
  const notAllowed = blocked.find(d => !d.granted && !d.allowed)
  if (notAllowed) ok(`${notAllowed.host} (blocked, in no policy) reads "Not allowed"`, (await row(NS, notAllowed.host).locator('[data-egstate]').innerText()).includes('Not allowed'))
  const ip = n.destinations.find(d => !d.canAllow && !d.canDeny && d.note)
  if (ip) {
    ok(`${ip.host}: both toggles are off and carry the server's reason`, await toggle(NS, ip.host, 'allow').isDisabled() && await toggle(NS, ip.host, 'deny').isDisabled() && (await toggle(NS, ip.host, 'allow').getAttribute('title')) === ip.note, await toggle(NS, ip.host, 'allow').getAttribute('title'))
    ok(`${ip.host}: the reason is also written under the table`, (await card(NS).locator('.eg-notes').innerText()).includes(ip.note))
  } else info.push('no destination that can be neither allowed nor denied (such as an IP) is in the report, so the disabled toggle was not checked')
  const ro = rep.namespaces.find(x => !x.editable)
  if (ro) ok(`${ro.namespace} is read only, with the reason`, (await card(ro.namespace).locator('[data-egreadonly]').innerText()).includes(ro.reason) && await card(ro.namespace).locator('[data-eg="preview"]').count() === 0)
  else info.push('every namespace in the report is editable, so the read-only state was checked in Simulated only')

  // ---------- Apply before a preview, signed out ----------
  ok('Apply is there and off before any preview', await card(NS).locator('[data-eg="apply"]').count() === 1 && await card(NS).locator('[data-eg="apply"]').isDisabled())
  ok('Preview is off with nothing pending', await card(NS).locator('[data-eg="preview"]').isDisabled() && /No pending change/.test(await pendingText(NS)))
  if (me.configured) {
    const link = card(NS).locator('[data-eg-signin]')
    ok('signed out: a "Sign in to apply" link to the same sign-in as the gateway form', await link.count() === 1 && /Sign in to apply/.test(await link.innerText()) && (await link.getAttribute('href')).startsWith('auth/login?return='), await link.count() ? await link.getAttribute('href') : 'no link')
  } else ok('sign-in is not set up: the page says so', /Sign-in is not set up/.test(await card(NS).innerText()))

  // ---------- toggles ----------
  await toggle(NS, HOST, 'deny').click()
  ok('Deny on a granted host makes one pending deny', /^1 to deny$/.test((await pendingText(NS)).trim()), await pendingText(NS))
  const allowable = n.destinations.find(d => d.canAllow && d.external && !d.granted && d.blocked > 0) || n.destinations.find(d => d.canAllow && !d.granted)
  if (allowable) {
    const key = allowable.port ? `${allowable.host}:${allowable.port}` : allowable.host
    await toggle(NS, key, 'allow').click()
    ok('Allow on another host is added to the summary', /^1 to allow, 1 to deny$/.test((await pendingText(NS)).trim()), await pendingText(NS))
    ok('the rows say what is pending', /to deny/.test(await row(NS, HOST).innerText()) && /to allow/.test(await row(NS, key).innerText()))
  }
  ok('Apply is still off: a pending change is not a preview', await card(NS).locator('[data-eg="apply"]').isDisabled())
  await page.selectOption('#egroot [data-egset="ns"]', NS).catch(() => {})
  await centre(card(NS).locator('.eg-pols')); await page.evaluate(() => { document.querySelector('#fxbody').scrollTop -= 250 }); await wait(200); await shot('05-egress-toggles')

  // ---------- preview: open to anyone ----------
  await card(NS).locator('[data-eg="preview"]').click()
  await card(NS).locator('[data-egpreview]').waitFor({ timeout: 30000 })
  const prev = card(NS).locator('[data-egpreview]')
  ok('the preview shows a passed dry run', await prev.locator('[data-egdry="passed"]').count() === 1 && /Dry run passed/.test(await prev.innerText()), (await prev.innerText()).slice(0, 200))
  ok('the preview summary names the denied origin', /Denied http:\/\/egress-probe\.agw-antipatterns\.svc\.cluster\.local/i.test(await prev.locator('.eg-sum').innerText()), await prev.locator('.eg-sum').innerText())
  const del = await prev.locator('.eg-diff .del').allInnerTexts(), add = await prev.locator('.eg-diff .add').allInnerTexts()
  ok('the diff against the live policy removes the origin, in colour', del.some(l => l.includes('- origin: http://egress-probe.agw-antipatterns.svc.cluster.local')) && await prev.locator('.eg-diff .del').first().evaluate(e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'), del.join(' / '))
  if (allowable) ok('the diff adds the allowed origin', add.some(l => l.includes(`- origin: https://${allowable.host}`)), add.join(' / '))
  ok('the diff is headed with the live object and its resourceVersion', /--- live agw-antipatterns\/allow-example \(resourceVersion \d+\)/.test(await prev.locator('.eg-diff').innerText()))
  await prev.locator('[data-eg="open"]').click()
  ok('the full YAML opens', /kind: EgressPolicy/.test(await prev.locator('pre.fx-pre').innerText()))
  ok('signed out: Apply stays off after a passed preview', await prev.locator('[data-eg="apply"]').isDisabled() && (!me.configured || await prev.locator('[data-eg-signin]').count() === 1))
  // The drawer repaints (the agent in context changed, a demo finished, a range was picked): nothing is lost.
  await page.evaluate(() => window.onContext()); await wait(400)
  ok('a repaint of the drawer keeps the pending toggles, the preview and the open YAML', /to deny/.test(await pendingText(NS)) && await prev.locator('.eg-diff').count() === 1 && await prev.locator('pre.fx-pre').count() === 1)
  await prev.locator('[data-eg="open"]').click()
  await centre(prev.locator('.eg-diff')); await shot('05-egress-diff')
  const unsigned = await api('POST', 'api/egress/apply', { namespace: NS, previewToken: 'x.y' })
  ok('POST /api/egress/apply without a session is refused', unsigned.status === 401 || unsigned.status === 503, `${unsigned.status} ${unsigned.text.slice(0, 80)}`)
  const unsignedRevert = await api('POST', 'api/egress/revert', { namespace: NS, revision: 'rev-none', preview: true })
  ok('POST /api/egress/revert without a session is refused', unsignedRevert.status === 401 || unsignedRevert.status === 503, String(unsignedRevert.status))
  // A change the schema cannot hold is explained, not sent to Apply.
  await card(NS).locator('[data-eg="clear"]').click()
  ok('Clear drops the pending changes and the preview', /No pending change/.test(await pendingText(NS)) && await card(NS).locator('[data-egpreview]').count() === 0)
  await card(NS).locator('[data-egset="host"]').fill('10.1.2.3')
  await card(NS).locator('[data-eg="addhost"]').click()
  await card(NS).locator('[data-eg="preview"]').click()
  await card(NS).locator('[data-egpreview] .fx-banner.bad').waitFor({ timeout: 20000 })
  ok('a typed IP address is refused by the preview in plain words', /IP address/.test(await card(NS).locator('[data-egpreview]').innerText()) && await card(NS).locator('[data-eg="apply"]').isDisabled(), (await card(NS).locator('[data-egpreview]').innerText()).slice(0, 160))
  await card(NS).locator('[data-eg="clear"]').click()
  await card(NS).locator('[data-eghistory] [data-eg="open"]').click()
  ok('History opens for the namespace', /No change has been applied|Revert to previous/.test(await card(NS).locator('[data-eghistory]').innerText()))
  await card(NS).locator('[data-eghistory] [data-eg="open"]').click()

  // ---------- 390 px ----------
  await page.setViewportSize({ width: 390, height: 844 }); await wait(500)
  await toggle(NS, HOST, 'deny').click()
  const narrow = await page.evaluate(() => { const b = document.querySelector('#fxbody'), s = document.querySelector('#egroot [data-eg="set"]:not([disabled])').getBoundingClientRect(); return { over: b.scrollWidth - b.clientWidth, right: s.right, w: innerWidth } })
  ok('390 px: the tab does not scroll sideways and the toggles are on screen', narrow.over <= 1 && narrow.right <= narrow.w, JSON.stringify(narrow))
  await centre(row(NS, HOST)); await shot('05-egress-390')
  await card(NS).locator('[data-eg="clear"]').click()
  await page.setViewportSize({ width: 1440, height: 900 })

  // ---------- Simulated: the same page over sample data ----------
  await go('?fleet=5'); await egress()
  ok('Simulated: says so and lists sample destinations', await page.locator('#egroot [data-egsim]').count() === 1 && await page.locator('#egroot tr[data-eghost]').count() > 2)
  ok('Simulated: has a blocked destination and a read-only namespace', await page.locator('#egroot tr[data-eghost="blocked.example.sim"]').count() === 1 && await page.locator('#egroot [data-egreadonly]').count() === 1)
  const simNs = await page.locator('#egroot [data-egns]').first().getAttribute('data-egns')
  const simHost = await card(simNs).locator('tr[data-eghost]').filter({ hasText: 'Allowed by' }).first().getAttribute('data-eghost')
  await toggle(simNs, simHost, 'deny').click(); await toggle(simNs, 'blocked.example.sim', 'allow').click()
  ok('Simulated: toggles count up', /^1 to allow, 1 to deny$/.test((await pendingText(simNs)).trim()), await pendingText(simNs))
  await card(simNs).locator('[data-eg="preview"]').click()
  const simPrev = card(simNs).locator('[data-egpreview]')
  ok('Simulated: a preview built in the page, with a coloured diff', await simPrev.locator('.eg-diff .del').count() >= 1 && (await simPrev.locator('.eg-diff .add').allInnerTexts()).some(l => l.includes('https://blocked.example.sim')))
  ok('Simulated: Apply is replaced by a note that nothing is written', await page.locator('#egroot [data-eg="apply"]').count() === 0 && /nothing is written/i.test(await simPrev.locator('[data-egsimnote]').innerText()))
  await card(simNs).locator('[data-eghistory] [data-eg="open"]').click()
  await card(simNs).locator('[data-eg="revert"]').first().click()
  ok('Simulated: History has sample revisions and Revert shows a diff', await card(simNs).locator('[data-egrev]').count() >= 2 && await card(simNs).locator('[data-egrevert] .eg-diff').count() === 1 && await card(simNs).locator('[data-eg="revertgo"]').count() === 0)
  await centre(card(simNs).locator('[data-eghistory]')); await shot('05-egress-simulated')

  // ---------- the live proof ----------
  if (APPLY) {
    original = liveSpec()
    info.push(`policy ${NS}/${POLICY} spec before: ${original}`)
    if (!ok(`before: ${POLICY} grants http://egress-probe.agw-antipatterns.svc.cluster.local`, original.includes('"http://egress-probe.agw-antipatterns.svc.cluster.local"'), original)) throw new Error('the policy is not in its starting state; nothing was changed')
    const raw = process.env.E2E_SESSION_KEY || Buffer.from(kubectl('-n', 'agent-flow-ui', 'get', 'secret', 'agent-flow-ui-auth', '-o', 'jsonpath={.data.AUTH_SESSION_KEY}'), 'base64').toString()
    const key = createHash('sha256').update(raw.trim()).digest(), csrf = randomBytes(16).toString('hex')
    const payload = Buffer.from(JSON.stringify({ sub: 'e2e-test', name: 'E2E Admin (test session)', admin: true, csrf, exp: Math.floor(Date.now() / 1000) + 1800 })).toString('base64url')
    const u = new URL(base)
    await ctx.addCookies([{ name: 'afui_session', value: payload + '.' + createHmac('sha256', key).update('session.' + payload).digest('base64url'), domain: u.hostname, path: '/', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' }])
    await go(); await egress()
    const who = (await api('GET', 'api/auth/me')).json
    if (!ok('admin: the test session is signed in with the role', who.signedIn && who.admin, JSON.stringify({ ...who, csrf: !!who.csrf }))) throw new Error('no admin session; nothing was changed')
    await page.selectOption('#egroot [data-egset="ns"]', NS).catch(() => {})
    const dest = async () => ((await api('GET', `api/egress?range=15m&namespace=${NS}`)).json?.namespaces?.[0]?.destinations || []).find(d => d.host === HOST) || { allowed: 0, blocked: 0, lastSeen: null, granted: false, missing: true }
    const runDemo = async label => {
      for (let i = 0; i < 120 && (await api('GET', 'api/factory/demo')).json?.running; i++) await wait(3000)
      const started = Date.now(), r = await api('POST', 'api/factory/demo', { mode: 'goodbad' }, { 'X-CSRF-Token': csrf })
      if (!ok(`${label}: Good vs Bad started`, r.status < 300, `${r.status} ${r.text.slice(0, 120)}`)) return { started, step: null }
      let step = null
      for (let i = 0; i < 150; i++) {
        await wait(3000)
        const j = (await api('GET', 'api/factory/demo')).json
        step = (j?.steps || []).find(s => s.agent === AGENT || (s.group === 'Egress' && s.twin === 'good'))
        if (step && (step.state === 'ok' || step.state === 'failed')) break
      }
      info.push(`${label}: demo step for ${AGENT}: state=${step?.state} http=${step?.status || ''} note=${JSON.stringify(step?.note || '')}`)
      return { started, step }
    }
    // The records are read from the logs a little after the call.
    const settle = async (started, want) => { let d = await dest(); for (let i = 0; i < 20 && !want(d, started); i++) { await wait(4000); d = await dest() } return d }
    const fresh = (d, since) => !!d.lastSeen && Date.parse(d.lastSeen) > since
    const before = await dest()
    info.push(`before: ${HOST} in the last 15 minutes: allowed=${before.allowed} blocked=${before.blocked} lastSeen=${before.lastSeen}`)

    // Deny, preview, apply.
    ok('admin: Apply is off before the preview', await card(NS).locator('[data-eg="apply"]').isDisabled())
    await toggle(NS, HOST, 'deny').click()
    await card(NS).locator('[data-eg="preview"]').click()
    await card(NS).locator('[data-egpreview] [data-egdry="passed"]').waitFor({ timeout: 30000 })
    const apply = card(NS).locator('[data-eg="apply"]')
    ok('admin: Apply is on after a passed preview', await apply.isEnabled())
    // A stale preview: the policy changes (an annotation, so a new resourceVersion) between Preview and Apply.
    const TOUCH = 'e2e.agent-flow-ui/touch'
    kubectl('-n', NS, 'annotate', 'egresspolicy', POLICY, `${TOUCH}=1`, '--overwrite')
    await apply.click()
    await card(NS).locator('[data-egmsg="bad"]').waitFor({ timeout: 30000 })
    const stale = await card(NS).locator('[data-egmsg]').innerText()
    ok('stale preview (409): nothing is written, the page asks to preview again and Apply goes off', /out of date/.test(stale) && /Preview again/.test(stale) && await apply.isDisabled() && liveSpec() === original, stale)
    kubectl('-n', NS, 'annotate', 'egresspolicy', POLICY, `${TOUCH}-`)
    await card(NS).locator('[data-eg="preview"]').click()
    await page.waitForFunction(ns => { const b = document.querySelector(`#egroot [data-egns="${ns}"] [data-eg="apply"]`); return b && !b.disabled }, NS, { timeout: 30000 })
    const denyAt = Date.now()
    await apply.click()
    await card(NS).locator('[data-egmsg="ok"]').waitFor({ timeout: 30000 })
    await card(NS).locator('[data-egmsg]').waitFor({ timeout: 30000 })
    ok('apply: the page reports success', await card(NS).locator('[data-egmsg="ok"]').count() === 1 && /Applied to EgressPolicy allow-example: denied http:\/\/egress-probe\.agw-antipatterns\.svc\.cluster\.local/.test(await card(NS).locator('[data-egmsg]').innerText()), await card(NS).locator('[data-egmsg]').innerText())
    const denied = liveSpec()
    info.push(`after deny: spec ${denied}`)
    ok('apply: kubectl shows egress-probe.agw-antipatterns.svc.cluster.local gone from the policy', !denied.includes('"http://egress-probe.agw-antipatterns.svc.cluster.local"'), denied)
    await page.waitForFunction(([ns, host]) => /Not allowed/.test(document.querySelector(`#egroot [data-egns="${ns}"] tr[data-eghost="${host}"] [data-egstate]`)?.innerText || ''), [NS, HOST], { timeout: 20000 }).catch(() => {})
    ok('apply: the list refreshes and the host reads "Not allowed"', /Not allowed/.test(await row(NS, HOST).locator('[data-egstate]').innerText().catch(() => '')), await row(NS, HOST).innerText().catch(() => 'row gone'))
    ok('apply: the pending change is cleared', /No pending change/.test(await pendingText(NS)))
    await wait(8000)
    const run1 = await runDemo('after deny')
    const after1 = await settle(run1.started, (d, s) => d.blocked > before.blocked || fresh(d, s))
    info.push(`after deny: ${HOST} in the last 15 minutes: allowed=${after1.allowed} blocked=${after1.blocked} lastSeen=${after1.lastSeen} (deny applied ${new Date(denyAt).toISOString()})`)
    const newAllowed = after1.allowed > before.allowed && fresh(after1, denyAt) && after1.blocked === before.blocked
    ok(`after deny: the demo step for ${AGENT} fails (it no longer reaches ${HOST})`, run1.step?.state === 'failed', JSON.stringify(run1.step))
    ok(`after deny: no new allowed record for ${HOST}`, !newAllowed && after1.allowed <= before.allowed, `allowed ${before.allowed} -> ${after1.allowed}`)
    info.push(after1.blocked > before.blocked ? `after deny: a blocked record appeared for ${HOST} (${before.blocked} -> ${after1.blocked})` : `after deny: no blocked record appeared for ${HOST} (a name no policy grants may not resolve in the sandbox, which leaves no record)`)
    await page.evaluate(() => egressEditorRefresh(true)); await wait(1500)
    await centre(row(NS, HOST).or(card(NS).locator('[data-egpending]')).first()); await shot('05-egress-blocked-after-apply')
    await page.evaluate(() => { window.FACTORY.state.demoMode = 'goodbad' }); await page.click('#fx [data-fx="tool:demo"]'); await wait(2500)
    await page.locator('#fxbody tr', { hasText: AGENT }).first().evaluate(e => e.scrollIntoView({ block: 'center' })).catch(() => {}); await wait(300); await shot('05-egress-demo-after-deny')
    await egress()

    // History, and revert.
    await card(NS).locator('[data-eghistory] [data-eg="open"]').click()
    const first = card(NS).locator('[data-egrev]').first()
    ok('history: the change is listed with its user and summary', /E2E Admin \(test session\)/.test(await first.innerText()) && /denied http:\/\/egress-probe\.agw-antipatterns\.svc\.cluster\.local/.test(await first.innerText()), await first.innerText())
    await first.locator('[data-eg="revert"]').click()
    await card(NS).locator('[data-egrevert] .eg-diff').waitFor({ timeout: 30000 })
    ok('revert: a preview first, with a diff that puts the origin back and a passed dry run', (await card(NS).locator('[data-egrevert] .eg-diff .add').allInnerTexts()).some(l => l.includes('http://egress-probe.agw-antipatterns.svc.cluster.local')) && /Dry run passed/.test(await card(NS).locator('[data-egrevert]').innerText()))
    ok('revert: nothing is written by the preview', liveSpec() === denied)
    await centre(card(NS).locator('[data-egrevert]')); await shot('05-egress-history')
    const revertAt = Date.now()
    await card(NS).locator('[data-eg="revertgo"]').click()
    await card(NS).locator('[data-egmsg]').waitFor({ timeout: 30000 })
    ok('revert: the page reports success', await card(NS).locator('[data-egmsg="ok"]').count() === 1 && /Reverted EgressPolicy allow-example/.test(await card(NS).locator('[data-egmsg]').innerText()), await card(NS).locator('[data-egmsg]').innerText())
    ok('revert: kubectl shows the policy spec exactly as it was', liveSpec() === original, liveSpec())
    ok('revert: History now holds both changes', await card(NS).locator('[data-egrev]').count() >= 2)
    await wait(8000)
    const run2 = await runDemo('after revert')
    const after2 = await settle(run2.started, (d, s) => fresh(d, Math.max(s, revertAt)) && d.granted)
    info.push(`after revert: ${HOST} in the last 15 minutes: allowed=${after2.allowed} blocked=${after2.blocked} lastSeen=${after2.lastSeen} granted=${after2.granted}`)
    ok(`after revert: the demo step for ${AGENT} is as expected again`, run2.step?.state === 'ok', JSON.stringify(run2.step))
    ok(`after revert: a new allowed record for ${HOST}, and it reads "Allowed by ${POLICY}"`, fresh(after2, revertAt) && after2.granted, JSON.stringify({ lastSeen: after2.lastSeen, granted: after2.granted }))
    await page.evaluate(() => egressEditorRefresh(true)); await wait(1500)
    ok('after revert: the row reads "Allowed by allow-example"', /Allowed by allow-example/.test(await row(NS, HOST).locator('[data-egstate]').innerText().catch(() => '')))
    await centre(row(NS, HOST)); await shot('05-egress-reverted')
  } else info.push('the live deny and revert proof was not run (pass --apply, with an admin session key available)')
} catch (e) {
  fails.push('stopped early: ' + e.message.split('\n')[0])
  await shot('05-egress-failure').catch(() => {})
} finally {
  if (APPLY && original) {
    let now = ''
    try { now = liveSpec() } catch (e) { now = 'unreadable: ' + e.message.split('\n')[0] }
    if (now !== original) {
      try { kubectl('-n', NS, 'patch', 'egresspolicy', POLICY, '--type=json', '-p', JSON.stringify([{ op: 'replace', path: '/spec', value: JSON.parse(original) }])); now = liveSpec() } catch (e) { info.push('kubectl could not put the policy back: ' + e.message.split('\n')[0]) }
      fails.push(`the policy was not as it started when the test ended, so it was put back with kubectl; spec now ${now}`)
    }
    ok('at the end: the policy spec is what it was at the start', now === original, now)
  }
}
ok('no page errors', !errors.length, [...new Set(errors)].slice(0, 6).join(' | '))
await browser.close()
info.forEach(i => console.log('INFO', i))
console.log(`${passes.length} passed, ${fails.length} failed`)
passes.forEach(p => console.log('PASS', p))
fails.forEach(f => console.log('FAIL', f))
console.log(`screenshots in ${shots}`)
process.exit(fails.length ? 1 : 0)
