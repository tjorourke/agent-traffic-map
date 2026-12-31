// The glass design of the stage app's own Exploded view (classic.html?view=exploded), on the built page in Party mode (no cluster needed).
// The home page no longer shows this view in a frame: its Exploded is the Flow / Exploded switch in the Topology panel, checked
// in unify.mjs and stage2.mjs. These checks stay for as long as classic.html still has that view.
//   npm run build && node e2e/glass.mjs [screenshot dir]
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { preview } from 'vite'

const SHOTS = process.argv[2]
const server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch()
const errors = []
let failed = 0
const ok = (name, pass, note = '') => { console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${note ? ` (${note})` : ''}`); if (!pass) failed++ }

async function open({ width = 1600, height = 900, theme = 'light', skin = '', a11y = false, motion = 'reduce' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: motion })
  await context.addInitScript(([t, a]) => { localStorage.setItem('afv-theme2', t); if (a) localStorage.setItem('afx.a11y', '1') }, [theme, a11y])
  await context.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"no cluster in this test"}' }))
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${base}classic.html?embed=1&mode=party&view=exploded${skin ? `&skin=${skin}` : ''}`)
  await page.waitForSelector('.stack.front .tile.agent')
  if (motion === 'reduce') await page.getByRole('button', { name: 'Pause' }).click()
  await waitSettled(page, 700)
  return page
}
// Each plane's box against the slab the SVG draws for the same floor.
const planes = (page) => page.evaluate(() => [1, 2, 3].map((f) => {
  const plane = document.querySelector(`.plane-set.floor-${f} .plane`)
  const slab = document.querySelector(`.stack.back .floor-plate.floor-${f} .slab-body`)
  const [p, s] = [plane.getBoundingClientRect(), slab.getBoundingClientRect()]
  const style = getComputedStyle(plane)
  return { off: Math.max(Math.abs(p.left - s.left), Math.abs(p.top - s.top), Math.abs(p.right - s.right), Math.abs(p.bottom - s.bottom)), top: p.top, blur: style.backdropFilter || style.webkitBackdropFilter, bg: style.backgroundColor, clip: style.clipPath }
}))
const alpha = (colour) => { const m = colour.match(/rgba?\(([^)]+)\)/)[1].split(/[,/ ]+/).filter(Boolean); return m.length > 3 ? Number(m[3]) : 1 }

for (const theme of ['light', 'dark']) {
  for (const [width, height] of [[1600, 900], [390, 844]]) {
    const page = await open({ width, height, theme })
    const when = `${theme} ${width}px`
    const p = await planes(page)
    ok(`${when}: three frosted planes sit under their slabs`, p.every((x) => x.off <= 2 && /blur\(26px\)/.test(x.blur) && x.clip.startsWith('path(') && alpha(x.bg) < 0.8), p.map((x) => x.off.toFixed(1)).join(' '))
    ok(`${when}: the floors are in order, top floor highest`, p[2].top < p[1].top && p[1].top < p[0].top)
    const look = await page.evaluate(() => {
      const css = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null }
      const faces = [...document.querySelectorAll('.stack.front .tile:not(.chipnode) > .face, .stack.front .traycard > .face')]
      return {
        picture: getComputedStyle(document.querySelector('.backdrop')).backgroundImage,
        grid: css('.floor-plate .grid', 'stroke'), flat: css('.floor-plate .slab-base', 'fill'),
        fills: [...new Set(faces.filter((f) => !f.closest('.lit, .block, .more, .off-path, .bypassed, .audit-fail')).map((f) => getComputedStyle(f).fill))],
        radii: [...new Set(faces.map((f) => getComputedStyle(f).rx))],
        fonts: [...new Set([...document.querySelectorAll('.stack.front text')].map((t) => getComputedStyle(t).fontFamily.split(',')[0].replace(/"/g, '')))],
        ink: css('.stack.front .tile.agent text', 'fill'),
      }
    })
    ok(`${when}: the main page's backdrop is behind the floors`, new RegExp(`/v5/(${theme === 'dark' ? 'dusk' : 'day2'})(-sm)?\\.webp`).test(look.picture), look.picture.slice(-40))
    ok(`${when}: no wireframe grid or flat slab fill`, look.grid === 'none' && look.flat === 'none')
    ok(`${when}: every card has one fill and one corner radius`, look.fills.length === 1 && look.radii.length === 1, `${look.fills.join(' | ')} · ${look.radii.join(' | ')}`)
    ok(`${when}: the type is Inter throughout`, look.fonts.length === 1 && /Inter/.test(look.fonts[0]), look.fonts.join(' | '))
    ok(`${when}: text is the main page's ink`, look.ink === (theme === 'dark' ? 'rgb(255, 255, 255)' : 'rgb(20, 16, 41)'), look.ink)
    // No text runs outside its card.
    const spills = await page.evaluate(() => [...document.querySelectorAll('.stack.front :is(.tile, .traycard)')].flatMap((card) => {
      const face = card.querySelector(':scope > .face').getBoundingClientRect()
      return [...card.querySelectorAll(':scope > text')].filter((t) => { const r = t.getBoundingClientRect(); return r.width && (r.left < face.left - 1 || r.right > face.right + 1) }).map((t) => t.textContent)
    }))
    ok(`${when}: no text runs outside its card`, spills.length === 0, spills.slice(0, 4).join(', '))
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/glass-check-${theme}-${width}.png`, fullPage: width < 500 })

    if (width > 1000) {
      // Dragging a floor by its title moves its plane with it, and Reset puts it back.
      const badge = page.locator('.floor-badge[data-badge="3"]')
      const box = await badge.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 50, { steps: 6 })
      await page.mouse.up()
      await waitSettled(page, 600)
      // The stage refits after a drag, so the measure is the gap to the floor below.
      const q = await planes(page)
      const [was, now] = [p[1].top - p[2].top, q[1].top - q[2].top]
      ok(`${when}: a dragged floor takes its plane with it`, now < was - 20 && q.every((x) => x.off <= 2), `gap ${was.toFixed(0)}px to ${now.toFixed(0)}px`)
      await page.getByRole('button', { name: /Floor controls/ }).click()
      const panel = await page.locator('.floor-controls').evaluate((el) => getComputedStyle(el).backdropFilter)
      ok(`${when}: Floor controls is a glass panel`, /blur/.test(panel))
      await page.getByRole('button', { name: 'Reset heights' }).click()
      await waitSettled(page, 900)
      const r = await planes(page)
      ok(`${when}: Reset heights puts it back`, Math.abs(r[2].top - p[2].top) < 2 && Math.abs(r[1].top - p[1].top) < 2)
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/glass-check-${theme}-controls.png` })
    }
    await page.context().close()
  }

  // Accessibility mode: solid, outlined, no picture and no blur.
  const page = await open({ theme, a11y: true })
  const a = await page.evaluate(() => {
    const plane = getComputedStyle(document.querySelector('.plane'))
    return { blur: plane.backdropFilter, bg: plane.backgroundColor, picture: getComputedStyle(document.querySelector('.backdrop')).backgroundImage, card: getComputedStyle(document.querySelector('.stack.front .tile.agent > .face')).fill, on: document.documentElement.classList.contains('a11y') }
  })
  ok(`${theme}: accessibility mode is solid with no blur or picture`, a.on && a.blur === 'none' && alpha(a.bg) === 1 && alpha(a.card) === 1 && !/webp/.test(a.picture), `${a.blur} ${a.bg} ${a.card}`)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/glass-check-${theme}-a11y.png` })
  await page.context().close()
}

// The other two designs are gone: a skin named in an old link still gets the glass floors.
for (const skin of ['a', 'current']) {
  const page = await open({ skin })
  const look = await page.evaluate(() => ({ skin: document.documentElement.dataset.skin, planes: getComputedStyle(document.querySelector('.planes')).display, picker: document.querySelectorAll('[data-skin-pick]').length }))
  ok(`?skin=${skin} is the Solo brand design, with no picker`, look.skin === 'b' && look.planes === 'block' && look.picker === 0, JSON.stringify(look))
  await page.context().close()
}

// Party keeps its frame rate with the planes on screen.
for (const theme of ['light', 'dark']) {
  const page = await open({ theme, motion: 'no-preference' })
  await page.waitForFunction(() => document.querySelector('canvas.motion').__dots().length > 3)
  const fps = await page.evaluate(() => new Promise((done) => { let n = 0; const t0 = performance.now(); const tick = (t) => { n++; if (t - t0 < 5000) requestAnimationFrame(tick); else done((n / (t - t0)) * 1000) }; requestAnimationFrame(tick) }))
  // MIN_FPS lowers the bar on a machine with no GPU (a CI runner draws this in software).
  const minFps = Number(process.env.MIN_FPS || 30)
  ok(`${theme}: Party in Exploded at ${minFps} fps or more`, fps >= minFps, fps.toFixed(1))
  await page.context().close()
}

ok('no page errors', errors.length === 0, errors.join(' | '))
await browser.close()
await server.close()
process.exit(failed ? 1 : 0)
