// Browser checks that the home page is the one UI: the Open pill beside the selected agent in the Topology,
// the Flow / Exploded switch in the Topology card, Replay and the finance story drawn inside the page under
// its header (never a jump to classic.html), and no design switcher anywhere.
// Usage: node e2e/unify.mjs [base url] [screenshot dir]
// With no base url it serves the built page itself and uses the simulated fleet, which needs no cluster.
// With one (the deployed site) it uses real data, and also loads and plays a real trace in Replay.
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

let base = process.argv[2], server = null
const out = process.argv[3] || ''
const local = !base
if (local) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
const home = (q = '') => `${base}?oncall=0${local ? '&fleet=5' : ''}${q}`
const browser = await chromium.launch()
let bad = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }

for (const [name, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
  console.log('=====', name)
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: name === 'phone' ? 2 : 1, hasTouch: name === 'phone' })
  const page = await ctx.newPage()
  const errors = [], visited = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('framenavigated', f => { if (f === page.mainFrame()) visited.push(f.url()) })
  const shot = n => out ? page.screenshot({ path: `${out}/${name}-${n}.png` }) : null
  const up = async () => { await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await page.waitForTimeout(1200) }
  const settle = async () => { await page.waitForTimeout(450); await page.waitForFunction(() => !CTX || mode !== 'live' || (liveScoped && liveScoped.agentFilter === CTX), null, { timeout: 30000 }); await page.waitForTimeout(600) }
  const st = () => page.evaluate(() => ({ ctx: CTX, modals: stack.length, key: stack[0]?.key || '' }))
  const press = async l => { await l.scrollIntoViewIfNeeded(); if (name === 'phone') await l.tap(); else await l.click() }
  const stageApp = () => page.frameLocator('#embed')
  const onHome = () => !new URL(page.url()).pathname.includes('classic')

  await page.goto(home()); await up()
  ok(await page.evaluate(() => !lodOn()), 'the Topology draws each agent (not the grouped view)')
  ok(await page.locator('#topo .openpill').count() === 0, 'no Open pill on the Topology while no agent is selected')

  // ---- 1. the Open pill beside the selected agent, on the canvas
  const node = page.locator('#topo g[data-open^="agent:"]').first()
  const AG = (await node.getAttribute('data-open')).slice(6)
  await press(node); await settle()
  let s = await st()
  ok(s.ctx === AG && s.modals === 0, `selecting ${AG} in the Topology opens no card`)
  const pill = page.locator(`#topo g.openpill[data-agent-open="${AG}"]`)
  ok(await pill.count() === 1 && await page.locator('#topo .openpill').count() === 1, 'one Open pill is drawn in the Topology, for the selected agent')
  const geo = await page.evaluate(a => {
    const k = document.getElementById('topo').getBoundingClientRect().width / 1194
    const n = document.querySelector(`#topo g[data-open="agent:${CSS.escape(a)}"] rect`).getBoundingClientRect(), p = document.querySelector('#topo .openpill rect').getBoundingClientRect()
    return { gap: (p.left - n.right) / k, dy: Math.abs((p.top + p.bottom) / 2 - (n.top + n.bottom) / 2) / k, w: p.width / k, h: p.height / k, text: document.querySelector('#topo .openpill text').textContent, label: document.querySelector('#topo .openpill').getAttribute('aria-label') }
  }, AG)
  ok(geo.text === 'Open' && geo.gap >= 0 && geo.gap <= 12 && geo.dy <= 2 && geo.w <= 60 && geo.h <= 24, `the pill says Open, is small and sits right beside the agent's box`, JSON.stringify(geo))
  ok(/^Open the details of /.test(geo.label), `it is labelled for a screen reader: ${geo.label}`)
  await page.evaluate(() => document.querySelector('#page .topo').scrollIntoView({ block: 'start' })); await page.waitForTimeout(300); await shot('1-selected-open-pill')

  await press(pill); await page.waitForTimeout(900)
  s = await st()
  ok(s.modals === 1 && s.key === 'agent:' + AG && s.ctx === AG, 'the pill opens that agent\'s card and the agent stays selected')
  await shot('2-opened-card')
  await page.keyboard.press('Escape'); await page.waitForTimeout(700)
  ok((await st()).modals === 0 && (await st()).ctx === AG, 'Esc closes the card and keeps the selection')

  await pill.focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(800)
  ok((await st()).modals === 1, 'Enter on the pill opens the card')
  await page.keyboard.press('Escape'); await page.waitForTimeout(700)
  await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Enter'); await page.waitForTimeout(800)
  ok((await st()).modals === 1, 'Enter with an agent selected still opens it')
  await page.keyboard.press('Escape'); await page.waitForTimeout(700)
  if (name === 'desktop') {
    await node.dblclick({ position: { x: 20, y: 8 } }); await page.waitForTimeout(900)
    s = await st()
    ok(s.modals === 1 && s.key === 'agent:' + AG, 'a double click on the agent still opens it')
    await page.keyboard.press('Escape'); await page.waitForTimeout(700)
  }
  ok(await page.locator(`#page .agentrow[data-id="${AG}"] [data-agent-open], #page .ctxbar [data-agent-open]`).count() >= 1, 'the Open buttons on the agent\'s row and beside the chip are still there')

  // ---- 2. no design switcher
  const switcher = '[data-skin-pick], .seg.skins, [aria-label="Design"]'
  ok(await page.locator(switcher).count() === 0 && !/Confident light/.test(await page.locator('#stage').innerText()), 'the home page has no design switcher')

  // ---- 3. the Flow / Exploded switch, inside the Topology card
  const explode = page.locator('#page .topo [data-topoview="exploded"]'), flow = page.locator('#page .topo [data-topoview="flow"]')
  const xp = () => page.evaluate(() => ({ on: XP.on, t: XP.t }))
  ok(await page.locator('#page [data-exploded], #page .tb button:has-text("Exploded")').count() === 0, 'the header has no Exploded button')
  ok(await explode.count() === 1 && await flow.count() === 1 && (await explode.innerText()).trim() === 'Exploded' && await explode.getAttribute('aria-pressed') === 'false' && await flow.getAttribute('aria-pressed') === 'true', 'the Topology card has a Flow / Exploded switch, on Flow')
  await press(explode)
  await page.waitForFunction(() => XP.on && XP.t === 1, null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(300)
  const inPage = async what => {
    const f = page.frame({ url: /classic\.html/ })
    const look = await f.evaluate(sel => ({ skin: document.documentElement.dataset.skin, header: document.querySelectorAll('header.top, .seg.views, .modes-switch').length, picker: document.querySelectorAll(sel).length, bg: getComputedStyle(document.body).backgroundColor }), switcher)
    ok(onHome() && await page.locator('#embed').count() === 1, `${what} is drawn inside the home page: ${new URL(page.url()).pathname}${new URL(page.url()).search}`)
    ok(await page.locator('#page nav.seg').isVisible() && await page.locator('#page button[data-mode="replay"]').isVisible(), `${what}: the home page's header is still on screen`)
    ok(look.skin === 'b' && look.header === 0 && look.picker === 0, `${what}: Solo brand, no second header and no design switcher inside`, JSON.stringify(look))
    const box = await page.locator('#embed').boundingBox(), head = await page.locator('#page nav.seg').boundingBox()
    ok(box.y >= head.y + head.height - 1 && box.width >= w - 2 && box.y + box.height >= h - 2, `${what}: it fills the window under the header`, JSON.stringify(box))
    ok(look.bg === 'rgba(0, 0, 0, 0)', `${what}: it has no ground of its own, the backdrop is the home page's picture`)
  }
  ok(onHome() && await page.locator('#embed').count() === 0 && await page.locator('#topo').count() === 1 && await page.locator('#topo').isVisible(), 'Exploded is the same Topology drawing, in place, with no frame')
  ok(await explode.getAttribute('aria-pressed') === 'true' && await flow.isVisible() && new URL(page.url()).searchParams.get('view') === 'exploded', 'the switch is on Exploded and the address says view=exploded')
  ok(await page.locator('#xpfloors polygon').count() === 3, 'the three floors are drawn')
  ok(await page.locator('#page nav.seg').isVisible() && await page.locator('#page button[data-mode="replay"]').isVisible(), 'Exploded: the home page\'s header is still on screen')
  await shot('3-exploded')
  await press(flow); await page.waitForFunction(() => XP.t === 0, null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(300)
  s = await xp()
  ok(!s.on && s.t === 0 && await page.locator('#xpfloors polygon').count() === 0 && await page.locator('#topo').isVisible() && !new URL(page.url()).searchParams.has('view'), 'the Flow switch brings the flat map back', JSON.stringify(s))
  await press(explode); await page.waitForFunction(() => XP.t === 1, null, { timeout: 5000 }).catch(() => {})
  ok(await page.locator('[data-xpreset]').isVisible(), 'Exploded shows a Reset view button')

  // ---- 4. Replay stays in the home page
  await press(page.locator('#page button[data-mode="replay"]'))
  await stageApp().locator('.storybar.replay').waitFor({ timeout: 30000 }); await page.waitForTimeout(1200)
  await inPage('Replay')
  ok(await page.locator('#page button[data-mode="replay"]').getAttribute('aria-pressed') === 'true' && new URL(page.url()).searchParams.get('mode') === 'replay', 'Replay is the pressed mode and the address says mode=replay')
  ok((await page.locator('#status').innerText()).includes('Recorded'), 'the status says the data is recorded')
  ok(await page.locator('#embednote').count() === 0 && await page.locator('#page .topo [data-topoview]').first().isHidden(), 'Replay has no banner, and no Flow / Exploded switch on screen')
  await press(page.locator(`#page button[data-mode="${local ? 'party' : 'live'}"]`)); await page.waitForTimeout(local ? 900 : 3000)
  ok(await page.locator('#embed').count() === 0 && await page.locator('#topo').isVisible(), 'leaving Replay brings the overview back')

  if (!local) {
    // A real trace, opened by its link, plays inside the home page.
    const trace = await page.evaluate(async () => { for (const range of ['1h', '24h', '7d']) { const t = (await (await fetch(`api/telemetry/traces?range=${range}&limit=1&active=1`)).json()).traces?.[0]; if (t) return t.traceId } return '' })
    ok(!!trace, `the cluster has a trace to replay: ${trace}`)
    if (trace) {
      await page.goto(home(`&mode=replay&trace=${trace}`)); await up()
      await stageApp().locator('.storybar.replay').waitFor({ timeout: 30000 })
      await page.waitForFunction(() => /Step\s*\d+\s*\/\s*\d+/.test(document.querySelector('#embed')?.contentDocument?.querySelector('.caption')?.innerText || ''), null, { timeout: 30000 }).catch(() => {})
      const cap = await stageApp().locator('.caption').innerText()
      ok(onHome() && /Step\s*\d+\s*\/\s*\d+/.test(cap), `a trace link plays in the home page: ${cap.replace(/\s+/g, ' ').slice(0, 90)}`)
      await page.waitForTimeout(600); await shot('4-replay-running')
      ok(new URL(page.url()).searchParams.get('trace') === trace, 'the address keeps the trace, so the link can be shared')
    }
  } else {
    // The finance story is the simulated flow, and it too stays in the page.
    // On a narrow screen the story is in the header's overflow menu.
    if (name === 'phone') { await press(page.locator('[data-more]')); await press(page.locator('#moremenu [data-story]')) }
    else await press(page.locator('#page [data-story]'))
    await page.locator('#finance .story-current').waitFor({ timeout: 30000 }); await page.waitForTimeout(1000)
    ok(await page.locator('#embed').count() === 0 && await page.locator('.home').isVisible(), 'The finance story keeps the page shell')
    await shot('4-finance-story')
  }

  // ---- 5. links, old and new
  await page.goto(home('&view=exploded')); await up()
  ok(onHome() && await page.evaluate(() => XP.on && XP.t === 1 && !document.querySelector('#embed')) && await page.locator('#page .topo [data-topoview="exploded"]').getAttribute('aria-pressed') === 'true', 'a ?view=exploded link opens the Exploded view in the Topology card')
  await page.keyboard.press('Escape'); await page.waitForFunction(() => XP.t === 0, null, { timeout: 5000 }).catch(() => {})
  ok(await page.evaluate(() => !XP.on) && !new URL(page.url()).searchParams.has('view'), 'Esc goes back to Flow')
  await page.goto(`${base}classic.html?mode=replay&skin=a&oncall=0`); await up()
  await stageApp().locator('.storybar.replay').waitFor({ timeout: 30000 })
  ok(onHome() && !new URL(page.url()).searchParams.has('skin') && await page.locator('#page nav.seg').isVisible(), `an old classic.html link lands on the home page, in Replay, with the skin dropped: ${page.url().replace(base, '/')}`)

  const stayed = visited.filter(u => u.includes('classic.html'))
  ok(stayed.length === 1 && stayed[0].includes('skin=a'), 'the window itself was never sent to classic.html, apart from the old link opened on purpose', stayed.join(' '))
  ok(!errors.length, 'no page errors', [...new Set(errors)].slice(0, 5).join(' | '))
  await ctx.close()
}
await browser.close()
if (server) await new Promise(done => server.httpServer.close(done))
console.log(bad ? `${bad} FAILED` : 'ALL OK')
process.exit(bad ? 1 : 0)
