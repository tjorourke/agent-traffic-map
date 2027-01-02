// Replay topology, Events and the idle filter use the same window.
// Usage: node e2e/replay-lines.mjs [base url] [screenshot directory]
// The fixture holds the recorded history around Tom's two windows on 2 Jan 2027.
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { waitSettled } from './settled.mjs';

let base = process.argv[2], server = null;
const out = process.argv[3] || '';
if (!base) {
  const { preview } = await import('vite');
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0];
}
base = base.replace(/\/?$/, '/');
if (out) mkdirSync(out, { recursive: true });

const fixture = JSON.parse(gunzipSync(readFileSync(new URL('./replay-lines-fixture.json.gz', import.meta.url))).toString());
// Move the recording so that its end sits just before now, keeping every interval.
const shiftMs = Date.now() - 60000 - Date.parse(fixture.history.to);
const shift = s => s ? new Date(Date.parse(s) + shiftMs).toISOString() : s;
const at = iso => Date.parse(iso) + shiftMs;
function shifted() {
  const h = structuredClone(fixture.history), v = structuredClone(fixture.v5);
  for (const k of ['from', 'to', 'earliest']) h[k] = shift(h[k]);
  for (const e of h.events) { e.ts = shift(e.ts); if (e.route?.last) e.route.last = shift(e.route.last); if (e.caller) { e.caller.firstSeen = shift(e.caller.firstSeen); e.caller.lastSeen = shift(e.caller.lastSeen); } }
  v.generatedAt = new Date().toISOString();
  for (const e of v.events || []) e.ts = shift(e.ts);
  for (const r of v.routes || []) r.last = shift(r.last);
  return { h, v };
}

const browser = await chromium.launch();
async function openPage(width, height, theme) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, hasTouch: width < 1100 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  if (server) {
    const { h, v } = shifted();
    await page.route(u => u.pathname.startsWith('/api/'), async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v5') return route.fulfill({ json: { ...v, range: u.searchParams.get('range') || '7d' } });
      if (u.pathname === '/api/timeline') {
        const from = u.searchParams.get('from'), to = u.searchParams.get('to');
        if (!from || !to) return route.fulfill({ json: h });
        const a = Date.parse(from), b = Date.parse(to);
        return route.fulfill({ json: { ...h, from, to, events: h.events.filter(e => Date.parse(e.ts) >= a && Date.parse(e.ts) <= b) } });
      }
      if (u.pathname === '/api/snapshot') return route.fulfill({ json: { events: [] } });
      return route.fulfill({ status: 404, json: { error: 'not available in this test' } });
    });
  }
  await page.goto(base + '?oncall=0&theme=' + theme);
  await page.waitForFunction(() => window.ready && window.FACTORY && document.querySelector('.agents'), null, { timeout: 30000 });
  await page.waitForFunction(() => typeof ACT !== 'undefined' && ACT.historyData && !ACT.historyLoading, null, { timeout: server ? 20000 : 130000 });
  await waitSettled(page, 300);
  const toast = page.locator('#approvals-toast');
  for (let i = 0; i < 20 && await toast.isVisible(); i++) await toast.locator('[data-approval-toast-dismiss]').click();
  return { ctx, page, errors };
}

const read = page => page.evaluate(() => {
  const w = tlCurrentBucket(), ew = tlEventsWindow();
  const rows = tlBucketRows();
  const model = tlWithReplay(() => ({ total: TOTAL, agents: [...new Set(ROUTES.map(r => r.agent))], routes: ROUTES.length }));
  const topoIds = [...document.querySelectorAll('#topo [data-open^="agent:"]')].map(e => e.dataset.open.slice(6));
  const toggle = sel => { const b = document.querySelector(sel); return b && !b.hidden ? b.textContent : ''; };
  return {
    replay: [w.start, w.end], events: ew ? [ew.start, ew.end] : null,
    summary: document.querySelector('[data-ev-summary]')?.textContent || '',
    note: document.querySelector('[data-tl-topo-note]')?.textContent || '',
    rows: rows.length, lifecycle: rows.filter(e => e[4] === 3 || !e[5]).length, requests: rows.filter(e => e[4] !== 3 && e[5]).length,
    eventNames: [...document.querySelectorAll('#evlist .evrow b')].map(e => e.textContent),
    rowAgents: [...new Set(rows.map(e => e[1]))],
    total: model.total, routeAgents: model.agents,
    topoIds, topoIdle: toggle('.topo [data-tla-idle]'), listIdle: toggle('#page > .agents [data-tla-idle]'),
    listIds: agItems.filter(i => i.a).map(i => i.a.id),
    lines: document.querySelectorAll('#topo path.ln, #topo path.trunk').length,
    active: [...document.querySelectorAll('#topo [data-open^="agent:"].tla-active')].map(e => e.dataset.open.slice(6))
  };
});

let failed = false;
try {
  const all = [[1024, 720, 'light'], [1024, 720, 'dark'], [1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']];
  const configs = process.env.RL_ALL === '1' || process.env.RL_ONLY ? all : [[1024, 720, 'light'], [1440, 900, 'dark'], [390, 844, 'light']];
  for (const [width, height, theme] of configs) {
    const label = width + 'x' + height + '-' + theme;
    if (process.env.RL_ONLY && process.env.RL_ONLY !== label) continue;
    let opened;
    try {
      opened = await openPage(width, height, theme);
      const { page, errors } = opened;
      const shot = async name => {
        if (!out) return;
        await page.locator('#topo').evaluate(e => e.scrollIntoView({ block: 'start' }));
        await waitSettled(page, 200);
        await page.screenshot({ path: join(out, label + '-' + name + '.png') });
      };
      // Tom's view: the 7 day timeline zoomed to about 05:15 to 17:37 on 2 Jan, playhead at 08:43:59.
      const setup = async playhead => {
        await page.evaluate(([s, e, t]) => {
          tlBackLive(); tlResetZoom();
          tlSetWindow(s, e);
          tlScrub(t);
        }, [at('2027-01-02T05:15:05Z'), at('2027-01-02T17:37:09Z'), playhead]);
        await waitSettled(page, 400);
      };
      const agree = (s, name) => {
        assert.ok(s.events, label + ': ' + name + ' is in replay');
        assert.deepEqual(s.replay.map(Math.round), s.events.map(Math.round), label + ': ' + name + ' topology and Events use the playhead interval');
        const span = s.summary.split(' · ')[0];
        assert.ok(s.note.includes(span), label + ': ' + name + ' banner names the Events window ' + JSON.stringify({ note: s.note, summary: s.summary }));
      };

      await setup(at('2027-01-02T08:47:16Z'));
      let s = await read(page);
      agree(s, 'window 1');
      assert.ok(s.rows > 0, label + ': window 1 has events ' + JSON.stringify(s));
      assert.equal(s.requests, 0, label + ': window 1 has no gateway requests');
      assert.match(s.note, /events, none through the gateway\./, label + ': window 1 banner says the events did not go through the gateway: ' + s.note);
      assert.ok(!/No requests at this time/.test(s.note), label + ': window 1 banner does not say No requests');
      assert.ok(s.topoIdle.startsWith('Show ') && s.topoIdle.includes('idle'), label + ': window 1 topology offers idle agents ' + s.topoIdle);
      assert.equal(s.topoIdle, s.listIdle, label + ': topology and Agents list agree on idle agents');
      const hidden = +s.topoIdle.replace(/\D/g, '');
      assert.ok(hidden > 0 && s.topoIds.length < 45, label + ': window 1 topology hides idle agents ' + JSON.stringify({ hidden, shown: s.topoIds.length }));
      await shot('w1');

      await page.locator('.topo [data-tla-idle]').dispatchEvent('click');
      await waitSettled(page, 300);
      let shown = await read(page);
      assert.equal(shown.topoIdle, 'Hide idle agents', label + ': showing idle agents');
      assert.ok(shown.topoIds.length > s.topoIds.length, label + ': idle agents return in the topology');
      await page.locator('.topo [data-tla-idle]').dispatchEvent('click');
      await waitSettled(page, 300);

      await setup(at('2027-01-02T09:13:10Z'));
      s = await read(page);
      agree(s, 'window 2');
      assert.ok(s.total > 0, label + ': window 2 has requests ' + JSON.stringify(s));
      assert.equal(s.requests, s.rows - s.lifecycle, label + ': window 2 request rows');
      assert.deepEqual(s.routeAgents, ['not-an-agent'], label + ': window 2 requests are recorded without an agent ' + JSON.stringify(s.routeAgents));
      assert.ok(s.lines > 0, label + ': window 2 draws the line from the unresolved source');
      assert.ok(s.eventNames.some(n => n === 'Direct call (no agent)'), label + ': window 2 Events names those calls as not from an agent ' + JSON.stringify(s.eventNames));
      assert.ok(s.topoIdle.startsWith('Show '), label + ': window 2 topology offers idle agents ' + s.topoIdle);
      await shot('w2');

      // Tom's second window, 2 Jan 09:09 to 09:19: sandbox lifecycle events for four agents,
      // plus MCP requests whose caller is not an agent. A wider zoom puts both in one playhead interval.
      await page.evaluate(([s, e, t]) => {
        tlBackLive(); tlResetZoom();
        tlSetWindow(s, e);
        tlScrub(t);
      }, [at('2027-01-02T05:15:05Z'), at('2027-01-02T05:15:05Z') + 14.2 * 3600e3, at('2027-01-02T09:15:00Z')]);
      await waitSettled(page, 400);
      s = await read(page);
      agree(s, 'mixed window');
      assert.ok(s.total > 0, label + ': mixed window has gateway requests ' + JSON.stringify(s));
      assert.ok(s.routeAgents.length && s.routeAgents.every(a => a === 'not-an-agent'), label + ': mixed window requests are not from an agent ' + JSON.stringify(s.routeAgents));
      assert.ok(s.rowAgents.includes('not-an-agent'), label + ': mixed window Events includes the requests recorded without an agent ' + JSON.stringify(s.rowAgents));
      assert.ok(s.rowAgents.some(a => a !== 'not-an-agent'), label + ': mixed window Events also lists agents with lifecycle events ' + JSON.stringify(s.rowAgents));
      assert.match(s.note, /none from an agent/, label + ': mixed window banner says the requests are not from an agent: ' + s.note);
      assert.ok(s.topoIds.includes('not-an-agent'), label + ': mixed window draws the unresolved source ' + JSON.stringify(s.topoIds));
      assert.ok(s.lines > 0, label + ': mixed window draws the line through the gateway');
      assert.ok(s.topoIdle.startsWith('Show ') && s.topoIdle === s.listIdle, label + ': mixed window hides idle agents in the topology and the list ' + JSON.stringify({ topo: s.topoIdle, list: s.listIdle }));
      assert.ok(s.topoIds.length < 45, label + ': mixed window topology hides idle agents ' + JSON.stringify(s.topoIds));
      await shot('w2-mixed');

      // An interval with no events hides every agent, and says so rather than blaming the filter.
      await page.evaluate(([s, e, t]) => {
        tlBackLive(); tlResetZoom();
        tlSetWindow(s, e);
        tlScrub(t);
      }, [at('2027-01-02T05:15:05Z'), at('2027-01-02T17:37:09Z'), at('2027-01-02T08:43:59Z')]);
      await waitSettled(page, 400);
      const empty = await page.evaluate(() => ({ rows: tlBucketRows().length, text: document.querySelector('#topo')?.textContent || '', shown: document.querySelectorAll('#topo [data-open^="agent:"]').length }));
      if (empty.rows === 0) {
        assert.equal(empty.shown, 0, label + ': empty interval hides idle agents');
        assert.ok(empty.text.includes('No agents active in this window'), label + ': empty interval says no agents were active: ' + empty.text.slice(0, 200));
        assert.ok(!empty.text.includes('No agent matches the filter'), label + ': empty interval does not blame the filter');
      }

      await page.evaluate(() => { tlResetZoom(); });
      await waitSettled(page, 300);
      s = await read(page);
      assert.equal(s.topoIdle, '', label + ': Reset removes the topology idle control');
      assert.equal(await page.locator('#topo [data-open^="agent:"]').count() >= 44, true, label + ': Reset restores the topology agents');
      assert.deepEqual(errors, [], label + ': no browser errors');
      console.log('ok   ' + label + ': replay lines and idle agents');
    } catch (e) {
      failed = true;
      console.error('FAIL ' + label + ': ' + (e.stack || e));
    } finally {
      if (opened) await opened.ctx.close();
    }
  }
} finally {
  await browser.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
process.exit(failed ? 1 : 0);
