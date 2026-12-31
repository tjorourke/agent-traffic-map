// Browser checks that the desktop page fills the window at any aspect ratio. In a window taller than 16:9 the
// canvas is scaled to the window's width and grows downwards, so the Agents, Topology and Events panels (and the
// Advisor's list) reach the bottom of the window. In one wider than 16:9 it is scaled to the height and grows
// sideways, so the panels reach the right edge. Nothing is clipped and nothing overlaps.
// Also: with motion off the travelling dots are on their lines (not piled at the drawing's corner), also when
// exploded, and the narrow Topology's switches and legend stay inside the panel.
// The scrolling page of a phone or a narrow window is not stretched.
// Usage: node e2e/fullheight.mjs [base url] [screenshot dir]
// With no base url it serves the built page itself and uses the simulated fleet, which needs no cluster.
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { waitSettled, settled, resizeTo } from './settled.mjs'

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

const WIDE = [[1440, 900], [1512, 982], [1920, 1200], [1920, 1080], [2560, 1440], [1280, 1024], [1512, 1080], [2200, 1000], [3440, 1440]]
const SLIM = [[720, 900], [466, 680], [390, 844], [360, 800]]
// Where the page's own boxes are, in window pixels.
const measure = () => {
  const r = e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom, w: b.width, h: b.height } }
  const one = s => { const e = document.querySelector(s); return e ? r(e) : null }
  const vis = e => { const b = e.getBoundingClientRect(), c = getComputedStyle(e); return b.width > 0 && b.height > 0 && c.visibility !== 'hidden' && !e.closest('.sr') }
  const stage = document.getElementById('stage')
  return {
    W: innerWidth, H: innerHeight, k: stage.getBoundingClientRect().width / stage.offsetWidth, narrow: document.documentElement.classList.contains('narrow'),
    dy: getComputedStyle(document.documentElement).getPropertyValue('--dy').trim(), stage: r(stage), stageH: stage.offsetHeight, stageW: stage.offsetWidth,
    kpis: [...document.querySelectorAll('#page > .kpi, #page > .poolcard')].map(r),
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
  await page.goto(home); await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await waitSettled(page, 1200)
  await page.evaluate(() => document.fonts.ready)

  const views = [['overview', null], ['agents', 'kpi:requests'], ['mcp', 'kpi:mcp'], ['llm', 'llm:all'], ['advisor', null]]
  for (const [name, key] of views) {
    await page.evaluate(([n, k]) => { closeAll(); if (k) openModal(k, null); else if (view !== n) show(n) }, [name, key])
    await waitSettled(page, 700)
    await shot(name)
    const m = await page.evaluate(measure), near = 24 * m.k + 3
    if (slim) {
      ok(m.narrow && m.dy === '0px' && Math.abs(m.stage.w - w) < 1 && Math.abs(m.stage.h - h) < 1, `${name}: the narrow page is the size of the window and is not stretched`, JSON.stringify([m.narrow, m.dy, m.stage.w, m.stage.h]))
      if (name === 'overview') {
        ok(Math.round(m.agents.h) === 520 && Math.round(m.events.h) === 420, 'overview: the Agents and Events panels keep their narrow heights', `${m.agents.h} ${m.events.h}`)
        // The Flow / Exploded and Agents / Namespaces switches and every entry of the legend are inside the panel.
        const strip = await page.evaluate(() => { const t = document.querySelector('#page > .topo').getBoundingClientRect(); return [...document.querySelectorAll('.topostrip > .seg, .topostrip .topolegend > .row')].map(e => e.getBoundingClientRect()).filter(b => b.width && (b.left < t.left - .5 || b.right > t.right + .5)).length + (document.querySelector('.topostrip').scrollWidth > document.querySelector('.topostrip').clientWidth + 1 ? 100 : 0) })
        ok(strip === 0, 'overview: the Topology switches and legend are inside the panel', `${strip}`)
      }
      continue
    }
    const tall = w / h <= 16 / 9 + .001
    ok(!m.narrow && Math.abs(m.stage.b - h) <= 1 && m.stage.y >= -1 && m.stage.y <= 1, `${name}: the canvas runs from the top of the window to the bottom`, `${m.stage.y} to ${m.stage.b} of ${h}`)
    if (tall) ok(Math.abs(m.stage.x) <= 1 && Math.abs(m.stage.r - w) <= 1, `${name}: the canvas is as wide as the window`, `${m.stage.x} to ${m.stage.r} of ${w}`)
    else ok(m.stageH === 1080 && m.stageW > 1920 && Math.abs(m.stage.x) <= 1 && Math.abs(m.stage.r - w) <= 1, `${name}: wider than 16:9 the canvas grows sideways to the window's width`, `${m.stageH} ${m.stageW} ${m.stage.x} to ${m.stage.r} of ${w}`)
    const off = m.tops.filter(t => t.x < -1 || t.y < -1 || t.r > w + 1 || t.b > h + 1)
    ok(!off.length, `${name}: nothing on the page is cut off by the window`, off.map(t => t.n).join(' | '))
    if (name === 'overview') {
      for (const n of ['agents', 'topo', 'events']) ok(m[n] && m[n].b <= h + .5 && h - m[n].b <= near, `overview: the ${n} panel reaches the bottom of the window`, `${m[n]?.b} of ${h}`)
      const edge = 32 * m.k + 2, last = m.kpis[m.kpis.length - 1]
      ok(m.events.r <= w + .5 && w - m.events.r <= edge && last && w - last.r <= edge, 'overview: the Events panel and the Worker pool card reach the right edge', `${m.events.r} ${last?.r} of ${w}`)
      ok(Math.abs((m.svg.x + m.svg.r) / 2 - (m.topo.x + m.topo.r) / 2) <= 2, 'overview: the Topology drawing is in the middle of its panel', `${m.svg.x} ${m.svg.r} in ${m.topo.x} ${m.topo.r}`)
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
    await waitSettled(page, 500); await shot('exploded')
    const x = await page.evaluate(() => { const s = document.querySelector('.toposcroll').getBoundingClientRect(); return [...document.querySelectorAll('#topo .xpfloor polygon')].map(p => p.getBoundingClientRect()).filter(b => b.top < s.top - 1 || b.bottom > s.bottom + 1).length })
    ok(x === 0, 'exploded: the three floors are inside the Topology panel', `${x} outside`)
    // This run has motion off, and the page has been drawn again several times: every travelling dot must be on
    // its line, none left at the drawing's top left corner (where it showed as a half disc under the title).
    const dots = () => page.evaluate(() => { const all = [...document.querySelectorAll('#topo g.pk')]; return [all.length, all.filter(g => !g.getAttribute('transform') && getComputedStyle(g).display !== 'none').length, all.filter(g => { const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(g.getAttribute('transform') || ''), el = document.getElementById('ln' + g.id.slice(1).split('_')[0]); if (!m || !el) return false; const n = el.getTotalLength(); let best = 1e9; for (let i = 0; i <= 400; i++) { const q = el.getPointAtLength(n * i / 400); best = Math.min(best, Math.hypot(q.x - m[1], q.y - m[2])) } return best > 6 }).length] })
    const dx = await dots()
    ok(dx[0] > 0 && dx[1] === 0 && dx[2] === 0, 'exploded: every travelling dot is on its line, none at the corner', dx.join(' '))
    await page.evaluate(() => setExploded(false, true))
    const df = await dots()
    ok(df[0] > 0 && df[1] === 0 && df[2] === 0, 'flat again: every travelling dot is on its line', df.join(' '))
    // A resize redraws the page at the new height and keeps an open card whole and centred.
    await page.evaluate(() => openModal('kpi:requests', null)); await waitSettled(page, 500)
    await resizeTo(page, w, Math.round(w / 1.3))
    const m = await page.evaluate(measure), hh = Math.round(w / 1.3)
    ok(Math.abs(m.stage.b - hh) <= 1 && hh - m.agents.b <= 24 * m.k + 3 && m.agents.b <= hh + .5, 'after a resize the panels reach the new bottom', `${m.agents.b} of ${hh}`)
    ok(m.modal && Math.abs((m.modal.y + m.modal.b) / 2 - hh / 2) <= 2 && m.modal.y >= 0, 'after a resize the open card is still there, in the middle', JSON.stringify(m.modal))
    await page.setViewportSize({ width: 800, height: 900 })
    await page.waitForFunction(() => document.documentElement.classList.contains('narrow') && document.documentElement.style.getPropertyValue('--dy') === '0px', null, { timeout: 10000 }).catch(e => { if (e.name !== 'TimeoutError') throw e })
    await settled(page)
    const n = await page.evaluate(measure)
    ok(n.narrow && n.dy === '0px' && Math.round(n.agents.h) === 520, 'narrowing the window gives the narrow page, unstretched', JSON.stringify([n.narrow, n.dy, n.agents?.h]))
  }
  ok(!errors.length, 'no page errors', errors.join(' | '))
  await ctx.close()
}

await browser.close(); await server?.close()
console.log(bad ? `${bad} check(s) FAILED` : 'all checks passed')
process.exit(bad ? 1 : 0)
