// Replay shows the playhead's traffic; Events counts match; timeline presets widen the window.
// Usage: node e2e/replay-window.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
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
const browser = await chromium.launch();

function fixtures() {
  const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
  const now = Date.now(), delta = now - Date.parse(v.generatedAt);
  const shift = s => s ? new Date(Date.parse(s) + delta).toISOString() : s;
  v.generatedAt = new Date(now).toISOString();
  v.range = '7d';
  for (const e of v.events) e.ts = shift(e.ts);
  for (const r of v.routes) r.last = shift(r.last);
  const route = structuredClone(v.routes.find(r => !r.historicalGateway && !r.bypass && r.kind !== 'egress' && v.agents.some(a => a.id === r.agent)) ||
    v.routes.find(r => !r.historicalGateway && v.agents.some(a => a.id === r.agent)));
  assert.ok(route, 'fixture has a route');
  const event = (ts, extra = {}) => ({
    ts: new Date(ts).toISOString(), agent: route.agent, title: route.kind === 'llm' ? 'LLM call · ' + route.item : 'Recorded tool call',
    detail: 'allowed', kind: 0, to: route.to, item: route.item, route: { ...route, calls: 1, last: new Date(ts).toISOString() }, ...extra
  });
  const events = [];
  for (let i = 0; i < 12; i++) {
    const ts = now - 2 * 86400e3 + i * 1000;
    events.push(event(ts, i === 0 ? { title:'sandbox resumed', detail:'Agent Substrate', kind:3, to:'', item:'', route:undefined } : {}));
  }
  events.push(event(now - 20 * 86400e3, { title:'Twenty days earlier' }));
  events.push(event(now - 10 * 60000, { title:'Recent event' }));
  let zoomWindow;
  const zoomEvents = [];
  {
    const start = now - 4 * 86400e3;
    const other = v.agents.find(a => a.id !== route.agent)?.id || route.agent;
    const gw = route.via?.[0] || v.gateways[0].id;
    const definitions = [
      [1, { agent:route.agent, to:'bypass-test', kind:'mcp', item:'direct-test', calls:31, via:[], bypass:true }, 2],
      [1, { agent:other, to:'egress-test', kind:'egress', item:'egress-test', calls:3, via:[], denied:{ at:'egress', policy:'atenet-egress' } }, 1],
      [2, { agent:route.agent, to:'mcp-ledger', kind:'mcp', item:'read_ledger', calls:3, via:[gw], denied:{ at:gw, policy:'tool-authz' } }, 1]
    ];
    for (const [count, r, kind] of definitions) {
      v.routes.push({ ...r, last:new Date(start + 8 * 60000).toISOString() });
      for (let i = 0; i < count; i++) {
        const ts = start + 8 * 60000 + zoomEvents.length * 100;
        zoomEvents.push({ ts:new Date(ts).toISOString(), agent:r.agent, title:'Zoomed request', detail:'', kind, to:r.to, item:r.item,
          route:{ ...r, calls:1, last:new Date(ts).toISOString() } });
      }
    }
    zoomWindow = { start, busy:start + 8 * 60000 + 200, empty:start + (14 * 60 + 43) * 1000 };
  }
  events.push(...zoomEvents);
  events.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  // The live feed contains only recent events, as the capped server feed does.
  const recent = events.filter(e => Date.parse(e.ts) > now - 3600e3).map(({ route, ...e }) => e);
  v.events = recent;
  v.eventTotal = events.length;
  const history = range => {
    const ms = { '1h':3600e3, '24h':86400e3, '7d':7 * 86400e3, '30d':30 * 86400e3 }[range];
    const list = events.filter(e => Date.parse(e.ts) >= now - ms);
    return { from:new Date(now - ms).toISOString(), to:new Date(now).toISOString(), earliest:list.at(-1)?.ts,
      events:list, servers:v.servers, llms:v.llms, coverage:[], truncated:false,
      retention:[{ source:'ClickHouse traces', hours:168, detail:'ClickHouse traces are kept for 7 days' }], warnings:[] };
  };
  return { v, history, zoomWindow, busy:now - 2 * 86400e3 + 5000, empty:now - 2 * 86400e3 - 12 * 3600e3 };
}

async function state(page) {
  return page.evaluate(() => {
    const tabs = Object.fromEntries([...document.querySelectorAll('[data-evfilter]')].map(b => [b.dataset.evfilter, Number(b.querySelector('.evn').textContent.replace(/[^0-9]/g, ''))]));
    const bucket = ACT.at == null ? null : tlCurrentBucket();
    const w = document.querySelector('[data-tl-window]');
    const visible = e => { for (let n = e; n && n.nodeType === 1; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden') return false; } return true; };
    return {
      tabs, count:eventsShown().length,
      events:eventsShown().map(e => tlTs(e)),
      rows:[...document.querySelectorAll('#evlist .evrow')].map(e => +e.dataset.ts),
      empty:document.querySelector('[data-ev-empty]')?.textContent || '',
      eventHeight:document.querySelector('.events')?.getBoundingClientRect().height || 0,
      normalDots:[...document.querySelectorAll('#topo .pk, #topo .lodpk')].filter(visible).length,
      dots:[...document.querySelectorAll('#topo .tl-replay-dot')].filter(visible).length,
      active:document.querySelectorAll('#topo .tl-active').length,
      lines:document.querySelectorAll('#topo path.ln, #topo path.trunk').length,
      note:document.querySelector('[data-tl-topo-note]')?.textContent || '',
      bucket,
      width:+w.dataset.end - +w.dataset.start,
      label:w.textContent,
      availability:document.querySelector('[data-tl-availability]')?.textContent || ''
    };
  });
}


async function zoomedReplay(page, f, liveSite, label, shot, secondary = null) {
  const times = secondary || (liveSite ? {
    start:Date.parse('2027-01-01T11:28:00Z'),
    busy:Date.parse('2027-01-01T11:36:30Z'),
    empty:Date.parse('2027-01-01T11:42:43Z')
  } : f.zoomWindow);
  const previous = await page.evaluate(() => ({ grouped:TG.grouped, speed:ACT.speed }));
  const read = () => page.evaluate(() => {
    window.frame?.(7);
    const visible = e => {
      for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
      }
      return true;
    };
    const svg = document.querySelector('#topo'), b = tlCurrentBucket();
    const info = tlWithReplay(() => ({
      routes:ROUTES.map(r => ({ to:r.to, calls:r.calls })),
      total:TOTAL,
      bypass:callsOf(ROUTES.filter(r => r.bypass && !r.historicalGateway)),
      destinations:Object.fromEntries([...svg.querySelectorAll('.destcard')].map(c => {
        const id = c.dataset.dest;
        return [id, callsOf(id === 'more' ? [] : routesTo(id))];
      }))
    }));
    return {
      at:ACT.at, width:tlWindow().end - tlWindow().start,
      events:tlReplayRows().filter(e => tlIn(tlTs(e), b)).length,
      pixels:[...svg.querySelectorAll('.pk, .lodpk, .tl-replay-dot')].filter(visible).length,
      replayDots:[...svg.querySelectorAll('.tl-replay-dot')].filter(visible).length,
      lines:svg.querySelectorAll('path.ln, path.trunk').length,
      pills:[...svg.querySelectorAll('.linepill')].filter(visible).map(e => e.querySelector('text')?.firstChild?.textContent.trim()),
      destinations:[...svg.querySelectorAll('.destcard')].filter(c => c.dataset.dest !== 'more').map(c => ({
        id:c.dataset.dest, text:c.textContent, count:c.querySelector('.destcount tspan')?.textContent
      })),
      phone:[...document.querySelectorAll('.topomobile .tm-dest')].map(e => e.textContent),
      note:document.querySelector('[data-tl-topo-note]')?.textContent || '',
      info
    };
  });

  for (const grouped of [false, true]) {
    const busy = await page.evaluate(({ times, grouped }) => {
      tlStop();
      TG.grouped = grouped;
      tlScrub(times.busy);
      tlSetWindow(times.start, times.start + 15 * 60000, null, true);
      let at = times.busy;
      if (!tlBucketRows().some(e => e[5] && e[4] !== 3)) {
        let e = tlReplayRows().filter(e => tlTs(e) >= times.start && tlTs(e) < times.start + 15 * 60000 && e[5] && e[4] !== 3 && A[e[1]])
          .sort((a, b) => Math.abs(tlTs(a) - times.busy) - Math.abs(tlTs(b) - times.busy))[0];
        if (!e) e = tlReplayRows().filter(e => tlTs(e) >= times.start && tlTs(e) < times.start + 15 * 60000)
          .sort((a, b) => Math.abs(tlTs(a) - times.busy) - Math.abs(tlTs(b) - times.busy))[0];
        if (e) at = tlTs(e);
      }
      tlScrub(at);
      if (document.querySelector('.topo.phone-list')) document.querySelector('[data-phone-diagram]').click();
      ACT.speed = 10;
      ACT.playing = true;
      tlPaintTopo();
      return at;
    }, { times, grouped });
    await waitSettled(page, 100);
    await page.evaluate(() => { ACT.playing = true; tlPaintTopo(); });
    const active = await read();
    const name = label + (grouped ? ' namespaces' : ' agents');
    assert.equal(active.width, 15 * 60000, name + ': zoomed to 15 minutes');
    assert.ok(active.events > 0, name + ': zoomed busy bucket has events');
    if (liveSite && !secondary && active.info.total === 0) {
      assert.equal(active.pixels, 0, name + ': lifecycle events alone do not move packets');
      assert.match(active.note, /No requests at this time/);
      assert.deepEqual(active.pills, []);
    } else assert.ok(active.replayDots > 0, name + ': zoomed busy bucket shows replay packets ' + JSON.stringify(active));
    assert.ok(!active.destinations.some(d => /(?:^|\s)(7d|24h|1h|30d)$/.test(d.text)), name + ': destination cards do not show the whole range');
    for (const d of active.destinations) {
      assert.equal(d.count, active.info.destinations[d.id] + ' req', name + ': destination count matches the current bucket ' + JSON.stringify(d));
      assert.match(d.text, /replay$/, name + ': destination identifies replay');
    }
    const bypass = active.pills.filter(t => t.startsWith('bypass ·'));
    if (active.info.bypass) {
      assert.equal(bypass.length, 1, name + ': bypass pill ' + JSON.stringify(active.pills));
      assert.ok(bypass[0].includes(active.info.bypass + (active.info.bypass === 1 ? ' request' : ' requests')), name + ': bypass pill count ' + bypass[0]);
    } else assert.equal(bypass.length, 0);
    if (!liveSite) {
      assert.equal(active.info.total, 4);
      assert.ok(active.pills.some(t => t.startsWith('bypass ·')), name + ': busy bypass pill');
      assert.ok(active.pills.some(t => t.startsWith('egress blocked ·')), name + ': busy egress pill');
      assert.ok(active.pills.some(t => /^2 denied requests/.test(t)), name + ': busy denied pill ' + JSON.stringify(active.pills));
    }
    if (!grouped) await shot('zoom-busy-topology', '.topo');
    const playback = await page.evaluate(() => {
      ACT.playing = true; ACT.speed = 10;
      let steps = 0, bad = [];
      while (ACT.at < tlWindow().end && steps++ < 100) {
        const before = ACT.at;
        tlTick(100);
        window.frame?.(steps);
        if (!tlBucketRows().length) {
          const dots = document.querySelectorAll('#topo .tl-replay-dot').length;
          const normal = [...document.querySelectorAll('#topo .pk, #topo .lodpk')].filter(e => getComputedStyle(e).display !== 'none').length;
          if (dots || normal) bad.push({ at:new Date(ACT.at).toISOString(), dots, normal });
        }
        if (ACT.at <= before || !ACT.playing) break;
      }
      tlStop();
      return { steps, bad };
    });
    assert.deepEqual(playback.bad, [], name + ': playback at 10x has no packets in empty buckets');
    await page.evaluate(t => {
      tlScrub(t);
      ACT.playing = true;
      tlPaintTopo();
      window.frame?.(8);
    }, times.empty);
    const empty = await read();
    assert.equal(empty.events, 0, name + ': selected zoomed playhead is empty');
    assert.equal(empty.pixels, 0, name + ': no visible packets after the active bucket ' + JSON.stringify(empty));
    assert.equal(empty.lines, 0, name + ': no remaining lines');
    assert.deepEqual(empty.pills, [], name + ': no bypass, egress or denied pills');
    assert.match(empty.note, /Nothing happened at this time/);
    for (const d of empty.destinations) {
      assert.equal(d.count, '0 req', name + ': empty destination count ' + JSON.stringify(d));
      assert.match(d.text, /replay$/);
    }
    if (!grouped) await shot('zoom-empty-topology', '.topo');
    await page.evaluate(() => { ACT.playing = false; });
    console.log('ok   ' + name + ': 15-minute window and 10x playback');
  }
  await page.evaluate(previous => {
    tlStop();
    TG.grouped = previous.grouped;
    ACT.speed = previous.speed;
    document.querySelector('[data-evfilter="all"]')?.click();
    tlResetZoom();
  }, previous);
}

try {
  const configs = process.env.REPLAY_ALL === '1'
    ? [[1024,720,'light'],[1024,720,'dark'],[1440,900,'light'],[1440,900,'dark'],[390,844,'light'],[390,844,'dark']]
    : [[1440,900,'light'],[1024,720,'dark']];
  for (const [w, h, theme] of configs) {
    const label = w + 'x' + h + '-' + theme;
    const ctx = await browser.newContext({ viewport:{ width:w, height:h }, colorScheme:theme, reducedMotion:'no-preference', hasTouch:w < 1100 });
    const page = await ctx.newPage(), errors = [], requests = [];
    page.on('pageerror', e => errors.push(e.message));
    const f = fixtures();
    if (server) {
      await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const u = new URL(route.request().url());
        if (u.pathname === '/api/v5') return route.fulfill({ json:{ ...f.v, range:u.searchParams.get('range') || '7d' } });
        if (u.pathname === '/api/timeline') {
          const range = u.searchParams.get('range') || '7d';
          requests.push(range);
          return route.fulfill({ json:f.history(range) });
        }
        if (u.pathname === '/api/snapshot') return route.fulfill({ json:{ events:[] } });
        return route.fulfill({ status:404, json:{ error:'not available in this test' } });
      });
    }
    try {
      await page.goto(base + '?oncall=0&theme=' + theme);
      await page.waitForFunction(() => window.ready && window.FACTORY && document.querySelector('.agents'), null, { timeout:30000 });
      await page.waitForFunction(() => typeof ACT !== 'undefined' && ACT.historyData && !ACT.historyLoading, null, { timeout:server ? 15000 : 130000 });
      await waitSettled(page, 300);
      const toast = page.locator('#approvals-toast');
      for (let i = 0; i < 20 && await toast.isVisible(); i++) await toast.locator('[data-approval-toast-dismiss]').click();

      let busy = f.busy, empty = f.empty;
      if (!server) {
        const p = await page.evaluate(() => {
          tlResetZoom();
          const w = tlWindow(), n = tlBuckets(), span = (w.end - w.start) / n;
          const es = tlBucketRows();
          const all = tlReplayRows();
          let b = null;
          for (let i = 0; i < all.length; i++) {
            const e = all[i];
            if (e[5] && e[4] !== 3 && A[e[1]]) { b = tlTs(e); break; }
          }
          let empty = null;
          for (let i = 1; i < n - 1; i++) {
            const a = w.start + i * span, z = a + span;
            if (!all.some(e => tlTs(e) >= a - span && tlTs(e) < z + span)) { empty = a + span / 2; break; }
          }
          return { b, empty };
        });
        assert.ok(p.b != null && p.empty != null, label + ': live data has a busy and an empty interval');
        busy = p.b; empty = p.empty;
      }

      const shot = async (name, selector) => {
        if (!out) return;
        await page.locator(selector).first().evaluate(e => e.scrollIntoView({ block:'center' }));
        await waitSettled(page, 120);
        await page.screenshot({ path:join(out, label + '-' + name + '.png') });
      };

      await page.evaluate(t => { tlScrub(t); tlPlay(); }, empty);
      await page.waitForTimeout(100);
      await page.evaluate(t => { tlStop(); tlScrub(t); }, empty);
      // Check both paused and playing states at the empty playhead.
      await page.evaluate(() => { ACT.playing = true; tlPaintTopo(); window.frame?.(5); });
      let s = await state(page);
      assert.equal(s.normalDots, 0, label + ': no ordinary packets in an empty bucket');
      assert.equal(s.dots, 0, label + ': no replay packets in an empty bucket ' + JSON.stringify(s));
      assert.equal(s.active, 0, label + ': no highlighted lines in an empty bucket');
      assert.equal(s.lines, 0, label + ': no other traffic drawn for an empty bucket');
      assert.match(s.note, /Nothing happened at this time/);
      assert.equal(s.count, 0);
      assert.equal(s.tabs.all, 0);
      assert.ok(s.empty && !/No events.*in the last 7 days/.test(s.empty), label + ': empty message names the replay interval: ' + s.empty);
      await page.evaluate(() => { ACT.playing = false; });
      await shot('empty-topology', '.topo');
      await shot('empty-events', '.events');
      s = await state(page);
      const compact = await page.locator('.events').evaluate(e => e.offsetHeight);
      assert.ok(compact < 260, label + ': empty Events panel is compact (' + compact + 'px)');

      await page.evaluate(t => { tlScrub(t); ACT.playing = true; tlPaintTopo(); window.frame?.(5); }, busy);
      if (await page.locator('.topo.phone-list').count()) {
        assert.ok(await page.locator('.topomobile .tl-replay-card').count() > 0, label + ': busy phone list highlights active agents');
        await shot('busy-phone-list', '.topo');
        // The phone defaults to a list; packets are drawn in its diagram view.
        await page.locator('[data-phone-diagram]').dispatchEvent('click');
        await page.evaluate(() => { ACT.playing = true; tlPaintTopo(); window.frame?.(5); });
      }
      s = await state(page);
      assert.equal(s.normalDots, 0, label + ': ordinary packet animation stays off during replay');
      assert.ok(s.dots > 0 && s.active > 0, label + ': busy bucket shows packets and active lines ' + JSON.stringify(s));
      assert.ok(s.count > 0, label + ': busy bucket has events');
      assert.equal(s.tabs.all, s.count, label + ': All count equals list length');
      assert.deepEqual([...s.events].sort((a, b) => b - a), s.events, label + ': events are newest first');
      const matching = await page.evaluate(() => {
        const w = tlEventsWindow(), b = tlCurrentBucket();
        return {
          allInWindow:eventsShown().every(e => tlIn(tlTs(e), w)),
          current:eventsShown().filter(e => tlIn(tlTs(e), b)).length
        };
      });
      assert.ok(matching.allInWindow && matching.current > 0, label + ': events match the playhead');
      for (const k of ['agents','mcp','llm','chat','all']) {
        await page.locator('[data-evfilter="' + k + '"]').dispatchEvent('click');
        const t = await state(page);
        assert.equal(t.tabs[k], t.count, label + ': ' + k + ' tab count equals the list length');
        await page.locator('#evlist').evaluate(e => { e.scrollTop = 0; });
      }
      await page.evaluate(() => { ACT.playing = false; tlPaintTopo(); });
      await shot('busy-topology', '.topo');
      await shot('busy-events', '.events');

      // A drag-selected window lists that window and follows playback within it.
      if (server) {
        await page.evaluate(t => { tlSetWindow(t - 60 * 60000, t + 3 * 3600e3, null, true); tlScrub(t); }, busy);
        s = await state(page);
        const bucketEvents = await page.evaluate(() => ({
          bucket: tlBucketRows().length,
          selected: tlReplayRows().filter(e => tlTs(e) >= tlWindow().start && tlTs(e) <= tlWindow().end).length
        }));
        assert.equal(bucketEvents.selected, 12, label + ': selected window contains its twelve events');
        assert.equal(s.count, bucketEvents.bucket, label + ': Events lists the playhead interval, as the Topology does');
        assert.equal(s.tabs.all, bucketEvents.bucket);
        await page.evaluate(() => tlTick(250));
        s = await state(page);
        assert.equal(s.tabs.all, s.count);

        await page.locator('[data-evfilter="chat"]').dispatchEvent('click');
        await page.evaluate(() => ACT.at);
        s = await state(page);
        assert.equal(s.tabs.chat, 0);
        assert.ok(s.empty, label + ': changing to an empty tab shows the empty state');
        await page.locator('[data-evfilter="all"]').dispatchEvent('click');
      }

      await page.locator('[data-tl-preset="1h"]').dispatchEvent('click');
      const hour = await state(page);
      assert.ok(Math.abs(hour.width - 3600e3) < 2000, label + ': Hour preset');
      await page.locator('[data-tl-preset="24h"]').dispatchEvent('click');
      assert.ok(Math.abs((await state(page)).width - 86400e3) < 2000, label + ': Day preset');
      await page.locator('[data-tl-preset="7d"]').dispatchEvent('click');
      const week = await state(page);
      assert.ok(Math.abs(week.width - 7 * 86400e3) < 2000, label + ': Week preset');
      await page.locator('[data-tl-preset="30d"]').dispatchEvent('click');
      if (server) await page.waitForFunction(() => ACT.historyData?.range === '30d', null, { timeout:15000 });
      else await page.waitForFunction(() => ACT.historyData?.range === '30d', null, { timeout:130000 });
      const month = await state(page);
      assert.ok(Math.abs(month.width - 30 * 86400e3) < 2000 && month.width > week.width, label + ': Month preset widens the window');
      assert.notEqual(month.label, week.label);
      assert.match(month.label, /^30 days/);
      assert.match(month.availability, /Data from/);
      if (server) {
        assert.ok(requests.includes('30d'), label + ': Month fetches 30 days from the server');
        assert.match(month.availability, /ClickHouse traces are kept for 7 days/);
      }
      await shot('month', '#timeline');

      await zoomedReplay(page, f, !server, label, shot);
      if (!server) {
        const secondary = await page.evaluate(() => {
          const rows = tlReplayRows().filter(e => e.routeInfo && A[e.routeInfo.agent] && Date.now() - tlTs(e) < 6 * 86400e3);
          const historical = r => r.historicalGateway || DEST[r.to]?.historicalGateway || ROUTES.some(x => x.historicalGateway && x.to === r.to);
          const drawable = rows.filter(e => e[1] === e.routeInfo.agent && A[e[1]] && !historical(e.routeInfo));
          const preferred = drawable.find(e => !e.routeInfo.bypass && e.routeInfo.kind !== 'egress' && (e.routeInfo.via || []).length &&
            !String(e.routeInfo.agent).startsWith('workload:') && e.routeInfo.agent !== 'not-an-agent') || drawable.find(e => (e.routeInfo.via || []).length) || rows[0];
          if (!preferred) return null;
          const busy = tlTs(preferred), start = busy - 8 * 60000;
          return { start, busy, empty:null };
        });
        assert.ok(secondary, label + ': live data has a request for the additional 15-minute window');
        secondary.empty = await page.evaluate(t => {
          tlScrub(t.busy); tlSetWindow(t.start, t.start + 15 * 60000, null, true);
          const w = tlWindow(), n = tlBuckets(), span = (w.end - w.start) / n;
          for (let i = n - 2; i > 0; i--) {
            const at = w.start + (i + .5) * span;
            if (at > t.busy + span && !tlReplayRows().some(e => tlTs(e) >= w.start + i * span && tlTs(e) < w.start + (i + 1) * span)) return at;
          }
          return null;
        }, secondary);
        assert.ok(secondary.empty, label + ': additional window has an empty later bucket');
        await zoomedReplay(page, f, true, label, (name, selector) => shot('request-' + name, selector), secondary);
      }

      // Every zoom-out control reaches the month level.
      await page.evaluate(() => tlResetZoom());
      for (let i = 0; i < 6; i++) {
        const before = await state(page);
        if (before.width >= 30 * 86400e3 - 2000) break;
        await page.locator('[data-tl-out]').dispatchEvent('click');
      }
      assert.ok(Math.abs((await state(page)).width - 30 * 86400e3) < 2000, label + ': minus zooms out to a month');

      const gesture = await page.evaluate(() => {
        const lanes = document.querySelector('#timeline [data-tl-lanes]');
        const r = lanes.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        const fire = (target, type, id, cx, cy, pointerType = 'touch') => target.dispatchEvent(new PointerEvent(type, { bubbles:true, cancelable:true, pointerId:id, pointerType, clientX:cx, clientY:cy, button:0, buttons:type === 'pointerup' ? 0 : 1 }));
        tlResetZoom();
        fire(lanes, 'pointerdown', 11, x - 100, y);
        fire(lanes, 'pointerdown', 12, x + 100, y);
        fire(lanes, 'pointermove', 11, x - 20, y);
        fire(lanes, 'pointermove', 12, x + 20, y);
        fire(lanes, 'pointerup', 11, x - 20, y);
        fire(lanes, 'pointerup', 12, x + 20, y);
        const pinch = tlWindow();
        tlResetZoom();
        const axis = document.querySelector('#timeline [data-tl-axis]'), ar = axis.getBoundingClientRect();
        fire(axis, 'pointerdown', 21, ar.left + ar.width / 2, ar.top + 5, 'mouse');
        fire(axis, 'pointermove', 21, ar.left + ar.width / 2, ar.top - 150, 'mouse');
        fire(axis, 'pointerup', 21, ar.left + ar.width / 2, ar.top - 150, 'mouse');
        const drag = tlWindow();
        return { pinch:pinch.end - pinch.start, drag:drag.end - drag.start };
      });
      assert.ok(gesture.pinch > 7 * 86400e3 + 1000 && Math.abs(gesture.pinch - 30 * 86400e3) < 2000, label + ': pinch zooms out to a month ' + JSON.stringify(gesture));
      assert.ok(Math.abs(gesture.drag - 30 * 86400e3) < 2000, label + ': dragging the axis zooms out to a month ' + JSON.stringify(gesture));

      await page.evaluate(() => tlBackLive());
      await page.waitForFunction(() => isLive() && !REPLAY && document.querySelector('#evlist'), null, { timeout:15000 });
      await waitSettled(page, 200);
      const live = await page.evaluate(() => ({
        same:JSON.stringify(eventsBase().map(e => tlTs(e))) === JSON.stringify(EVENTS.filter(e => (!agFiltered() || matchAgents().some(a => a.id === e[1])) && (!SRCF || callerKeyOf(e) === SRCF)).map(e => tlTs(e))),
        note:!!document.querySelector('[data-tl-topo-note]'),
        scrub:document.documentElement.classList.contains('tl-scrubbing')
      }));
      assert.deepEqual(live, { same:true, note:false, scrub:false }, label + ': Back to live restores recent events and live topology');
      assert.deepEqual(errors, [], label + ': no script errors');
      console.log('ok   ' + label + ': replay topology, Events and timeline presets');
    } catch (e) {
      console.error('failed ' + label, e);
      if (errors.length) console.error('page errors', errors);
      if (out) await page.screenshot({ path:join(out, label + '-failed.png') }).catch(() => {});
      throw e;
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  if (server) await server.close?.(); 
  if (server?.httpServer?.listening) await new Promise(done => server.httpServer.close(done));
}
