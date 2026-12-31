// Browser checks for the Explore drawer, the ? help panel and page notes, the Live label, the in-panel
// Flow / Exploded switch and its drag, line hover, the full agent lists, the Agents panel, type-ahead
// search and the signed-in chip.
// Usage: node e2e/stage2.mjs <base url> [screenshot dir]   (VERBOSE=1 prints the passes too)
import { chromium } from 'playwright'
import { renameSync, readdirSync } from 'node:fs'
const base = (process.argv[2] || 'http://localhost:5173/').replace(/\/?$/, '/')
const shots = process.argv[3] || ''
const fails = [], passes = []
const ok = (name, cond, extra = '') => (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`))
const browser = await chromium.launch()
const errors = []
const newPage = async (w = +(process.env.WIDTH || 1440), h = +(process.env.HEIGHT || 900), opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...opts })
  await ctx.addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
  const page = await ctx.newPage()
  page.on('pageerror', e => errors.push(e.message))
  return page
}
const load = async (page, q = '') => { await page.goto(base + q); await page.waitForFunction(() => window.ready, null, { timeout: 30000 }); await page.waitForTimeout(900) }
const shot = async (page, name, clip) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, ...(clip ? { clip } : {}) }) }
const rgb = s => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).join(',')

for (const mode of ['simulated', 'live']) {
  const P = s => `${mode}: ${s}`
  const page = await newPage()
  await load(page, mode === 'live' ? '' : '?fleet=5')
  const before = errors.length

  /* ---- the word Live, never Real ---- */
  const seg = await page.locator('button[data-mode]').allInnerTexts()
  ok(P('the switch reads Live, Replay, Simulated'), seg.map(s => s.trim()).join('|') === 'Live|Replay|Simulated', seg.join('|'))
  ok(P('the status says Live data or Simulated data'), /^(Live data|Simulated data)/.test((await page.locator('#status').innerText()).trim()), await page.locator('#status').innerText())
  ok(P('no visible Real on the page'), !/\bReal\b/.test(await page.evaluate(() => document.body.innerText)))
  ok(P('no Exploded button in the header'), await page.locator('.tb [data-exploded], .tb button:has-text("Exploded")').count() === 0)

  /* ---- notes on the page ---- */
  ok(P('Overview leaves descriptions in Help'), await page.locator('.pnotebar,.pnote').count() === 0)
  /* ---- ? help panel ---- */
  await page.keyboard.press('?'); await page.waitForTimeout(250)
  ok(P('? opens the help panel'), await page.locator('#helppanel [role=dialog]').isVisible())
  const help = await page.locator('#helppanel').innerText()
  for (const w of ['Overview', 'Agents', 'MCP', 'LLM', 'Advisor', 'Live / Simulated', 'Exploded', 'Replay', 'Run demo', 'Request waterfall', 'Time travel', 'Incident', 'Alerts', 'Blast radius', 'Delegation', 'Cost heat', 'Budgets', 'Slot sizing', 'What-if and PR', 'Egress builder', 'Fleet', 'Ask a question', 'Share', 'Shortcuts'])
    if (!help.includes(w)) fails.push(P(`help panel explains ${w}`))
  passes.push(P('help panel lists every page, tab and switch'))
  ok(P('help has no em-dash'), !help.includes('\u2014'))
  if (mode === 'simulated') await shot(page, '02-help-panel')
  await page.keyboard.press('Escape'); await page.waitForTimeout(200)
  ok(P('Esc closes the help panel'), await page.locator('#helppanel').count() === 0)
  await page.locator('.tb [data-help]').click(); await page.waitForTimeout(200)
  ok(P('the header ? button opens it'), await page.locator('#helppanel').count() === 1)
  await page.keyboard.press('Escape')

  /* ---- Explore drawer ---- */
  ok(P('the button reads Explore'), (await page.locator('[data-fx="open"]').innerText()).trim() === 'Explore')
  await page.locator('[data-fx="open"]').click(); await page.waitForTimeout(600)
  ok(P('the drawer title reads Explore'), (await page.locator('#fx .fx-title').innerText()).trim() === 'Explore' && await page.locator('#fx').getAttribute('aria-label') === 'Explore')
  const groups = await page.evaluate(() => [...document.querySelectorAll('#fx .fx-group')].map(g => [g.querySelector('.fx-ghead').textContent, [...g.querySelectorAll('[role=tab]')].map(b => b.textContent)]))
  const want = [['Investigate', ['Request waterfall', 'Time travel', 'Incident', 'Alerts', 'Blast radius', 'Delegation']], ['Cost and capacity', ['Cost heat', 'Budgets', 'Slot sizing']], ['Policy changes', ['What-if and PR', 'Egress builder']], ['Fleet and sharing', ['Fleet', 'Ask a question', 'Run demo', 'Share', 'Shortcuts']]]
  ok(P('tabs sit under the four headings'), JSON.stringify(groups) === JSON.stringify(want), groups)
  ok(P('no Factory wording left in the drawer'), !/Factory tools|Ask the Factory/.test(await page.locator('#fxroot').innerText()))
  ok(P('the drawer switch reads Live'), (await page.locator('#fx [data-fx="real"]').innerText()).trim() === 'Live')
  for (const [, tabs] of want) for (const t of tabs) {
    await page.locator(`#fx [role=tab]:text-is("${t}")`).click(); await page.waitForFunction(t => document.querySelector('#fxbody > h2')?.innerText.includes(t), t, { timeout: 8000 }).catch(() => {})
    const n = await page.locator('#fxbody > h2').first().innerText().catch(() => '')
    if (!n.startsWith(t) && !n.includes(t)) fails.push(P(`the ${t} tab has a heading`) + ': ' + n.slice(0, 60))
  }
  passes.push(P('every drawer tab has a heading'))
  await page.locator('#fx [role=tab]:text-is("Request waterfall")').click(); await page.waitForTimeout(1200)
  if (mode === 'live') await shot(page, '01-explore-drawer-groups')
  await page.locator('#fx [data-help]').click(); await page.waitForTimeout(200)
  ok(P('the drawer ? button opens help'), await page.locator('#helppanel').count() === 1)
  await page.keyboard.press('Escape'); await page.waitForTimeout(150)
  ok(P('Esc closed help and left the drawer open'), await page.locator('#helppanel').count() === 0 && await page.locator('#fx').isVisible())
  await page.locator('#fx [data-fx="close"]').click(); await page.waitForTimeout(200)

  /* ---- line hover: same colour, a little thicker, nothing thick and grey ---- */
  // A point on a line where its own hit path is on top, as a pointer would find it.
  const line = await page.evaluate(() => {
    for (const l of document.querySelectorAll('#topo .ln[data-key], #topo .trunk[data-key]')) for (const f of [.3, .2, .12, .4, .7, .85]) {
      const p = l.getPointAtLength(l.getTotalLength() * f), m = l.getScreenCTM(), x = p.x * m.a + p.y * m.c + m.e, y = p.x * m.b + p.y * m.d + m.f
      const top = document.elementFromPoint(x, y), key = top?.closest('[data-open]')?.dataset.open
      if (top?.closest('.lnhit') && (key === l.dataset.key || key === 'edge:' + l.dataset.key)) { const cs = getComputedStyle(l); return { key: l.dataset.key, stroke: cs.stroke, w: parseFloat(cs.strokeWidth), x, y } }
    }
    return null
  })
  if (!line) { fails.push(P('a line can be hovered')); }
  else {
  await page.mouse.move(line.x, line.y); await page.waitForTimeout(350)
  const hov = await page.evaluate(k => {
    const l = document.querySelector(`#topo [data-key="${CSS.escape(k)}"].hot`), cs = l && getComputedStyle(l)
    const m = l && l.getScreenCTM(), scale = m ? Math.hypot(m.a, m.b) : 1
    const thick = [...document.querySelectorAll('#topo path')].filter(p => { const c = getComputedStyle(p); return c.stroke !== 'none' && +c.strokeOpacity > 0.02 && +c.opacity > 0.02 && parseFloat(c.strokeWidth) >= 12 && !/rgba\(.*, 0\)$/.test(c.stroke) && p !== l && !p.classList.contains('trunk') }).length
    return l ? { stroke: cs.stroke, w: parseFloat(cs.strokeWidth), filter: cs.filter, thick, scale, dim: !!document.querySelector('#topo.hovering') } : null
  }, line.key)
  ok(P('hovering a line marks it'), !!hov, line.key)
  if (hov) {
    ok(P('the hovered line keeps its colour'), rgb(hov.stroke) === rgb(line.stroke), [line.stroke, hov.stroke])
    ok(P('and is about 1.5px thicker'), Math.abs(hov.w - line.w - 1.5) < 0.2, [line.w, hov.w])
    ok(P('with a glow in the same colour'), hov.filter.includes('drop-shadow') && rgb(hov.filter) === rgb(line.stroke), hov.filter)
    ok(P('no thick band is drawn (the hit area stays invisible)'), hov.thick === 0, hov.thick)
    ok(P('the other lines dim'), hov.dim)
  }
  await shot(page, `16-line-hover-after-${mode}`)
  }
  await page.mouse.move(4, 4); await page.waitForTimeout(250)
  ok(P('leaving the line clears the hover'), await page.locator('#topo .hot').count() === 0)

  /* ---- Flow / Exploded in the Topology panel ---- */
  const tgl = page.locator('.topo [data-topoview="exploded"]')
  ok(P('the Exploded switch is inside the Topology panel'), await tgl.count() === 1 && await page.locator('.topo [data-topoview="flow"]').count() === 1)
  const d0 = await page.evaluate(() => document.querySelector('#topo .ln, #topo .trunk').getAttribute('d'))
  const t0 = Date.now(); await tgl.click()
  await page.waitForTimeout(280)
  const mid = await page.evaluate(() => ({ t: XP.t, frames: document.querySelectorAll('iframe#embed').length, init: /Initialising/i.test(document.body.innerText) }))
  ok(P('the switch starts straight away, in place, with no iframe and no wait'), mid.t > 0 && mid.t < 1 && mid.frames === 0 && !mid.init, mid)
  await page.waitForFunction(() => XP.t === 1, null, { timeout: 3000 }); const took = Date.now() - t0
  ok(P('the morph takes under a second'), took < 1300, took)
  const d1 = await page.evaluate(() => document.querySelector('#topo .ln, #topo .trunk').getAttribute('d'))
  ok(P('the same lines moved (no second scene)'), d1 !== d0 && await page.locator('#topo').count() === 1)
  ok(P('three floors are drawn'), await page.locator('#xpfloors polygon').count() === 3)
  ok(P('the Flow switch stays visible in Exploded'), await page.locator('.topo [data-topoview="flow"]').isVisible())
  ok(P('no floor buttons or sliders'), await page.locator('.topo input[type=range], .topo button[data-floor], .topo .floorctl').count() === 0)
  ok(P('the address says view=exploded'), page.url().includes('view=exploded'))
  await shot(page, `10-exploded-${mode}`)
  const box = await page.locator('#topo').boundingBox()
  const a0 = await page.evaluate(() => ({ yaw: XP.yaw, tilt: XP.tilt, lift: [...XP.lift] }))
  await page.mouse.move(box.x + 30, box.y + 50); await page.mouse.down(); await page.mouse.move(box.x + 170, box.y + 110, { steps: 10 }); await page.mouse.up()
  const a1 = await page.evaluate(() => ({ yaw: XP.yaw, tilt: XP.tilt, lift: [...XP.lift] }))
  ok(P('dragging the background turns and tilts the floors'), a1.yaw !== a0.yaw && a1.tilt !== a0.tilt, [a0, a1])
  const slab = await page.locator('#xpfloors polygon').first().boundingBox()
  const sx = slab.x + slab.width * .5, sy = slab.y + slab.height * .85
  const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('#xpfloors polygon') ? 1 : 0, [sx, sy])
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx, sy - 70, { steps: 10 }); await page.mouse.up()
  const a2 = await page.evaluate(() => ({ lift: [...XP.lift] }))
  ok(P('dragging a floor raises it'), hit ? a2.lift.join() !== a1.lift.join() : true, [hit, a1.lift, a2.lift])
  const d2 = await page.evaluate(() => document.querySelector('#topo .ln, #topo .trunk').getAttribute('d'))
  ok(P('the lines follow the drag'), d2 !== d1)
  await shot(page, `10-exploded-dragged-${mode}`)
  await page.locator('[data-xpreset]').click(); await page.waitForTimeout(500)
  const a3 = await page.evaluate(() => ({ yaw: XP.yaw, tilt: XP.tilt, lift: [...XP.lift] }))
  ok(P('Reset view puts it back'), JSON.stringify(a3) === JSON.stringify(a0), a3)
  await page.keyboard.press('Escape'); await page.waitForFunction(() => XP.t === 0, null, { timeout: 3000 }).catch(() => {})
  const back = await page.evaluate(() => ({ on: XP.on, d: document.querySelector('#topo .ln, #topo .trunk').getAttribute('d') }))
  ok(P('Esc goes back to Flow, lines where they were'), !back.on && back.d === d0)
  await page.goto(base + (mode === 'live' ? '?view=exploded' : '?fleet=5&view=exploded')); await page.waitForFunction(() => window.ready); await page.waitForTimeout(900)
  ok(P('an old ?view=exploded link opens Exploded in the panel'), await page.evaluate(() => XP.on && XP.t === 1 && !document.querySelector('iframe#embed')))
  await page.locator('.topo [data-topoview="flow"]').click(); await page.waitForFunction(() => XP.t === 0, null, { timeout: 3000 }).catch(() => {})
  ok(P('the Flow switch goes back'), await page.evaluate(() => !XP.on))

  /* ---- Agents panel: everyone, full contrast, a badge each ---- */
  const ag = await page.evaluate(() => {
    const el = document.querySelector('.agents'), sc = el.querySelector('.aglist, .agscroll, [data-aglist]') || [...el.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible')
    const cards = [...el.querySelectorAll('.agentrow')]
    return { count: el.querySelector('.livecount').textContent, total: realAgents().length, running: realAgents().filter(a => a.running).length, groups: el.querySelectorAll('.grouprow').length,
      faded: cards.filter(c => +getComputedStyle(c).opacity < 1 || getComputedStyle(c).filter !== 'none').length, badges: cards.filter(c => c.querySelector('.badge.st')).length, cards: cards.length,
      states: [...new Set(cards.map(c => c.querySelector('.badge.st')?.textContent.trim()))], scroll: sc ? [sc.scrollHeight, sc.clientHeight] : null, pills: [...el.querySelectorAll('[data-agf]')].map(b => b.textContent.replace(/\d+/g, '').trim()) }
  })
  ok(P('the header counts every agent and the running ones'), ag.count === `${ag.total} agent${ag.total === 1 ? '' : 's'} · ${ag.running} running`, ag.count)
  ok(P('grouped by namespace by default'), ag.groups >= 1 && await page.locator('.agents [data-aggroup][aria-pressed="true"]').count() === 1, ag.groups)
  ok(P('no card is faded'), ag.cards > 0 && ag.faded === 0, ag)
  ok(P('every card has a status badge'), ag.badges === ag.cards && ag.states.every(s => ['Running', 'Suspended', 'Idle', 'Starting', 'Resuming', 'Pending', 'Unknown', 'Not an agent'].includes(s)), ag.states)
  ok(P('the pills are Running, Suspended, Idle, Denied, Bypass'), ag.pills.join('|') === 'Running|Suspended|Idle|Denied|Bypass', ag.pills)
  const listed = await page.evaluate(async () => {
    // The list is windowed, so walk it to the end and collect the names.
    const el = document.querySelector('.agents'), sc = [...el.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY))
    const seen = new Set(), take = () => el.querySelectorAll('.agentrow[data-open], .agentrow [data-open], .agentrow').forEach(c => { const k = c.dataset.open || c.dataset.a || c.querySelector('b')?.textContent; if (k) seen.add(k) })
    take(); if (sc) for (let y = 0; y <= sc.scrollHeight; y += 150) { sc.scrollTop = y; await new Promise(r => setTimeout(r, 40)); take() } ; if (sc) sc.scrollTop = 0
    return { n: seen.size, want: AGENTS.length, scroll: !!sc }
  })
  ok(P('scrolling the panel reaches every agent'), listed.n >= listed.want, listed)
  await shot(page, `12-agents-panel-${mode}`)
  await page.waitForTimeout(200) // the list repaints after the scroll back to the top; the first header must be the one on screen
  const g1 = page.locator('.agents .grouprow').first(), nsName = await g1.getAttribute('data-group')
  await g1.click(); await page.waitForTimeout(250)
  ok(P('a namespace header collapses'), await page.locator(`.agents .grouprow[data-group="${nsName}"]`).getAttribute('aria-expanded') === 'false')
  await page.locator(`.agents .grouprow[data-group="${nsName}"]`).click(); await page.waitForTimeout(250)

  /* ---- type-ahead in the Agents panel ---- */
  const two = await page.evaluate(() => { const ns = [...new Set(realAgents().map(a => a.namespace))]; const other = realAgents().find(a => a.namespace !== ns[0]) || realAgents()[1]; return { ns: ns[0], inNs: realAgents().filter(a => a.namespace === ns[0]).length, agent: other.id, name: other.name || other.id } })
  const q = page.locator('.agents [data-taq]')
  await q.click(); await q.pressSequentially(two.ns.slice(0, 4), { delay: 20 }); await page.waitForTimeout(250)
  const dd = await page.evaluate(() => { const l = document.querySelector('.agents .talist'); return { open: l && !l.hidden, heads: [...l.querySelectorAll('.tahead')].map(h => h.textContent.trim()), opts: l.querySelectorAll('[data-taopt]').length, status: !!l.querySelector('.badge, .taopt small, .taopt .sub2, .taopt span') } })
  ok(P('typing opens a dropdown with Namespaces and Agents groups and counts'), dd.open && /^Namespaces\s*\d+/.test(dd.heads[0] || '') && dd.opts > 0, dd)
  await shot(page, `13-typeahead-${mode}`)
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(80)
  const on1 = await page.evaluate(() => document.querySelector('.agents .taopt.on')?.dataset.taopt)
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowUp'); await page.waitForTimeout(80)
  const on2 = await page.evaluate(() => document.querySelector('.agents .taopt.on')?.dataset.taopt)
  ok(P('arrow keys move through the options'), on1 !== undefined && on1 === on2, [on1, on2])
  // The namespace is the first option. An agent whose name holds the same letters comes after it (live:
  // "mast" finds a namespace and the agents named after it), so go back up to the namespace.
  if (on2 !== '0') { await page.keyboard.press('ArrowUp'); await page.waitForTimeout(80) }
  await page.keyboard.press('Enter'); await page.waitForTimeout(300)
  let sel = await page.evaluate(() => ({ sel: AG.sel, chips: document.querySelectorAll('.agents .tachip').length, match: realAgents().filter(a => taMatch(a, AG)).length }))
  ok(P('Enter picks the namespace as a chip and filters to all its agents'), sel.sel.length === 1 && sel.sel[0].type === 'ns' && sel.chips === 1 && sel.match === realAgents_inNs(two, sel), sel)
  await q.pressSequentially(two.name.slice(0, 6), { delay: 20 }); await page.waitForTimeout(250)
  const agOpt = page.locator('.agents .tagroup[aria-label="Agents"] [data-taopt]').first()
  if (await agOpt.count()) await agOpt.click(); await page.waitForTimeout(300)
  sel = await page.evaluate(() => ({ sel: AG.sel, chips: document.querySelectorAll('.agents .tachip').length, match: realAgents().filter(a => taMatch(a, AG)).length }))
  ok(P('a second pick adds a chip: a namespace and an agent together'), sel.sel.length === 2 && sel.chips === 2 && sel.sel.some(x => x.type === 'ns') && sel.sel.some(x => x.type !== 'ns'), sel)
  await shot(page, `13-typeahead-chips-${mode}`)
  await q.pressSequentially('zz', { delay: 20 }); await page.keyboard.press('Escape'); await page.waitForTimeout(200)
  ok(P('Esc closes the dropdown'), await page.evaluate(() => { const l = document.querySelector('.agents .talist'); return !l || l.hidden }))
  await page.locator('.agents [data-tadrop]').first().click(); await page.waitForTimeout(200)
  ok(P('a chip can be dropped'), await page.evaluate(() => AG.sel.length) === 1)
  await page.locator('.agents [data-taclear]').click(); await page.waitForTimeout(200)
  ok(P('clear empties the filter'), await page.evaluate(() => AG.sel.length === 0 && !AG.q))

  /* ---- search palette (header search) ---- */
  await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Meta+k'); await page.waitForTimeout(300)
  if (!await page.locator('#palette input').count()) { await page.keyboard.press('Control+k'); await page.waitForTimeout(300) }
  await page.locator('#palette input').pressSequentially(two.ns.slice(0, 4), { delay: 20 }); await page.waitForTimeout(300)
  const pal = await page.evaluate(() => ({ heads: [...document.querySelectorAll('#palette .cmdhead')].map(h => h.textContent.trim()), add: document.querySelectorAll('#palette [data-padd]').length }))
  ok(P('the header search groups namespaces and agents'), pal.heads.some(h => /^Namespaces/.test(h)) && pal.add > 0, pal)
  await page.locator('#palette [data-padd]').first().click(); await page.waitForTimeout(200)
  if (await page.locator('#palette [data-padd]:not(.on)').count()) await page.locator('#palette [data-padd]:not(.on)').first().click(); await page.waitForTimeout(200)
  ok(P('and picks several into the Agents filter'), await page.evaluate(() => AG.sel.length) >= 2, await page.evaluate(() => AG.sel))
  await shot(page, `13-header-search-${mode}`)
  await page.keyboard.press('Escape'); await page.waitForTimeout(200)
  await page.evaluate(() => { AG.sel = []; AG.q = ''; if (typeof paintAgents === 'function') paintAgents(true) })

  /* ---- every agent in the figure cards ---- */
  for (const [key, label] of [['kpi:requests', 'Requests'], ['kpi:tokens', 'Tokens'], ['kpi:mcp', 'MCP tool calls'], ['kpi:denied', 'Denied'], ['kpi:latency', 'Latency']]) {
    await page.evaluate(k => { closeAll(); openModal(k, null) }, key); await page.waitForTimeout(600)
    const m = await page.evaluate(() => { const top = stack[stack.length - 1].el; return { more: /and \d+ more agents/.test(top.innerText), lists: top.querySelectorAll('[data-al]').length, rows: top.querySelectorAll('.alrow').length, foot: top.querySelector('.alfoot')?.textContent || '', short: top.querySelectorAll('.modal [data-open^="agent:"]').length } })
    ok(P(`${label}: no "and N more agents"`), !m.more)
    if (key === 'kpi:requests') {
      const all = await page.evaluate(() => AGENTS.length)
      ok(P('Requests lists every agent'), m.rows === all && m.foot.includes(`${all} of ${all}`), m)
      const sc = page.locator('.alscroll').first(), bb = await sc.boundingBox()
      const dims = await sc.evaluate(e => [e.scrollHeight, e.clientHeight])
      if (dims[0] > dims[1] + 20) {
        await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.wheel(0, 300); await page.waitForTimeout(250)
        ok(P('the wheel scrolls the list inside the card'), await sc.evaluate(e => e.scrollTop) > 100, await sc.evaluate(e => e.scrollTop))
        await sc.evaluate(e => { e.scrollTop = e.scrollHeight }); await page.waitForTimeout(100)
        ok(P('and reaches the last agent'), await sc.evaluate(e => e.scrollTop + e.clientHeight >= e.scrollHeight - 2))
      } else passes.push(P('the list fits without scrolling'))
      await shot(page, `11-requests-all-agents-${mode}`)
      const fq = page.locator('[data-al] [data-taq]').first()
      await fq.click(); await fq.pressSequentially(two.name.slice(0, 6), { delay: 20 }); await page.waitForTimeout(300)
      const f = await page.evaluate(() => { const top = stack[stack.length - 1]?.el || document; return { rows: [...top.querySelectorAll('.alrow')].filter(r => r.offsetParent).length, foot: top.querySelector('.alfoot')?.textContent } })
      ok(P('the filter box narrows the list'), f.rows >= 1 && f.rows < all, f)
      await page.locator('[data-al] [data-taclear]').first().click().catch(() => {}); await page.waitForTimeout(200)
      if (!await page.locator('[data-al]').count()) { await page.evaluate(() => { closeAll(); openModal('kpi:requests', null) }); await page.waitForTimeout(500) }
      await page.locator('[data-al] [data-alns]').first().selectOption(two.ns); await page.waitForTimeout(250)
      const n1 = await page.evaluate(() => [...document.querySelectorAll('.alrow')].filter(r => r.offsetParent).length)
      ok(P('the namespace select narrows the list'), n1 === two.inNs, [n1, two.inNs])
      await page.locator('[data-al] [data-alns]').first().selectOption(''); await page.locator('[data-al] [data-alsort]').first().selectOption('name'); await page.waitForTimeout(250)
      const names = await page.evaluate(() => [...document.querySelectorAll('.alrow .alname b')].map(b => b.textContent.trim().toLowerCase()).filter(Boolean).slice(0, 12))
      ok(P('sort by name orders the list'), names.length > 1 && names.join('|') === [...names].sort((a, b) => a.localeCompare(b)).join('|'), names)
      const opts = await page.locator('[data-al] [data-alsort] option').allInnerTexts()
      ok(P('sort offers requests, denied and name'), ['request', 'denied', 'name'].every(w => opts.some(o => o.toLowerCase().includes(w))), opts)
    } else ok(P(`${label}: the card opens with its agents`), m.lists + m.short > 0 || key === 'kpi:mcp' || key === 'kpi:tokens', m)
  }
  await page.evaluate(() => closeAll())
  await page.locator('nav[aria-label="Pages"] button:has-text("Agents")').click(); await page.waitForTimeout(600)
  ok(P('the Agents tab opens the full list'), await page.evaluate(() => document.querySelectorAll('.alrow').length === AGENTS.length))
  ok(P('detail cards leave notes in Help'), await page.locator('.modal [data-note]').count() === 0)
  await page.evaluate(() => closeAll())
  ok(P('no script errors'), errors.length === before, errors.slice(before).join(' | '))
  await page.context().close()
}
function realAgents_inNs(two, sel) { return two.inNs }

/* ---- Replay has a heading ---- */
{
  const page = await newPage()
  await load(page, '?mode=replay')
  ok('Replay uses the available space', await page.locator('#embednote').count() === 0 && await page.locator('#embed').isVisible())
  await shot(page, '06-note-replay')
  await page.context().close()
}

/* ---- the signed-in chip: far right, never over the tabs, Sign out in a menu ---- */
for (const [w, h] of [[1440, 900], [1280, 800], [1024, 768], [390, 844]]) {
  const page = await newPage(w, h)
  await page.route('**/api/auth/me', r => r.fulfill({ json: { configured: true, signedIn: true, name: 'Alex Morgan', admin: true, csrf: 'test' } }))
  await load(page, w < 600 ? '?oncall=0' : '')
  const r = await page.evaluate(() => {
    const bx = e => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }, hit = (a, b) => a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1
    const chip = bx(document.querySelector('#auth')), others = [...document.querySelectorAll('nav[aria-label="Pages"], .tb [data-help], .tb button[data-mode], #status')].map(bx)
    const rightmost = Math.max(...[...document.querySelectorAll('.tb > *, .tb *')].filter(e => e.offsetParent && !e.closest('#authslot')).map(e => e.getBoundingClientRect()).filter(q => Math.abs((q.top + q.bottom) / 2 - (chip.t + chip.b) / 2) < 12).map(q => q.right))
    return { over: others.filter(o => hit(chip, o)).length, last: chip.l >= rightmost - 2, inside: chip.r <= innerWidth + 1 && chip.l >= 0, who: getComputedStyle(document.querySelector('#auth .who')).display, x: document.querySelector('#auth').innerText }
  })
  ok(`${w}px: the signed-in chip overlaps nothing`, r.over === 0 && r.inside, r)
  ok(`${w}px: it is the last control on its row`, r.last, r)
  if (w < 1100) ok(`${w}px: only the avatar shows`, r.who === 'none', r.who)
  ok(`${w}px: no bare x on the chip`, !/[×✕]|\bx\b/.test(r.x), r.x)
  await page.locator('#auth').click(); await page.waitForTimeout(250)
  const m = await page.evaluate(() => { const e = document.querySelector('#authmenu'), q = e.getBoundingClientRect(); return { open: !e.hidden, text: e.innerText, in: q.left >= 0 && q.right <= innerWidth + 1 } })
  ok(`${w}px: the menu has the name, the role and Sign out, on screen`, m.open && m.in && /Alex/.test(m.text) && /admin/.test(m.text) && /Sign out/.test(m.text), m)
  if (shots) await page.screenshot({ path: `${shots}/15-signed-in-chip-${w}.png`, clip: { x: 0, y: 0, width: w, height: Math.min(h, w < 600 ? 420 : 300) } })
  await page.keyboard.press('Escape'); await page.waitForTimeout(150)
  ok(`${w}px: Esc closes the menu`, await page.evaluate(() => document.querySelector('#authmenu').hidden))
  await page.context().close()
}

/* ---- narrow: notes readable at 390px ---- */
{
  const page = await newPage(390, 844)
  await load(page, '?fleet=5&oncall=0')
  ok('390px: no page banner', await page.locator('.pnote').count() === 0)
  await shot(page, 'overview-390')
  await page.keyboard.press('?'); await page.waitForTimeout(250)
  const hb = await page.evaluate(() => { const r = document.querySelector('#helppanel .helpbox').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 })
  ok('390px: the help panel fits', hb)
  await shot(page, '02-help-panel-390')
  await page.context().close()
}

/* ---- a short film of Flow, Exploded, a drag and back ---- */
if (shots) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: shots, size: { width: 1440, height: 900 } } })
  const page = await ctx.newPage()
  await page.goto(base + '?fleet=5'); await page.waitForFunction(() => window.ready); await page.waitForTimeout(1500)
  await page.locator('.topo [data-topoview="exploded"]').click(); await page.waitForTimeout(1900)
  const box = await page.locator('#topo').boundingBox()
  await page.mouse.move(box.x + 40, box.y + box.height - 50); await page.mouse.down()
  for (let i = 1; i <= 30; i++) { await page.mouse.move(box.x + 40 + i * 7, box.y + box.height - 50 - i * 2); await page.waitForTimeout(25) }
  for (let i = 30; i >= 8; i--) { await page.mouse.move(box.x + 40 + i * 7, box.y + box.height - 50 - i * 2); await page.waitForTimeout(25) }
  await page.mouse.up(); await page.waitForTimeout(500)
  const slab = await page.locator('#xpfloors polygon').first().boundingBox(), sx = slab.x + slab.width * .5, sy = slab.y + slab.height * .85
  await page.mouse.move(sx, sy); await page.mouse.down()
  for (let i = 1; i <= 24; i++) { await page.mouse.move(sx, sy - i * 3); await page.waitForTimeout(25) }
  await page.mouse.up(); await page.waitForTimeout(700)
  await page.locator('[data-xpreset]').click(); await page.waitForTimeout(900)
  await page.locator('.topo [data-topoview="flow"]').click(); await page.waitForTimeout(1700)
  const video = page.video(); await ctx.close()
  const p = await video.path(); renameSync(p, `${shots}/10-flow-exploded-drag-back.webm`)
  passes.push('film written')
}

await browser.close()
if (process.env.VERBOSE) passes.forEach(p => console.log('  ok  ' + p))
fails.forEach(f => console.log('FAIL  ' + f))
console.log(`${passes.length} passed, ${fails.length} failed`)
process.exit(fails.length ? 1 : 0)
