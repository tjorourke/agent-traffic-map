// Agent list defaults, compact empty state, approval notification spacing and timeline playback and zoom.
// Usage: node e2e/agent-list-timeline.mjs [base url] [screenshot directory]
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

async function open(w, h, theme, query = 'fleet=1k') {
  const touch = w < 1100;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, colorScheme: theme, reducedMotion: 'reduce' });
  const page = await ctx.newPage(), errors = [];
  // The offline checks must not depend on a live server when returning from Replay to Live.
  if (server) {
    await page.route(url => url.pathname === '/api/v5', async route => {
      const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
      v.range = new URL(route.request().url()).searchParams.get('range') || '7d';
      const delta = Date.now() - Date.parse(v.generatedAt);
      v.generatedAt = new Date().toISOString();
      for (const r of v.routes) if (r.last) r.last = new Date(Date.parse(r.last) + delta).toISOString();
      await route.fulfill({ json: v });
    });
    await page.route(url => url.pathname === '/api/snapshot', route => route.fulfill({ json: { events: [] } }));
  }
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '?oncall=0&' + query + '&theme=' + theme);
  await page.waitForFunction(() => window.ready && window.FACTORY && document.querySelector('.agents'), null, { timeout: 30000 });
  await waitSettled(page, 300);
  return { ctx, page, errors, touch, label: w + 'x' + h + ' ' + theme };
}
const press = (t, selector) => {
  const l = typeof selector === 'string' ? t.page.locator(selector) : selector;
  return t.touch ? l.tap() : l.click();
};
async function shot(t, name, selector) {
  if (!out) return;
  await t.page.locator(selector).evaluate(e => e.scrollIntoView({ block: 'center' }));
  await waitSettled(t.page, 120);
  await t.page.screenshot({ path: join(out, t.label.replace(/ /g, '-') + '-' + name + '.png') });
}
async function listState(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.agents'), box = el.querySelector('.vl');
    return {
      filters: [...AG.f],
      rows: el.querySelectorAll('.grouprow,.agentrow').length,
      visible: [...el.querySelectorAll('.grouprow,.agentrow')].some(e => e.getBoundingClientRect().height > 0),
      counts: [...el.querySelectorAll('[data-agf] b')].map(e => Number(e.textContent.replace(/[^0-9.]/g, ''))),
      height: el.getBoundingClientRect().height / (el.getBoundingClientRect().width / el.offsetWidth || 1),
      listHeight: box.getBoundingClientRect().height / (el.getBoundingClientRect().width / el.offsetWidth || 1),
      text: box.innerText,
      url: location.search
    };
  });
}
async function checkDefault(t) {
  await t.page.locator('.agents').evaluate(e => e.scrollIntoView({ block: 'start' }));
  const s = await listState(t.page);
  assert.deepEqual(s.filters, [], t.label + ': no default filters');
  assert.ok(s.rows > 0 && s.visible, t.label + ': agent list shows agents');
  assert.ok(s.counts.filter(n => n > 0).length > 0, t.label + ': non-zero filter counts');
  return s;
}
async function checkToast(t) {
  const s = await t.page.evaluate(() => {
    const toast = document.getElementById('approvals-toast');
    if (!toast || toast.hidden) return null;
    const r = toast.getBoundingClientRect(), narrow = document.documentElement.classList.contains('narrow');
    const area = document.getElementById(narrow ? 'page' : 'stage').getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, areaBottom: area.bottom, width: innerWidth, heightWindow: innerHeight };
  });
  assert.ok(s, t.label + ': approval notification remains visible');
  assert.ok(s.areaBottom <= s.top + 1, t.label + ': page ends above the approval notification ' + JSON.stringify(s));
  assert.ok(s.left >= 0 && s.right <= s.width + 1 && s.bottom <= s.heightWindow + 1, t.label + ': notification fits in the window');
}
const timelineState = page => page.evaluate(() => {
  const l = document.querySelector('#timeline [data-tl-lanes]'), c = l.querySelector('.tl-cursor');
  return {
    window: document.querySelector('[data-tl-window]')?.textContent,
    start: +l.dataset.start, span: +l.dataset.span, n: +l.dataset.n,
    width: +l.dataset.span * +l.dataset.n,
    cells: l.querySelectorAll('.tl-lane:first-child .tl-cells i').length,
    levels: [...l.querySelectorAll('.tl-cells i')].map(e => e.dataset.lv).join(''),
    zoom: ACT.zoom,
    at: ACT.at, playing: ACT.playing,
    cursor: c ? parseFloat(c.style.left) : null,
    time: document.querySelector('[data-tl-when]')?.textContent,
    speed: document.querySelector('[data-tl-speed="10"]')?.getAttribute('aria-pressed'),
    play: document.querySelector('[data-tl-play]')?.getAttribute('aria-pressed'),
    playText: document.querySelector('[data-tl-play]')?.textContent,
    topoTick: document.getElementById('topo')?.dataset.tlTick,
    dots: document.querySelectorAll('#topo .tl-replay-dot').length,
    active: document.querySelectorAll('#topo .tl-active').length
  };
});

try {
  for (const [w, h, theme] of [[1024, 720, 'dark'], [800, 1000, 'light'], [1440, 900, 'light'], [390, 844, 'dark']]) {
    const t = await open(w, h, theme);
    try {
      await checkDefault(t);
      await checkToast(t);
      await shot(t, 'agents', '.agents');

      // The combination reported from the iPad: no agent is running, denied and bypassing the gateway at once.
      await press(t, '[data-agf="running"]');
      await press(t, '[data-agf="denied"]');
      await press(t, '[data-agf="bypass"]');
      const impossible = await t.page.evaluate(() => matchAgents().length);
      if (impossible) {
        await t.page.locator('.agents [data-taq]').fill('no-such-agent-for-this-test');
      }
      await waitSettled(t.page, 100);
      const empty = await listState(t.page);
      assert.match(empty.text, /No agents match/, t.label);
      assert.ok(empty.listHeight <= 80, t.label + ': compact empty list ' + JSON.stringify(empty));
      assert.ok(empty.height < 480, t.label + ': compact empty panel ' + empty.height);
      assert.ok(empty.counts.some(n => n > 0) || impossible, t.label + ': empty combination keeps individual counts');
      await shot(t, 'empty', '.agents');
      await press(t, '.agents .agpills [data-agf-clear]');
      const full = await checkDefault(t);
      assert.ok(full.height > empty.height, t.label + ': clearing filters restores the list height');

      await t.page.evaluate(() => setMode('replay'));
      await t.page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
      const initial = await timelineState(t.page);
      assert.ok(Math.abs(initial.width - 7 * 86400e3) < 1000, t.label + ': default seven-day timeline');

      await press(t, '[data-tl-in]');
      const zoomed = await timelineState(t.page);
      assert.ok(zoomed.width < initial.width, t.label + ': zoom in narrows the window');
      assert.notEqual(zoomed.window, initial.window, t.label + ': zoom changes the window label');
      assert.ok(zoomed.span < initial.span, t.label + ': zoom increases bucket detail');
      await press(t, '[data-tl-out]');
      let s = await timelineState(t.page);
      assert.equal(s.zoom, null, t.label + ': zoom out restores the full range');
      await press(t, '[data-tl-in]');
      await press(t, '[data-tl-reset]');
      s = await timelineState(t.page);
      assert.equal(s.zoom, null, t.label + ': reset restores the full range');
      assert.ok(Math.abs(s.width - initial.width) < 1000);

      // Wheel zoom with Ctrl, as sent by a trackpad pinch.
      const plot = await t.page.locator('#timeline .tl-cells').first().boundingBox();
      await t.page.mouse.move(plot.x + plot.width / 2, plot.y + plot.height / 2);
      await t.page.keyboard.down('Control');
      await t.page.mouse.wheel(0, -200);
      await t.page.keyboard.up('Control');
      await t.page.waitForFunction(() => ACT.zoom !== null);
      await press(t, '[data-tl-reset]');

      await shot(t, 'timeline', '#timeline');
      let cdp = t.touch ? await t.ctx.newCDPSession(t.page) : null;
      const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p[0], y: p[1], id: i + 1 })) });
      await t.page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
      let p = await t.page.locator('#timeline .tl-cells').first().boundingBox();
      const y = p.y + p.height / 2;
      if (t.touch) {
        const before = await t.page.evaluate(() => document.getElementById('page').scrollTop);
        await touch('touchStart', [[p.x + p.width * .5, y + 20]]);
        for (let i = 1; i <= 8; i++) {
          await touch('touchMove', [[p.x + p.width * .5, y + 20 - i * 10]]);
          await t.page.waitForTimeout(20);
        }
        await touch('touchEnd', []);
        await t.page.waitForTimeout(400);
        const after = await t.page.evaluate(() => ({ scroll: document.getElementById('page').scrollTop, zoom: ACT.zoom, at: ACT.at }));
        assert.ok(after.scroll > before + 10, t.label + ': swiping the timeline scrolls the page ' + JSON.stringify({ before, after }));
        assert.equal(after.zoom, null, t.label + ': swipe does not zoom');
        assert.equal(after.at, null, t.label + ': swipe does not move the playhead');

        // Let scrolling momentum finish before the next gesture.
        await t.page.waitForTimeout(500);
        await t.page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
        p = await t.page.locator('#timeline .tl-cells').first().boundingBox();
        const yy = p.y + 15;
        await touch('touchStart', [[p.x + p.width * .2, yy]]);
        await t.page.waitForTimeout(420);
        for (let i = 1; i <= 5; i++) {
          await touch('touchMove', [[p.x + p.width * (.2 + i * .08), yy]]);
          await t.page.waitForTimeout(25);
        }
        await touch('touchEnd', []);
      } else {
        await t.page.mouse.move(p.x + p.width * .2, y);
        await t.page.mouse.down();
        await t.page.mouse.move(p.x + p.width * .6, y, { steps: 6 });
        await t.page.mouse.up();
      }
      await t.page.waitForFunction(() => ACT.zoom !== null, null, { timeout: 5000 });
      s = await timelineState(t.page);
      assert.ok(Math.abs(s.width / initial.width - .4) < .06, t.label + ': dragging selects the corresponding window ' + s.width / initial.width);

      if (t.touch) {
        const before = s.width;
        p = await t.page.locator('#timeline .tl-cells').first().boundingBox();
        const cx = p.x + p.width / 2, yy = p.y + 15;
        await touch('touchStart', [[cx - 30, yy], [cx + 30, yy]]);
        for (let i = 1; i <= 5; i++) {
          await touch('touchMove', [[cx - 30 - i * 8, yy], [cx + 30 + i * 8, yy]]);
          await t.page.waitForTimeout(25);
        }
        await touch('touchEnd', []);
        await t.page.waitForTimeout(100);
        s = await timelineState(t.page);
        assert.ok(s.width < before, t.label + ': pinching out zooms in');
      }
      await t.page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
      await press(t, '[data-tl-speed="10"]');
      await press(t, '[data-tl-play]');
      const first = await timelineState(t.page);
      assert.equal(first.speed, 'true', t.label + ': 10x is pressed');
      assert.equal(first.play, 'true', t.label + ': Play is pressed');
      assert.equal(first.playText, 'Pause');
      await t.page.waitForTimeout(1000);
      const second = await timelineState(t.page);
      assert.notEqual(second.time, first.time, t.label + ': playback changes the time label');
      assert.ok(second.cursor > first.cursor, t.label + ': playback moves the playhead ' + JSON.stringify({ first: first.cursor, second: second.cursor }));
      assert.notEqual(second.topoTick, first.topoTick, t.label + ': playback updates the Topology');
      assert.ok(second.at >= second.zoom.start && second.at <= second.zoom.end, t.label + ': playback stays in the zoomed window');
      await press(t, '[data-tl-speed="60"]');
      assert.equal(await t.page.locator('[data-tl-speed="60"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await t.page.locator('[data-tl-speed="10"]').getAttribute('aria-pressed'), 'false');
      assert.equal(await t.page.evaluate(() => ACT.playing), true, t.label + ': changing speed keeps playing');
      await shot(t, 'playing', '#timeline');
      if (await t.page.evaluate(() => ACT.playing)) await press(t, '[data-tl-play]');
      assert.equal(await t.page.locator('[data-tl-play]').getAttribute('aria-pressed'), 'false');
      assert.equal(await t.page.locator('[data-tl-play]').textContent(), 'Play');

      await press(t, '[data-tl-reset]');
      await press(t, '[data-tl-in]');
      await press(t, '[data-tl-live]');
      const live = await t.page.evaluate(() => ({ zoom: ACT.zoom, at: ACT.at, playing: ACT.playing }));
      assert.deepEqual(live, { zoom: null, at: null, playing: false }, t.label + ': Back to live resets zoom and playback');
      await waitSettled(t.page, 500);
      await press(t, '[data-range="1h"]');
      await t.page.waitForFunction(() => {
        const l = document.querySelector('#timeline [data-tl-lanes]');
        return l && Math.abs(+l.dataset.span * +l.dataset.n - 3600e3) < 1000;
      }, null, { timeout: 15000 });
      await press(t, '[data-tl-in]');
      await press(t, '[data-range="24h"]');
      await t.page.waitForFunction(() => {
        const l = document.querySelector('#timeline [data-tl-lanes]');
        return l && !ACT.zoom && Math.abs(+l.dataset.span * +l.dataset.n - 86400e3) < 1000;
      }, null, { timeout: 15000 });

      assert.deepEqual(t.errors, [], t.label + ': no script errors');
      console.log('ok   ' + t.label + ': agent list, empty state, approval notification and timeline');
    } finally {
      await t.ctx.close();
    }
  }

  for (const agf of ['running|denied|bypass', 'running,denied,bypass']) {
    const t = await open(1024, 720, 'dark', 'fleet=1k&agf=' + encodeURIComponent(agf));
    try {
      const s = await checkDefault(t);
      assert.ok(!new URL(t.page.url()).searchParams.has('agf'), 'restored empty combination is removed: ' + s.url);
    } finally { await t.ctx.close(); }
  }
  {
    const t = await open(800, 1000, 'light', 'fleet=1k&agf=denied');
    try {
      assert.deepEqual(await t.page.evaluate(() => [...AG.f]), ['denied'], 'a matching filter link is preserved');
      const toast = t.page.locator('#approvals-toast');
      for (let i = 0; i < 10 && await toast.isVisible(); i++) await toast.locator('[data-approval-toast-dismiss]').click();
      const size = await t.page.evaluate(() => ({ h: document.getElementById('page').getBoundingClientRect().height, window: innerHeight }));
      assert.ok(Math.abs(size.h - size.window) <= 1, 'dismissing the notification restores the page height');
      assert.deepEqual(t.errors, []);
    } finally { await t.ctx.close(); }
  }


  // Nested brush zoom, axis labels and bucket details in both themes.
  for (const [w, h] of [[1440, 900], [1024, 720], [390, 844]]) {
    for (const theme of ['light', 'dark']) {
      const t = await open(w, h, theme);
      const { page } = t;
      try {
        await page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
        const cdp = t.touch ? await t.ctx.newCDPSession(page) : null;
        const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p[0], y: p[1], id: i + 1 })) });
        const state = async () => page.evaluate(() => {
          const l = document.querySelector('#timeline [data-tl-window]');
          return { text: l.textContent, start: +l.dataset.start, end: +l.dataset.end, width: +l.dataset.end - +l.dataset.start };
        });
        const checkAxis = async unit => {
          const a = await page.evaluate(() => {
            const box = document.getElementById('timeline'), axis = box.querySelector('[data-tl-axis]');
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const rgba = color => {
              ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
              const d = [...ctx.getImageData(0, 0, 1, 1).data];
              return [d[0], d[1], d[2], d[3] / 255];
            };
            const blend = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3]));
            const lum = c => c.map(v => { v /= 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
            const ticks = [...axis.querySelectorAll('.tl-tick > span')];
            let contrast = 21;
            for (const tick of ticks) {
              const chain = [];
              for (let e = tick; e; e = e.parentElement) chain.unshift(e);
              let bg = document.documentElement.classList.contains('dark') ? [20, 16, 40] : [255, 255, 255];
              for (const e of chain) bg = blend(rgba(getComputedStyle(e).backgroundColor), bg);
              const fg = blend(rgba(getComputedStyle(tick).color), bg);
              const x = lum(fg), y = lum(bg);
              contrast = Math.min(contrast, (Math.max(x, y) + .05) / (Math.min(x, y) + .05));
            }
            const br = box.getBoundingClientRect(), lanes = box.querySelector('[data-tl-lanes]').getBoundingClientRect();
            const label = box.querySelector('[data-tl-window]').getBoundingClientRect();
            const ar = axis.getBoundingClientRect(), plot = box.querySelector('.tl-cells').getBoundingClientRect();
            const content = [...box.querySelectorAll('.tl-head, .tl-head > *, .tl-zoom > *, .tl-main, .tl-controls, .tl-axis')].filter(e => e.getClientRects().length).map(e => {
              const r = e.getBoundingClientRect();
              return { name: e.className, inside: r.left >= br.left - 1 && r.right <= br.right + 1 && r.top >= br.top - 1 && r.bottom <= br.bottom + 1 };
            });
            return {
              unit: axis.dataset.unit,
              ticks: ticks.map(e => {
                const r = e.getBoundingClientRect();
                return { text: e.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
              }),
              contrast, above: label.bottom <= lanes.top + 1, below: ar.top >= lanes.bottom - 1,
              outside: content.filter(e => !e.inside).map(e => e.name),
              plotLeft: plot.left, plotRight: plot.right
            };
          });
          assert.equal(a.unit, unit, t.label + ': axis unit');
          assert.ok(a.ticks.length >= 2, t.label + ': axis has readable ticks ' + JSON.stringify(a.ticks));
          assert.ok(a.above && a.below, t.label + ': window label above and axis below the lanes');
          assert.deepEqual(a.outside, [], t.label + ': timeline contents fit');
          assert.ok(a.contrast >= 4.5, t.label + ': tick contrast ' + a.contrast);
          a.ticks.forEach((tick, i) => {
            if (unit === 'day') assert.match(tick.text, /^\d{1,2} [A-Z][a-z]{2}$/);
            else if (unit === 'second') assert.match(tick.text, /^\d{2}:\d{2}:\d{2}$/);
            else assert.match(tick.text, /^(\d{2}:\d{2}|\d{1,2} [A-Z][a-z]{2})$/);
            assert.ok(tick.left >= a.plotLeft - 2 && tick.right <= a.plotRight + 2, t.label + ': tick within axis ' + JSON.stringify(tick));
            if (i) assert.ok(tick.left >= a.ticks[i - 1].right + 1, t.label + ': tick labels do not overlap ' + JSON.stringify(a.ticks));
          });
          if (unit === 'hour') {
            const times = a.ticks.filter(e => e.text.includes(':'));
            assert.ok(times.every(e => e.text.endsWith(':00')), t.label + ': hourly ticks');
          }
          return a.ticks.map(e => e.text);
        };
        const drag = async (from, to, screenshotName = '') => {
          await page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
          const p = await page.locator('#timeline .tl-cells').first().boundingBox();
          const y = p.y + p.height / 2;
          const x = f => p.x + p.width * f;
          if (t.touch) {
            await touch('touchStart', [[x(from), y]]);
            await page.waitForTimeout(400);
            for (let i = 1; i <= 5; i++) {
              await touch('touchMove', [[x(from + (to - from) * i / 5), y]]);
              await page.waitForTimeout(20);
            }
          } else {
            await page.mouse.move(x(from), y);
            await page.mouse.down();
            await page.mouse.move(x((from + to) / 2), y, { steps: 3 });
          }
          const brush = page.locator('[data-tl-brush]');
          assert.equal(await brush.isVisible(), true, t.label + ': selection times shown while dragging');
          assert.equal(await page.locator('#timeline .tl-selection').isVisible(), true);
          if (!t.touch) {
            const mid = await brush.textContent();
            await page.mouse.move(x(to), y, { steps: 3 });
            assert.notEqual(await brush.textContent(), mid, t.label + ': selection times update during the drag');
          }
          assert.match(await brush.textContent(), /Start:.*End:/);
          const selected = await brush.evaluate(e => ({ start: +e.dataset.start, end: +e.dataset.end }));
          assert.ok(selected.end > selected.start);
          if (out && screenshotName) await page.screenshot({ path: join(out, t.label.replace(/ /g, '-') + '-' + screenshotName + '.png') });
          if (t.touch) await touch('touchEnd', []); else await page.mouse.up();
          assert.equal(await brush.count(), 0, t.label + ': selection clears after release');
          return selected;
        };
        const fullLabel = /\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}.* to \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}/;
        const initial = await state();
        assert.match(initial.text, fullLabel, t.label + ': full start and end dates');
        const days = await checkAxis('day');
        assert.equal(await page.locator('[data-tl-back]').isDisabled(), true);
        await shot(t, 'axis-days', '#timeline');

        await drag(.88, 1, 'brush');
        const one = await state();
        assert.notEqual(one.text, initial.text, t.label + ': first drag changes the window label');
        assert.ok(one.width < initial.width, t.label + ': first drag narrows the window');
        assert.match(one.text, fullLabel);
        const hours = await checkAxis('hour');
        assert.notDeepEqual(hours, days);

        await drag(.2, .33);
        const two = await state();
        assert.notEqual(two.text, one.text, t.label + ': second drag changes the window label');
        assert.ok(two.width < one.width, t.label + ': second drag narrows the window again');
        assert.ok(two.start >= one.start - 1 && two.end <= one.end + 1, t.label + ': second window is inside the first');
        const minuteTicks = await checkAxis('minute');
        assert.notDeepEqual(minuteTicks, hours);

        await press(t, '[data-tl-back]');
        const previous = await state();
        assert.equal(previous.text, one.text, t.label + ': Back restores the previous window');
        assert.equal(previous.start, one.start);
        assert.equal(previous.end, one.end);

        // Zoom further to check minutes and seconds.
        await drag(.2, .33);
        await checkAxis('minute');
        await shot(t, 'axis-minutes', '#timeline');
        while ((await state()).width > 120000) {
          const before = await state();
          await drag(.4, .5);
          assert.ok((await state()).width < before.width, t.label + ': repeated drags keep narrowing');
        }
        await checkAxis('second');
        await shot(t, 'axis-seconds', '#timeline');

        await press(t, '[data-tl-reset]');
        assert.equal(await page.evaluate(() => ACT.zoom), null);
        // The simulated range buttons apply to worker pool history; switch to live data as in the checks above.
        await page.evaluate(() => setMode('replay'));
        await press(t, '[data-tl-live]');
        await waitSettled(page, 500);
        await press(t, '[data-range="24h"]');
        await page.waitForFunction(() => {
          const l = document.querySelector('#timeline [data-tl-lanes]');
          return l && !ACT.zoom && Math.abs(+l.dataset.span * +l.dataset.n - 86400e3) < 1000;
        });
        await checkAxis('hour');
        await shot(t, 'axis-hours', '#timeline');
        await press(t, '[data-range="1h"]');
        await page.waitForFunction(() => {
          const l = document.querySelector('#timeline [data-tl-lanes]');
          return l && !ACT.zoom && Math.abs(+l.dataset.span * +l.dataset.n - 3600e3) < 1000;
        });
        await checkAxis('minute');

        // Bucket details on hover or tap.
        await page.locator('#timeline').evaluate(e => e.scrollIntoView({ block: 'center' }));
        const cell = page.locator('#timeline .tl-lane').first().locator('.tl-cells i').nth(20);
        if (t.touch) await cell.tap(); else await cell.hover();
        const tip = page.locator('[data-tl-tip]');
        assert.equal(await tip.isVisible(), true, t.label + ': bucket details visible');
        const tipText = await tip.innerText();
        assert.match(tipText, /\d{2}:\d{2}:\d{2} to .*\d{2}:\d{2}:\d{2}/);
        const index = 20;
        const expected = await page.evaluate(i => {
          const k = document.querySelector('[data-tl-lanes]')._kinds[i];
          return 'Agents ' + k.agents + ' · MCP ' + k.mcp + ' · LLM ' + k.llm;
        }, index);
        if (!t.touch) assert.ok(tipText.includes(expected), t.label + ': bucket counts ' + tipText);
        else assert.match(tipText, /\d+ events · Agents \d+ · MCP \d+ · LLM \d+/);
        if (out) await page.screenshot({ path: join(out, t.label.replace(/ /g, '-') + '-bucket.png') });

        await press(t, '[data-tl-in]');
        const beforeEsc = await state();
        await press(t, '[data-tl-in]');
        if (!t.touch) {
          await page.keyboard.press('Escape');
          assert.equal((await state()).text, beforeEsc.text, t.label + ': Escape restores the previous window');
          await page.keyboard.press('Escape');
          assert.equal(await page.evaluate(() => ACT.zoom), null, t.label + ': Escape returns to the full range');
        } else {
          await press(t, '[data-tl-back]');
          assert.equal((await state()).text, beforeEsc.text, t.label + ': Back restores the previous zoom button window');
        }
        await checkAxis('minute');
        assert.deepEqual(t.errors, [], t.label + ': no script errors');
        console.log('ok   ' + t.label + ': nested zoom, Back, time axis and bucket details');
      } finally { await t.ctx.close(); }
    }
  }


  // At normal speed, playback still moves visibly within two seconds.
  {
    const t = await open(1440, 900, 'dark', 'fleet=5');
    try {
      await t.page.evaluate(() => setMode('replay'));
      // Start near the simulated events, which cover the last hour.
      await t.page.evaluate(() => { const end = Date.now(); tlSetWindow(end - 3600e3, end); });
      await press(t, '[data-tl-play]');
      const a = await timelineState(t.page);
      await t.page.waitForTimeout(1200);
      const b = await timelineState(t.page);
      assert.ok(b.cursor > a.cursor, '1x moves the playhead');
      assert.notEqual(b.time, a.time);
      await t.page.evaluate(() => {
        const es = tlAllEvents();
        tlScrub(es[es.length - 1].ts);
      });
      const active = await timelineState(t.page);
      assert.ok(active.active > 0 && active.dots > 0, 'replay highlights Topology lines with recorded activity ' + JSON.stringify(active));
      await press(t, '[data-tl-play]');
      assert.deepEqual(t.errors, []);
      console.log('ok   restored filters and Topology replay');
    } finally { await t.ctx.close(); }
  }
} finally {
  await browser.close();
  if (server) await new Promise(done => server.httpServer.close(done));
}

