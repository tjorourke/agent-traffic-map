// Browser checks that the desktop page fills the window at any aspect ratio: the canvas is scaled to the window's
// width and grows downwards, so the Agents, Topology and Events panels (and the Advisor's list) reach the bottom
// of the window, with nothing clipped and nothing overlapping. A window wider than 16:9 keeps the 16:9 canvas.
// The scrolling page of a phone or a narrow window is not stretched.
// Usage: node e2e/fullheight.mjs [base url] [screenshot dir]
// With no base url it serves the built page itself and uses the simulated fleet, which needs no cluster.
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

let base = process.argv[2], server = null
const out = process.argv[3] || ''
const local = !base
if (local) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
if (out) mkdirSync(out, { recursive: true })
const home = `${base.replace(/\/?$/, '/')}?oncall=0${local ? '&fleet=5' : ''}`
const browser = await chromium.launch()
let bad = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }

const WIDE = [[1440, 900], [1512, 982], [1920, 1200], [1920, 1080], [2560, 1440], [1280, 1024], [1512, 1080], [2200, 1000]]
const SLIM = [[720, 900], [390, 844]]
// Where the page's own boxes are, in window pixels.
const measure = () => {
  const r = e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height } }
  const one = s => { const e = document.querySelector(s); return e ? r(e) : null }
  const vis = e => { const b = e.getBoundingClientRect(), c = getComputedStyle(e); return b.width > 0 && b.height > 0 && c.visibility !== 'hidden' && !e.closest('.sr') }
  const stage = document.getElementById('stage')
  return {
    W: innerWidth, H: innerHeight, k: stage.getBoundingClientRect().width / stage.offsetWidth, narrow: document.documentElement.classList.contains('narrow'),
    dy: getComputedStyle(document.documentElement).getPropertyValue('--dy').trim(), stage: r(stage), stageH: stage.offsetHeight,
    agents: one('#page > .agents'), topo: one('#page > .topo'), events: one('#page > .events'), adv: one('#advbody'), modal: one('#layers .layer:last-child .modal'),
    svg: one('#topo'), scroll: one('.toposcroll'), long: !!document.querySelector('.topo.long'),
    panels: [...document.querySelectorAll('#page > .glass')].filter(vis).map(e => ({ n: e.className.replace(/abs|glass/g, '').trim(), ...r(e) })),
    tops: [...document.querySelectorAll('#page > .abs')].filter(vis).map(e => ({ n: e.className, ...r(e) })),
    rows: { agents: document.querySelectorAll('.agents .agentrow').length, events: document.querySelectorAll('#evlist .evrow').length },
  }
}
const cross = (a, b) => a.x < b.r - 1 && b.x < a.r - 1 && a.y < b.b - 1 && b.y < a.b - 1

for (const [w, h] of [...WIDE, ...SLIM]) {
  const slim = w < 1100, tag = `${w}x${h}`
  console.log('=====', tag)
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: slim ? 2 : 1, hasTouch: w < 600, reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const shot = n => out ? page.screenshot({ path: `${out}/${tag}-${n}.png` }) : null
  await page.goto(home); await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await page.waitForTimeout(1200)
  await page.evaluate(() => document.fonts.ready)

  const views = [['overview', null], ['agents', 'kpi:requests'], ['mcp', 'kpi:mcp'], ['llm', 'llm:all'], ['advisor', null]]
  for (const [name, key] of views) {
    await page.evaluate(([n, k]) => { closeAll(); if (k) openModal(k, null); else if (view !== n) show(n) }, [name, key])
    await page.waitForTimeout(700)
    await shot(name)
    const m = await page.evaluate(measure), near = 24 * m.k + 3
    if (slim) {
      ok(m.narrow && m.dy === '0px' && Math.abs(m.stage.w - w) < 1 && Math.abs(m.stage.h - h) < 1, `${name}: the narrow page is the size of the window and is not stretched`, JSON.stringify([m.narrow, m.dy, m.stage.w, m.stage.h]))
      if (name === 'overview') ok(Math.round(m.agents.h) === 520 && Math.round(m.events.h) === 420, 'overview: the Agents and Events panels keep their narrow heights', `${m.agents.h} ${m.events.h}`)
      continue
    }
    const tall = w / h <= 16 / 9 + .001
    ok(!m.narrow && Math.abs(m.stage.b - h) <= 1 && m.stage.y >= -1 && m.stage.y <= 1, `${name}: the canvas runs from the top of the window to the bottom`, `${m.stage.y} to ${m.stage.b} of ${h}`)
    if (tall) ok(Math.abs(m.stage.x) <= 1 && Math.abs(m.stage.r - w) <= 1, `${name}: the canvas is as wide as the window`, `${m.stage.x} to ${m.stage.r} of ${w}`)
    else ok(m.stageH === 1080 && m.stage.x > 1 && Math.abs(m.stage.x - (w - m.stage.r)) <= 1, `${name}: wider than 16:9 keeps the 16:9 canvas in the middle`, `${m.stageH} ${m.stage.x}`)
    const off = m.tops.filter(t => t.x < -1 || t.y < -1 || t.r > w + 1 || t.b > h + 1)
    ok(!off.length, `${name}: nothing on the page is cut off by the window`, off.map(t => t.n).join(' | '))
    if (name === 'overview') {
      for (const n of ['agents', 'topo', 'events']) ok(m[n] && m[n].b <= h + .5 && h - m[n].b <= near, `overview: the ${n} panel reaches the bottom of the window`, `${m[n]?.b} of ${h}`)
      const hits = []; m.panels.forEach((a, i) => m.panels.slice(i + 1).forEach(b => { if (cross(a, b)) hits.push(`${a.n} over ${b.n}`) }))
      ok(m.panels.length >= 9 && !hits.length, 'overview: no panel overlaps another', hits.join(', ') || `${m.panels.length} panels`)
      ok(m.scroll && m.topo.b - m.scroll.b >= 0 && m.topo.b - m.scroll.b <= 40 * m.k, 'overview: the Topology drawing fills its panel', `${m.scroll?.b} in ${m.topo.b}`)
      ok(m.long || Math.abs(m.svg.h - m.scroll.h) <= 2, 'overview: the drawing is as tall as the space it has, with no scroll', `${m.svg.h} in ${m.scroll.h}`)
      ok(m.rows.agents > 0 && m.rows.events >= Math.min(12, Math.floor(m.events.h / m.k / 77) - 1), 'overview: the lists draw rows down the extra height', JSON.stringify(m.rows))
    }
    if (name === 'advisor') ok(m.adv && m.adv.b <= h + .5 && h - m.adv.b <= near, 'advisor: the list reaches the bottom of the window', `${m.adv?.b} of ${h}`)
    if (key) ok(m.modal && m.modal.y >= 0 && m.modal.b <= h + .5 && m.modal.x >= 0 && m.modal.r <= w + .5 && Math.abs((m.modal.y + m.modal.b) / 2 - h / 2) <= Math.max(2, 60 * m.k), `${name}: the card is whole and in the middle of the window`, JSON.stringify(m.modal))
  }

  if (!slim) {
    // Exploded keeps inside the taller canvas.
    await page.evaluate(() => { closeAll(); if (view !== 'overview') show('overview'); setExploded(true, true) })
    await page.waitForTimeout(500); await shot('exploded')
    const x = await page.evaluate(() => { const s = document.querySelector('.toposcroll').getBoundingClientRect(); return [...document.querySelectorAll('#topo .xpfloor polygon')].map(p => p.getBoundingClientRect()).filter(b => b.top < s.top - 1 || b.bottom > s.bottom + 1).length })
    ok(x === 0, 'exploded: the three floors are inside the Topology panel', `${x} outside`)
    await page.evaluate(() => setExploded(false, true))
    // A resize redraws the page at the new height and keeps an open card whole and centred.
    await page.evaluate(() => openModal('kpi:requests', null)); await page.waitForTimeout(500)
    await page.setViewportSize({ width: w, height: Math.round(w / 1.3) }); await page.waitForTimeout(600)
    const m = await page.evaluate(measure), hh = Math.round(w / 1.3)
    ok(Math.abs(m.stage.b - hh) <= 1 && hh - m.agents.b <= 24 * m.k + 3 && m.agents.b <= hh + .5, 'after a resize the panels reach the new bottom', `${m.agents.b} of ${hh}`)
    ok(m.modal && Math.abs((m.modal.y + m.modal.b) / 2 - hh / 2) <= 2 && m.modal.y >= 0, 'after a resize the open card is still there, in the middle', JSON.stringify(m.modal))
    await page.setViewportSize({ width: 800, height: 900 }); await page.waitForTimeout(600)
    const n = await page.evaluate(measure)
    ok(n.narrow && n.dy === '0px' && Math.round(n.agents.h) === 520, 'narrowing the window gives the narrow page, unstretched', JSON.stringify([n.narrow, n.dy, n.agents?.h]))
  }
  ok(!errors.length, 'no page errors', errors.join(' | '))
  await ctx.close()
}

await browser.close(); await server?.close()
console.log(bad ? `${bad} check(s) FAILED` : 'all checks passed')
process.exit(bad ? 1 : 0)
