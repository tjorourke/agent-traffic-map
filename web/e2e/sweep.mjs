// UX sweep: visits every page and flow at several widths in light and dark, takes a screenshot of each
// and runs mechanical detectors (controls off screen or covered, text clipped, things running past their
// card, loading that never ends, blank moments, page errors, controls that do nothing, no way back).
// It reports; it is not part of `npm run e2e` and it never applies a change.
// Usage: node e2e/sweep.mjs [base url] [screenshot dir] [--widths=1280,1440,1920x1080] [--themes=light,dark]
//                           [--combos=1280:dark,1440:light] [--only=<step name prefix>] [--admin] [--dead] [--json=<file>]
// A width may carry a height (390x844); without one the window is 900 px tall.
// With no base url it serves the built page itself and uses the simulated fleet. With one (a deployment,
// or `API=<origin> npx vite`) it reads real data. --admin signs in as a test admin (e2e/admin.mjs).
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'

const pos = process.argv.slice(2).filter(a => !a.startsWith('--'))
const flag = n => process.argv.find(a => a === '--' + n || a.startsWith('--' + n + '='))?.split('=')[1] ?? (process.argv.includes('--' + n) ? '1' : '')
let base = pos[0], server = null
const out = pos[1] || ''
const local = !base
const HEIGHTS = {}
const widths = (flag('widths') || '1280,1440,1920').split(',').map(s => { const [w, h] = s.split('x').map(Number); if (h) HEIGHTS[w] = h; return w })
const themes = (flag('themes') || 'light,dark').split(',')
const only = flag('only')
if (out) mkdirSync(out, { recursive: true })
if (local) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
base = base.replace(/\/?$/, '/')
const TOOLS = ['waterfall', 'diff', 'incident', 'alerts', 'cost', 'budgets', 'blast', 'whatif', 'egress', 'a2a', 'slots', 'fleet', 'ask', 'demo', 'share', 'keys']
const browser = await chromium.launch()
const findings = []

// Runs in the page: what is wrong with what is on screen now.
const detect = () => {
  const vw = innerWidth, out = []
  const shown = el => {
    if (el.closest('[hidden],[inert],[aria-hidden="true"],.sr-only,.sr') || el.closest('details:not([open])') && !el.closest('summary')) return false
    const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false
    for (let p = el; p && p.nodeType === 1; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity < 0.05) return false }
    return true
  }
  const name = el => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} "${(el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 44)}"`
  const scroller = (el, stop) => { for (let p = el.parentElement; p && p !== stop; p = p.parentElement) { const cs = getComputedStyle(p); if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) return p } return null }
  const clippedBy = el => { // an ancestor that cuts this element off
    const r = el.getBoundingClientRect()
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p); if (!/(hidden|clip)/.test(cs.overflowX + cs.overflowY)) continue
      const c = p.getBoundingClientRect()
      if (r.right > c.right + 2 || r.left < c.left - 2 || r.bottom > c.bottom + 2 || r.top < c.top - 2) return p
    }
    return null
  }
  const add = (type, el, extra = '') => out.push({ type, what: name(el), extra })
  if (document.getElementById('loading')) out.push({ type: 'loading', what: '#loading still on the page', extra: '' })
  if (document.documentElement.scrollWidth > vw + 1) out.push({ type: 'hscroll', what: 'page scrolls sideways', extra: `${document.documentElement.scrollWidth} > ${vw}` })
  for (const el of document.querySelectorAll('body *')) {
    if (el.children.length === 0 && /^(Loading|Reading|Checking|Working|Fetching|Initialising)[^a-z]*(…|\.\.\.)?$/.test(el.textContent.trim()) && shown(el)) add('loading', el)
  }
  // Controls: off screen, covered, too small.
  for (const el of document.querySelectorAll('button, a[href], [role=button], select, input:not([type=hidden]), [data-open][tabindex]')) {
    if (!shown(el) || el.disabled) continue
    const r = el.getBoundingClientRect()
    let away = false // scrolled out of a scrolling box: reachable by scrolling it
    for (let sc = scroller(el, null); sc && !away; sc = scroller(sc, null)) { const s = sc.getBoundingClientRect(); away = r.right > s.right + 1 || r.left < s.left - 1 || r.bottom > s.bottom + 1 || r.top < s.top - 1 }
    if (away) continue
    if (r.right > vw + 1 || r.left < -1) { add('offscreen', el, `x ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`); continue }
    const cut = clippedBy(el); if (cut) { add('control-clipped', el, 'by ' + name(cut) + ' ' + JSON.stringify([r, cut.getBoundingClientRect()].map(x => [x.left, x.top, x.right, x.bottom].map(Math.round)))); continue }
    if (r.bottom > innerHeight || r.top < 0) continue // below the fold: reachable by scrolling
    if (el.matches('button,[role=button]') && !el.closest('svg') && (r.width < 10 || r.height < 10)) add('tiny', el, `${Math.round(r.width)}x${Math.round(r.height)}`)
    if (getComputedStyle(el).pointerEvents === 'none') continue
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (el.closest('svg') && !el.matches('svg')) continue // hit areas on the canvas overlap by design
    const layer = top?.closest('#fx, #fixit, #helppanel, [role=dialog], #layers > *, #authmenu, .sheet, #cmd, .wt')
    if (layer && !layer.contains(el)) continue // under an open panel: meant to be covered
    if (top && !el.contains(top) && !top.contains(el) && !(el.id && top.closest?.(`label[for="${el.id}"]`)) && !top.closest('label')?.contains(el)) add('covered', el, 'by ' + name(top))
  }
  // Labels drawn on the canvas that run into each other.
  for (const svg of document.querySelectorAll('svg')) {
    if (!shown(svg) || svg.closest('#fx') && !svg.querySelector('text')) continue
    const ts = [...svg.querySelectorAll('text')].filter(t => t.textContent.trim() && shown(t)).map(t => [t, t.getBoundingClientRect()]).filter(([, r]) => r.width > 2)
    if (ts.length > 400) continue
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
      const [a, ra] = ts[i], [b, rb] = ts[j]
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
      if (w > 3 && h > 4 && !a.contains(b) && !b.contains(a)) out.push({ type: 'label-overlap', what: `"${a.textContent.trim().slice(0, 34)}" runs into "${b.textContent.trim().slice(0, 34)}"`, extra: `${Math.round(w)}x${Math.round(h)}px` })
    }
  }
  // Text cut off inside its own box, and things running past the card they sit in.
  const CARD = '.glass, .card, .tile, .fx-tile, article, #fx, #fixit, #helppanel, .wt-panel, .modal'
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || !shown(el)) continue
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
    const cs = getComputedStyle(el)
    if (own && /(hidden|clip)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
      const ell = cs.textOverflow === 'ellipsis'
      if (!ell) add('text-clipped', el, `${el.scrollWidth} > ${el.clientWidth}`)
      else if (!el.title && !el.closest('[title]') && !el.getAttribute('aria-label')) add('ellipsis-no-title', el)
    }
    if (!own && !el.matches('button,.pill,.badge,.fx-chip,.chip,img,svg')) continue
    const card = el.parentElement?.closest(CARD); if (!card || scroller(el, card)) continue
    if (cs.position === 'absolute' || cs.position === 'fixed') continue
    const r = el.getBoundingClientRect(), c = card.getBoundingClientRect()
    if (r.right > c.right + 2 || r.left < c.left - 2) add('overflow', el, `past ${name(card)} by ${Math.round(Math.max(r.right - c.right, c.left - r.left))}px`)
  }
  return out
}

const sweepOne = async (width, theme) => {
  const ctx = await browser.newContext({ viewport: { width, height: HEIGHTS[width] || 900 } })
  let csrf = ''
  if (flag('admin')) { const { signInAdmin } = await import('./admin.mjs'); csrf = await signInAdmin(ctx, base) }
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push('pageerror: ' + e.message))
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push('console: ' + m.text().slice(0, 200)) })
  page.on('dialog', d => d.dismiss())
  const tag = `${width}-${theme}`
  const url = (q = '', hash = '') => `${base}?oncall=0${local ? '&fleet=5' : ''}&theme=${theme}${q}${hash}`
  const up = async () => { await page.waitForFunction(() => window.ready, null, { timeout: 60000 }); await page.waitForTimeout(local ? 900 : 1800) }
  const note = (step, type, what, extra = '') => findings.push({ step, width, theme, type, what, extra })
  const check = async step => {
    await page.waitForTimeout(350)
    for (const f of await page.evaluate(detect)) note(step, f.type, f.what, f.extra)
    for (const e of errors.splice(0)) note(step, 'error', e)
    if (out) await page.screenshot({ path: `${out}/${step}-${tag}.png` })
  }
  const state = () => page.evaluate(() => ({ modals: typeof stack === 'undefined' ? 0 : stack.length, fx: !!document.getElementById('fx') && !document.getElementById('fx').hidden, fix: !!document.getElementById('fixit'), help: !!document.getElementById('helppanel'), wt: !!document.querySelector('.wt-panel, #wholetrace, #wt') }))
  // The way back: Escape has to close what was opened, and a close or back control has to be on screen.
  const back = async (step, kind) => {
    const has = await page.evaluate(() => [...document.querySelectorAll('[data-close],[data-back],[data-help-close],[data-wtclose],[data-fx=close],[data-fixclose],[aria-label^="Close"],[aria-label^="Back"],[title^="Close"]')].some(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right <= innerWidth && r.left >= 0 }))
    if (!has) note(step, 'no-way-back', `${kind}: no close or back control on screen`)
    await page.keyboard.press('Escape'); await page.waitForTimeout(450)
    const s = await state()
    if (s[kind]) note(step, 'no-way-back', `${kind}: Escape did not close it`)
  }
  const steps = []
  const step = (name, fn) => steps.push([name, fn])
  // On a phone the header's search, settings and help live in the More menu: the visible copy of a control is the one to press.
  const reach = async sel => {
    const seen = async () => { for (const l of await page.locator(sel).all()) if (await l.isVisible()) return l; return null }
    let l = await seen()
    if (!l && await page.locator('[data-more]').first().isVisible().catch(() => false)) { await page.locator('[data-more]').first().click(); await page.waitForTimeout(300); l = await seen() }
    return l || page.locator(sel).first()
  }
  const click = async sel => { const l = await reach(sel); await l.scrollIntoViewIfNeeded(); await l.click() }
  // A click as a visitor would make it; when something is in the way that is a finding, and the sweep goes on.
  const hit = async (l, step) => { await l.scrollIntoViewIfNeeded().catch(() => {}); try { await l.click({ timeout: 2500 }) } catch (e) { note(step, 'covered', 'click did not land: ' + (await l.evaluate(el => (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 50)).catch(() => '?')), (e.message.match(/<[^>]+> (?:from <[^>]+> )?subtree intercepts pointer events/) || [''])[0].slice(0, 140)); await l.dispatchEvent('click') } }

  step('overview', async n => { await page.goto(url()); await up(); await check(n); await page.evaluate(() => scrollTo(0, document.body.scrollHeight)); await check(n + '-bottom') })
  for (const [n, sel] of [['agents', '[data-open="kpi:requests"]'], ['mcp', '[data-open="kpi:mcp"]'], ['llm', '[data-open="llm:all"]']]) {
    step(n, async name => {
      await page.goto(url()); await up(); await click(`nav [${sel.slice(1)}`)
      // A blank moment: the card has to have something in it straight away.
      await page.waitForTimeout(120)
      const s0 = await state(); if (!s0.modals) note(name, 'dead', `${sel} in the header opened nothing`)
      await page.waitForTimeout(700); await check(name); await back(name, 'modals')
    })
  }
  step('advisor', async n => {
    await page.goto(url()); await up(); await click('nav [data-view="advisor"]'); await page.waitForTimeout(150)
    if ((await page.evaluate(() => document.getElementById('page').innerText.trim().length)) < 40) note(n, 'blank', 'Advisor was empty 150ms after the click')
    await page.waitForTimeout(800); await check(n)
    const list = page.locator('[data-advview="list"], button:has-text("List")').first()
    if (await list.count()) { await list.click(); await page.waitForTimeout(500); await check(n + '-list') }
    const card = page.locator('.advcard [data-open], .advcard').first()
    if (await card.count()) { await card.click(); await page.waitForTimeout(700); if ((await state()).modals) { await check(n + '-advice'); await back(n + '-advice', 'modals') } }
    await click('nav [data-view="overview"]'); await page.waitForTimeout(600)
    if (!(await page.locator('#topo').count())) note(n, 'no-way-back', 'Overview did not come back from Advisor')
  })
  for (const t of TOOLS) step('explore-' + t, async n => {
    await page.goto(url('&fx=' + t)); await up(); await page.waitForTimeout(local ? 500 : 2500); await check(n)
    await page.evaluate(() => { const b = document.querySelector('#fxbody'); if (b) b.scrollTop = b.scrollHeight }); await check(n + '-bottom')
    if (t === 'egress') {
      // Allow and deny toggles, then the preview. Never Apply.
      const sets = page.locator('#fx [data-eg="set"]:not([disabled]):not(.on)')
      if (await sets.count()) { const b = sets.first(); await b.scrollIntoViewIfNeeded(); await b.click(); await page.waitForTimeout(500) } else note(n, 'unreachable', 'no Allow or Deny toggle to change')
      const pv = page.locator('#fx [data-eg="preview"]:not([disabled])').first()
      if (await pv.count()) { await pv.scrollIntoViewIfNeeded(); await pv.click(); await page.waitForTimeout(local ? 700 : 3000) }
      await check(n + '-preview')
    }
    if (t === 'waterfall') {
      const w = page.locator('#fx [data-wtrace]').first()
      if (await w.count()) { await w.scrollIntoViewIfNeeded(); await w.click(); await page.waitForTimeout(local ? 900 : 4000); await check('wholetrace'); await page.keyboard.press('Escape'); await page.waitForTimeout(400); if (!(await state()).fx) note('wholetrace', 'no-way-back', 'closing the whole trace also closed Explore') }
      else note(n, 'unreachable', 'no Open whole trace button')
    }
    await back(n, 'fx')
  })
  step('explore-open', async n => {
    await page.goto(url()); await up()
    const b = page.locator('[data-fx="open"], button:has-text("Explore")').first()
    if (!(await b.count())) return note(n, 'dead', 'no Explore button on the page')
    await b.click(); await page.waitForTimeout(150)
    if (!(await state()).fx) note(n, 'dead', 'Explore did not open')
    await page.waitForTimeout(600); await check(n)
    // every tab answers
    for (const t of TOOLS) { const tab = page.locator(`#fx [data-fx="tool:${t}"]`).first(); if (!(await tab.count())) { note(n, 'dead', `no tab for ${t}`); continue } await tab.click(); await page.waitForTimeout(250); if ((await page.evaluate(() => document.getElementById('fxbody').innerText.trim().length)) < 30) note(n, 'blank', `tool ${t} was empty 250ms after its tab was clicked`) }
    await back(n, 'fx')
  })
  step('fixit', async n => {
    await page.goto(url('', '#/advisor')); await up()
    if (!(await page.locator('[data-fixit="start"]').count())) { await click('nav [data-view="advisor"]'); await page.waitForTimeout(700) }
    if (!(await page.locator('[data-fixit="start"]').count())) return note(n, 'unreachable', 'no Fix it button on Advisor')
    await click('[data-fixit="start"]'); await page.waitForTimeout(700); await check(n + '-1-namespace')
    const ns = page.locator('#fixit [data-fixns]').first(); if (!(await ns.count())) return note(n, 'unreachable', 'no namespace to pick')
    await ns.click(); await page.waitForTimeout(400)
    if (await page.locator('#fixit [data-fixnext]:not([disabled])').count() && !(await page.locator('#fixit [data-fixagent]').count())) await click('#fixit [data-fixnext]')
    await page.waitForTimeout(400); await check(n + '-2-agents')
    const ag = page.locator('#fixit [data-fixagent]:not([disabled])').first(); if (!(await ag.count())) return note(n, 'unreachable', 'no agent with an issue to pick')
    if (!(await ag.isChecked())) await ag.check(); await page.waitForTimeout(300)
    await click('#fixit [data-fixnext]:not([disabled])'); await page.waitForTimeout(local ? 700 : 3000); await check(n + '-3-fix')
    await page.evaluate(() => { const e = document.querySelector('#fixit .fix-body') || document.getElementById('fixit'); e.scrollTop = e.scrollHeight;[...e.querySelectorAll('*')].forEach(x => { if (x.scrollHeight > x.clientHeight + 20) x.scrollTop = x.scrollHeight }) }); await check(n + '-3-fix-bottom')
    await click('#fixit [data-fixnext]:not([disabled])'); await page.waitForTimeout(700); await check(n + '-4-verify')
    const b = page.locator('#fixit [data-fixstep="3"]').first(); if (await b.count()) { await b.click(); await page.waitForTimeout(400); if (!(await page.locator('#fixit [data-fixnext]').count())) note(n, 'no-way-back', 'Back from Verify did not return to Fix') } else note(n, 'no-way-back', 'no Back on Verify')
    await back(n, 'fix')
  })
  step('gateway', async n => {
    await page.goto(url()); await up()
    const g = page.locator('#topo [data-open^="gateway:"]').first(); if (!(await g.count())) return note(n, 'unreachable', 'no gateway on the Topology')
    await g.dispatchEvent('click'); await page.waitForTimeout(900); await check(n)
    const add = page.locator('[data-gw="add"]').first()
    if (await add.count()) { await add.scrollIntoViewIfNeeded(); await add.click(); await page.waitForTimeout(500); await check(n + '-add'); const c = page.locator('[data-gw="cancel"]').first(); if (await c.count()) await c.click(); else note(n, 'no-way-back', 'Add gateway form has no Cancel') }
    else note(n, 'unreachable', (await page.locator('[data-gw-signin]').count()) ? 'Add gateway needs sign-in here (the Sign in link is shown)' : 'no Add gateway control and no sign-in link')
    await back(n, 'modals')
  })
  step('gateways-settings', async n => {
    await page.goto(url()); await up(); await click('[data-settings]'); await page.waitForTimeout(600); await check('settings')
    const add = page.locator('[data-gw="add"]').first()
    if (await add.count()) { await add.scrollIntoViewIfNeeded(); await add.click(); await page.waitForTimeout(500); await check('settings-add-gateway'); await page.locator('[data-gw="cancel"]').first().click().catch(() => note(n, 'no-way-back', 'Add gateway form has no Cancel')) }
    await page.keyboard.press('Escape'); await page.waitForTimeout(400)
    if (await page.evaluate(() => typeof sheet !== 'undefined' && !!sheet)) note('settings', 'no-way-back', 'Escape did not close Settings')
  })
  step('help', async n => {
    await page.goto(url()); await up(); await click('[data-help]'); await page.waitForTimeout(600)
    if (!(await state()).help) return note(n, 'dead', 'Help did not open')
    await check(n); await back(n, 'help')
  })
  step('palette', async n => { await page.goto(url()); await up(); await click('[data-palette]'); await page.waitForTimeout(500); await check(n); await page.keyboard.press('Escape'); await page.waitForTimeout(300); if (await page.locator('#cmdlist').count()) note(n, 'no-way-back', 'Escape did not close search') })
  step('agent', async n => {
    await page.goto(url()); await up()
    const a = page.locator('#topo g[data-open^="agent:"]').first(); if (!(await a.count())) return note(n, 'unreachable', 'no agent drawn on the Topology')
    await a.click({ force: true }); await page.waitForTimeout(local ? 900 : 3000); await check(n + '-selected')
    const pill = page.locator('#topo g.openpill').first(); if (!(await pill.count())) return note(n, 'dead', 'no Open pill beside the selected agent')
    await pill.click({ force: true }); await page.waitForTimeout(900); await check(n + '-card')
    const id = page.locator('#layers [data-agent-identity]').first()
    if (await id.count()) { await hit(id, n); await page.waitForTimeout(700); await check(n + '-identity'); await page.keyboard.press('Escape'); await page.waitForTimeout(350) }
    await back(n, 'modals')
    await page.keyboard.press('Escape'); await page.waitForTimeout(500)
    if (await page.evaluate(() => typeof CTX !== 'undefined' && !!CTX)) note(n, 'no-way-back', 'Escape did not clear the agent filter')
  })
  step('path', async n => {
    await page.goto(url()); await up()
    const l = page.locator('#topo [data-open^="edge:"]').first(); if (!(await l.count())) return note(n, 'unreachable', 'no line with a card on the Topology')
    await l.click({ force: true }); await page.waitForTimeout(900); if (!(await state()).modals) return note(n, 'dead', 'the line opened no card')
    await check(n); await back(n, 'modals')
  })
  step('pool', async n => {
    await page.goto(url()); await up()
    const p = page.locator('.poolcard button[data-open^="pool:"]').first(); if (!(await p.count())) return note(n, 'unreachable', 'no worker pool card')
    await p.scrollIntoViewIfNeeded(); await check(n + '-on-overview'); await hit(p, n); await page.waitForTimeout(900); if (!(await state()).modals) return note(n, 'dead', 'the pool opened no card')
    await check(n); const w = page.locator('#layers [data-open^="worker:"]').first(); if (await w.count()) { await hit(w, n); await page.waitForTimeout(700); await check('worker'); await page.keyboard.press('Escape'); await page.waitForTimeout(300) }
    await back(n, 'modals')
  })
  for (const k of ['kpi:denied', 'kpi:tokens', 'kpi:p95']) step('kpi-' + k.slice(4), async n => {
    await page.goto(url()); await up(); const c = page.locator(`[data-open="${k}"]`).first(); if (!(await c.count())) return
    await c.click(); await page.waitForTimeout(800); if (!(await state()).modals) return note(n, 'dead', `${k} opened nothing`); await check(n); await back(n, 'modals')
  })
  step('exploded', async n => {
    await page.goto(url('&view=exploded')); await up(); await page.waitForTimeout(1200); await check(n)
    await page.keyboard.press('Escape'); await page.waitForTimeout(900)
    if (await page.evaluate(() => typeof XP !== 'undefined' && XP.on)) note(n, 'no-way-back', 'Escape did not leave Exploded')
  })
  step('modes', async n => {
    await page.goto(url()); await up()
    for (const m of ['replay', 'party', 'live', 'replay', 'live']) {
      if (local && m === 'live') continue
      const b = page.locator(`button[data-mode="${m}"]`).first(); if (!(await b.count())) { note(n, 'dead', `no ${m} button once in another mode`); break }
      await b.click(); await page.waitForTimeout(200)
      const blank = await page.evaluate(() => document.getElementById('page').innerText.trim().length < 40 && !document.querySelector('#embed, iframe'))
      if (blank) note(n, 'blank', `page was empty 200ms after switching to ${m}`)
      await page.waitForTimeout(local ? 1500 : 4000); await check(`${n}-${m}`)
      if (!(await page.locator('button[data-mode]').count())) note(n, 'no-way-back', `no mode switch on screen in ${m}`)
    }
  })
  step('replay', async n => {
    await page.goto(url('&mode=replay')); await up(); await page.waitForTimeout(2500); await check(n)
    const home = page.locator('nav [data-view="overview"]').first()
    if (await home.count()) { await home.click(); await page.waitForTimeout(1200); if (!(await page.locator('#topo').count())) note(n, 'no-way-back', 'Overview in the header did not leave Replay') } else note(n, 'no-way-back', 'no header navigation in Replay')
  })
  step('finance', async n => {
    await page.goto(url('&story=finance')); await up(); await page.waitForTimeout(3000); await check(n)
    const fin = page.locator('[data-finish]').first()
    if (await fin.count()) { await fin.click(); await page.waitForTimeout(1500); await check(n + '-finished') } else note(n, 'no-way-back', 'no way out of the finance story on screen ([data-finish])')
  })
  step('finance-from-page', async n => {
    await page.goto(url()); await up()
    if (!(await page.locator('[data-story]').count())) return note(n, 'unreachable', 'no finance story control on the page')
    const s = await reach('[data-story]')
    await s.scrollIntoViewIfNeeded(); await s.click(); await page.waitForTimeout(2500); await check(n)
  })
  step('signin', async n => {
    await page.goto(url()); await up()
    const chip = page.locator('#auth').first(); if (!(await chip.count())) return note(n, 'unreachable', 'sign-in is not configured here: no chip')
    const r = await chip.boundingBox(); if (!r || r.x + r.width > width || r.y < 0) note(n, 'offscreen', 'sign-in chip', JSON.stringify(r))
    if (await page.locator('[data-authmenu]').count()) {
      await chip.click(); await page.waitForTimeout(400); await check(n + '-menu')
      const m = await page.locator('#authmenu').boundingBox(); if (!m || m.x < 0 || m.x + m.width > width) note(n, 'offscreen', 'account menu', JSON.stringify(m))
      await page.keyboard.press('Escape'); await page.waitForTimeout(300); if (await page.locator('#authmenu:not([hidden])').count()) note(n, 'no-way-back', 'Escape did not close the account menu')
    } else { const href = await chip.getAttribute('href'); if (!/auth\/login/.test(href || '')) note(n, 'dead', 'sign-in chip has no login link'); await check(n) }
  })
  if (flag('dead')) step('dead-controls', async n => {
    // Click each control on the page and see whether anything at all happens.
    for (const [where, open] of [['overview', async () => { await page.goto(url()); await up() }], ['advisor', async () => { await page.goto(url()); await up(); await click('nav [data-view="advisor"]'); await page.waitForTimeout(700) }], ['explore', async () => { await page.goto(url('&fx=fleet')); await up() }]]) {
      await open()
      const count = await page.evaluate(() => { window.__c = [...document.querySelectorAll('button, a[href], [role=button], [data-open]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled && !e.closest('[hidden]') && !e.closest('svg #xpfloors') }); return window.__c.length })
      for (let i = 0; i < Math.min(count, 140); i++) {
        const info = await page.evaluate(i => { const e = window.__c[i]; if (!e || !e.isConnected) return null; const t = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40); return { t, skip: /sign out|apply|run demo|record|ask|save|remove|undo|revert/i.test(t) || e.matches('a[href^="http"], a[target=_blank], a[href*="auth/"], [data-fx=rundemo], [data-signout]') || !!e.closest('a[href^="http"]'), sel: e.tagName + (e.dataset.open ? `[data-open=${e.dataset.open}]` : '') } }, i)
        if (!info || info.skip) continue
        const changed = await page.evaluate(async i => {
          const e = window.__c[i]; let n = 0; const mo = new MutationObserver(l => { n += l.length }); mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
          const href = location.href; let copied = false; const w = navigator.clipboard?.writeText; if (w) navigator.clipboard.writeText = async () => { copied = true }
          e.scrollIntoView({ block: 'center' }); e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
          await new Promise(r => setTimeout(r, 350)); mo.disconnect(); return n > 0 || href !== location.href || copied
        }, i).catch(() => true)
        if (!changed) note(n, 'dead', `${where}: ${info.sel} "${info.t}" changed nothing when clicked`)
        await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForTimeout(120)
        if (!(await page.evaluate(() => window.__c && window.__c.some(e => e.isConnected)))) { await open(); await page.evaluate(() => { window.__c = [...document.querySelectorAll('button, a[href], [role=button], [data-open]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled && !e.closest('[hidden]') }) }) }
      }
    }
    errors.splice(0)
  })

  for (const [name, fn] of steps) {
    if (only && !only.split(',').some(o => name.startsWith(o))) continue
    try { await fn(name) } catch (e) { note(name, 'step-failed', e.message.split('\n')[0].slice(0, 200)) }
  }
  await ctx.close()
}

// --combos=1280:dark,1440:light picks pairs instead of every width in every theme.
const combos = flag('combos') ? flag('combos').split(',').map(c => [+c.split(':')[0], c.split(':')[1]]) : widths.flatMap(w => themes.map(t => [w, t]))
for (const [w, t] of combos) { await sweepOne(w, t); console.error(`swept ${w} ${t}`); if (flag('json')) writeFileSync(flag('json'), JSON.stringify(findings, null, 1)) }
await browser.close(); if (server) await server.close?.() || server.httpServer?.close()

// One line per distinct finding, with where it was seen.
const by = new Map()
for (const f of findings) { const k = `${f.type} | ${f.step} | ${f.what}`; const e = by.get(k) || { ...f, seen: new Set() }; e.seen.add(`${f.width}${f.theme[0]}`); by.set(k, e) }
const order = ['error', 'step-failed', 'dead', 'blank', 'loading', 'no-way-back', 'offscreen', 'covered', 'control-clipped', 'label-overlap', 'overflow', 'text-clipped', 'hscroll', 'tiny', 'ellipsis-no-title', 'unreachable']
const rows = [...by.values()].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.step.localeCompare(b.step))
for (const r of rows) console.log(`${r.type.padEnd(16)} ${r.step.padEnd(22)} [${[...r.seen].join(' ')}] ${r.what}${r.extra ? ' :: ' + r.extra : ''}`)
console.log(`${rows.length} distinct findings (${findings.length} sightings) over ${combos.length} width and theme pairs`)
if (flag('json')) writeFileSync(flag('json'), JSON.stringify(findings, null, 1))
process.exit(0)
