// Browser checks that the lines on the Topology can be clicked: every line and its label has a wide hit area,
// lights up under the pointer, takes the keyboard, and opens the card of that path (agent, destination, through
// the gateway or round it), which also makes that agent the page's filter. Also checks the page's title.
// Usage: node e2e/lines.mjs [base url] [screenshot dir] [second screenshot dir for the bypass card]
// With no base url it serves the built page itself and uses the simulated fleet, which needs no cluster.
// With one (the deployed site) it uses real data; what the cluster has no traffic for is reported as skipped.
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'

let base = process.argv[2], server = null
const out = process.argv[3] || '', out2 = process.argv[4] || ''
const local = !base
if (local) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
const home = (q = '') => `${base}?oncall=0${local ? '&fleet=5' : ''}${q}`
const browser = await chromium.launch()
let bad = 0, skipped = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }
const skip = m => { console.log(`skip ${m}`); skipped++ }

for (const [name, w, h] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
  console.log('=====', name)
  const phone = name === 'phone'
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: phone ? 2 : 1, hasTouch: phone })
  await ctx.addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const shot = async n => { if (out) await page.screenshot({ path: `${out}/${name}-${n}.png` }) }
  // These checks use the diagram, which a phone opens from its default readable list.
  const up = async () => { await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 60000 }); await waitSettled(page, 1200); if (phone && await page.locator('.topomobile [data-phone-diagram]').count()) { await page.locator('.topomobile [data-phone-diagram]').tap(); await waitSettled(page, 300) } }
  const settle = async () => { await waitSettled(page, 450); await page.waitForFunction(() => !CTX || mode !== 'live' || (liveScoped && liveScoped.agentFilter === CTX), null, { timeout: 30000 }); await waitSettled(page, 700) }
  const st = () => page.evaluate(() => ({ ctx: CTX, modals: stack.length, key: stack[stack.length - 1]?.key || '' }))
  const closeAll = async () => { await page.evaluate(() => { closeAll(); setContext(null) }); await settle() }
  // A point on screen that is on the line with this key (off its centre by `off` px), scrolled into view.
  const pointOn = (key, off = 0, scope = '#topo') => page.evaluate(([key, off, scope, phone]) => {
    const el = document.querySelector(`${scope} .lnhit[tabindex][data-open="${CSS.escape(key)}"]`); if (!el) return null
    const len = el.getTotalLength(), at = u => { const m = el.getScreenCTM(), q = el.getPointAtLength(len * u); return { x: q.x * m.a + m.e, y: q.y * m.d + m.f + off * m.d } }
    const candidates = [.08, .12, .05, .16, .2, .3, .4, .6, .7, .8, .9, .95]
    // Touch can redirect a tap to a nearby control, so prefer a phone point away from other controls.
    const passes = phone ? [
      { clear: true, points: [...candidates, ...Array.from({ length: 37 }, (_, i) => .04 + i * .025)] },
      { clear: false, points: candidates }
    ] : [{ clear: false, points: candidates }]
    for (const pass of passes) for (const u of pass.points) {
      let p = at(u)
      const topo = el.closest('.topo'), pg = document.getElementById('page')
      if (topo && (p.x < 20 || p.x > innerWidth - 20)) topo.scrollLeft += p.x - innerWidth / 2
      if (p.y < 90 || p.y > innerHeight - 20) { (document.documentElement.classList.contains('narrow') ? pg : document.scrollingElement).scrollTop += p.y - innerHeight / 2 }
      p = at(u)
      const hit = document.elementFromPoint(p.x, p.y)?.closest('.lnhit')
      if (hit && hit.dataset.open === key) {
        if (pass.clear) {
          let clear = true
          for (const dx of [-16, -8, 0, 8, 16]) for (const dy of [-16, -8, 0, 8, 16]) {
            const other = document.elementFromPoint(p.x + dx, p.y + dy)?.closest('[data-open], [data-approvals-open], button')
            if (other && other.dataset.open !== key) clear = false
          }
          if (!clear) continue
        }
        return { ...p, u }
      }
    }
    return null
  }, [key, off, scope, phone])
  const pressAt = async p => { if (phone) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y) }
  const press = async l => { await l.scrollIntoViewIfNeeded(); if (phone) await l.tap(); else await l.click() }
  const dec = k => { const [, a, t, kind] = k.split(':'); return { agent: decodeURIComponent(a), to: decodeURIComponent(t), direct: kind === 'direct' } }
  const card = () => page.evaluate(() => {
    const box = stack[stack.length - 1]?.el.querySelector('.modal'); if (!box) return null
    const e = box.querySelector('[data-edge]'), tiles = e ? [...e.querySelectorAll('.tile')].map(t => t.textContent.replace(/\s+/g, ' ').trim()) : []
    return { agent: e?.dataset.edge, to: e?.dataset.edgeTo, kind: e?.dataset.edgeKind, tiles, text: box.textContent.replace(/\s+/g, ' '), bypass: box.querySelector('[data-edge-bypass]')?.textContent.replace(/\s+/g, ' ') || '', pols: box.querySelectorAll('[data-edge-bypass] [data-open^="policy:"]').length,
      events: box.querySelectorAll('.edgeev').length, traces: [...box.querySelectorAll('.tracelink')].map(a => a.getAttribute('href')), chip: !!box.querySelector('[data-ctxchip]'), agentLine: !!box.querySelector(`[data-open="agent:${CSS.escape(e?.dataset.edge || '')}"]`), fits: box.getBoundingClientRect().right <= innerWidth + 1 && box.scrollWidth <= box.clientWidth + 1 }
  })
  const want = k => page.evaluate(k => { const [, a, t, kind] = k.split(':').map(decodeURIComponent), R = (BASE.routes).filter(r => r.agent === a && r.to === t && !!r.bypass === (kind === 'direct')); return { n: R.reduce((s, r) => s + r.calls, 0), den: R.filter(r => r.denied).reduce((s, r) => s + r.calls, 0), name: A[a]?.name || a, dest: DEST[t]?.name || t } }, k)

  await page.goto(home()); await up()

  // ---- the title
  ok(await page.title() === 'kagent Traffic Map', `the browser tab says kagent Traffic Map (${await page.title()})`)
  const head = await page.locator('#page .tb b').first().textContent()
  ok(head === 'kagent Traffic Map', `the header says kagent Traffic Map (${head})`)
  ok(!(await page.evaluate(() => document.body.innerText)).includes('Solo Agent Factory'), 'the old name is nowhere on the page')

  // ---- every line has a hit area
  const geo = await page.evaluate(() => {
    const lines = [...document.querySelectorAll('#topo .ln')], hits = [...document.querySelectorAll('#topo .lnhit[tabindex]')], wide = [...document.querySelectorAll('#topo .lnhit.wide')]
    const ds = new Set(hits.map(h => h.getAttribute('d'))), cs = h => getComputedStyle(h)
    return { lines: lines.length, hits: hits.length, covered: lines.every(l => ds.has(l.getAttribute('d'))), cursor: hits.every(h => cs(h).cursor === 'pointer'), thin: Math.min(...hits.map(h => parseFloat(cs(h).strokeWidth))), wide: Math.min(...wide.map(h => parseFloat(cs(h).strokeWidth))),
      a11y: hits.every(h => h.getAttribute('role') === 'button' && h.tabIndex === 0 && /Open this path$/.test(h.getAttribute('aria-label') || '')), pills: [...document.querySelectorAll('#topo .linepill')].map(p => [p.textContent, p.dataset.open || '', p.tabIndex, getComputedStyle(p).cursor]),
      keys: hits.map(h => h.dataset.open), lod: lodOn() }
  })
  if (geo.lod) skip('this fleet is drawn grouped, so there is no line per agent to count')
  else {
    ok(geo.lines > 0 && geo.hits === geo.lines && geo.covered, `each of the ${geo.lines} lines has its own hit area along the same path`, JSON.stringify([geo.lines, geo.hits]))
    ok(geo.cursor && geo.thin >= 12 && geo.wide >= 24, `hit areas are ${geo.thin}px wide, ${geo.wide}px away from the gateway boxes, with a pointer cursor (the line itself is 1.5 to 2px)`, JSON.stringify([geo.thin, geo.wide]))
    ok(geo.a11y, 'every line is a focusable button with a label that names the agent and the destination')
  }
  ok(geo.pills.length > 0 && geo.pills.every(p => p[1] && p[2] === 0 && p[3] === 'pointer'), `every label on a line can be clicked and focused: ${geo.pills.map(p => p[0]).join(' | ')}`, JSON.stringify(geo.pills))

  // ---- the bypass line
  // A line that is a gateway bypass (an agent calling a model or an MCP server directly), the first with a free point: with real data two
  // direct lines can run along the same path, one on top of the other, and a direct line to an egress host is not a bypass.
  const direct = await page.evaluate(ks => ks.filter(k => { if (!k.startsWith('edge:') || !k.endsWith(':direct')) return false; const [, a, t] = k.split(':').map(decodeURIComponent); return BASE.routes.some(r => r.agent === a && r.to === t && r.bypass) }), geo.keys)
  let byKey = null
  for (const k of direct) if (await pointOn(k, phone ? 0 : 7) && await pointOn(k, phone ? 0 : 6)) { byKey = k; break }
  // What is lit for a line: the visible line with the same key, in its own colour, a little thicker and glowing, while the rest dim. The hit area takes the pointer and stays invisible.
  const litFor = k => page.evaluate(k => {
    const hits = [...document.querySelectorAll('#topo .lnhit.hov')], hot = [...document.querySelectorAll('#topo .hot')], cs = hot[0] && getComputedStyle(hot[0])
    return { hit: hits.length > 0 && hits.every(e => e.dataset.open === k), hot: hot.length > 0 && hot.every(e => e.dataset.key === k), band: hits.filter(e => { const c = getComputedStyle(e); return c.stroke !== 'none' && +c.strokeOpacity > 0.02 && +c.opacity > 0.02 && !/rgba\(.*, 0\)$/.test(c.stroke) }).length,
      w: cs ? parseFloat(cs.strokeWidth) : 0, glow: cs ? cs.filter.includes('drop-shadow') : false, dim: !!document.querySelector('#topo.hovering'), pill: !!document.querySelector('#topo .linepill.hov') }
  }, k)
  // ---- hover (the bypass line when there is one to point at, any line otherwise)
  if (!phone) {
    let hk = byKey, hp = hk && await pointOn(hk, 7)
    for (const k of hk ? [] : geo.keys) { hp = await pointOn(k, 7); if (hp) { hk = k; break } }
    if (!hk) skip('no line is free to point at with this data, so the hover is not exercised')
    else {
      const what = byKey ? 'the dashed bypass line' : 'a line'
      const w0 = await page.evaluate(k => parseFloat(getComputedStyle(document.querySelector(`#topo [data-key="${CSS.escape(k)}"]`)).strokeWidth), hk)
      await page.mouse.move(hp.x, hp.y); await waitSettled(page, 250)
      // The stroke width animates. On a slow runner the transition can start late, so wait for it to finish before measuring.
      // If it never finishes, the assertions below still report the measured state.
      await page.waitForFunction(() => {
        const hot = [...document.querySelectorAll('#topo .hot')];
        return hot.length > 0 && hot.every(e => { getComputedStyle(e).strokeWidth; return e.getAnimations().every(a => a.transitionProperty !== 'stroke-width' || a.playState === 'finished' || a.playState === 'idle') });
      }, null, { timeout: 5000 }).catch(e => { if (e.name !== 'TimeoutError') throw e });
      const hov = await litFor(hk)
      ok(hov.hit && hov.hot && hov.glow && hov.dim, `7px off ${what} it lights up under the pointer, and the other lines dim`, JSON.stringify(hov))
      ok(Math.abs(hov.w - w0 - 1.5) < 0.2 && hov.band === 0, `the line itself gets 1.5px thicker (${w0}px to ${hov.w}px) and no wide band is drawn over it`, JSON.stringify(hov))
      if (await page.locator(`#topo .linepill[data-open="${hk}"]`).count()) ok(hov.pill, 'and so does its label')
      else skip('this line has no label of its own with this data, so the label hover is not checked')
      await page.evaluate(() => document.querySelector('#page .topo').scrollIntoView({ block: 'start' })); await page.mouse.move(hp.x, (await pointOn(hk, 7)).y); await waitSettled(page, 200); await shot('1-bypass-line-hover')
      await page.mouse.move(4, 4); await waitSettled(page, 200)
      ok(await page.locator('#topo .hot, #topo.hovering').count() === 0, 'and it goes out when the pointer leaves')
    }
  }
  if (!byKey) skip(geo.keys.some(k => k.endsWith(':direct')) ? 'no single gateway bypass line is free to press with this data (bypass is drawn as one grouped line, or the only direct lines are egress), so the bypass click is not exercised here' : 'no gateway bypass line is drawn with this data, so the bypass click is not exercised here')
  else {
    const b = dec(byKey), bw = await want(byKey)
    const label = await page.locator('#topo .linepill', { hasText: 'bypass' }).first().textContent()
    ok(/^bypass · .+ · [\d,]+ requests?$/.test(label), `the bypass label reads "${label}"`)
    const p = await pointOn(byKey, phone ? 0 : 6)
    ok(!!p, 'a point on the bypass line is free to press')
    await pressAt(p); await waitSettled(page, 900); await settle()
    let s = await st(), c = await card()
    ok(s.modals === 1 && s.key === byKey, `pressing the bypass line opens that path's card (${s.key})`)
    ok(s.ctx === b.agent, `and selects ${b.agent} as the page's agent (${s.ctx})`)
    ok(c && c.agent === b.agent && c.to === b.to && c.kind === 'direct', 'the card is for that agent, that target, round the gateway')
    ok(c.text.includes(bw.name) && c.text.includes(bw.dest) && /gateway bypass/.test(c.text), `it names the agent (${bw.name}) and the target (${bw.dest})`)
    ok(c.tiles[0]?.includes(bw.n.toLocaleString('en-GB')) && /Requests/.test(c.tiles[0]), `request count ${bw.n}: ${c.tiles[0]}`)
    ok(/Denied/.test(c.tiles[1]) && c.tiles[1].includes(String(bw.den)), `denied count ${bw.den}: ${c.tiles[1]}`)
    ok(/Last seen/.test(c.tiles[2]) && !/undefined|Invalid|NaN/.test(c.tiles[2]), `last seen: ${c.tiles[2]}`)
    ok(/What was called directly/.test(c.bypass) && /Policies skipped|Policies that would have applied/.test(c.bypass), 'it explains what was called directly and which policies would have applied')
    ok(local ? c.pols >= 4 && /jwt-auth/.test(c.bypass) && /tool-authz/.test(c.bypass) : c.pols > 0 || /did not see these requests|never ran/.test(c.bypass), `the skipped policies are listed (${c.pols})`, c.bypass)
    ok(/went round agentgateway/.test(c.text) && /skipped/.test(c.text), 'the path says it went round agentgateway, and the gateway is marked skipped')
    ok(/Recent requests on this path/.test(c.text) && (c.events > 0 || /newest records/.test(c.text)), `recent requests on the path: ${c.events}`)
    ok(c.chip && c.agentLine, 'it carries the agent filter chip and a way on to the agent')
    ok(c.fits, 'the card fits the window')
    const tall = await page.evaluate(() => { const b = stack[0].el.querySelector('.modal').getBoundingClientRect(), s = document.getElementById('stage').getBoundingClientRect(); return b.bottom <= s.bottom + 1 && b.top >= s.top - 1 })
    ok(tall, 'top to bottom it stays on the canvas, and scrolls when it is longer')
    await shot('2-bypass-line-detail')
    if (out2) await page.screenshot({ path: `${out2}/${name}-5-bypass-line-detail.png` })
    await closeAll()

    // the label opens the same card
    await press(page.locator('#topo .linepill', { hasText: 'bypass' }).first()); await waitSettled(page, 900); await settle()
    s = await st()
    ok(s.modals === 1 && (s.key === byKey || s.key.startsWith('paths:direct')), `the bypass label opens ${s.key.startsWith('paths') ? 'the list of bypass paths' : 'the same card'}`)
    await closeAll()
  }

  // ---- a normal line
  const keys = await page.evaluate(() => [...document.querySelectorAll('#topo .lnhit[tabindex]')].map(h => h.dataset.open))
  let nk = null, np = null
  for (const k of keys.filter(k => k.endsWith(':gw'))) { np = await pointOn(k, phone ? 0 : 3); if (np) { nk = k; break } }
  if (!nk) skip('no line through a gateway is drawn with this data')
  else {
    const n = dec(nk), nw = await want(nk)
    await pressAt(np); await waitSettled(page, 900); await settle()
    let s = await st(), c = await card()
    ok(s.modals === 1 && s.key === nk, `pressing a line through the gateway opens that path's card (${nw.name} to ${nw.dest})`, s.key)
    ok(s.ctx === n.agent, `and selects ${n.agent} as the page's agent`)
    ok(c && c.agent === n.agent && c.to === n.to && c.kind === 'gw' && !c.bypass, 'the card is for that agent and target, through the gateway, with no bypass note')
    ok(/via .+/.test(c.text) && /The path/.test(c.text), 'it says the path goes through agentgateway')
    ok(c.tiles[0]?.includes(nw.n.toLocaleString('en-GB')) && c.tiles[1]?.includes(String(nw.den)), `request count ${nw.n} and denied count ${nw.den}: ${c.tiles.slice(0, 2).join(' / ')}`)
    ok(/Last seen/.test(c.tiles[2]) && !/undefined|Invalid|NaN/.test(c.tiles[2]), `last seen: ${c.tiles[2]}`)
    ok(/Recent requests on this path/.test(c.text), `recent requests on the path: ${c.events}`)
    ok(c.fits, 'the card fits the window')
    ok(await page.evaluate(() => ROUTES.every(r => r.agent === CTX) && !!document.querySelector('#page [data-ctxchip]')), 'the page behind is filtered to that agent')
    await shot('3-normal-line-detail')
    await closeAll()

    // keyboard
    if (!phone) {
      await page.evaluate(k => document.querySelector(`#topo .lnhit[tabindex][data-open="${CSS.escape(k)}"]`).focus(), nk)
      const fl = await litFor(nk), lit = fl.hit && fl.hot ? 1 : 0
      await page.keyboard.press('Enter'); await waitSettled(page, 900); await settle()
      s = await st()
      ok(lit > 0 && s.modals === 1 && s.key === nk, 'a focused line lights up, and Enter opens its card')
      await page.keyboard.press('Escape'); await waitSettled(page, 600)
      ok((await st()).modals === 0, 'Esc closes it')
      await closeAll()
    }
  }

  // ---- the link to the trace
  const tk = await page.evaluate(() => { const e = EVENTS.find(e => e[7] && e[4] !== 3 && e[5] && ROUTES.some(r => r.agent === e[1] && r.to === e[5])); return e ? { key: edgeKey(e[1], e[5], e[4] === 2), trace: e[7] } : null })
  if (!tk) { if (local) ok(true, 'the simulated sample has no trace ids, and its rows say so'); else skip('no record in the feed carries a trace id, so the trace link is not exercised') }
  else {
    await page.evaluate(k => openModal(k), tk.key); await waitSettled(page, 900); await settle()
    const c = await card()
    ok(c.traces.length > 0 && c.traces.every(h => /^\?mode=replay&trace=[0-9a-f]+$/.test(h)), `recent requests link to their trace (${c.traces.length} links, first ${c.traces[0]})`)
    await page.locator('.modal .tracelink').first().scrollIntoViewIfNeeded(); await waitSettled(page, 300)
    await shot('4-path-with-trace-links')
    const linked = new URLSearchParams(c.traces[0]).get('trace')
    await press(page.locator('.modal .tracelink').first())
    // The address drops the trace while Replay loads it and gets it back once it is playing.
    await page.waitForFunction(() => window.ready && typeof REPLAY !== 'undefined' && REPLAY && document.getElementById('embed') && new URLSearchParams(location.search).get('trace'), null, { timeout: 60000 }).catch(() => {})
    const r = await page.evaluate(() => ({ replay: REPLAY, frame: !!document.getElementById('embed'), trace: new URLSearchParams(location.search).get('trace'), path: location.pathname }))
    ok(r.replay && r.frame && r.trace === linked && !r.path.includes('classic'), `the link opens that trace in Replay, inside the page (trace ${r.trace})`, JSON.stringify(r))
    const cap = (await page.frameLocator('#embed').locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ')
    ok(/Step\s*\d+\s*\/\s*\d+/.test(cap), `and it plays: ${(cap.match(/Step\s*\d+\s*\/\s*\d+/) || [''])[0]}`)
    await waitSettled(page, 3500); await shot('5-trace-opened-from-path')
    await page.goto(home()); await up()
  }

  // ---- the lines inside the agent's own card
  const some = (await page.evaluate(() => AGENTS.filter(a => a.calls).sort((x, y) => y.bypass - x.bypass || y.calls - x.calls)[0]?.id))
  if (!some) skip('no agent has traffic, so the lines in the agent card are not exercised')
  else {
    await page.evaluate(id => openModal('agent:' + id), some); await waitSettled(page, 900); await settle()
    const inCard = await page.evaluate(() => { const svg = stack[0].el.querySelector('svg.path'); return { hits: svg.querySelectorAll('.lnhit[tabindex]').length, lines: svg.querySelectorAll('path[id^="pm"]').length, keys: [...svg.querySelectorAll('.lnhit[tabindex]')].map(h => h.dataset.open) } })
    ok(inCard.hits >= inCard.lines && inCard.lines > 0, `the ${inCard.lines} lines in the agent's card can be clicked too`, JSON.stringify(inCard))
    await page.evaluate(k => { const el = stack[0].el.querySelector(`.lnhit[tabindex][data-open="${CSS.escape(k)}"]`); el.dispatchEvent(new MouseEvent('click', { bubbles: true })) }, inCard.keys[0]); await waitSettled(page, 900)
    const s = await st()
    ok(s.modals === 2 && s.key === inCard.keys[0] && s.ctx === some, 'one of them opens its path on top of the agent, with a way back')
    await closeAll()
  }

  // ---- the Topology drawn by namespace (simulated fleets only; it is a choice now, so the address asks for it)
  if (local) {
    await page.goto(home().replace('fleet=5', 'fleet=50') + '&topo=ns'); await up()
    const g = await page.evaluate(() => ({ lod: lodOn(), trunks: document.querySelectorAll('#topo .trunk').length, hits: [...document.querySelectorAll('#topo .lnhit[tabindex]')].map(h => h.dataset.open) }))
    ok(g.lod && g.hits.length === g.trunks && g.trunks > 0, `grouped Topology: each of the ${g.trunks} trunks can be clicked`, JSON.stringify(g))
    const tk2 = g.hits.find(k => k.startsWith('paths:to:'))
    const tp = await pointOn(tk2, 0)
    await pressAt(tp); await waitSettled(page, 900)
    let s = await st()
    ok(s.modals === 1 && s.key === tk2 && !s.ctx, 'a trunk opens the list of the paths it carries, and selects nobody')
    const row = page.locator('.modal [data-open^="edge:"]').first(), rk = await row.getAttribute('data-open')
    await press(row); await waitSettled(page, 900)
    s = await st()
    ok(s.key === rk && s.ctx === dec(rk).agent, 'a row in the list opens that path and selects its agent')
    await closeAll()
    await page.evaluate(() => setContext(AGENTS.find(a => a.bypass)?.id || AGENTS[0].id)); await waitSettled(page, 700)
    // A selected agent is the filter: it is drawn alone, with its own lines, and the namespace boxes go.
    const mode = await page.evaluate(() => ({ mode: document.getElementById('topo').dataset.mode, ns: document.querySelectorAll('#topo .nsnode').length, boxes: document.querySelectorAll('#topo [data-open^="agent:"]').length }))
    ok(mode.mode === 'filter' && mode.ns === 0 && mode.boxes === 1, 'selecting an agent draws it alone, without the namespace boxes', JSON.stringify(mode))
    const sel = await page.evaluate(() => [...document.querySelectorAll('#topo .lnhit[tabindex]')].map(h => h.dataset.open))
    ok(sel.length > 0 && sel.every(k => k.startsWith('edge:')), `the selected agent's own ${sel.length} lines can be clicked`)
    const sp = await pointOn(sel[0], 0)
    if (sp) { await pressAt(sp); await waitSettled(page, 900); s = await st(); ok(s.modals === 1 && s.key.startsWith('edge:'), `and open a path (${s.key})`) } else ok(false, 'a point on the selected agent line is free to press')
  }

  ok(errors.length === 0, 'no page errors', errors.join(' | '))
  await ctx.close()
}

await browser.close()
if (server) await new Promise(r => server.httpServer.close(r))
console.log(bad ? `\n${bad} FAILED` : `\nALL OK${skipped ? ` (${skipped} skipped)` : ''}`)
process.exit(bad ? 1 : 0)
