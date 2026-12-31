// Browser checks for stage 3: the Topology by agent or by namespace (open in place, remembered), the filter
// drawing only the filtered agents, the trail of levels on every card and page, Fix it, the removed Present
// story, and the gateway key as a note.
// Usage: node e2e/stage3.mjs <base url> [screenshot dir] [--apply]   (VERBOSE=1 prints the passes too)
//   --apply  the live proof, on the real cluster: as a signed-in admin (a session cookie signed with the
//            server's key, read from the cluster and never printed) apply the kagent fix to bypass-bad from
//            the panel, run its test request, undo it; harden the open route with the command the panel
//            shows, Check again, unharden; grant a DNS name in the sample EgressPolicy from the panel, undo.
//            Everything is put back, and the specs are compared with the start.
//   --proof-only  with --apply: skip the read-only checks and run the proof alone.
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright')
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { renameSync, readdirSync, mkdirSync } from 'node:fs'
const args = process.argv.slice(2).filter(a => !a.startsWith('--'))
const APPLY = process.argv.includes('--apply')
const base = (args[0] || 'http://localhost:5173/').replace(/\/?$/, '/')
const shots = args[1] || ''
const NS = 'agw-antipatterns'
const fails = [], passes = [], info = []
const ok = (name, cond, extra = '') => { (cond ? passes : fails).push(name + (cond || !extra ? '' : `: ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`)); return !!cond }
const say = m => console.log(`${new Date().toISOString().slice(11, 19)}  ${m}`)
const browser = await chromium.launch()
const errors = []
const newPage = async (w = +(process.env.WIDTH || 1440), h = +(process.env.HEIGHT || 900), opts = {}) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...opts })
  await ctx.addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
  const page = await ctx.newPage()
  page.on('pageerror', e => errors.push(e.message))
  return page
}
const load = async (page, q = '') => { await page.goto(base + q); await page.waitForFunction(() => window.ready, null, { timeout: 60000 }); await page.waitForTimeout(1500) }
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }) }
const wait = (page, ms) => page.waitForTimeout(ms)
const topo = page => page.evaluate(() => { const t = document.getElementById('topo'), sc = document.querySelector('.toposcroll'); return { mode: t.dataset.mode, boxes: t.querySelectorAll('[data-open^="agent:"]').length, ns: t.querySelectorAll('.nsnode').length, open: [...t.querySelectorAll('.nsnode.open')].map(e => e.dataset.ns), ingroup: t.querySelectorAll('.ingroup').length, lines: t.querySelectorAll('path.ln[data-a]').length, agents: AGENTS.length, sh: sc.scrollHeight, ch: sc.clientHeight, note: document.getElementById('lodnote')?.textContent || '' } })
const trail = page => page.evaluate(() => { const l = [...document.querySelectorAll('.layer:last-child .lvcrumbs.incard')].pop(); return l ? l.innerText.replace(/\s+/g, ' ').trim() : '' })
const pageTrail = page => page.evaluate(() => document.querySelector('.pagecrumbs')?.innerText.replace(/\s+/g, ' ').trim() || '')
const openKey = async (page, key) => { await page.evaluate(k => { closeAll(); openModal(k, null) }, key); await wait(page, 700) }

for (const mode of process.argv.includes('--proof-only') ? [] : ['simulated', 'live']) {
  const P = s => `${mode}: ${s}`
  const page = await newPage()
  await page.addInitScript(() => { if (!sessionStorage.getItem('s3')) { sessionStorage.setItem('s3', '1'); try { localStorage.removeItem('afv5.topo') } catch { /* blocked */ } } })
  await load(page, mode === 'live' ? '' : '?fleet=50')
  say(`${mode}: page up`)

  /* ---- item 5: Present story is gone ---- */
  ok(P('no Present story button'), await page.locator('[data-fx="present"], #fxstory').count() === 0)
  await page.keyboard.press('s'); await wait(page, 400)
  ok(P('the s key opens nothing'), await page.locator('.layer, #fxstory').count() === 0)
  await page.keyboard.press('?'); await wait(page, 300)
  const help = await page.locator('#helppanel').innerText()
  ok(P('help does not mention Present story, and explains Fix it, the trail and Agents / Namespaces'), !/Present story/.test(help) && /Fix it/.test(help) && /The trail on every card/.test(help) && /Agents \/ Namespaces/.test(help))
  ok(P('help has no em-dash'), !help.includes('\u2014'))
  await page.keyboard.press('Escape'); await wait(page, 200)
  await page.click('[data-fx="open"]'); await page.click('[data-fx="tool:keys"]'); await wait(page, 300)
  ok(P('Shortcuts lists no Present story'), !/Present story/.test(await page.locator('#fxbody').innerText()))
  await page.click('#fx [data-fx="close"]'); await wait(page, 200)

  /* ---- item 1: agents by default, namespaces by choice ---- */
  let t = await topo(page)
  ok(P('the Topology draws every agent by default, no namespace boxes'), t.mode === 'agents' && t.boxes === t.agents && t.ns === 0, t)
  if (t.agents > 12) ok(P('a long list of agents scrolls inside the panel'), t.sh > t.ch + 20 && /scroll for more/.test(t.note), t)
  if (t.sh > t.ch + 20) {
    const box = await page.locator('.toposcroll').boundingBox()
    await page.mouse.move(box.x + 120, box.y + 300); await page.mouse.wheel(0, 400); await wait(page, 300)
    ok(P('the wheel scrolls the Topology'), await page.evaluate(() => document.querySelector('.toposcroll').scrollTop) > 100)
    await page.evaluate(() => { document.querySelector('.toposcroll').scrollTop = 0 })
  }
  await page.mouse.move(700, 20); await wait(page, 400)
  await shot(page, `01-topology-agents-${mode}`)
  await page.click('[data-topogroup="ns"]'); await wait(page, 500)
  t = await topo(page)
  const nsCount = await page.evaluate(() => new Set(AGENTS.map(a => a.namespace)).size)
  ok(P('Namespaces draws one box per namespace'), t.mode === 'ns' && t.ns >= Math.min(nsCount, 2) && t.boxes === 0, t)
  ok(P('the address says the Topology is by namespace'), /topo=ns/.test(page.url()))
  await shot(page, `01-topology-namespaces-${mode}`)
  const two = await page.evaluate(() => lodGroups.filter(g => !g.more).sort((a, b) => b.calls - a.calls).slice(0, 2).map(g => ({ ns: g.ns, n: g.agents.length })))
  const first = mode === 'live' && await page.locator(`.nsnode[data-ns="${NS}"]`).count() ? { ns: NS, n: await page.evaluate(n => AGENTS.filter(a => a.namespace === n).length, NS) } : two[0]
  const second = two.find(g => g.ns !== first.ns)
  await page.click(`.nsnode[data-ns="${first.ns}"]`); await wait(page, 500)
  t = await topo(page)
  ok(P(`a namespace opens in place and shows its agents (${first.ns})`), t.open.join() === first.ns && t.ingroup === Math.min(first.n, 40), t)
  const inLines = await page.evaluate(ns => { const ids = new Set(AGENTS.filter(a => a.namespace === ns).map(a => a.id)); return { lines: [...document.querySelectorAll('#topo path.ln[data-a]')].filter(e => ids.has(e.dataset.a)).length, withTraffic: [...ids].filter(id => routesOf(id).length).length, hits: [...document.querySelectorAll('#topo .lnhit[data-open^="edge:"]')].filter(e => ids.has(decodeURIComponent(e.dataset.open.split(':')[1]))).length } }, first.ns)
  ok(P('the agents inside the open namespace have their own lines'), inLines.lines >= inLines.withTraffic && (inLines.withTraffic === 0 || inLines.hits > 0), inLines)
  ok(P('aria-expanded follows'), await page.locator(`.nsnode[data-ns="${first.ns}"]`).getAttribute('aria-expanded') === 'true')
  if (second) {
    await page.click(`.nsnode[data-ns="${second.ns}"]`); await wait(page, 500)
    t = await topo(page)
    ok(P('several namespaces can be open at once'), t.open.length === 2 && t.ingroup === Math.min(first.n, 40) + Math.min(second.n, 40), t)
  }
  await shot(page, `01-topology-namespace-open-${mode}`)
  // A line inside an open namespace opens its path card.
  if (inLines.hits) {
    const key = await page.evaluate(ns => { const ids = new Set(AGENTS.filter(a => a.namespace === ns).map(a => a.id)); const e = [...document.querySelectorAll('#topo .lnhit[data-open^="edge:"]:not(.wide)')].find(e => ids.has(decodeURIComponent(e.dataset.open.split(':')[1]))); e.dispatchEvent(new MouseEvent('click', { bubbles: true })); return e.dataset.open }, first.ns)
    await wait(page, 800)
    ok(P('a line inside an open namespace opens its path'), await page.evaluate(k => stack.length === 1 && stack[0].key === k, key), key)
    ok(P('the path card has the trail fleet, namespace, agent, path'), /^FLEET .* › NAMESPACE .* › AGENT .* › PATH /.test(await trail(page)), await trail(page))
    await page.evaluate(() => { closeAll(); setContext(null) }); await wait(page, 900)
  }
  // Remembered: a reload keeps the mode and the open boxes.
  await page.goto(base + (mode === 'live' ? '' : '?fleet=50')); await page.waitForFunction(() => window.ready); await wait(page, 1500)
  t = await topo(page)
  ok(P('the choice and the open namespaces are remembered after a reload'), t.mode === 'ns' && t.open.includes(first.ns), t)
  await page.click('[data-topoexpand="none"], [data-topoexpand="all"]'); await wait(page, 500)
  const all1 = await topo(page)
  await page.click('[data-topoexpand]'); await wait(page, 500)
  const all2 = await topo(page)
  const [opened, shut] = all1.open.length > all2.open.length ? [all1, all2] : [all2, all1]
  ok(P('Expand all opens every namespace and Collapse all shuts them'), opened.open.length === opened.ns && shut.open.length === 0 && shut.ingroup === 0, { opened: opened.open, shut: shut.open })
  if ((await topo(page)).open.length === 0) await page.click('[data-topoexpand="all"]')
  await wait(page, 500); await shot(page, `01-topology-expand-all-${mode}`)
  // An agent inside an open namespace: one click filters to it, and the Open pill opens it.
  const inside = await page.evaluate(() => document.querySelector('#topo .ingroup')?.dataset.open.slice(6))
  if (ok(P('an agent box exists inside an open namespace'), !!inside)) {
    await page.evaluate(() => document.querySelector('#topo .ingroup').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })))
    await wait(page, mode === 'live' ? 3000 : 900)
    t = await topo(page)
    ok(P('clicking it draws that agent alone, never the namespace boxes'), t.mode === 'filter' && t.boxes === 1 && t.ns === 0, t)
    ok(P('its Open pill is on the canvas'), await page.locator('#topo .openpill').count() === 1)
    await page.evaluate(() => document.querySelector('#topo .openpill').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await wait(page, 800)
    ok(P('and opens its card'), await page.evaluate(id => stack.length === 1 && stack[0].key === 'agent:' + id, inside))
    ok(P('the agent card has the trail fleet, namespace, agent'), /^FLEET .* › NAMESPACE .* › AGENT /.test(await trail(page)), await trail(page))
    await page.evaluate(() => { closeAll(); setContext(null) }); await wait(page, mode === 'live' ? 2500 : 900)
  }
  await page.click('[data-topoexpand="none"]').catch(() => {}); await page.click('[data-topogroup="agents"]'); await wait(page, 500)
  ok(P('back to one box per agent'), (await topo(page)).mode === 'agents')

  /* ---- item 4: a filter draws the filtered agents only ---- */
  const quiet = await page.evaluate(() => (AGENTS.find(a => a.id !== 'not-an-agent' && !a.calls) || AGENTS[AGENTS.length - 1]).id)
  await page.evaluate(() => { TG.grouped = true; tgSave() })
  await load(page, (mode === 'live' ? '?' : '?fleet=50&') + `heat=1&incident=1&ctx=${encodeURIComponent(quiet)}&topo=ns`)
  await wait(page, 1200)
  t = await topo(page)
  ok(P(`with ctx=${quiet} and the Topology by namespace, only that agent is drawn`), t.mode === 'filter' && t.boxes === 1 && t.ns === 0, t)
  const f = await page.evaluate(id => ({ routes: ROUTES.length, mine: ROUTES.every(r => r.agent === id), events: EVENTS.every(e => e[1] === id), nEvents: EVENTS.length, idle: document.querySelector('[data-ctxidle]')?.textContent || '', idleNote: document.getElementById('topoidle')?.textContent || '', kpi: document.querySelector('[data-open="kpi:requests"] .kv')?.innerText.replace(/\s+/g, ' ') || '', check: window.selfCheck().failed, feed: document.querySelector('.events')?.innerText.replace(/\s+/g, ' ').slice(0, 160) || '' }), quiet)
  ok(P('every figure, route and event is that agent'), f.mine && f.events && f.check.length === 0, f)
  if (f.routes === 0) ok(P('an agent with no traffic says so by the chip, under its box and in the events'), /no requests in the/.test(f.idle) && /made no request/.test(f.idleNote) && /No events for|0 ·/.test(f.feed) && /\b0\b/.test(f.kpi), f)
  ok(P('the page trail reads fleet, namespace, agent'), /^FLEET All agents \(\d+\) › NAMESPACE .+ › AGENT /.test(await pageTrail(page)), await pageTrail(page))
  await shot(page, `04-filter-one-agent-${mode}`)
  // One level up: the namespace.
  const nsOf = await page.evaluate(id => A[id].namespace, quiet)
  await page.click('.pagecrumbs [data-lvp^="ns:"]'); await wait(page, mode === 'live' ? 3000 : 1000)
  t = await topo(page)
  const nsSize = await page.evaluate(n => AGENTS.filter(a => a.namespace === n).length, nsOf)
  ok(P('the namespace level draws that namespace\'s agents one by one'), t.mode === 'filter' && t.boxes === nsSize && t.ns === 0, { ...t, nsSize })
  ok(P('and the address carries it'), new URL(page.url()).searchParams.get('ags') === 'ns:' + nsOf && !new URL(page.url()).searchParams.get('ctx'), page.url())
  await shot(page, `04-filter-namespace-${mode}`)
  const link = page.url()
  await page.goto(link); await page.waitForFunction(() => window.ready); await wait(page, 1500)
  t = await topo(page)
  ok(P('the link opens the same level'), t.mode === 'filter' && t.boxes === nsSize, t)
  await page.click('.pagecrumbs [data-lvp="fleet"]'); await wait(page, 1000)
  await page.evaluate(() => { TG.grouped = false; TG.open.clear(); tgSave(); repaintTopo() }); await wait(page, 400)
  t = await topo(page)
  ok(P('the fleet level is everyone again'), t.mode === 'agents' && t.boxes === t.agents, t)

  /* ---- item 3: the trail on every card, one click back up, and in the address ---- */
  const keys = await page.evaluate(() => {
    const ev = EVENTS.findIndex(e => A[e[1]]), s = SERVERS.find(x => (D.tools[x] || []).length), llm = ROUTES.find(isLLM), g = D.gateways[0], pol = g?.policies?.[0]?.name
    const who = Object.keys(FIXES).find(k => A[k] && FIXES[k].length)
    return { agent: AGENTS.find(a => a.id !== 'not-an-agent').id, event: ev, server: s, tool: s && D.tools[s][0], model: llm?.item, gw: g?.id, pol, who }
  })
  const expect = [
    ['agent:' + keys.agent, /^FLEET All agents › NAMESPACE \S+ › AGENT /],
    keys.event >= 0 && ['event:' + keys.event, /^FLEET All agents › NAMESPACE \S+ › AGENT .+ › REQUEST /],
    keys.gw && ['gateway:' + keys.gw, /^FLEET All agents › GATEWAY /],
    keys.gw && keys.pol && [`policy:${keys.gw}:${keys.pol}`, /^FLEET All agents › GATEWAY .+ › POLICY /],
    ['kpi:mcp', /^FLEET All agents › MCP /],
    keys.server && ['mcp:' + keys.server, /^FLEET All agents › MCP MCP servers › MCP SERVER /],
    keys.server && keys.tool && [`tool:${keys.server}:${keys.tool}`, /^FLEET All agents › MCP MCP servers › MCP SERVER .+ › TOOL /],
    ['llm:all', /^FLEET All agents › LLM All providers$/],
    keys.model && ['model:' + keys.model, /^FLEET All agents › LLM All providers › MODEL /],
    keys.who && [`fix:${keys.who}:0`, /^ADVISOR All advisories › CATEGORY .+ › NAMESPACE \S+ › AGENT .+ › EVIDENCE AND FIX /],
  ].filter(Boolean)
  for (let [key, re] of expect) {
    if (key.startsWith('fix:')) {
      // The Advisor's cards are read with no agent filter on.
      await page.evaluate(() => { closeAll(); setContext(null) }); await wait(page, mode === 'live' ? 3000 : 800)
      const who = await page.evaluate(() => Object.keys(FIXES).find(k => A[k] && FIXES[k].length))
      if (!who) { info.push(P('no agent has an advisory, so the Advisor trail was not checked')); continue }
      key = `fix:${who}:0`
    }
    await openKey(page, key)
    const tr = await trail(page)
    ok(P(`trail on ${key.split(':')[0]}${key === 'llm:all' || key === 'kpi:mcp' ? ' (top)' : ''}`), re.test(tr), `${key}: ${tr}`)
  }
  await page.evaluate(() => { closeAll(); setContext(null) }); await wait(page, mode === 'live' ? 2500 : 800)
  // Down three levels, then up by the trail.
  if (keys.server && keys.tool) {
    await page.evaluate(() => openModal('kpi:mcp', null)); await wait(page, 600)
    await page.evaluate(k => openModal('mcp:' + k, null), keys.server); await wait(page, 600)
    await page.evaluate(k => openModal(`tool:${k.server}:${k.tool}`, null), keys); await wait(page, 900)
    ok(P('three cards deep, the trail has every level'), /MCP .* › MCP SERVER .* › TOOL /.test(await trail(page)) && await page.evaluate(() => stack.length) === 3, await trail(page))
    ok(P('the address carries the levels'), (new URL(page.url()).searchParams.get('open') || '').split('|').length === 3, page.url())
    if (mode === 'simulated') await shot(page, '03-trail-mcp-tool')
    const deep = page.url()
    await page.locator('.layer:last-child .lvcrumbs [data-lv]').nth(1).click(); await wait(page, 900)
    ok(P('one click on a level goes back up to it'), await page.evaluate(() => stack.length === 1 && stack[0].key === 'kpi:mcp'))
    await page.locator('.layer:last-child .lvcrumbs [data-lv="0"]').click(); await wait(page, 700)
    ok(P('and the fleet level closes the cards'), await page.evaluate(() => stack.length) === 0)
    await page.goto(deep); await page.waitForFunction(() => window.ready); await wait(page, 2500)
    ok(P('a copied link opens the same three levels'), await page.evaluate(() => stack.map(s => s.key.split(':')[0]).join()) === 'kpi,mcp,tool', await page.evaluate(() => stack.map(s => s.key).join()))
    await page.evaluate(() => closeAll()); await wait(page, 500)
  }
  // Advisor: all advisories, category, namespace, then the agents.
  await page.evaluate(() => go('advisor')); await wait(page, 800)
  ok(P('the Advisor starts at all advisories'), /^ADVISOR All advisories$/.test(await pageTrail(page)), await pageTrail(page))
  const adv = await page.evaluate(() => { const l = advisories().filter(x => x.who !== 'wide' && A[x.who]); return l.length ? { kind: l[0].kind, ns: A[l[0].who].namespace, n: l.filter(x => x.kind === l[0].kind && A[x.who].namespace === A[l[0].who].namespace).length } : null })
  if (adv) {
    await page.click(`[data-advtype="${adv.kind}"]`); await wait(page, 400)
    await page.selectOption('[data-advns]', adv.ns); await wait(page, 500)
    ok(P('category then namespace narrows it, and the trail says so'), new RegExp(`^ADVISOR All advisories › CATEGORY ${adv.kind} › NAMESPACE ${adv.ns}$`).test(await pageTrail(page)) && +(await page.locator('#advcount').getAttribute('data-n')) === adv.n, await pageTrail(page))
    ok(P('the address carries the category and the namespace'), /#advisor\?.*type=/.test(page.url()) && page.url().includes('ns=' + encodeURIComponent(adv.ns)), page.url())
    await shot(page, `03-advisor-levels-${mode}`)
    await page.click('.pagecrumbs [data-advlv="kind"]'); await wait(page, 400)
    ok(P('one click back to the category'), new RegExp(`CATEGORY ${adv.kind}$`).test(await pageTrail(page)))
    await page.click('.pagecrumbs [data-advlv="all"]'); await wait(page, 400)
    ok(P('and to all advisories'), /^ADVISOR All advisories$/.test(await pageTrail(page)))
  }

  /* ---- item 2: Fix it opens from the Advisor, a badge and a namespace box ---- */
  await page.click('.advbar [data-fixit="start"]'); await wait(page, 500)
  ok(P('Fix it opens from the Advisor at step 1'), await page.locator('#fixit [role=dialog]').isVisible() && /Pick a namespace/.test(await page.locator('#fixit .fix-steps li.on').innerText()))
  const nsRows = await page.locator('#fixit [data-fixns]').count()
  ok(P('step 1 lists the namespaces with their issue counts'), nsRows >= 1 && /issue|no issues/.test(await page.locator('#fixit .fix-list').innerText()))
  await shot(page, `02-fixit-step1-${mode}`)
  const bad = await page.evaluate(() => fixNamespaces().find(g => g.issues)?.ns)
  if (ok(P('some namespace has issues to fix'), !!bad)) {
    await page.click(`#fixit [data-fixns="${bad}"]`); await wait(page, 400)
    const step2 = await page.locator('#fixit .fix-main').innerText()
    ok(P('step 2 shows each agent\'s issues with evidence and why it is a problem'), /Evidence:/.test(step2) && /Why this is a problem:/.test(step2) && await page.locator('#fixit [data-fixagent]:not([disabled])').count() >= 1)
    ok(P('the address carries the step and namespace'), new URL(page.url()).searchParams.get('fixit')?.startsWith('2~' + bad), page.url())
    await shot(page, `02-fixit-step2-${mode}`)
    await page.locator('#fixit [data-fixagent]:not([disabled])').first().check(); await wait(page, 200)
    await page.click('#fixit [data-fixnext]'); await wait(page, mode === 'live' ? 3500 : 500)
    const step3 = await page.locator('#fixit .fix-main').innerText()
    ok(P('step 3 labels where each change goes'), /\(a\) kagent config/.test(step3) && /\(b\) standalone agentgateway/.test(step3) && /\(c\) in-cluster agentgateway policy/.test(step3))
    if (mode === 'simulated') ok(P('Simulated says there is no cluster to change'), /Simulated: the sample has no cluster behind it/.test(step3) || /The Advisor describes this one/.test(step3), step3.slice(0, 300))
    else ok(P('Live builds a change or says why there is none'), /Where it applies:/.test(step3), step3.slice(0, 300))
    ok(P('not signed in: nothing can be applied'), await page.locator('#fixit [data-fixapply]:not([disabled])').count() === 0 && /Not signed in/.test(await page.locator('#fixit .fix-foot').innerText()))
    await page.click('#fixit [data-fixnext]'); await wait(page, 400)
    ok(P('step 4 is Verify'), /Verify/.test(await page.locator('#fixit .fix-steps li.on').innerText()) && await page.locator('#fixit [data-fixrun]').count() >= 1)
    await page.locator('#fixit .fix-crumbs [data-fixstep="1"]').click(); await wait(page, 300)
    ok(P('the panel\'s own trail goes back to step 1'), /Pick a namespace/.test(await page.locator('#fixit .fix-steps li.on').innerText()))
  }
  await page.keyboard.press('Escape'); await wait(page, 300)
  ok(P('Esc closes Fix it and clears it from the address'), await page.locator('#fixit').count() === 0 && !new URL(page.url()).searchParams.get('fixit'))
  await page.evaluate(() => go('overview')); await wait(page, 800)
  const badge = page.locator('.agents .fixbadge').first()
  if (await badge.count()) {
    const id = await badge.getAttribute('data-fixit')
    await badge.click(); await wait(page, mode === 'live' ? 2500 : 500)
    ok(P('a warning badge on an agent opens Fix it for that agent'), await page.locator('#fixit').count() === 1 && await page.evaluate(i => FIX.agents.has(i) || FIX.step === 2, id.slice(6)), id)
    await page.keyboard.press('Escape'); await wait(page, 300)
  } else info.push(P('no agent on screen has a denied or bypass badge, so the badge entry was not exercised'))
  await page.evaluate(() => { TG.grouped = true; tgSave(); repaintTopo() }); await wait(page, 500)
  const nsBadge = page.locator('#topo .nsfix').first()
  if (await nsBadge.count()) {
    const v = await nsBadge.getAttribute('data-fixit')
    await page.evaluate(() => document.querySelector('#topo .nsfix').dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await wait(page, 500)
    ok(P('the badge on a namespace box opens Fix it at that namespace'), await page.evaluate(n => !!FIX.el && FIX.ns === n && FIX.step === 2, v.slice(3)), v)
    ok(P('and does not also open or shut the namespace'), (await topo(page)).open.length === 0)
    await shot(page, `02-fixit-from-namespace-${mode}`)
    await page.keyboard.press('Escape'); await wait(page, 300)
  } else ok(P('a namespace with issues carries a Fix it badge'), false, 'no .nsfix on the canvas')
  await page.evaluate(() => { TG.grouped = false; TG.open.clear(); tgSave() })

  /* ---- 390 wide: the trail and the panel fit ---- */
  if (mode === 'simulated') {
    const phone = await newPage(390, 844)
    await load(phone, '?fleet=5&oncall=0&fixit=1~~')
    const fits = await phone.evaluate(() => { const b = document.querySelector('.fix-box').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1 })
    ok(P('Fix it fits a 390px screen'), fits)
    await shot(phone, '02-fixit-390')
    await phone.context().close()
  }
  ok(P('no script errors'), errors.length === 0, errors.join(' | '))
  await page.context().close()
}

/* ---- item 6 and the plans, over the API (live only) ---- */
const api = async (method, path, body, headers = {}) => { const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json', Origin: new URL(base).origin } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); let json = null; try { json = JSON.parse(text) } catch { /* not JSON */ } return { status: r.status, json, text } }
const v5 = (await api('GET', 'api/v5?range=24h')).json
if (v5?.advisories) {
  const adv = v5.advisories, goods = v5.agents.filter(a => /-good$/.test(a.id) && a.namespace === NS)
  ok('detector: no good twin is warned about a key', goods.length > 0 && !adv.some(a => /-good$/.test(a.who) && a.title === 'Holds a key in its environment'), adv.filter(a => /-good$/.test(a.who) && /key/i.test(a.title)).map(a => [a.who, a.title]))
  const note = adv.filter(a => a.title === 'Shared gateway key')
  ok('detector: a shared gateway key, where one is left, is a finding of the identity checks', note.every(a => a.sev === 3 && a.kind === 'Credentials') && (v5.identityChecks || []).length === 4, note[0])
  ok('detector: a provider or upstream key is still a warning', adv.some(a => a.who === 'secret-bad' && a.title === 'Holds a key in its environment' && a.sev === 2 && /UPSTREAM_PROVIDER_API_KEY/.test(a.before)))
  const plan = async b => (await api('POST', 'api/fixit/plan', { namespace: NS, ...b })).json || {}
  const byp = await plan({ agent: 'bypass-bad', issue: 'bypass' })
  ok('plan (a): bypass-bad is a change to its Agent, with a diff and a passing server-side dry run', byp.where === 'kagent' && byp.object?.kind === 'Agent' && /^-\s+name: direct-mock$/m.test(byp.diff || '') && /^\+\s+name: gateway-mock$/m.test(byp.diff || '') && byp.dryRun?.passed === true && !!byp.previewToken, { where: byp.where, dry: byp.dryRun, summary: byp.summary })
  const open = await plan({ agent: 'openroute-bad', issue: 'no-tool-rules', target: 'mcp-antipatterns-open' })
  ok('plan (b): the open route is the standalone gateway, with a fragment, a command and no way to write it from here', open.where === 'standalone' && /mcpAuthorization:/.test(open.fragment || '') && /^agentgateway --validate-only /.test(open.command || "") && !open.previewToken && !open.object && open.canCheck, open)
  const cl = await plan({ agent: 'openroute-bad', issue: 'no-rate-limit', target: 'a-route-in-the-cluster' })
  ok('plan (c): a route that is not on a standalone gateway gets OSS and Enterprise policy YAML', cl.where === 'cluster-gateway' && cl.variants?.length === 2 && /kind: AgentgatewayPolicy/.test(cl.variants[0].yaml) && /kind: EnterpriseAgentgatewayPolicy/.test(cl.variants[1].yaml), cl)
  const key = await plan({ agent: 'secret-bad', issue: 'key-env' })
  ok('plan: the key in secret-bad is a change to its Harness, as a kubectl command, with the value never read', key.where === 'kagent' && /Harness agw-antipatterns\/leaky/.test(key.whereLabel || '') && /^kubectl -n agw-antipatterns patch harness leaky /.test(key.command || '') && /<not read>/.test(key.fragment || ''), key)
  const eg = await plan({ agent: 'egress-bad', issue: 'egress', target: '1.1.1.1' })
  ok('plan: a blocked IP address cannot be granted, and the plan says so', eg.egress?.needsName === true && /IP address/.test(eg.summary || ''), eg)
  const refuse = await api('POST', 'api/fixit/apply', { previewToken: byp.previewToken || 'x' })
  ok('apply without a signed-in admin is refused', refuse.status === 401 || refuse.status === 403 || refuse.status === 503, refuse.status + ' ' + refuse.text.slice(0, 100))
  const sys = await api('POST', 'api/fixit/plan', { namespace: 'kube-system', agent: 'x', issue: 'bypass' })
  ok('a plan for a system namespace is refused', sys.status === 403, sys.status)
} else info.push('api/v5 has no advisories here (not a live server), so the detector and plan checks were skipped')

/* ---- the live proof ---- */
if (APPLY) {
  const kubectl = (...a) => execFileSync('kubectl', [...a], { encoding: 'utf8' })
  const spec = (kind, name) => kubectl('-n', NS, 'get', kind, name, '-o', 'jsonpath={.spec}')
  const quick = (...a) => execFileSync('scripts/quick.sh', a, { cwd: new URL('../../', import.meta.url).pathname, encoding: 'utf8' })
  const agent0 = spec('agent', 'bypass-bad'), policy0 = spec('egresspolicy', 'allow-example')
  let hardened = false, applied = false, granted = false
  const video = shots ? { recordVideo: { dir: shots + '/.video', size: { width: 1440, height: 900 } } } : {}
  const page = await newPage(1440, 900, video)
  const ctx = page.context()
  try {
    const raw = process.env.E2E_SESSION_KEY || Buffer.from(kubectl('-n', 'agent-flow-ui', 'get', 'secret', 'agent-flow-ui-auth', '-o', 'jsonpath={.data.AUTH_SESSION_KEY}'), 'base64').toString()
    const k = createHash('sha256').update(raw.trim()).digest(), csrf = randomBytes(16).toString('hex')
    const payload = Buffer.from(JSON.stringify({ sub: 'e2e-test', name: 'E2E Admin (test session)', admin: true, csrf, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
    const u = new URL(base)
    await ctx.addCookies([{ name: 'afui_session', value: payload + '.' + createHmac('sha256', k).update('session.' + payload).digest('base64url'), domain: u.hostname, path: '/', httpOnly: true, secure: u.protocol === 'https:', sameSite: 'Lax' }])
    await load(page, '#advisor'); await wait(page, 1500)
    const who = await page.evaluate(() => fetch('api/auth/me').then(r => r.json()))
    if (!ok('proof: the test session is a signed-in admin', who.signedIn && who.admin)) throw new Error('no admin session; nothing was changed')
    const main = () => page.locator('#fixit .fix-main')
    const plan = id => page.locator(`#fixit .fix-plan[data-issue="${id}"]`).first()
    const see = async (loc, name) => { await loc.scrollIntoViewIfNeeded(); await wait(page, 500); await shot(page, name) }
    // Steps 1 and 2, by hand, as a person would.
    await page.click('.advbar [data-fixit="start"]'); await wait(page, 900); await shot(page, '02-proof-step1-namespaces')
    await page.click(`#fixit [data-fixns="${NS}"]`); await wait(page, 900)
    for (const a of ['bypass-bad', 'openroute-bad', 'egress-bad']) { await page.locator(`#fixit [data-fixagent="${a}"]`).check(); await wait(page, 350) }
    await shot(page, '02-proof-step2-agents')
    await page.click('#fixit [data-fixnext]'); await wait(page, 5000)
    ok('proof: step 3 has a plan for each of the three agents', await plan('bypass').count() === 1 && await page.locator('#fixit .fix-plan[data-issue="no-tool-rules"]').count() === 1 && await plan('egress').count() === 1)

    // Before any change: run bypass-bad once, so there is a "before" to compare the records with.
    const sinceOf = agent => page.evaluate(a => fetch('api/fixit/verify?agent=' + a).then(r => r.json()).then(v => { FIX.verify[a] = v; fixPaint(); return v }), agent)
    const runAgents = async (label, agents) => {
      for (const a of agents) await page.locator(`#fixit [data-fixrun="${a}"]`).click()
      for (let i = 0; i < 130; i++) {
        await wait(page, 5000)
        const st = await page.evaluate(l => Object.fromEntries(l.map(k => [k, !FIX.verify[k] ? 'starting' : FIX.verify[k].error ? 'error: ' + FIX.verify[k].error : FIX.verify[k].running ? FIX.verify[k].phase : 'done'])), agents)
        if (i % 6 === 0) say(`${label}: ${JSON.stringify(st)} (${(i + 1) * 5}s)`)
        if (Object.values(st).every(s => s === 'done' || s.startsWith('error'))) break
      }
    }
    // The records are read from the logs a little after the call: wait until they stop changing.
    const settled = async (label, agent, done) => {
      let v = {}, last = -1, same = 0
      for (let i = 0; i < 24; i++) {
        v = await sinceOf(agent)
        const n = v.since?.records || 0
        same = n === last ? same + 1 : 0; last = n
        if (i % 3 === 0) say(`${label}: records for ${agent}: ${JSON.stringify(v.since || {})}`)
        if (done(v.since || {}) || (n > 0 && same >= 5)) break
        await wait(page, 5000)
      }
      return v
    }
    say('proof: before the fix, running bypass-bad once for a baseline')
    await page.click('#fixit [data-fixnext]'); await wait(page, 800)
    await runAgents('baseline', ['bypass-bad'])
    const base0 = await settled('baseline', 'bypass-bad', s => s.bypass > 0)
    info.push('baseline bypass-bad: ' + JSON.stringify({ steps: base0.steps?.map(s => [s.state, s.status]), since: base0.since }))
    ok('proof (a) before: the records of a run show calls going round agentgateway', base0.since?.bypass > 0, base0.since)
    await wait(page, 1500); await see(page.locator('#fixit [data-verify="bypass-bad"]'), '02-proof-step4-before-fix')
    await page.locator('#fixit .fix-steps [data-fixstep="3"]').click(); await wait(page, 2500)

    // (a) kagent config, applied from the page.
    say('proof (a): bypass-bad, applying the Agent change from the panel')
    await see(plan('bypass'), '02-proof-a-kagent-diff')
    ok('proof (a): the plan is labelled kagent config, shows the diff and a passing dry run', /\(a\) kagent config/.test(await plan('bypass').innerText()) && /Server-side dry run: passed/.test(await plan('bypass').innerText()))
    await plan('bypass').locator('[data-fixapply]').click(); applied = true
    await plan('bypass').locator('.fix-done').waitFor({ timeout: 30000 }); await wait(page, 2500)
    const after = spec('agent', 'bypass-bad')
    ok('proof (a): Apply wrote the Agent: it now names gateway-mock and the server behind the gateway', /"name":"gateway-mock"/.test(after) && !/tools-direct/.test(after) && /Applied by E2E Admin/.test(await plan('bypass').innerText()), after.slice(0, 200))
    ok('proof (a): Check again says the fix is in place', /In place\./.test(await plan('bypass').innerText()), (await plan('bypass').innerText()).slice(-300))
    await see(plan('bypass').locator('.fix-done'), '02-proof-a-kagent-applied')

    // (b) standalone gateway: the command the panel shows, run on this host.
    say('proof (b): openroute-bad, running the command the panel shows on the gateway host')
    const open = page.locator('#fixit .fix-plan[data-issue="no-tool-rules"]').first()
    const cmd = (await open.locator('.fix-cmd').innerText()).trim()
    ok('proof (b): the plan is labelled standalone agentgateway and shows one command', /\(b\) standalone agentgateway/.test(await open.innerText()) && /^agentgateway --validate-only /.test(cmd), cmd)
    await open.locator('[data-fixcheck]').click(); await wait(page, 4000)
    ok('proof (b): before the command, Check again says it is not in place', /Not in place yet\./.test(await open.innerText()), (await open.innerText()).slice(-300))
    await see(open, '02-proof-b-standalone-before')
    info.push('harden: ' + quick('harden', 'mcp-antipatterns-open').trim().split('\n').filter(l => !/cat '/.test(l)).join(' / ')); hardened = true
    let landed = false
    for (let i = 0; i < 12 && !landed; i++) { await wait(page, 5000); await open.locator('[data-fixcheck]').click(); await wait(page, 3500); landed = /In place\./.test(await open.innerText()); say(`proof (b): Check again ${i + 1}: ${landed ? 'in place' : 'not yet'}`) }
    ok('proof (b): after the command, Check again reads the gateway and confirms the fix landed', landed && /mcpAuthorization/.test(await open.innerText()), (await open.innerText()).slice(-300))
    await see(open.locator('.fix-check'), '02-proof-b-standalone-landed')

    // (c) egress: a grant in the EgressPolicy, previewed, applied, checked.
    say('proof (egress): egress-bad, granting a DNS name from the panel')
    ok('proof (egress): the panel says a blocked IP address cannot be granted', /IP address/.test(await plan('egress').innerText()))
    await plan('egress').locator('[data-fixhost]').fill('one.one.one.one')
    await plan('egress').locator('[data-fixpreview]').click(); await wait(page, 4000)
    ok('proof (egress): Preview shows the EgressPolicy diff and a passing dry run', /\+.*one\.one\.one\.one/.test(await plan('egress').innerText()) && /Server-side dry run: passed/.test(await plan('egress').innerText()), (await plan('egress').innerText()).slice(0, 700))
    await see(plan('egress'), '02-proof-egress-diff')
    await plan('egress').locator('[data-fixapply]').click(); granted = true
    await plan('egress').locator('.fix-done').waitFor({ timeout: 30000 }); await wait(page, 4000)
    ok('proof (egress): Apply wrote the EgressPolicy', /one\.one\.one\.one/.test(spec('egresspolicy', 'allow-example')))
    let inPlace = false
    for (let i = 0; i < 6 && !inPlace; i++) { await plan('egress').locator('[data-fixcheck]').click(); await wait(page, 4000); inPlace = /In place\./.test(await plan('egress').innerText()) }
    ok('proof (egress): Check again says the name is granted', inPlace, (await plan('egress').innerText()).slice(-300))
    await see(plan('egress').locator('.fix-done'), '02-proof-egress-applied')

    // Step 4: run bypass-bad again and read the records.
    say('proof: step 4, running bypass-bad and openroute-bad again (kagent rebuilds the sandbox first, a few minutes)')
    await page.click('#fixit [data-fixnext]'); await wait(page, 800)
    await runAgents('verify', ['bypass-bad', 'openroute-bad'])
    const after1 = await settled('verify', 'bypass-bad', () => false)
    const since = after1.since || {}
    const v = await page.evaluate(() => FIX.verify)
    info.push('verify bypass-bad: ' + JSON.stringify({ steps: v['bypass-bad']?.steps?.map(s => [s.state, s.status, s.note]), since, error: v['bypass-bad']?.error }))
    info.push('verify openroute-bad: ' + JSON.stringify({ steps: v['openroute-bad']?.steps?.map(s => [s.state, s.status, s.note]), since: v['openroute-bad']?.since, error: v['openroute-bad']?.error }))
    ok('proof (a) verify: bypass-bad answered its test request after the fix', v['bypass-bad']?.steps?.[0]?.state === 'answered', v['bypass-bad'])
    ok('proof (a) verify: the records of the run after the fix show nothing going round agentgateway', since.records > 0 && since.bypass === 0, since)
    await wait(page, 1500)
    for (let i = 0; i < 8 && !/Cleared/.test(await page.locator('#fixit [data-verify="bypass-bad"]').innerText()); i++) { await page.locator('#fixit [data-verify="bypass-bad"] [data-fixcheck]').first().click(); await wait(page, 3500) }
    ok('proof (a) verify: the issue reads Cleared', /Cleared/.test(await page.locator('#fixit [data-verify="bypass-bad"]').innerText()), (await page.locator('#fixit [data-verify="bypass-bad"]').innerText()).slice(0, 500))
    await see(page.locator('#fixit [data-verify="bypass-bad"]'), '02-proof-step4-verify-bypass')
    for (let i = 0; i < 10 && !/Cleared/.test(await page.locator('#fixit [data-verify="openroute-bad"]').innerText()); i++) { await page.locator('#fixit [data-verify="openroute-bad"] [data-fixcheck]').first().click(); await wait(page, 4000) }
    ok('proof (b) verify: openroute-bad was run again and its route reads Cleared', /Cleared/.test(await page.locator('#fixit [data-verify="openroute-bad"]').innerText()), (await page.locator('#fixit [data-verify="openroute-bad"]').innerText()).slice(-700))
    ok('proof (b) verify: with the tool rules on, the destructive tool is no longer offered to the agent', /delete_all_orders' not found/.test(v['openroute-bad']?.steps?.[0]?.note || ''), v['openroute-bad']?.steps)
    await see(page.locator('#fixit [data-verify="openroute-bad"]'), '02-proof-step4-verify-openroute')

    // Put all three back, so the samples stay bad.
    say('proof: putting all three back')
    await page.locator('#fixit .fix-steps [data-fixstep="3"]').click(); await wait(page, 1500)
    await plan('bypass').locator('[data-fixundo]').click()
    await plan('bypass').locator('.fix-done b').waitFor({ timeout: 30000 }); await wait(page, 2500)
    ok('proof (a): Undo put the Agent back exactly as it was', spec('agent', 'bypass-bad') === agent0); applied = spec('agent', 'bypass-bad') !== agent0
    await see(plan('bypass').locator('.fix-done'), '02-proof-a-kagent-undone')
    await plan('egress').locator('[data-fixundo]').click()
    await plan('egress').locator('.fix-done b').waitFor({ timeout: 30000 }); await wait(page, 2500)
    ok('proof (egress): Undo put the EgressPolicy back exactly as it was', spec('egresspolicy', 'allow-example') === policy0); granted = spec('egresspolicy', 'allow-example') !== policy0
    info.push('unharden: ' + quick('unharden', 'mcp-antipatterns-open').trim().split('\n').filter(l => !/cat '/.test(l)).join(' / ')); hardened = false
    let gone = false
    for (let i = 0; i < 12 && !gone; i++) { await wait(page, 5000); await open.locator('[data-fixcheck]').click(); await wait(page, 3500); gone = /Not in place yet\./.test(await open.innerText()) }
    ok('proof (b): after unharden, Check again says the open route is open again', gone, (await open.innerText()).slice(-300))
    await see(open.locator('.fix-check'), '02-proof-b-standalone-reverted')
    const hist = (await api('GET', `api/fixit/history?namespace=${NS}`)).json?.revisions || []
    ok('proof: the history holds the change and its undo, by name, without the specs', hist.length >= 2 && hist[0].undoOf && hist.every(r => r.previous == null && r.applied == null), hist.slice(0, 2))
  } catch (e) {
    fails.push('proof stopped: ' + e.message.split('\n')[0])
  } finally {
    // Whatever happened, the samples go back to how they were.
    if (hardened) { try { quick('unharden', 'mcp-antipatterns-open'); info.push('cleanup: unhardened the open route') } catch (e) { fails.push('CLEANUP FAILED: the open route is still hardened: ' + e.message.split('\n')[0]) } }
    if (applied && spec('agent', 'bypass-bad') !== agent0) fails.push('CLEANUP NEEDED: Agent bypass-bad is not as it was (undo it from Fix it or run scripts/quick.sh up)')
    if (granted && spec('egresspolicy', 'allow-example') !== policy0) fails.push('CLEANUP NEEDED: EgressPolicy allow-example is not as it was (revert it under Explore, Egress builder, History)')
    await ctx.close()
    if (shots) { try { const d = shots + '/.video', f = readdirSync(d).find(x => x.endsWith('.webm')); if (f) { renameSync(`${d}/${f}`, `${shots}/02-fixit-wizard-proof.webm`); info.push('recording: 02-fixit-wizard-proof.webm') } } catch { /* no recording */ } }
  }
}

await browser.close()
if (process.env.VERBOSE) for (const p of passes) console.log('ok   ' + p)
for (const i of info) console.log('note ' + i)
for (const f of fails) console.log('FAIL ' + f)
console.log(`stage3: ${passes.length} passed, ${fails.length} failed`)
process.exit(fails.length ? 1 : 0)
