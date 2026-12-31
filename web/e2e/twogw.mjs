// Browser checks for the single simulated gateway: each line is drawn through the gateway that handled it.
// Usage: node e2e/twogw.mjs [base url] [screenshot dir]
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
const base = process.argv[2] || 'http://localhost:5173/'
const shots = process.argv[3] || ''
const fails = [], passes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${extra}`))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
const errors = []
page.on('pageerror', e => errors.push(e.message))
const settle = () => waitSettled(page, 700)
const load = async q => { await page.goto(base + q); await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await settle() }
// The gateway boxes, and for each drawn line the gateway it belongs to and the points it passes through.
const geometry = () => page.evaluate(() => {
  const boxes = [...document.querySelectorAll('#topo > g[data-open^="gateway:"]')].map(g => { const r = g.querySelector('rect'); return { id: g.dataset.open.slice(8), x0: +r.getAttribute('x'), y0: +r.getAttribute('y'), x1: +r.getAttribute('x') + +r.getAttribute('width'), y1: +r.getAttribute('y') + +r.getAttribute('height'), text: g.textContent.replace(/\s+/g, ' ').trim() } })
  const lines = [...document.querySelectorAll('#topo path.ln')].map(el => { const len = el.getTotalLength(), pts = []; for (let i = 0; i <= 200; i++) { const p = el.getPointAtLength(len * i / 200); pts.push([p.x, p.y]) } return { a: el.dataset.a, gw: el.dataset.gw, to: el.dataset.to, pts } })
  const pills = [...document.querySelectorAll('#topo g.linepill[data-at]')].map(g => { const r = g.querySelector('rect'); return { at: g.dataset.at, x: +r.getAttribute('x') + +r.getAttribute('width') / 2, y: +r.getAttribute('y') + +r.getAttribute('height') / 2, text: g.textContent.trim() } })
  const crosses = [...document.querySelectorAll('#topo path.end')].map(el => { const b = el.getBBox(); return [b.x + b.width / 2, b.y + b.height / 2] })
  return { boxes, lines, pills, crosses }
})
const inside = (b, [x, y]) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1

// Real multi-gateway ownership is covered by the server tests. Simulated is always single.
let g, self
await load('?fleet=5')
g = await geometry()
ok('plain Simulated still draws exactly one gateway box', g.boxes.length === 1 && g.boxes[0].id === 'gw-a')
ok('with one gateway every line is through it', g.lines.filter(l => l.gw).every(l => l.gw === 'gw-a' && l.pts.some(p => inside(g.boxes[0], p))))
ok('the title says one agentgateway', /one agentgateway/.test(await page.locator('#page').innerText()))
self = await page.evaluate(() => selfCheck())
ok(`one gateway: ${self.checked} sums agree`, !self.failed.length, self.failed.join(' | '))
ok('no page errors', !errors.length, errors.slice(0, 3).join(' | '))

await browser.close()
for (const f of fails) console.log('FAIL', f)
console.log(`${passes.length} passed, ${fails.length} failed`)
process.exit(fails.length ? 1 : 0)
