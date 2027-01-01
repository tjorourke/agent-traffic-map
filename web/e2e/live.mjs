// Live draws only what is happening now; the header, the cards and the map fit tablets and phones.
// Usage: node e2e/live.mjs <base url> [screenshot dir] [--traffic]     (ENGINE=webkit|chromium)
//        e2e/wk.sh e2e/live.mjs <base url> [screenshot dir]            in the Playwright image, for WebKit
//   --traffic   also starts a Good vs Bad run (sample agents on a mock model only) and checks that
//               its paths are drawn as live lines while it runs. Needs the admin session key (e2e/admin.mjs).
import { webkit, chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { signInAdmin } from './admin.mjs'
const args = process.argv.slice(2), base = (args[0] || process.env.BASE || 'http://localhost:8080/').replace(/\/?$/, '/')
const shots = args[1] && !args[1].startsWith('--') ? args[1] : '', traffic = args.includes('--traffic')
const engine = process.env.ENGINE || (process.env.PLAYWRIGHT_BROWSERS_PATH === '/ms-playwright' ? 'webkit' : 'chromium')
const fails = [], passes = []
const ok = (name, cond, extra = '') => { (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`)); if (!cond) console.log('  FAIL ' + name + (extra ? ': ' + extra : '')) }
const browser = await (engine === 'webkit' ? webkit : chromium).launch()
const errors = []
const open = async (w, h, query = '', admin = false) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true, deviceScaleFactor: 2 })
  const csrf = admin ? await signInAdmin(ctx, base) : ''
  const page = await ctx.newPage()
  page.on('pageerror', e => errors.push(`${w}: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`${w}: ${m.text().slice(0, 160)}`) })
  await page.goto(base + query); await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await waitSettled(page, 500)
  return { ctx, page, csrf }
}
const shot = async (page, name, sel) => {
  if (!shots) return
  const path = `${shots}/${name}-${engine}.png`
  if (!sel) return page.screenshot({ path })
  // A clipped shot of the page: an element shot waits for the element to stop moving, and the map animates.
  const r = await page.evaluate(q => { const e = document.querySelector(q); e.scrollIntoView({ block: 'start' }); const b = e.getBoundingClientRect(); return { x: Math.max(0, b.left), y: Math.max(0, b.top), width: Math.min(innerWidth, b.right) - Math.max(0, b.left), height: Math.min(innerHeight, b.bottom) - Math.max(0, b.top) } }, sel)
  await waitSettled(page, 250)
  await page.screenshot({ path, clip: r })
}
const topo = page => page.evaluate(() => { const s = document.getElementById('topo'); return {
  lines: s.dataset.lines, live: +s.dataset.live, ln: s.querySelectorAll('.ln:not(.hist),.trunk:not(.hist)').length, hist: s.querySelectorAll('.ln.hist,.trunk.hist').length,
  dots: [...s.querySelectorAll('.pk,.lodpk')].length, pills: s.querySelectorAll('.linepill').length, quiet: !!s.querySelector('#topoquiet'), quietText: s.querySelector('#topoquiet')?.textContent || '',
  agents: s.querySelectorAll('[data-open^="agent:"]').length, dests: s.querySelectorAll('[data-open^="server:"],[data-open^="llm:"],[data-open^="dest:"],[data-open^="kpi:mcp"]').length,
  toggle: document.querySelector('[data-history]')?.getAttribute('aria-pressed') ?? null, note: document.getElementById('linesnote')?.textContent || '', livekey: !!document.getElementById('livekey'), histkey: !!document.getElementById('histkey'),
  self: window.selfCheck().failed, recent: ROUTES.filter(recent).length, routes: ROUTES.length, span: M.span } })

const fits = page => page.evaluate(() => { const p = document.querySelector('.topo').getBoundingClientRect(); return [...document.querySelectorAll('.topo > .row > *, .topolegend > *')].every(e => { const r = e.getBoundingClientRect(); return r.width === 0 || (r.right <= p.right + 1 && r.left >= p.left - 1) }) })
// ---- Live, in the flat map and by namespace ----
{
  const { ctx, page } = await open(1440, 900)
  let t = await topo(page)
  const idle = t.recent === 0
  console.log(idle ? 'Live is idle: no request in the last 30 seconds' : `Live has ${t.recent} active routes: the idle checks are skipped`)
  ok('Live says its lines are live ones', t.lines === 'live')
  ok('Live draws as many lines as there are live paths, and none from history', t.ln === t.live && t.hist === 0, JSON.stringify(t))
  ok('a Show traffic history toggle sits by Flow / Exploded, off', t.toggle === 'false' && await page.evaluate(() => { const a = document.querySelector('[data-history]').getBoundingClientRect(), b = document.querySelector('.topoview').getBoundingClientRect(); return Math.abs(a.top - b.top) < 30 && b.left - a.right < 60 }))
  ok('the agents and what they call are still drawn', t.agents > 0 && t.routes > 0)
  ok('the legend says what a live line is', t.livekey && !t.histkey)
  ok('the note says the counts are for the window', t.note.includes(t.span), t.note)
  ok('the figures agree', t.self.length === 0, t.self.join('; '))
  if (idle) {
    ok('idle Live draws no line, no moving dot and no count on a line', t.ln === 0 && t.dots === 0 && t.pills === 0, JSON.stringify(t))
    ok('idle Live does not show a no-traffic card', !t.quiet && !(await page.locator('#topo').textContent()).includes('No live traffic right now') && await page.locator('.topo [data-history]').isVisible(), JSON.stringify(t))
    await shot(page, 'live-idle-no-lines-1440')
  }
  await page.click('[data-history]'); await waitSettled(page, 300)
  t = await topo(page)
  ok('the toggle draws the window as history', t.toggle === 'true' && t.lines === 'live+history' && t.hist > 0, JSON.stringify(t))
  ok('history lines are faded and still: no dot on them', t.dots === (idle ? 0 : t.dots) && await page.evaluate(() => [...document.querySelectorAll('#topo .ln.hist')].every(e => +getComputedStyle(e).opacity < .4)))
  ok('history brings back the counts on the lines', t.pills > 0)
  ok('the legend names history and its window', t.histkey && (await page.locator('#histkey').innerText()).includes(t.span.replace(/^last (?=\d)/, '')))
  ok('the choice is in the address', new URL(page.url()).searchParams.get('history') === '1')
  if (idle) ok('with history on, the canvas still says nothing is live', t.quiet && /faded lines/.test(t.quietText), t.quietText)
  ok('the header row of the map fits its panel, toggle included', await fits(page))
  await shot(page, 'live-history-on-1440')
  await page.reload(); await page.waitForFunction(() => window.ready); await waitSettled(page, 400)
  t = await topo(page)
  ok('a reload keeps history on', t.toggle === 'true' && t.hist > 0)
  await page.evaluate(() => setTopoGrouped(true)); await waitSettled(page, 300)
  t = await topo(page)
  ok('by namespace, the header row still fits its panel', await fits(page))
  ok('by namespace, history is faded too', t.hist > 0 && t.ln === t.live, JSON.stringify(t))
  await page.click('[data-history]'); await waitSettled(page, 300)
  t = await topo(page)
  ok('by namespace, Live draws only live trunks', t.hist === 0 && t.ln === t.live && (!idle || (t.ln === 0 && t.dots === 0 && t.quiet)), JSON.stringify(t))
  ok('turning it off takes it out of the address', !new URL(page.url()).searchParams.has('history'))
  await page.evaluate(() => setTopoGrouped(false))
  // Simulated keeps its own behaviour.
  await page.click('button[data-mode="party"]'); await waitSettled(page, 600)
  t = await topo(page)
  ok('Simulated still draws its lines and dots, with no history toggle', t.lines === 'window' && t.ln > 0 && t.dots > 0 && t.toggle === null && !t.quiet, JSON.stringify(t))
  ok('one mode indicator: Simulated is the lit switch and Live has no dot', await page.evaluate(() => { const live = document.querySelector('button[data-mode="live"]'), st = document.getElementById('status'); return document.querySelector('button[data-mode="party"]').classList.contains('on') && getComputedStyle(live.querySelector('.dot')).display === 'none' && st.getBoundingClientRect().width <= 1 }))
  await page.click('button[data-mode="live"]'); await waitSettled(page, 800)
  ok('back in Live the dot is on Live', await page.evaluate(() => getComputedStyle(document.querySelector('button[data-mode="live"] .dot')).display !== 'none'))
  await ctx.close()
}

// ---- tablets and phones ----
for (const [w, h, kind] of [[720, 1000, 'tablet'], [768, 1024, 'tablet'], [820, 1180, 'tablet'], [1024, 768, 'tablet'], [1180, 820, 'wide'], [1440, 900, 'wide'], [375, 800, 'phone'], [390, 844, 'phone'], [430, 932, 'phone']]) {
  const { ctx, page } = await open(w, h, kind === 'phone' ? '?oncall=0' : ''), P = n => `${w}x${h}: ${n}`
  const m = await page.evaluate(() => {
    const r = s => { const e = document.querySelector(s); return e ? e.getBoundingClientRect() : null }, vis = e => e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 1
    const k = [...document.querySelectorAll('#page > .kpi')].map(e => e.getBoundingClientRect())
    const sc = document.querySelector('.toposcroll'), svg = document.getElementById('topo')
    return { narrow: document.documentElement.classList.contains('narrow'), over: document.documentElement.scrollWidth - innerWidth, pageOver: page.scrollWidth - page.clientWidth,
      brand: r('.brand'), util: r('.utilities'), nav: r('nav[aria-label="Pages"]'), h1: r('#page h1'), actions: r('#fxbar'), range: r('.page-actions .seg'), auth: r('#auth'), kpi: k.map(b => [Math.round(b.left), Math.round(b.top), Math.round(b.width)]), pool: r('.poolcard'),
      more: vis(document.querySelector('[data-more]')), theme: vis(document.querySelector('.utilities > .seg[aria-label="Theme"]')), gear: vis(document.querySelector('.utilities > [data-settings]')),
      svgW: svg.getBoundingClientRect().width, scW: sc.clientWidth, scScroll: sc.scrollWidth, strip: !!document.querySelector('.topostrip'), stripRows: (() => { const s = document.querySelector('.topostrip'); return s ? new Set([...s.children].map(e => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 14) })).size : 0 })(),
      spark: [...document.querySelectorAll('#page > .kpi svg')].map(e => Math.round(e.getBoundingClientRect().width)), self: window.selfCheck().failed }
  })
  ok(P('nothing is wider than the screen'), m.over <= 1 && m.pageOver <= 1, `${m.over} ${m.pageOver}`)
  ok(P('the figures agree'), m.self.length === 0, m.self.join('; '))
  if (kind === 'wide') { ok(P('the wide layout keeps its header controls'), !m.narrow && m.theme && m.gear && !m.more); await ctx.close(); continue }
  ok(P('the header is two rows: name, mode, menu and account, then the pages'), Math.abs(m.brand.top - m.util.top) < 12 && m.nav.top > m.util.top + 20 && m.nav.bottom < 110, JSON.stringify([m.brand.top, m.util.top, m.nav.top, m.nav.bottom]))
  ok(P('Sign in is at the top right'), m.auth && m.auth.right > w - 16 && m.auth.top < 50, JSON.stringify(m.auth))
  ok(P('theme, search, settings and help are in one overflow menu'), m.more && !m.theme && !m.gear)
  ok(P('the first card starts in the top ' + (kind === 'phone' ? 'third' : 'quarter') + ' of the screen'), m.kpi[0][1] < h * (kind === 'phone' ? .34 : .25), String(m.kpi[0][1]))
  if (kind === 'tablet') {
    ok(P('the page title shares its row with the time range, Run demo and Explore'), Math.abs((m.h1.top + m.h1.bottom) / 2 - (m.actions.top + m.actions.bottom) / 2) < 14 && Math.abs((m.h1.top + m.h1.bottom) / 2 - (m.range.top + m.range.bottom) / 2) < 14, JSON.stringify([m.h1.top, m.actions.top, m.range.top]))
    ok(P('the cards sit at least two to a row'), m.kpi[0][1] === m.kpi[1][1] && m.kpi[1][0] > m.kpi[0][0] + 100, JSON.stringify(m.kpi))
    ok(P('the worker pool spans the width'), m.pool.width > w - 30)
  } else {
    ok(P('the cards stack one to a row'), m.kpi[1][1] > m.kpi[0][1] + 40 && m.kpi[0][2] > w - 30, JSON.stringify(m.kpi))
    ok(P('the title shares its row with the time range'), Math.abs((m.h1.top + m.h1.bottom) / 2 - (m.range.top + m.range.bottom) / 2) < 14, JSON.stringify([m.h1.top, m.range.top]))
  }
  ok(P('the sparklines keep their size'), m.spark.length >= 3 && m.spark.every(x => x >= 80), m.spark.join(','))
  ok(P('the whole map fits the width of its panel'), m.svgW <= m.scW + 1 && m.scScroll <= m.scW + 1, `${m.svgW} in ${m.scW}`)
  ok(P('the legend and both view switches are one strip'), m.strip && m.stripRows === 1, String(m.stripRows))
  // Zoom with the buttons, then with two fingers, then back to fit.
  await page.evaluate(() => document.querySelector('.topo').scrollIntoView({ block: 'start' }))
  await page.click('[data-tz="in"]'); await page.click('[data-tz="in"]')
  let z = await page.evaluate(() => { const sc = document.querySelector('.toposcroll'), svg = document.getElementById('topo'); sc.scrollLeft = 99999; return { w: svg.getBoundingClientRect().width, scW: sc.clientWidth, left: sc.scrollLeft, font: 13 * svg.getBoundingClientRect().width / 1194, pct: document.getElementById('tzpct').textContent } })
  ok(P('zooming in makes the labels larger and the map can be moved'), z.w > m.svgW * 1.8 && z.left > 50 && /%/.test(z.pct), JSON.stringify(z))
  await page.waitForFunction(() => { loadLive(true); return true }); await waitSettled(page, 900)
  ok(P('the zoom survives the page refreshing itself'), Math.abs(await page.evaluate(() => document.getElementById('topo').getBoundingClientRect().width) - z.w) < 2)
  await page.click('[data-tz="fit"]')
  ok(P('Fit brings the whole map back'), await page.evaluate(() => document.getElementById('topo').getBoundingClientRect().width <= document.querySelector('.toposcroll').clientWidth + 1))
  const pinched = await page.evaluate(() => {
    const sc = document.querySelector('.toposcroll'), r = sc.getBoundingClientRect(), before = document.getElementById('topo').getBoundingClientRect().width
    const ev = (type, id, x, y) => sc.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }))
    const cx = r.left + r.width / 2, cy = r.top + 80
    ev('pointerdown', 11, cx - 30, cy); ev('pointerdown', 12, cx + 30, cy); ev('pointermove', 11, cx - 90, cy); ev('pointermove', 12, cx + 90, cy); ev('pointerup', 11, cx - 90, cy); ev('pointerup', 12, cx + 90, cy)
    return [before, document.getElementById('topo').getBoundingClientRect().width, getComputedStyle(sc).touchAction]
  })
  ok(P('two fingers moving apart zoom the map'), pinched[1] > pinched[0] * 2.5 && pinched[2].includes('pan'), pinched.join(' '))
  await page.click('[data-tz="fit"]')
  // The overflow menu holds what left the header.
  await page.evaluate(() => page.scrollTo(0, 0)); await page.click('[data-more]')
  const menu = await page.evaluate(() => { const m = document.getElementById('moremenu'); return { open: !m.hidden, right: m.getBoundingClientRect().right, left: m.getBoundingClientRect().left, items: [...m.querySelectorAll('button')].map(b => b.textContent.trim()) } })
  ok(P('the menu opens on screen with theme, search, settings and help'), menu.open && menu.left >= 0 && menu.right <= w + 1 && ['Light', 'Dark', 'Search', 'Settings', 'Help'].every(x => menu.items.includes(x)), JSON.stringify(menu))
  await page.click('#moremenu [data-theme-set="dark"]'); await waitSettled(page, 200)
  ok(P('Dark in the menu changes the theme and closes the menu'), await page.evaluate(() => document.documentElement.classList.contains('dark') && document.getElementById('moremenu').hidden))
  await page.click('[data-more]'); await page.click('#moremenu [data-theme-set="light"]')
  await page.click('button[data-mode="party"]'); await waitSettled(page, 500); await page.click('[data-more]')
  ok(P('in Simulated the menu also has the fleet size and the finance story'), await page.evaluate(() => { const m = document.getElementById('moremenu'); return !!m.querySelector('[data-fleet]') && !!m.querySelector('[data-story]') && ![...document.querySelectorAll('.page-actions [data-story], .page-actions [data-fleet]')].some(e => e.getBoundingClientRect().width > 0) }))
  await page.keyboard.press('Escape')
  ok(P('Escape closes the menu'), await page.evaluate(() => document.getElementById('moremenu').hidden))
  ok(P('Simulated: still nothing wider than the screen, and the map fits'), await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && document.getElementById('topo').getBoundingClientRect().width <= document.querySelector('.toposcroll').clientWidth + 1))
  if (shots && [720, 390].includes(w)) { await shot(page, `simulated-${w}`); await page.click('button[data-mode="live"]'); await waitSettled(page, 900); await shot(page, `live-idle-${w}`); await shot(page, `live-idle-map-${w}`, '.topo'); await page.click('[data-history]'); await waitSettled(page, 300); await shot(page, `live-history-map-${w}`, '.topo') }
  await ctx.close()
}

// ---- live traffic from the sample agents, which use a mock model only ----
if (traffic) {
  const { ctx, page, csrf } = await open(820, 1180, '', true)
  const status = await (await page.request.get(base + 'api/factory/demo')).json()
  const start = status.running ? { ok: () => true } : await page.request.post(base + 'api/factory/demo', { data: { mode: 'goodbad' }, headers: { 'X-CSRF-Token': csrf } })
  ok('a Good vs Bad run starts (sample agents, mock model)', start.ok(), start.ok() ? '' : String(start.status?.()))
  let t = {}, seen = null
  for (const began = Date.now(); Date.now() - began < 5 * 60000;) {
    await waitSettled(page, 4000)
    await page.evaluate(() => loadLive(true)); await waitSettled(page, 700)
    t = await topo(page)
    if (t.live > 0 && t.ln === t.live && t.dots > 0) { seen = t; break }
  }
  ok('while agents call, their paths are drawn as live lines with moving dots', !!seen, JSON.stringify(t))
  if (seen) {
    ok('only the active paths are drawn: fewer lines than the window has paths', seen.hist === 0 && !seen.quiet && /live path/.test(seen.note), JSON.stringify(seen))
    ok('the figures agree while traffic flows', seen.self.length === 0, seen.self.join('; '))
    await shot(page, 'live-active-820'); await shot(page, 'live-active-map-820', '.topo')
    await page.click('[data-history]'); await waitSettled(page, 300)
    const h = await topo(page)
    ok('with history on, live lines stay bright over the faded ones', h.ln >= 1 && h.hist > 0, JSON.stringify(h))
    await shot(page, 'live-active-history-map-820', '.topo')
  }
  for (const began = Date.now(); Date.now() - began < 9 * 60000;) { const s = await (await page.request.get(base + 'api/factory/demo')).json(); if (!s.running) break; await page.waitForTimeout(10000) }
  await ctx.close()
}
ok('no error in the console', errors.length === 0, errors.slice(0, 4).join(' | '))
await browser.close()
console.log(`${engine}: ${passes.length} passed, ${fails.length} failed`)
for (const f of fails) console.log('FAIL ' + f)
process.exit(fails.length ? 1 : 0)
