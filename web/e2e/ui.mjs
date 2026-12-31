// Browser checks of the stage app (classic.html, as the home page embeds it), on the built page in Party mode, which needs no cluster.
// The home page embeds it for Replay and the Finance story only. Its own Exploded view (the floors and Floor controls checked
// here) is no longer what the home page shows: Exploded there is the Flow / Exploded switch in the Topology panel, checked in
// unify.mjs and stage2.mjs. These checks stay for as long as classic.html still has that view.
//   npm run build && npm run e2e
// SHOTS=<dir> also writes screenshots there.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'
import { preview } from 'vite'

const SHOTS = process.env.SHOTS
const server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
const base = server.resolvedUrls.local[0]
const browser = await chromium.launch()
const errors = []

async function open({ skin = '', view = 'flow', width = 1600, height = 1000, dock, mode = 'party', snapshot, motion = 'reduce', video } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: motion, ...(video ? { recordVideo: video } : {}) })
  await context.addInitScript((d) => { if (d) { localStorage.setItem('afv-dock', JSON.stringify(d)); localStorage.setItem('afv-dock-skin', JSON.stringify(d)) } }, dock)
  await context.route('**/api/**', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"no cluster in this test"}' }))
  if (snapshot) await context.route('**/api/snapshot*', (r) => r.fulfill({ json: snapshot }))
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${base}classic.html?embed=1&mode=${mode}&view=${view}${skin ? `&skin=${skin}` : ''}`)
  if (mode === 'party' && motion === 'reduce') await page.getByRole('button', { name: 'Pause' }).click()
  return page
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }) }
const tab = (page, id) => page.locator(`#tab-${id}`)
const on = async (page, id) => assert.equal(await tab(page, id).getAttribute('aria-selected'), 'true', `${id} tab should still be active`)

// ---- movement ----
const dots = (page) => page.evaluate(() => document.querySelector('canvas.motion').__dots())
const moved = async (page, when) => {
  await page.waitForFunction(() => document.querySelector('canvas.motion').__dots().length > 3)
  // Sampled for up to three seconds against where each dot was first seen: on a slow
  // machine with no GPU one 250 ms gap can pass with hardly a frame drawn.
  const first = new Map()
  let ok = false
  for (let i = 0; i < 12 && !ok; i++) {
    for (const d of await dots(page)) {
      const o = first.get(d.key)
      if (!o) first.set(d.key, d)
      else if (Math.hypot(o.x - d.x, o.y - d.y) > 8) ok = true
    }
    if (!ok) await page.waitForTimeout(250)
  }
  assert.ok(ok, `${when}: dots move`)
}
const opacity = (page, selector) => page.locator(selector).evaluateAll((l) => l.map((e) => Number(getComputedStyle(e).opacity)))

async function animation(view) {
  const page = await open({ view, motion: 'no-preference' })
  await moved(page, `party ${view}`)
  assert.ok((await dots(page)).length <= 90, 'calm: a bounded number of dots')
  // Paths are whole and pale until something is picked.
  const pale = await opacity(page, '.mesh .strand:not(.bypass) .line')
  assert.ok(pale.length > 8 && pale.every((o) => o >= 0.2 && o <= 0.35), `pale paths: ${pale.length}`)
  const toggle = page.getByRole('button', { name: 'Animation' })
  await toggle.click()
  await waitSettled(page, 150)
  assert.equal(await page.locator('canvas.motion').getAttribute('data-motion'), 'off')
  assert.deepEqual(await dots(page), [], 'no dots with Animation off')
  await toggle.click()
  await moved(page, `party ${view}, on again`)
  if (view === 'flow') {
    await page.getByRole('button', { name: 'Pause' }).click()
    await page.locator('.flatview [data-agent="treasury-payments"]').click()
    await waitSettled(page, 400)
    const lines = await opacity(page, '.track[data-track="treasury-payments"] .line:not(.after)')
    assert.ok(lines.length && lines.every((o) => o === 1), 'the picked agent’s lines are opaque')
    assert.ok((await opacity(page, '.mesh .strand:not(.bypass) .line')).every((o) => o <= 0.11), 'the rest nearly gone')
  } else {
    await page.getByRole('button', { name: 'Pause' }).click()
  }
  await page.context().close()
}

// ---- Solo brand is the only design: no picker, and a skin named in an old link changes nothing ----
async function skins() {
  const look = (page) => page.evaluate(() => [document.documentElement.dataset.skin || '', document.documentElement.dataset.theme])
  for (const skin of ['', 'a', 'c', 'current']) {
    const page = await open({ skin })
    await page.waitForSelector('.kpis')
    assert.deepEqual(await look(page), ['b', 'light'], `?skin=${skin}`)
    assert.equal(await page.locator('[data-skin-pick], .seg.skins, [aria-label="Design"]').count(), 0, 'no design picker')
    assert.equal(await page.locator('header.top, .seg.views, .modes-switch').count(), 0, 'the stage has no header of its own')
    assert.doesNotMatch(await page.locator('.app').innerText(), /Confident light|Design [AB]\b/)
    await page.context().close()
  }
}

// ---- the floors ----
// Every title and card on screen, and how far down each slab reaches.
const measure = (page) => page.evaluate(() => {
  const box = (el, floor, kind) => { const r = el.getBoundingClientRect(); return { floor, kind, name: (el.closest('[data-tile]')?.dataset.tile || (kind === 'title' ? el.parentElement.textContent : el.textContent) || el.getAttribute('class') || '').slice(0, 40), l: r.left, t: r.top, r: r.right, b: r.bottom } }
  const svg = document.querySelector('svg.stack.front')
  const titles = [...svg.querySelectorAll('[data-badge] > rect')].map((el) => box(el, Number(el.parentElement.dataset.badge), 'title'))
  const cards = []; const slabs = []; const faded = []
  for (const f of [1, 2, 3]) {
    const items = svg.querySelector(`.floor-items.floor-${f}`)
    for (let el = items; el && el !== svg; el = el.parentElement) if (Number(getComputedStyle(el).opacity) < 1 || getComputedStyle(el).visibility === 'hidden') faded.push(f)
    cards.push(...[...items.querySelectorAll('.tile:not(.chipnode) > rect.face, .traycard > rect.face, text.row-label, rect.gateway-shell')].map((el) => box(el, f, 'card')))
    slabs.push(Math.max(...[...document.querySelectorAll(`.floor-plate.floor-${f} polygon.edge`)].map((el) => el.getBoundingClientRect().bottom)))
  }
  const stage = svg.getBoundingClientRect()
  return { titles, cards, slabs, faded, stage: { l: stage.left, t: stage.top, r: stage.right, b: stage.bottom } }
})
const overlap = (a, b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5
const say = (x) => `floor ${x.floor} ${x.kind} "${x.name}"`

async function clear(page, when, { settled = true } = {}) {
  const m = await measure(page)
  assert.equal(m.titles.length, 3, when)
  assert.ok(m.cards.length > 8, `${when}: cards are drawn`)
  assert.deepEqual(m.faded, [], `${when}: no floor is faded`)
  for (const [i, t] of m.titles.entries()) {
    for (const c of m.cards) assert.ok(!overlap(t, c), `${when}: ${say(t)} is over ${say(c)}`)
    for (const o of m.titles.slice(i + 1)) assert.ok(!overlap(t, o), `${when}: ${say(t)} is over ${say(o)}`)
    if (settled) assert.ok(t.l >= m.stage.l && t.r <= m.stage.r + 0.5 && t.t >= m.stage.t - 0.5 && t.b <= m.stage.b + 0.5, `${when}: ${say(t)} is on the stage`)
  }
  for (const c of m.cards) {
    for (const o of m.cards) if (o.floor > c.floor) assert.ok(!overlap(c, o), `${when}: ${say(c)} overlaps ${say(o)}`)
    for (let above = c.floor + 1; above <= 3; above++) assert.ok(c.t >= m.slabs[above - 1] - 0.5, `${when}: ${say(c)} is under floor ${above}'s slab`)
  }
}

async function drag(page, floor, dy, when) {
  const b = await page.locator(`[data-badge="${floor}"] > rect`).boundingBox()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + dy, { steps: 6 })
  await clear(page, `${when}, held`, { settled: false })
  await page.mouse.up()
  await waitSettled(page, 60)
  await clear(page, when)
}

async function floors(skin, size) {
  const page = await open({ skin, view: 'exploded', ...size })
  await page.locator('[data-badge="3"]').waitFor()
  await waitSettled(page, 200)
  const at = `skin ${skin || 'b'} ${size.width}px`
  await clear(page, `${at}, at rest`)
  for (const floor of [1, 2, 3]) for (const dy of [-2500, 2500]) await drag(page, floor, dy, `${at}, floor ${floor} dragged ${dy < 0 ? 'up' : 'down'}`)
  // Squeeze the stack from both ends, then use the Floor controls.
  await drag(page, 1, 2500, `${at}, floor 1 squeezed up`)
  await drag(page, 3, 2500, `${at}, floor 3 squeezed down`)
  await page.getByRole('button', { name: /Floor controls/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Floor controls' })
  for (const name of ['Collapse', 'Expand', 'Reset heights', 'Collapse']) {
    await dialog.getByRole('button', { name, exact: true }).click()
    await waitSettled(page, 60)
    await clear(page, `${at}, ${name}`)
  }
  for (const floor of [1, 2, 3]) for (const end of ['min', 'max']) {
    const slider = dialog.getByRole('slider', { name: new RegExp(`Raise floor ${floor}`) })
    await slider.fill(await slider.getAttribute(end))
    await waitSettled(page, 60)
    await clear(page, `${at}, floor ${floor} slider at ${end}`)
  }
  await dialog.getByRole('button', { name: 'Collapse', exact: true }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await waitSettled(page, 100)
  return page
}

// ---- the dock tabs ----
const number = async (locator) => Number((await locator.innerText()).replace(/\D/g, ''))

async function usage() {
  const page = await open({ dock: { pos: 'bottom', bottom: 520 } })
  await tab(page, 'usage').click()
  const total = page.locator('b[data-tokens="total"]')
  const all = await number(total)
  const row = page.locator('[data-tokens="agents"] tr[data-row="cash-forecaster"]')
  const mine = await number(row.locator('td').nth(3))
  assert.ok(mine > 0 && mine < all)
  await row.getByRole('button').click()
  await on(page, 'usage')
  assert.equal(await number(total), mine, 'totals are the agent’s own')
  assert.equal(await page.locator('[data-tokens="agents"] tbody tr').count(), 1)
  assert.deepEqual(await page.locator('[data-usage="agents"] li b').allInnerTexts(), ['cash-forecaster'])
  assert.deepEqual(await page.locator('[data-usage="mcp"] [data-server] b').allInnerTexts(), ['erp-ap-mcp'])
  assert.match(await page.locator('[data-chip="agent"]').innerText(), /Agent:\s*cash-forecaster/)
  assert.match(page.url(), /#agent=cash-forecaster/, 'the canvas has the agent in focus')
  await shot(page, 'usage-filtered')
  // A server and a tool filter in place too, and combine with the agent.
  await page.locator('[data-usage="mcp"] [data-server="erp-ap-mcp"]').click()
  await on(page, 'usage')
  assert.equal(await page.locator('.chip-scope').count(), 2)
  await page.getByRole('button', { name: /Clear Agent filter/ }).click()
  assert.match(await page.locator('[data-chip="server"]').innerText(), /MCP:\s*erp-ap-mcp/)
  assert.deepEqual(await page.locator('[data-usage="mcp"] [data-server] b').allInnerTexts(), ['erp-ap-mcp'])
  await page.getByRole('button', { name: /Clear MCP filter/ }).click()
  assert.equal(await number(total), all)
  await row.getByRole('button').click()
  await page.getByRole('button', { name: 'Open in Activity' }).click()
  await on(page, 'activity')
  assert.equal(await page.locator('.dossier').getAttribute('data-focus'), 'cash-forecaster')
  await page.context().close()
}

async function hardening() {
  const page = await open({ dock: { pos: 'bottom', bottom: 520 } })
  await tab(page, 'hardening').click()
  const counts = () => page.locator('.subtabs [data-check] i').allInnerTexts().then((l) => l.map(Number))
  const before = await counts()
  await page.locator('.subtabs [data-check="mcpjwt"]').click()
  const name = await page.locator('.hardening tr[data-finding]').first().getAttribute('data-finding')
  await page.locator(`.hardening tr[data-finding="${name}"] [data-col="level"]`).click()
  await on(page, 'hardening')
  const after = await counts()
  assert.ok(after.every((n, i) => n <= 1 && n <= before[i]), `every count is this agent’s own: ${after}`)
  assert.ok(after.some((n, i) => n < before[i]))
  assert.equal(await page.locator('.hardening tr[data-finding]').count(), 1)
  assert.match(await page.locator('[data-chip="agent"]').innerText(), new RegExp(name))
  assert.match(page.url(), new RegExp(`#agent=${name}`))
  await shot(page, 'hardening-filtered')
  // A bypass row and an MCP server row stay here as well.
  await page.getByRole('button', { name: /Clear Agent filter/ }).click()
  assert.deepEqual(await counts(), before)
  await page.locator('.subtabs [data-check="bypass"]').click()
  if (await page.locator('[data-bypass-row]').count()) {
    await page.locator('[data-bypass-row] [data-col="host"]').first().click()
    await on(page, 'hardening')
    await page.getByRole('button', { name: /Clear Agent filter/ }).click()
  }
  await page.locator('.subtabs [data-check="upstream"]').click()
  if (await page.locator('.hardening tr[data-finding]').count()) {
    await page.locator('.hardening tr[data-finding] [data-col="level"]').first().click()
    await on(page, 'hardening')
    assert.equal(await page.locator('[data-chip="server"]').count(), 1)
  }
  await page.context().close()
}

// Party has no MCP server pod holding a secret, so that path gets a cluster of
// its own: two agents, one MCP server each, and the pods behind them.
function cluster() {
  const ts = new Date(Date.now() - 60e3).toISOString()
  const names = ['alpha', 'beta']
  const call = (name, i) => ({ id: `e${i}`, ts, traceId: `t${i}`, actor: name, atespace: 'lab', target: `mcp-${name}-live`, hop: 'agent>gateway>services', stage: 'services', flowType: 'mcp', verdict: 'allow', tool: 'read', auth: 'API key', policy: '', detail: 'tools/call' })
  return {
    generatedAt: ts, cluster: 'test', telemetry: {}, scope: {}, sources: {}, pods: [], egressPolicies: [], llmBackends: [], policies: [], pools: [], kpis: {},
    agents: names.map((name) => ({ namespace: 'lab', name, state: 'Ready', sandboxes: 0, running: 0 })),
    mcpServers: names.map((n) => ({ name: `mcp-${n}-live`, policies: [] })),
    events: names.map(call),
    posture: { checked: ['pods'], unread: [], synced: {}, exposures: names.flatMap((n) => [
      { namespace: 'lab', name: n, role: 'agent', source: 'ModelConfig default', via: 'env OPENAI_API_KEY', gatewayOnly: true },
      { namespace: 'lab', name: `${n}-live-mcp-7d9f8b6c5d-ab12c`, role: 'mcp', source: 'Pod', via: 'env UPSTREAM_TOKEN' },
    ]) },
  }
}

async function upstream() {
  const page = await open({ mode: 'live', snapshot: cluster(), dock: { pos: 'bottom', bottom: 560 } })
  await tab(page, 'hardening').click()
  const count = (id) => number(page.locator(`.subtabs [data-check="${id}"] i`))
  assert.deepEqual([await count('key'), await count('upstream')], [2, 2])
  await page.locator('.subtabs [data-check="key"]').click()
  await page.locator('.hardening tr[data-finding="alpha"] [data-col="level"]').click()
  await on(page, 'hardening')
  assert.deepEqual([await count('key'), await count('upstream'), await count('mcpjwt')], [1, 1, 1])
  assert.match(await page.locator('.hsummary').innerText(), /1 of 1[\s\S]*MCP server: 1/)
  await page.getByRole('button', { name: /Clear Agent filter/ }).click()
  await page.locator('.subtabs [data-check="upstream"]').click()
  await page.locator('.hardening tr[data-finding="beta-live-mcp"] [data-col="level"]').click()
  await on(page, 'hardening')
  assert.match(await page.locator('[data-chip="server"]').innerText(), /mcp-beta-live/)
  assert.deepEqual([await count('key'), await count('upstream')], [1, 1])
  assert.equal(await page.locator('.hardening tr[data-finding]').count(), 1)
  await tab(page, 'usage').click()
  assert.deepEqual(await page.locator('[data-usage="agents"] li b').allInnerTexts(), ['beta'])
  await page.context().close()
}

async function agents() {
  const page = await open({ dock: { pos: 'bottom', bottom: 560 } })
  await tab(page, 'agents').click()
  const grid = page.locator('table[aria-label="Agents"]')
  const rows = grid.locator('tbody tr')
  const all = await rows.count()
  assert.ok(all >= 20)
  assert.ok((await grid.locator('tbody tr').first().boundingBox()).height <= 42)
  assert.equal(await grid.locator('th').filter({ visible: true }).count(), 10)
  await grid.locator('[data-sort="tokens"]').click()
  const spent = (await grid.locator('td[data-col="tokens"]').allInnerTexts()).map((t) => Number(t.replace(/\D/g, '')))
  assert.deepEqual(spent, [...spent].sort((a, b) => b - a))
  assert.ok(new Set(await grid.locator('td[data-col="last"]').allInnerTexts()).size > 3, 'last active differs from agent to agent')
  await shot(page, 'agents-grid')
  await rows.filter({ hasText: 'cash-forecaster' }).locator('td[data-col="state"]').click()
  await on(page, 'agents')
  assert.equal(await rows.count(), 1)
  assert.match(page.url(), /#agent=cash-forecaster/)
  await page.getByRole('button', { name: /Clear Agent filter/ }).click()
  assert.equal(await rows.count(), all)
  await page.getByRole('button', { name: 'Dock right' }).click()
  assert.deepEqual(await grid.locator('th').filter({ visible: true }).allInnerTexts().then((l) => l.map((t) => t.replace(/ [↑↓]/, '').trim())), ['Agent', 'State', 'Last active'])
  await shot(page, 'agents-grid-right')
  // Events: a row narrows to its trace without leaving.
  await tab(page, 'events').click()
  await page.locator('.stream .ev').first().click()
  await on(page, 'events')
  assert.equal(await page.locator('[data-chip="trace"]').count(), 1)
  await page.getByRole('button', { name: /Clear Trace filter/ }).click()
  await on(page, 'events')
  assert.doesNotMatch(await page.content(), /dossier:|>Dossier<|="Dossier/)
  await page.context().close()
}

try {
  await skins()
  console.log('ok  skins')
  for (const view of ['flow', 'exploded']) { await animation(view); console.log(`ok  animation, ${view}`) }
  {
    const page = await floors('', { width: 1600, height: 1000 })
    await shot(page, 'floors-dragged')
    await page.context().close()
    console.log('ok  floors, 1600px')
  }
  for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await (await floors('', size)).context().close()
    console.log(`ok  floors, ${size.width}px`)
  }
  for (const check of [usage, hardening, upstream, agents]) { await check(); console.log(`ok  ${check.name}`) }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  await new Promise((done) => server.httpServer.close(done))
}
