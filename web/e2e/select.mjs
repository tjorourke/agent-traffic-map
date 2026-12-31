// Browser checks for selecting an agent, clearing it, opening it, its lines and the loading screen.
// Usage: node e2e/select.mjs <url> [screenshot dir] [agent]
import { chromium } from 'playwright'
const base = process.argv[2] || 'http://localhost:5173/', out = process.argv[3] || '', override = process.argv[4]
const browser = await chromium.launch()
let bad = 0
// A point on an agent's row that is not one of its own buttons (the Hosted on chip, Open).
// On the phone the browser snaps a tap to a nearby button, so the point there is the gap beside the name.
let phone = false
const spot = async l => { const b = await l.boundingBox(); return phone ? { x: b.width * .45, y: b.height * .2 } : { x: b.width * .35, y: b.height * .85 } }
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) bad++ }
for (const [name, w, h] of [['desktop', 1600, 900], ['phone', 390, 844]]) {
  console.log('=====', name)
  phone = name === 'phone'
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: name === 'phone' ? 2 : 1, hasTouch: name === 'phone' })
  await ctx.addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
  const page = await ctx.newPage()
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push(m.text()))
  const shot = n => out ? page.screenshot({ path: `${out}/${name}-${n}.png` }) : null
  const settle = async () => { await page.waitForTimeout(450); await page.waitForFunction(() => !CTX || mode !== 'live' || (liveScoped && liveScoped.agentFilter === CTX), null, { timeout: 30000 }); await page.waitForTimeout(500) }
  const st = () => page.evaluate(() => ({ ctx: CTX, modals: stack.length, chip: !!document.querySelector('#page [data-ctxchip]') }))
  const AG = override || (await (await page.request.get(new URL("/api/v5",base).href)).json()).agents.find(a=>a.id!=="not-an-agent").id
  const row = `#page .agentrow[data-id="${AG}"]`
  // A click on the agent's row; on the phone it is a tap. The list is virtual, so the row is scrolled to first.
  const reveal = () => page.evaluate(a => { const i = agItems.find(x => x.a?.id === a), box = document.querySelector('.vl[data-vl=agents]'); if (i) { box.scrollTop = Math.max(0, i.y - 40); paintAgentRows(true) } document.querySelector(`#page .agentrow[data-id="${a}"]`)?.scrollIntoView({ block: 'center' }) }, AG)
  // A double click at a person's pace. With no pause at all between the two clicks the second press can land on a row of the
  // virtual list just before it is painted again for the selection, and the browser then reports the click on the list, not the row.
  const dbl = async l => { await reveal(); await page.waitForTimeout(150); const position = await spot(l); await l.click({ position }); await page.waitForTimeout(120); await l.click({ position, clickCount: 2 }) }
  const press = async sel => { await reveal(); await page.waitForTimeout(150); const l = page.locator(sel).first(), position = await spot(l); if (name === 'phone') await l.tap({ position }); else await l.click({ position }) }

  // ---- loading screen: the data is held back for a moment so the screen can be seen
  await page.route('**/api/v5*', async r => { await new Promise(d => setTimeout(d, 900)); r.continue() })
  await page.goto(base + '?oncall=0', { waitUntil: 'commit' })
  await page.waitForSelector('#loading .spin', { timeout: 10000 })
  const during = await page.evaluate(() => { const e = document.getElementById('loading'), s = e.querySelector('.spin'); return { shown: getComputedStyle(e).opacity === '1' && e.getBoundingClientRect().width >= innerWidth, spins: getComputedStyle(s).animationName === 'spin', ready: !!window.ready } })
  ok(during.shown && during.spins && !during.ready, 'spinner covers the page while it loads')
  await page.waitForTimeout(250); await shot('01-loading')
  await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 })
  const load = await page.evaluate(() => ({ bg: Math.round(window.bgMs), shown: Math.round(window.shownMs), img: getComputedStyle(document.getElementById(document.documentElement.classList.contains('dark') ? 'bg-d' : 'bg-l')).backgroundImage.slice(0, 60) }))
  ok(load.bg > 0 && load.bg <= load.shown, `backdrop was in (${load.bg} ms) before the page was shown (${load.shown} ms): ${load.img}`)
  await page.waitForTimeout(700)
  ok(await page.evaluate(() => !document.getElementById('loading')), 'spinner is gone once the page is up')
  await page.unroute('**/api/v5*')
  if (await page.evaluate(() => mode) !== 'live') { await page.evaluate(() => setMode('live')); await page.waitForTimeout(3000) }
  await page.waitForTimeout(800); await shot('02-all-agents')

  // ---- one click selects, and opens nothing
  await press(row); await settle()
  let s = await st()
  ok(s.ctx === AG && s.modals === 0 && s.chip, `one ${name === 'phone' ? 'tap' : 'click'} selects ${AG} and opens no card`)
  const lines = await page.evaluate(a => {
    // With many agents the Topology is grouped by namespace: the agent's line then leaves its namespace box, and the moving dots are the ones on the trunks.
    const svg = document.getElementById('topo'), lod = lodOn(), l = [...svg.querySelectorAll(`path.ln[data-a="${a}"]`)], dots = [...svg.querySelectorAll(lod ? 'circle.lodpk' : `g.pk[data-a="${a}"]`)]
    const nsBox = svg.querySelector('.nsnode rect'), from = lod && nsBox ? +nsBox.getAttribute('x') + +nsBox.getAttribute('width') : TOPO.AX
    const seen = e => { const c = getComputedStyle(e); return c.stroke !== 'none' && +c.opacity > .5 && e.getTotalLength() > 100 }
    const hop = (e, x) => { const n = e.getTotalLength(); for (let i = 0; i <= 200; i++) if (Math.abs(e.getPointAtLength(n * i / 200).x - x) < 6) return true; return false }
    const where = () => dots.map(d => d.getAttribute(lod ? 'cx' : 'transform'))
    return { lod, n: l.length, drawn: l.filter(seen).length, stroke: l[0] && getComputedStyle(l[0]).stroke, others: svg.querySelectorAll(`path.ln:not([data-a="${a}"])`).length,
      agent: l.some(e => hop(e, from)), gwA: l.some(e => hop(e, TOPO.G1[0]) && hop(e, TOPO.G1[1])), boxes: svg.querySelectorAll(':scope > g[data-open^="gateway:"]').length, dest: l.some(e => hop(e, TOPO.DX)),
      calls: callsOf(ROUTES), still: liveLines() && !ROUTES.some(recent), dots: dots.length, dotFill: dots[0] && getComputedStyle(lod ? dots[0] : dots[0].querySelector('circle')).fill, at: where() }
  }, AG)
  console.log('LINES', JSON.stringify(lines))
  ok(lines.n > 0 && lines.drawn === lines.n && lines.others === 0, `Topology draws ${lines.n} line(s) for ${AG} (${lines.calls} requests), stroke ${lines.stroke}, none for anyone else`)
  ok(lines.agent && lines.gwA && lines.dest && lines.boxes === 1, `the line runs ${lines.lod ? 'namespace' : 'agent'} -> agentgateway -> destination, and there is one gateway box (${lines.boxes})`)
  await page.waitForTimeout(400)
  const moved = await page.evaluate(([a, lod]) => [...document.querySelectorAll(lod ? '#topo circle.lodpk' : `#topo g.pk[data-a="${a}"]`)].map(d => d.getAttribute(lod ? 'cx' : 'transform')), [AG, lines.lod])
  // In Live a moving dot is a request from the last seconds; the window's older paths are still.
  if (lines.still) ok(lines.dots === 0, `Live with nothing current: the history lines are still, with no moving dot (${lines.dots})`)
  else ok(lines.dots > 0 && lines.dotFill !== 'rgb(0, 0, 0)' && moved.some((t, i) => t !== lines.at[i]), lines.lod ? `traffic is animated: ${lines.dots} dot(s) moving on the grouped lines (a grouped Topology draws no dots per agent)` : `its traffic is animated: ${lines.dots} dot(s) in the agent's colour, moving`)
  await page.evaluate(() => document.querySelector('#page .topo').scrollIntoView({ block: 'start' })); await page.mouse.move(2, 2); await page.waitForTimeout(300); await shot('03-selected-topology')
  ok(await page.locator(`${row} [data-agent-open]`).count() === 1 && await page.locator('#page .ctxbar [data-agent-open]').count() === 1, 'the selected agent has an Open button, on its card and beside the chip')

  // ---- clear: empty space, Esc, the selected agent again
  const empty = await page.evaluate(() => { // a point on the page that is over no panel
    // On a phone the gaps between cards are narrower than a finger, so the title block is the empty space.
    if (document.documentElement.classList.contains('narrow')) { const h = document.querySelector('#page h1'); h.scrollIntoView({ block: 'center' }); const r = h.getBoundingClientRect(); return [r.left + r.width * .8, r.top + r.height / 2] }
    const s = stage.getBoundingClientRect(), k = s.width / 1920; return [s.left + 14 * k, s.top + 500 * k] }) // the page margin: the header row now holds the page's actions
  ok(await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return !e.closest('.glass,[data-open],button') }, empty), 'the point used for the outside click is empty space')
  if (name === 'phone') await page.touchscreen.tap(...empty); else await page.mouse.click(...empty)
  await page.waitForTimeout(900); s = await st()
  ok(s.ctx === null && !s.chip, `${name === 'phone' ? 'tapping' : 'clicking'} empty space clears the agent`)
  await shot('04-cleared-by-outside-click')
  await press(row); await settle(); ok((await st()).ctx === AG, 'selected again')
  await page.keyboard.press('Escape'); await page.waitForTimeout(900); s = await st()
  ok(s.ctx === null && !s.chip, 'Esc clears the agent')
  await press(row); await settle()
  await press(row); await page.waitForTimeout(1200); s = await st()
  ok(s.ctx === null && s.modals === 0, 'a second click on the selected agent clears it')

  // ---- open: the Open button, Enter, double click
  await press(row); await settle(); await reveal()
  if (name === 'phone') await page.locator(`${row} [data-agent-open]`).tap(); else await page.locator(`${row} [data-agent-open]`).click()
  await page.waitForTimeout(1300)
  const panel = await page.evaluate(a => {
    const m = stack[stack.length - 1], svg = m?.el.querySelector('svg.path'); if (!svg) return { open: !!m }
    const paths = [...svg.querySelectorAll('path[id]')], boxes = [...svg.querySelectorAll('g[data-open] > rect')].map(r => ({ key: r.parentNode.dataset.open, x0: +r.getAttribute('x'), x1: +r.getAttribute('x') + +r.getAttribute('width') }))
    const xs = e => { const n = e.getTotalLength(), l = []; for (let i = 0; i <= 300; i++) l.push(e.getPointAtLength(n * i / 300).x); return l }
    // Every box on the path is reached by a visible line: the line starts at the agent, crosses each gateway and ends on the destination.
    const all = paths.flatMap(xs), touched = boxes.map(b => ({ key: b.key, hit: all.some(x => x >= b.x0 - 1 && x <= b.x1 + 1) }))
    return { open: true, label: m.label, paths: paths.length, stroke: paths.map(p => getComputedStyle(p).stroke), boxes: touched, dots: [...svg.querySelectorAll('g[id] circle')].map(c => getComputedStyle(c).fill) }
  }, AG)
  console.log('PANEL', JSON.stringify(panel))
  ok(panel.open && panel.label === AG, 'the Open button opens the agent’s panel')
  ok(panel.paths > 0 && panel.stroke.every(c => c !== 'none') && panel.boxes.length >= 3 && panel.boxes.every(b => b.hit), `panel path: ${panel.paths} coloured line(s) joining ${panel.boxes.map(b => b.key).join(' -> ')}`)
  ok(panel.dots.every(c => c !== 'rgb(0, 0, 0)'), 'the dot on the panel path has the agent’s colour')
  await shot('05-panel-path')
  await page.keyboard.press('Escape'); await page.waitForTimeout(700); s = await st()
  ok(s.modals === 0 && s.ctx === AG, 'Esc closes the panel and keeps the agent selected')
  await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Enter'); await page.waitForTimeout(1200)
  ok((await st()).modals === 1, 'Enter opens the selected agent')
  await page.keyboard.press('Escape'); await page.waitForTimeout(700)
  await page.keyboard.press('Escape'); await page.waitForTimeout(900)
  ok((await st()).ctx === null, 'a second Esc clears the agent')
  if (name === 'desktop') {
    await dbl(page.locator(row)); await page.waitForTimeout(1500); s = await st()
    ok(s.modals === 1 && s.ctx === AG, 'a double click opens the panel')
    await page.keyboard.press('Escape'); await page.waitForTimeout(700)
    await dbl(page.locator(row)); await page.waitForTimeout(1500); s = await st()
    ok(s.modals === 1 && s.ctx === AG, 'a double click on the selected agent opens it too')
    await page.keyboard.press('Escape'); await page.waitForTimeout(700)
    // the agent's box in the Topology behaves the same way
    await page.keyboard.press('Escape'); await page.waitForTimeout(900)
    if (!await page.locator(`#topo [data-open="agent:${AG}"]`).count()) console.log(`skip the Topology is grouped by namespace with this many agents, so ${AG} has no box of its own to click`)
    else {
      await page.locator(`#topo [data-open="agent:${AG}"]`).click(); await settle(); s = await st()
      ok(s.ctx === AG && s.modals === 0, 'a click on the agent in the Topology selects it')
      await page.locator(`#topo [data-open="agent:${AG}"]`).focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(1200)
      ok((await st()).modals === 1, 'Enter on the focused agent opens it')
    }
    await page.keyboard.press('Escape'); await page.waitForTimeout(600); await page.keyboard.press('Escape'); await page.waitForTimeout(900)
  }
  // ---- every line on the unfiltered page has a colour (an agent colour with no value draws nothing)
  await page.evaluate(() => setContext(null)); await page.waitForTimeout(1500)
  const blank = await page.evaluate(() => [...document.querySelectorAll('#topo path.ln')].filter(e => getComputedStyle(e).stroke === 'none').map(e => e.dataset.a))
  ok(blank.length === 0, 'every agent’s line has a colour' + (blank.length ? ': none for ' + [...new Set(blank)] : ''))
  if (errors.length) { bad++; console.log('PAGE ERRORS', errors.slice(0, 5)) }
  await ctx.close()
}
await browser.close()
console.log(bad ? `${bad} FAILED` : 'ALL OK'); process.exit(bad ? 1 : 0)
