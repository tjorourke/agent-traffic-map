// Direct egress on the map, checked with routes injected into a copy of the Live model: one blocked by
// atenet-egress and one allowed, on reserved hosts and on agents with no real egress so live records cannot collide. It proves the drawing and the cards, not that the server sends such routes.
// Usage: node e2e/egress.mjs <base url> [screenshot dir]
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
const base = process.argv[2], shots = process.argv[3]
const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 } })
await ctx.addInitScript(() => { const u = new URL(location.href); if (u.protocol.startsWith('http') && !u.searchParams.has('history')) { u.searchParams.set('history', '1'); history.replaceState(null, '', u) } }) // Live draws only current traffic; these checks are about the window's lines
const page = await ctx.newPage()
const errs = []; page.on('pageerror', e => errs.push(e.message))
const out = []
const ok = (n, c, x = '') => out.push(`${c ? 'PASS' : 'FAIL'} ${n}${c ? '' : ': ' + x}`)
for (const small of [false, true]) {
  await page.goto(base); await page.waitForFunction(() => window.ready && typeof liveData === 'object' && liveData, null, { timeout: 30000 }); await waitSettled(page, 800)
  const info = await page.evaluate(small => {
    window.loadLive = async () => {}
    const v = JSON.parse(JSON.stringify(liveData)), now = new Date().toISOString()
    if (small) { const keep = new Set(v.agents.filter(a => /-(good|bad)$/.test(a.id) || v.routes.some(r => r.agent === a.id)).slice(0, 12).map(a => a.id)); for (const n of ['openroute-bad', 'openroute-good']) keep.add(n); v.agents = v.agents.filter(a => keep.has(a.id)); v.routes = v.routes.filter(r => keep.has(r.agent)); v.events = v.events.filter(e => keep.has(e.agent)) }
    const bad = v.agents.find(a => a.id === 'openroute-bad')?.id || v.agents[0].id, good = v.agents.find(a => a.id === 'openroute-good')?.id || v.agents[1].id
    const before = { bypass: v.routes.filter(r => r.bypass).reduce((n, r) => n + r.calls, 0) }
    v.routes.push({ agent: bad, to: 'egress-192.0.2.7', kind: 'egress', item: '192.0.2.7', calls: 3, via: [], denied: { at: 'egress', policy: 'atenet-egress' }, last: now })
    v.routes.push({ agent: good, to: 'egress-example.net', kind: 'egress', item: 'example.net', calls: 2, via: [], last: now })
    v.events.unshift({ ts: now, agent: bad, title: 'Egress to 192.0.2.7 blocked', detail: 'atenet-egress', kind: 1, to: 'egress-192.0.2.7', item: '192.0.2.7' }, { ts: now, agent: good, title: 'Egress to example.net', detail: 'allowed', kind: 0, to: 'egress-example.net', item: 'example.net' })
    redraw(liveModel(v))
    return { bad, good, before, lod: lodOn(), agents: AGENTS.length }
  }, small)
  await waitSettled(page, 700)
  const P = s => `${small ? 'lines' : 'grouped'} (${info.agents} agents): ${s}`
  const s = await page.evaluate(() => ({
    self: selfCheck(), pill: [...document.querySelectorAll('#topo g.linepill')].map(g => g.textContent.trim()), legend: document.querySelector('.topo').innerText.slice(0, 300),
    bypassNow: callsOf(ROUTES.filter(r => r.bypass)), types: [DEST['egress-192.0.2.7']?.type, DEST['egress-example.net']?.type, DEST['egress-192.0.2.7']?.sub, DEST['egress-example.net']?.sub],
    nodes: [...document.querySelectorAll('#topo [data-open^="egress:"]')].map(g => g.textContent.replace(/\s+/g, ' ').trim()),
    red: [...document.querySelectorAll('#topo path.ln, #topo path.trunk')].filter(p => /--red/.test(p.getAttribute('style')) && p.getAttribute('stroke-dasharray')).length,
    muted: [...document.querySelectorAll('#topo path.ln, #topo path.trunk')].filter(p => /--muted/.test(p.getAttribute('style')) && p.getAttribute('stroke-dasharray')).length,
    deniedEgress: callsOf(deniedAt('egress')), kpi: document.querySelector('[data-open="kpi:denied"] .kv').textContent,
  }))
  ok(P('selfCheck'), !s.self.failed.length, s.self.failed.join(' | '))
  ok(P('egress blocked pill'), s.pill.some(t => { const m = /^egress blocked · .* · (\d+) requests$/.exec(t); return m && +m[1] >= 3 }), s.pill.join(' | '))
  ok(P('no pill or label calls egress a bypass'), !s.pill.some(t => /bypass/.test(t) && /192\.0\.2\.7|example/.test(t)))
  ok(P('legend entry'), /egress blocked/.test(s.legend), s.legend)
  ok(P('bypass count unchanged'), s.bypassNow === info.before.bypass, `${s.bypassNow} vs ${info.before.bypass}`)
  ok(P('destination types and subs'), s.types[0] === 'egress' && s.types[1] === 'egress' && s.types[2] === 'blocked by atenet-egress' && s.types[3] === 'allowed by atenet-egress', s.types.join(','))
  ok(P('destination boxes tagged NET'), s.nodes.length >= 1 && s.nodes.every(t => /NET/.test(t)), s.nodes.join(' | '))
  ok(P('a red dashed line and a muted dashed line'), s.red >= 1 && s.muted >= 1, `${s.red} red, ${s.muted} muted`)
  ok(P('blocked egress counted under egress'), s.deniedEgress >= 3, String(s.deniedEgress))
  if (shots) await page.screenshot({ path: `${shots}/egress-${small ? 'lines' : 'grouped'}.png` })
  const modal = async key => { await page.evaluate(k => { closeAll(); openModal(k, null) }, key); await waitSettled(page, 500); return page.evaluate(() => stack.length ? stack[stack.length - 1].el.querySelector('.modal').innerText : '') }
  let t = await modal(`edge:${encodeURIComponent(info.bad)}:${encodeURIComponent('egress-192.0.2.7')}:direct`)
  ok(P('blocked path card'), /blocked by atenet-egress: no EgressPolicy grants this destination/.test(t) && t.includes(info.bad) && /192\.0\.2\.7/.test(t) && /Last seen/i.test(t) && !/went round agentgateway|undefined|NaN/.test(t), t.slice(0, 300))
  if (shots && small) await page.screenshot({ path: `${shots}/egress-card.png` })
  t = await modal(`edge:${encodeURIComponent(info.good)}:${encodeURIComponent('egress-example.net')}:direct`)
  ok(P('allowed path card'), /allowed by atenet-egress/.test(t) && !/undefined|NaN/.test(t), t.slice(0, 300))
  await page.evaluate(() => { closeAll(); setContext(null) }); await waitSettled(page, 400); t = await modal('egress:egress-192.0.2.7')
  ok(P('destination card'), /atenet-egress blocked 3 requests/.test(t) && /not a gateway bypass/.test(t), t.slice(0, 300))
  t = await modal('paths:egress:')
  ok(P('paths list for the pill'), /Egress blocked/.test(t), t.slice(0, 200))
  t = await modal('agent:' + info.bad)
  ok(P('agent card shows the egress'), /192\.0\.2\.7/.test(t) && !/undefined|NaN/.test(t), t.slice(0, 200))
  if (shots && small) await page.screenshot({ path: `${shots}/egress-agent.png` })
  t = await modal('event:0')
  ok(P('blocked event card'), /atenet-egress/.test(t) && !/undefined|NaN/.test(t), t.slice(0, 200))
  await page.evaluate(() => closeAll())
}
ok('no page errors', !errs.length, errs.slice(0, 3).join(' | '))
const failed = out.filter(l => l.startsWith('FAIL'))
for (const l of failed) console.log(l)
console.log(`${out.length - failed.length} passed, ${failed.length} failed`)
await b.close()
process.exit(failed.length ? 1 : 0)
