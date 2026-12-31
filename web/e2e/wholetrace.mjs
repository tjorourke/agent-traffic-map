// Browser checks for the whole-trace panel (public/v5/wholetrace.js).
// Usage: node e2e/wholetrace.mjs [base url] [screenshot dir] [live trace id]
// Simulated (?fleet=5) is always checked: the panel opens from the request waterfall, an event and an agent, names
// who started the trace, marks the record it was opened from, shows an agent -> A2A -> MCP chain, closes on Escape
// and reopens from its link. Live is checked when the base answers /api/wholetrace (a server with ClickHouse);
// otherwise those checks are reported as skipped.
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'

const base = (process.argv[2] || 'http://localhost:5201/').replace(/\/?$/, '/')
const out = process.argv[3] || ''
let liveTrace = process.argv[4] || '16b3ff8be0f0f382255e603080064cd6'
if (out) mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
let bad = 0, skipped = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }
const skip = m => { console.log(`skip ${m}`); skipped++ }

async function session(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } })
  const page = await ctx.newPage()
  // Errors raised by the stage app in the Replay frame (web/src) are not the panel's: they are printed, not counted.
  const errors = [], framed = []
  page.on('pageerror', e => (/\/src\/|\/assets\/classic/.test(e.stack || '') ? framed : errors).push(e.message))
  page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()))
  const go = async q => { await page.goto(base + q); await page.waitForFunction(() => window.ready, null, { timeout: 60000 }); await waitSettled(page, 500) }
  const shot = async name => { if (out) await page.screenshot({ path: `${out}/${name}.png` }) }
  // The panel is up once it shows a tree or says why it cannot.
  const up = async () => { await page.waitForSelector('#wtrace [data-wttree=main] .wt-row, #wtrace .wt-state[role=alert]', { timeout: 45000 }); await waitSettled(page, 350) }
  const gone = () => page.waitForSelector('#wtrace', { state: 'detached', timeout: 5000 }).then(() => true, () => false)
  const state = () => page.evaluate(() => {
    const el = document.getElementById('wtrace'); if (!el) return { open: false }
    const body = el.querySelector('.wt-body'), b = body.getBoundingClientRect(), hit = el.querySelector('[data-wttree=main] .wt-row.hit'), r = hit?.getBoundingClientRect()
    const rows = [...el.querySelectorAll('[data-wttree=main] .wt-row[data-wtrow]')].map(x => [x.dataset.kind, +x.dataset.depth])
    // An agent with an A2A record beneath it and an MCP record beneath that.
    let chain = false
    const stack = []
    for (const [kind, depth] of rows) {
      while (stack.length && stack[stack.length - 1][1] >= depth) stack.pop()
      const agent = stack.findIndex(s => s[0] === 'agent'), a2a = stack.findIndex((s, i) => i > agent && s[0] === 'a2a')
      if (kind === 'mcp' && agent >= 0 && a2a > agent) chain = true
      stack.push([kind, depth])
    }
    return {
      open: true, error: el.querySelector('.wt-state[role=alert]')?.innerText || '', text: el.innerText,
      who: el.querySelector('.wt-who')?.dataset.who || '', whoName: el.querySelector('.wt-whoname')?.textContent || '', notRecorded: el.querySelectorAll('.wt-whonot li').length,
      rows: rows.length, kinds: [...new Set(rows.map(r => r[0]))], chain, folds: el.querySelectorAll('.wt-fold').length,
      hit: hit?.dataset.wtrow || '', hitSeen: !!r && r.top >= b.top - 1 && r.bottom <= b.bottom + 1,
      missing: el.querySelectorAll('.wt-missing li').length, joins: el.querySelectorAll('.wt-join').length,
      wide: document.documentElement.scrollWidth > innerWidth + 1 || body.scrollWidth > body.clientWidth + 1,
      trace: new URLSearchParams(location.search).get('trace') || '', span: new URLSearchParams(location.search).get('span') || '',
    }
  })
  const clean = (s, what) => ok(!/undefined|NaN|\[object|—/.test(s.text), `${what}: no undefined, NaN or em-dash in the panel`, (s.text.match(/.{0,30}(undefined|NaN|\[object|—).{0,30}/) || [''])[0])
  return { ctx, page, errors, framed, go, shot, up, gone, state, clean }
}

/* ---------- Simulated ---------- */
console.log('===== simulated, desktop')
{
  const { ctx, page, errors, framed, go, shot, up, gone, state, clean } = await session(1440, 900)
  await go('?oncall=0&fleet=5')
  ok(await page.evaluate(() => typeof openWholeTrace === 'function' && typeof simWholeTrace === 'function'), 'openWholeTrace and simWholeTrace are defined')

  // 1. the request waterfall
  await page.evaluate(() => window.FACTORY.open('waterfall'))
  await page.waitForSelector('#fxbody .fx-wf[data-wtrace]', { timeout: 30000 })
  ok(await page.locator('#fxbody .fx-wtopen [data-wtrace]').innerText() === 'Open whole trace', 'the waterfall has an Open whole trace button')
  const wfRows = await page.locator('#fxbody .fx-wf[data-wtrace]').count()
  await page.locator('#fxbody .fx-wf[data-wtrace]').nth(Math.min(1, wfRows - 1)).click()
  await up()
  let s = await state()
  ok(s.open && !s.error && s.rows > 10, `a waterfall row opens the panel (${s.rows} records)`, s.error)
  ok(s.who === 'user' && s.whoName === 'maria@example-bank.test', `who started it names the user (${s.whoName})`)
  ok(s.notRecorded >= 1 && /sample data/.test(s.text), 'the not recorded list says this is sample data')
  ok(!!s.hit && s.hitSeen, `the record it was opened from is highlighted and in view (${s.hit})`)
  ok(/^sim/.test(s.trace), `the address carries the trace (${s.trace})`)
  clean(s, 'waterfall')
  await shot('04-whole-trace-from-waterfall')
  await page.keyboard.press('Escape')
  ok(await gone(), 'Escape closes the panel')
  ok(await page.locator('#fx').isVisible(), 'and leaves the waterfall drawer open under it')
  ok(!(await page.evaluate(() => new URLSearchParams(location.search).has('trace'))), 'and takes the trace out of the address')
  await page.locator('#fxbody .fx-wtopen [data-wtrace]').click(); await up()
  s = await state()
  ok(s.open && s.rows > 10, 'the Open whole trace button opens it too')
  await page.locator('#wtrace [data-wtclose]').last().click()
  ok(await gone(), 'the close button closes it')
  await page.evaluate(() => document.querySelector('#fx [data-fx="close"]')?.click()); await waitSettled(page, 300)

  // 2. an event
  const links = await page.locator('.evrow .wt-evlink').count()
  ok(links > 0, `events in the feed carry a whole trace link (${links})`)
  const denied = page.locator('.evrow', { hasText: 'denied' }).first().locator('.wt-evlink')
  await ((await denied.count()) ? denied : page.locator('.evrow .wt-evlink').first()).click()
  await up()
  s = await state()
  ok(s.open && !s.error && s.who === 'user', 'an event row opens the panel', s.error)
  ok(!!s.hit && s.hitSeen, `with the event's own record highlighted (${s.hit})`)
  ok(!(await page.evaluate(() => stack.length)), 'without opening the event card under it')
  await page.keyboard.press('Escape'); await gone()
  await page.locator('.evrow').first().click(); await page.waitForSelector('.modal .wt-entry [data-wtrace]', { timeout: 8000 })
  await page.locator('.modal .wt-entry [data-wtrace]').click(); await up()
  s = await state()
  ok(s.open && s.rows > 10, 'the event card has an Open whole trace button, and it opens the panel')
  await page.keyboard.press('Escape'); await gone()
  ok(await page.evaluate(() => stack.length === 1), 'Escape closes the panel only: the event card is still open')
  await page.keyboard.press('Escape'); await waitSettled(page, 500)

  // 3. an agent card
  const card = page.locator('.agentrow[data-id="invoice-triage"]')
  if (await card.count()) { await card.focus(); await page.keyboard.press('Enter') } else await page.evaluate(() => openModal('agent:invoice-triage'))
  await page.waitForSelector('.modal [data-wtrace-agent]', { timeout: 8000 })
  await page.locator('.modal [data-wtrace-agent]').click(); await up()
  s = await state()
  ok(s.open && !s.error && /invoice-triage/.test(s.text) && s.who === 'user', 'the agent card opens the whole trace of that agent', s.error)
  ok(s.trace === 'sim-agent.invoice-triage', `the address names it (${s.trace})`)

  // 4. what the tree shows
  ok(s.chain, 'an agent -> A2A -> MCP chain is in the tree')
  ok(['agent', 'a2a', 'llm', 'mcp', 'tool', 'egress', 'denial', 'gateway'].every(k => s.kinds.includes(k)), `every kind of record is present (${s.kinds.join(', ')})`)
  ok(s.folds >= 1 && /\d+ task-store calls/.test(s.text), `task-store calls are folded into one row (${s.folds} folds)`)
  ok(s.joins === 1 && s.missing >= 1, 'joined traces and what is missing are listed')
  await page.locator('#wtrace .wt-fold').first().click(); await waitSettled(page, 200)
  const s2 = await state()
  ok(s2.rows > s.rows, `a fold opens to its records (${s.rows} -> ${s2.rows})`)
  const mcp = page.locator('#wtrace [data-wttree=main] .wt-row[data-kind=mcp]').last()
  await mcp.click(); await waitSettled(page, 200)
  ok(await page.locator('#wtrace .wt-attrs').count() === 1 && /jwt\.sub/.test(await page.locator('#wtrace .wt-attrs').innerText()), 'clicking a record shows its attributes')
  await page.evaluate(() => { const r = [...document.querySelectorAll('#wtrace [data-wttree=main] .wt-row[data-kind=mcp]')].pop(), b = document.querySelector('#wtrace .wt-body'); b.scrollTop += r.getBoundingClientRect().top - b.getBoundingClientRect().top - 330 })
  await waitSettled(page, 200)
  await shot('04-whole-trace-deep-chain')
  await page.locator('#wtrace [data-wtfilter=denied]').click(); await waitSettled(page, 200)
  const s3 = await state()
  ok(s3.rows < s2.rows && s3.kinds.includes('denial'), `the Denied chip narrows the tree (${s3.rows} records)`)
  ok(await page.locator('#wtrace .wt-row[data-kind=denial] .wt-bad').first().innerText().then(t => /denied: \w+/.test(t)), 'a denial shows its reason')
  await page.locator('#wtrace [data-wtfilter=all]').click()
  await page.locator('#wtrace [data-wtgo]').click(); await waitSettled(page, 300)
  ok(await page.evaluate(() => document.activeElement?.dataset.kind === 'a2a'), 'Show the record that says so goes to the gateway record')
  clean(await state(), 'agent')
  await page.keyboard.press('Escape'); ok(await gone(), 'Escape closes it'); await page.keyboard.press('Escape')

  // 5. a link reopens it, and Replay links still open Replay
  await go('?oncall=0&fleet=5&trace=sim-event.1')
  await up()
  s = await state()
  const first = s.hit
  ok(s.open && !s.error && !!s.hit, `a link with ?trace= reopens the panel (${s.trace}, record ${s.hit})`, s.error)
  await go(`?oncall=0&fleet=5&trace=sim-agent.credit-analyst&span=${first}`)
  await up(); s = await state()
  ok(s.open && /credit-analyst/.test(s.text), 'a link to another sample agent opens that agent')
  await page.keyboard.press('Escape'); await gone()
  await page.evaluate(() => window.postMessage({ type: 'afui:wholetrace', trace: 'sim-agent.ticket-router' }, location.origin))
  await up(); s = await state()
  ok(s.open && /ticket-router/.test(s.text), 'the message Replay posts opens the panel')
  await go('?oncall=0&fleet=5&trace=sim-nothing')
  await up(); s = await state()
  ok(/No sample trace has this id/.test(s.error), 'an unknown sample id says so')
  await go('?oncall=0&fleet=5&mode=replay&trace=abc')
  await waitSettled(page, 800)
  ok(await page.evaluate(() => !!document.getElementById('embed') && !document.getElementById('wtrace')), 'a ?mode=replay&trace= link still opens Replay, not the panel')
  ok(errors.length === 0, 'no page errors', errors.join(' | '))
  if (framed.length) console.log(`note the stage app in the Replay frame raised: ${[...new Set(framed)].join(' | ')}`)
  await ctx.close()
}

console.log('===== simulated, phone')
{
  const { ctx, errors, go, shot, up, state, page } = await session(390, 844)
  await go('?oncall=0&fleet=5&trace=sim-agent.invoice-triage')
  await up()
  const s = await state()
  ok(s.open && s.who === 'user' && s.rows > 10, 'the panel opens at 390 px')
  ok(!s.wide, 'and nothing runs off the side')
  await page.evaluate(() => { const b = document.querySelector('#wtrace .wt-body'), t = document.querySelector('#wtrace .wt-filters'); b.scrollTop += t.getBoundingClientRect().top - b.getBoundingClientRect().top - 150 })
  await waitSettled(page, 200)
  await shot('04-whole-trace-390')
  ok(errors.length === 0, 'no page errors', errors.join(' | '))
  await ctx.close()
}

/* ---------- Live ---------- */
console.log('===== live')
{
  const { ctx, page, errors, framed, go, shot, up, gone, state, clean } = await session(1440, 900)
  const probe = await fetch(`${base}api/wholetrace?trace=${liveTrace}`).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }), e => ({ status: 0, body: { error: e.message } }))
  if (probe.status === 404 && probe.body?.error) { // the example trace has aged out: take the newest one the page knows
    const v5 = await fetch(`${base}api/v5`).then(r => r.json()).catch(() => null), id = v5?.events?.find(e => e.traceId)?.traceId
    if (id) { liveTrace = id; probe.status = (await fetch(`${base}api/wholetrace?trace=${id}`)).status }
  }
  if (probe.status !== 200) skip(`live: ${base}api/wholetrace answered ${probe.status || 'nothing'} (${probe.body?.error || 'not this server'}), so the Live checks did not run`)
  else {
    await go(`?oncall=0&trace=${liveTrace}`)
    await up()
    let s = await state()
    ok(s.open && !s.error && s.rows > 0, `a trace opens by id (${liveTrace.slice(0, 8)}, ${s.rows} rows)`, s.error)
    ok(!!s.who && !!s.whoName, `the initiator block is drawn (${s.who}: ${s.whoName})`)
    ok(await page.locator('#wtrace #wt-missing').count() === 1 && (s.missing > 0 || /Nothing is known to be missing/.test(s.text)), `what is missing is drawn (${s.missing} lines)`)
    ok(/Joined traces/i.test(s.text), 'joined traces are drawn')
    clean(s, 'live')
    if (s.who === 'user') await shot('04-whole-trace-live-user')
    const spanId = await page.evaluate(() => [...document.querySelectorAll('#wtrace [data-wttree=main] .wt-row[data-kind=denial], #wtrace [data-wttree=main] .wt-row[data-kind=mcp]')][0]?.dataset.wtrow || '')
    if (/^[0-9a-f]{16}$/.test(spanId)) {
      await go(`?oncall=0&span=${spanId}`); await up(); s = await state()
      ok(s.hit === spanId && s.hitSeen && s.trace === liveTrace, `a span id alone finds its trace and marks the span (${spanId})`, s.error)
    } else skip('live: no gateway record with a span id of its own in this trace')
    await go('?oncall=0&trace=ffffffffffffffffffffffffffffffff'); await up(); s = await state()
    ok(/7 days/.test(s.error), 'an unknown trace says traces are kept for 7 days', s.error)
    await page.keyboard.press('Escape'); await gone()

    await go('?oncall=0')
    const link = page.locator('.evrow .wt-evlink').first()
    if (await link.count()) {
      await link.click(); await up(); s = await state()
      ok(s.open && (s.rows > 0 || !!s.error), `a Live event opens its trace (${s.error ? 'answer: ' + s.error.replace(/\s+/g, ' ').slice(0, 80) : s.rows + ' rows'})`)
      await page.keyboard.press('Escape'); await gone()
    } else skip('live: no event with a trace id or a sandbox session on the page')
    const agent = await page.evaluate(() => (EVENTS.find(e => e[7] && A[e[1]]) || [])[1] || '')
    if (agent) {
      await page.evaluate(id => openModal('agent:' + id), agent); await page.waitForSelector('.modal [data-wtrace-agent]', { timeout: 8000 })
      await page.locator('.modal [data-wtrace-agent]').click(); await up(); s = await state()
      ok(s.open && (s.rows > 0 || !!s.error), `the agent card opens the newest trace of ${agent} (${s.error ? 'answer: ' + s.error.replace(/\s+/g, ' ').slice(0, 80) : s.rows + ' rows'})`)
      await page.keyboard.press('Escape'); await gone(); await page.keyboard.press('Escape')
    } else skip('live: no agent with a traced event on the page')

    // Replay, the stage app in a frame, asks the page for the panel.
    await go(`?oncall=0&mode=replay&trace=${liveTrace}`)
    const frame = page.frameLocator('#embed')
    const btn = frame.locator('[data-wholetrace]').first()
    if (await btn.waitFor({ timeout: 30000 }).then(() => true, () => false)) {
      await btn.click(); await up(); s = await state()
      ok(s.open && s.rows > 0, 'Open whole trace in Replay opens the panel over it', s.error)
      await page.keyboard.press('Escape')
      ok(await gone() && await page.evaluate(() => !!document.getElementById('embed') && new URLSearchParams(location.search).get('mode') === 'replay'), 'and Escape goes back to Replay, whose address is untouched')
    } else skip(`live: Replay did not show a loaded trace in 30 s${framed.length ? ' (the stage app raised: ' + framed[0] + ')' : ''}`)
  }
  ok(errors.length === 0, 'no page errors', errors.join(' | '))
  if (framed.length) console.log(`note the stage app in the Replay frame raised: ${[...new Set(framed)].join(' | ')}`)
  await ctx.close()
}

await browser.close()
console.log(bad ? `\n${bad} FAILED` : `\nALL OK${skipped ? ` (${skipped} skipped)` : ''}`)
process.exit(bad ? 1 : 0)
