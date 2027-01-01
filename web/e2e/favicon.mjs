// The tab icon, the home screen icons and the manifest: every page links them, every link answers 200 with the right type and the PNGs are the size they claim.
// Headless Chromium has no tab strip, so favicon-tab.png is a MOCK of one drawn in HTML around the real /favicon.svg at 16px. It is not a browser screenshot of a tab.
// Usage: node e2e/favicon.mjs <base url> [screenshot dir]   (VERBOSE=1 prints the passes too)
import { chromium } from 'playwright'
const base = process.argv[2].replace(/\/$/, ''), shots = process.argv[3]
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } }); const page = await ctx.newPage()
const out = []
const ok = (n, c, x = '') => out.push(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : ': ' + x}`)
const fetched = {}
const get = async path => fetched[path] ||= await ctx.request.get(base + path).then(async r => ({ status: r.status(), type: (r.headers()['content-type'] || '').split(';')[0], body: await r.body() }))
// Width and height from the PNG header; for an ICO the sizes of its entries.
const pngSize = buf => buf.subarray(1, 4).toString() === 'PNG' ? `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}` : 'not a PNG'
const icoSizes = buf => buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 ? Array.from({ length: buf.readUInt16LE(4) }, (_, i) => buf[6 + 16 * i] || 256).join(',') : 'not an ICO'
const TYPES = { svg: ['image/svg+xml'], ico: ['image/x-icon', 'image/vnd.microsoft.icon'], png: ['image/png'], webmanifest: ['application/manifest+json'] }
const check = async (P, name, path, size) => {
  if (!path) return ok(P(name + ' linked'), false, 'no such link in the head')
  const r = await get(path), ext = path.split('.').pop()
  ok(P(`${name} ${path} is 200 ${TYPES[ext]?.[0]}`), r.status === 200 && (TYPES[ext] || []).includes(r.type), `${r.status} ${r.type}`)
  if (r.status !== 200) return r
  if (ext === 'png' && size) ok(P(`${name} is ${size}`), pngSize(r.body) === size, pngSize(r.body))
  if (ext === 'ico') ok(P(`${name} holds 16 and 32`), icoSizes(r.body) === '16,32', icoSizes(r.body))
  if (ext === 'svg') ok(P(`${name} is an svg with no script or outside reference`), /^<svg[\s>]/.test(r.body.toString().trim()) && !/<script|href=|url\(\s*['"]?(?!#)/.test(r.body.toString()), r.body.toString().slice(0, 80))
  return r
}
for (const path of ['/', '/?view=exploded', '/?mode=replay', '/classic.html']) {
  const P = s => `${path}: ${s}`
  const res = await page.goto(base + path, { waitUntil: 'domcontentloaded' })
  ok(P('page loads'), res.status() === 200, String(res.status()))
  const l = await page.evaluate(() => {
    const at = s => document.head.querySelector(s)?.getAttribute('href') || ''
    return { svg: at('link[rel="icon"][type="image/svg+xml"]'), fb: at('link[rel="icon"][sizes="32x32"]'), apple: at('link[rel="apple-touch-icon"]'), manifest: at('link[rel="manifest"]'),
      theme: document.head.querySelector('meta[name="theme-color"]')?.content || '', blank: !!document.head.querySelector('link[rel="icon"][href^="data:"]'), title: document.title }
  })
  ok(P('title'), l.title === 'kagent Traffic Map', l.title)
  ok(P('no blank data: icon left'), !l.blank)
  ok(P('theme-color'), /^#[0-9a-f]{6}$/i.test(l.theme), l.theme)
  await check(P, 'svg icon', l.svg)
  await check(P, '32px fallback', l.fb, '32x32')
  await check(P, 'apple-touch-icon', l.apple, '180x180')
  const m = await check(P, 'manifest', l.manifest)
  if (m?.status === 200) {
    let j = null; try { j = JSON.parse(m.body.toString()) } catch (e) { ok(P('manifest parses'), false, e.message) }
    if (j) {
      ok(P('manifest name, short_name and colours'), j.name === 'kagent Traffic Map' && !!j.short_name && /^#/.test(j.theme_color || '') && /^#/.test(j.background_color || ''), JSON.stringify(j).slice(0, 200))
      const sizes = (j.icons || []).filter(i => i.type === 'image/png').map(i => i.sizes)
      ok(P('manifest has 192 and 512 PNG icons and a maskable one'), sizes.includes('192x192') && sizes.includes('512x512') && j.icons.some(i => /maskable/.test(i.purpose || '')), JSON.stringify(j.icons))
      for (const i of j.icons || []) await check(P, `manifest icon (${i.purpose || 'any'})`, new URL(i.src, base + l.manifest).pathname, i.type === 'image/png' ? i.sizes : '')
    }
  }
}
// The icon really decodes and paints in the browser at 16px.
const mock = `<style>body{margin:0;font:12px system-ui,sans-serif}
.strip{display:flex;align-items:flex-end;gap:12px;height:44px;padding:8px 12px 0}.tab{display:flex;align-items:center;gap:8px;height:34px;padding:0 14px;border-radius:9px 9px 0 0;width:210px}
.light{background:#dfe1e5;color:#1f1f1f}.light .tab{background:#fff}.dark{background:#202124;color:#e8eaed}.dark .tab{background:#35363a}
.x{margin-left:auto;opacity:.6}.note{opacity:.7}</style>
${['light', 'dark'].map(t => `<div class="strip ${t}"><div class="tab"><img src="${base}/favicon.svg" width="16" height="16"><span>kagent Traffic Map</span><span class="x">×</span></div><span class="note" style="padding-bottom:10px">mock ${t} tab strip, real /favicon.svg at 16px</span></div>`).join('')}`
const tab = await b.newPage({ viewport: { width: 560, height: 104 }, deviceScaleFactor: 2 }); await tab.setContent(mock)
const drawn = await tab.evaluate(() => Promise.all([...document.images].map(i => i.decode().then(() => i.naturalWidth > 0, () => false))))
ok('favicon.svg paints at 16px in the mock tab', drawn.length === 2 && drawn.every(Boolean), JSON.stringify(drawn))
if (shots) await tab.screenshot({ path: `${shots}/favicon-tab.png` })
const failed = out.filter(l => l.startsWith('FAIL'))
for (const l of process.env.VERBOSE ? out : failed) console.log(l)
console.log(`${out.length - failed.length} passed, ${failed.length} failed`)
await b.close()
process.exit(failed.length ? 1 : 0)
