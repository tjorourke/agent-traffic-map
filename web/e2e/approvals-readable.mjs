// Approvals with another agent selected, and readable empty states, tables and code.
// Usage: node e2e/approvals-readable.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

let base = process.argv[2], server = null;
const out = process.argv[3] || '';
if (!base) {
  const { preview } = await import('vite');
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  base = server.resolvedUrls.local[0];
}
base = base.replace(/\/?$/, '/');
const local = !process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const fixture = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
const browser = await chromium.launch();

const item = {
  id: 'payments/refund-assistant:test-task', namespace: 'payments', agent: 'refund-assistant',
  agentRef: 'payments/refund-assistant', taskId: 'test-task', contextId: 'test-context',
  type: 'tool_approval_request', hint: 'Approval required before calling issue_refund.',
  tools: [{ id: 'test-call', callId: 'test-call', name: 'issue_refund', args: { amount: 10 } }],
};

async function open(w, h, theme, kind = 'live', authKind = 'approver') {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce', colorScheme: theme, permissions: local ? ['clipboard-read', 'clipboard-write'] : [] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const state = { pending: [], audit: [], writes: [], errors };
  const user = { configured: true, signedIn: true, name: 'Test user', approverGroup: 'solo-team-agent-creators' };
  state.auth = authKind === 'approver' ? { ...user, approver: true }
    : authKind === 'expired' ? { ...user, approvalSessionExpired: true }
    : { ...user, approver: false };
  if (local) await page.route(u => u.pathname.startsWith('/api/'), async route => {
    const req = route.request(), u = new URL(req.url());
    if (req.method() !== 'GET') state.writes.push(u.pathname);
    if (u.pathname === '/api/auth/me') return route.fulfill({ json: state.auth });
    if (u.pathname === '/api/approvals') return route.fulfill({ json: { pending: state.pending, audit: state.audit } });
    if (u.pathname === '/api/v5') {
      const f = structuredClone(fixture);
      f.generatedAt = new Date().toISOString();
      if (kind === 'empty') {
        for (const k of ['routes', 'events', 'servers', 'llms']) if (Array.isArray(f[k])) f[k] = [];
        f.eventTotal = 0;
      }
      return route.fulfill({ json: { ...f, range: u.searchParams.get('range') || '7d' } });
    }
    if (u.pathname === '/api/timeline') return route.fulfill({ json: { from: new Date(Date.now() - 3600000).toISOString(), to: new Date().toISOString(), events: [], servers: [], llms: [], coverage: [], warnings: [] } });
    if (u.pathname === '/api/snapshot') return route.fulfill({ json: { events: [] } });
    return route.fulfill({ status: 404, json: { error: 'not available in this test' } });
  });
  if (kind === 'live') state.pending = [{ ...item, timestamp: new Date().toISOString() }];
  await page.goto(base + '?oncall=0&theme=' + theme + (kind === 'sim' ? '&fleet=1k' : ''));
  await page.waitForFunction(() => window.ready && window.FACTORY, null, { timeout: 30000 });
  await page.evaluate(({ theme, kind }) => { if (kind === 'sim') setMode('party'); setTheme(theme); }, { theme, kind });
  await page.waitForTimeout(500);
  return { ctx, page, state };
}

async function shot(page, name) {
  if (out) {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(out, name + '.png') });
  }
}

async function approvalsState(page) {
  return page.evaluate(() => ({
    count: document.querySelector('[data-appr-tab="pending"]')?.textContent.trim(),
    list: [...document.querySelectorAll('#appr-stage [data-appr-select]')].filter(e => e.getClientRects().length).map(e => e.querySelector('.appr-list-agent').textContent.trim()),
    filter: [...document.querySelectorAll('#page .ctxbar, #page .pagecrumbs')].map(e => e.textContent.trim()).join(''),
    badge: Number(document.querySelector('#approvals-btn .appr-badge')?.textContent || 0),
  }));
}

async function selectOtherAgent(page) {
  await page.evaluate(() => {
    const list = (typeof BASE === 'object' && BASE && BASE.agents && BASE.agents.length) ? BASE.agents : (typeof AGENTS !== 'undefined' ? AGENTS : []);
    const a = list.find(a => (a.name || a.id) === 'invoice-analyst-0050') || list.find(a => !String(a.name || a.id).includes('refund-assistant')) || list[0];
    if (a) setContext(a.id);
    APPROVALS.tab = 'history';
    renderApprovalToast();
  });
}

// Composite every translucent background behind a text node and compare its contrast.
async function contrast(page, selector, label, required = true) {
  const results = await page.evaluate(selector => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const c = canvas.getContext('2d', { willReadFrequently: true });
    const parse = value => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
      }
      const s = value.match(/color\(srgb ([^)]+)\)/);
      if (s) {
        const p = s[1].split(/[ /]+/).filter(Boolean).map(Number);
        return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1];
      }
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = value;
      c.fillRect(0, 0, 1, 1);
      const d = c.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3]));
    const lum = rgb => {
      const v = rgb.map(x => { x /= 255; return x <= .04045 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4); });
      return .2126 * v[0] + .7152 * v[1] + .0722 * v[2];
    };
    const out = [];
    for (const root of document.querySelectorAll(selector)) {
      if (!root.getClientRects().length || getComputedStyle(root).visibility === 'hidden') continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const n = walker.currentNode, el = n.parentElement;
        if (!el || !n.textContent.trim() || el.closest('svg,script,style,[hidden],button:disabled')) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const chain = [];
        for (let e = el; e; e = e.parentElement) chain.push(e);
        const rootBg = document.documentElement.classList.contains('dark') ? [18, 12, 40] : [255, 255, 255];
        let bg = rootBg;
        for (const e of chain.reverse()) {
          bg = over(parse(getComputedStyle(e).backgroundColor), bg);
          if (e.id === 'page') {
            const before = getComputedStyle(e, '::before');
            if (before.content !== 'none' && before.display !== 'none') bg = over(parse(before.backgroundColor), bg);
          }
        }
        const cs = getComputedStyle(el);
        const fg = over(parse(cs.color), bg);
        const a = lum(fg), b = lum(bg);
        const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        const size = parseFloat(cs.fontSize);
        const min = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700) ? 3 : 4.5;
        out.push({ text: n.textContent.trim().slice(0, 70), ratio: Math.round(ratio * 100) / 100, min, root: parse(getComputedStyle(root).backgroundColor)[3] });
      }
    }
    return out;
  }, selector);
  if (required) assert.ok(results.length, label + ': visible text in ' + selector);
  const bad = results.filter(r => r.ratio < r.min);
  const transparent = required ? results.filter(r => r.root < .85) : [];
  return [
    ...bad.map(r => label + ': contrast ' + r.ratio + ' for "' + r.text + '"'),
    ...(transparent.length ? [label + ': ' + selector + ' has no solid background (' + transparent[0].root + ')'] : []),
  ];
}

async function tableProblems(page) {
  return page.evaluate(() => {
    const problems = [];
    const tables = [...document.querySelectorAll('#fxbody table.fx-t')].filter(t => t.getClientRects().length);
    for (const t of tables) {
      for (const cell of t.querySelectorAll('th,td')) {
        if (!cell.getClientRects().length) continue;
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const n = walker.currentNode;
          if (!n.parentElement || n.parentElement.closest('.sr-only,svg,option,select,textarea')) continue;
          const re = /\S+/g;
          let m;
          while ((m = re.exec(n.textContent))) {
            const word = m[0];
            const numeric = /\d/.test(word);
            if (cell.tagName !== 'TH' && !numeric) continue;
            if (word.length > 80) continue;
            const range = document.createRange();
            range.setStart(n, m.index);
            range.setEnd(n, m.index + word.length);
            const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
            const tops = [];
            for (const r of rects) if (!tops.some(t => Math.abs(t - r.top) < Math.max(3, r.height * .6))) tops.push(r.top);
            if (tops.length > 1) problems.push((cell.tagName === 'TH' ? 'header word' : 'number or name') + ' wraps: ' + word);
          }
        }
      }
      const wrap = t.closest('.fx-scroll');
      if (!wrap) { problems.push('table is outside a scrolling card'); continue; }
      if (wrap.scrollWidth > wrap.clientWidth + 2 && !['auto', 'scroll'].includes(getComputedStyle(wrap).overflowX)) problems.push('wide table does not scroll inside its card');
    }
    return [...new Set(problems)];
  });
}

const failures = [];
function record(list) { failures.push(...list); }

try {
  // Live list, opened from the notification while another agent is selected.
  if (local) {
    const { ctx, page, state } = await open(1024, 720, 'light', 'live');
    await page.locator('#approvals-toast .appr-toast-review').waitFor({ state: 'visible' });
    await selectOtherAgent(page);
    assert.ok(await page.evaluate(() => !!CTX), 'an agent context is set');
    await page.locator('#approvals-toast .appr-toast-review').click();
    await page.locator('#appr-stage [data-appr-select]').first().waitFor({ state: 'visible' });
    assert.deepEqual(await approvalsState(page), { count: 'Pending (1)', list: ['refund-assistant'], filter: '', badge: 1 });
    await page.locator('button[role="tab"][data-appr-tab="history"]').click();
    await page.locator('#page .appr-empty-card').waitFor({ state: 'visible' });
    await page.evaluate(() => go('overview'));
    await page.locator('#approvals-btn').click();
    await page.locator('#appr-stage [data-appr-select]').first().waitFor({ state: 'visible' });
    assert.equal((await approvalsState(page)).count, 'Pending (1)');
    state.auth = { configured: true, signedIn: true, name: 'Test user', approverGroup: 'solo-team-agent-creators', approvalSessionExpired: true };
    await page.locator('[data-approvals-refresh]').click();
    await page.getByRole('heading', { name: 'Sign in again to review approvals' }).waitFor();
    const expired = await approvalsState(page);
    assert.equal(expired.count, 'Pending (0)');
    assert.equal(expired.list.length, 0);
    assert.equal(expired.badge, 0);
    state.auth = { configured: true, signedIn: true, name: 'Test user', approver: true, approverGroup: 'solo-team-agent-creators' };
    await page.locator('[data-approvals-refresh]').click();
    await page.locator('#appr-stage [data-appr-select]').first().waitFor({ state: 'visible' });
    state.pending = [];
    await page.locator('[data-approvals-refresh]').click();
    await page.getByRole('heading', { name: /no pending approvals/i }).waitFor();
    assert.equal((await approvalsState(page)).count, 'Pending (0)');
    assert.deepEqual(state.errors, []);
    console.log('ok   live approvals: notification and header show every agent, counts match, expired session asks to sign in');
    await ctx.close();
  }

  if (local) for (const theme of ['light', 'dark']) {
    const { ctx, page, state } = await open(1024, 720, theme, 'sim', 'expired');
    await page.locator('#approvals-toast .appr-toast-review').waitFor({ state: 'visible' });
    await selectOtherAgent(page);
    await page.locator('#approvals-toast .appr-toast-review').click();
    await page.locator('#appr-stage [data-appr-select]').first().waitFor({ state: 'visible' });
    assert.deepEqual(await approvalsState(page), { count: 'Pending (1)', list: ['refund-assistant'], filter: '', badge: 1 });
    await shot(page, '1024-' + theme + '-simulated');
    await page.locator('.appr-approve-btn').click();
    await page.locator('#appr-stage .appr-empty-card').waitFor({ state: 'visible' });
    assert.equal((await approvalsState(page)).count, 'Pending (0)');
    assert.equal(await page.locator('button[role="tab"][data-appr-tab="history"]').textContent(), 'History (3)');
    record(await contrast(page, '#appr-stage .appr-empty-card', theme + ' simulated pending empty'));
    const top = await page.locator('#appr-stage .appr-empty-card').boundingBox();
    assert.ok(top && top.y < 320, theme + ': empty approvals card is near the top');
    await page.locator('button[role="tab"][data-appr-tab="history"]').click();
    await page.evaluate(() => { SAMPLE_APPROVALS.audit = []; loadSampleApprovals(); show('approvals'); });
    record(await contrast(page, '#appr-stage .appr-empty-card', theme + ' simulated history empty'));
    assert.deepEqual(state.writes.filter(p => p.startsWith('/api/approvals')), [], 'simulated decisions stay local');
    assert.deepEqual(state.errors, []);
    console.log('ok   ' + theme + ' simulated approvals are actionable without an approver session');
    await ctx.close();

    // A non-approver sees the same sample item in Simulated mode.
    const non = await open(1024, 720, theme, 'sim', 'none');
    await non.page.locator('#approvals-btn').click();
    await non.page.locator('#appr-stage [data-appr-select]').first().waitFor({ state: 'visible' });
    assert.equal((await approvalsState(non.page)).count, 'Pending (1)');
    await non.ctx.close();
  }

  if (local) for (const [w, h] of [[1024, 720], [1440, 900], [390, 844]]) for (const theme of ['light', 'dark']) {
    const label = w + ' ' + theme;
    const { ctx, page, state } = await open(w, h, theme, 'empty');
    const views = [
      ['approvals', () => { closeAll(); openApprovalsPage(); }, '#appr-stage .appr-empty-card'],
      ['history', () => { closeAll(); openApprovalsPage('', 'history'); }, '#appr-stage .appr-empty-card'],
      ['agents', () => { closeAll(); show('overview'); AG.q = 'no-agent-matches-this-search'; paintAgents(true); }, '#page .agents .ag-empty-message'],
      ['events', () => { closeAll(); show('overview'); }, '#page .events .ev-empty'],
      ['mcp', () => { closeAll(); openModal('kpi:mcp', null); }, '.layer .modal h2, .layer .modal h3'],
      ['llm', () => { closeAll(); openModal('llm:all', null); }, '.layer .modal h2, .layer .modal h3'],
      ['advisor', () => { closeAll(); show('advisor'); }, '#page .advbody'],
    ];
    for (const [name, fn, selector] of views) {
      try {
        await page.evaluate(fn);
        await page.waitForTimeout(350);
        record(await contrast(page, selector, label + ' ' + name, ['approvals', 'history', 'agents', 'events'].includes(name)));
        if (name === 'mcp' || name === 'llm' || name === 'events') {
          record(await contrast(page, '.layer .modal .empty, .layer .modal .none, #page .ev-empty, #page .events .empty', label + ' ' + name + ' empty', false));
          record(await contrast(page, '.layer .modal .tile', label + ' ' + name + ' tiles', false));
        }
        record(await contrast(page, '#page > .pagehead', label + ' ' + name + ' heading', false));
        await shot(page, w + '-' + theme + '-empty-' + name);
      } catch (e) {
        failures.push(label + ' ' + name + ': ' + e.message.split('\n')[0]);
      }
    }
    assert.deepEqual(state.errors, [], label + ' empty pages');
    await ctx.close();
    console.log('ok   ' + label + ' empty pages checked');
  }

  for (const [w, h] of [[1024, 720], [390, 844]]) for (const theme of ['light', 'dark']) {
    const label = w + ' ' + theme;
    const { ctx, page, state } = await open(w, h, theme, 'sim', 'approver');
    let tables = 0;
    for (const n of ['cost', 'budgets', 'slots', 'blast', 'a2a', 'waterfall', 'whatif', 'egress']) {
      await page.evaluate(n => window.FACTORY.open(n), n);
      await page.waitForTimeout(650);
      if (n === 'budgets') {
        await page.evaluate(() => {
          const i = document.querySelector('[data-fxbudget]');
          if (i) { i.value = '1'; i.dispatchEvent(new Event('change', { bubbles: true })); }
        });
        await page.waitForTimeout(300);
      }
      const count = await page.locator('#fxbody table.fx-t:visible').count();
      tables += count;
      record((await tableProblems(page)).map(p => label + ' ' + n + ': ' + p));
      if (n === 'egress') {
        const eg = await page.evaluate(() => {
          const t = document.querySelector('#fxbody table.eg-t:not(.eg-hist)');
          if (!t) return null;
          const wrap = t.closest('.fx-scroll').getBoundingClientRect();
          const action = t.querySelector('tbody tr td:last-child').getBoundingClientRect();
          const pills = [...t.querySelectorAll('[data-egstate] > .eg-state > .eg-state-top > .fx-chip')].map(e => ({ text: e.textContent, height: e.getBoundingClientRect().height }));
          return { actionVisible: action.left >= wrap.left - 1 && action.right <= wrap.right + 1, pills, overflow: t.scrollWidth - t.closest('.fx-scroll').clientWidth };
        });
        assert.ok(eg, label + ': egress table');
        if (!eg.actionVisible) failures.push(label + ' egress: Change column is not visible');
        for (const p of eg.pills) if (!['Allowed', 'Blocked', 'No policy', 'to allow', 'to deny'].includes(p.text.trim()) || p.height > 32) failures.push(label + ' egress: state pill ' + JSON.stringify(p));
      }
      if (n === 'whatif') {
        const diff = page.locator('#fxbody .fx-code').filter({ has: page.locator('pre.fx-diff') });
        await diff.waitFor({ state: 'visible' });
        await diff.evaluate(e => e.scrollIntoView({ block: 'center' }));
        record(await contrast(page, '#fxbody .fx-code pre, #fxbody .fx-code-bar', label + ' diff'));
        const clipped = await diff.locator('pre').evaluate(e => e.scrollWidth - e.clientWidth);
        if (clipped > 2) failures.push(label + ' diff: lines extend beyond the block by ' + clipped + 'px');
        await shot(page, w + '-' + theme + '-diff');
        if (local) {
          const expected = await diff.locator('.fx-code-line').evaluateAll(ls => ls.map(l => {
            const kind = l.classList.contains('add') ? '+' : l.classList.contains('del') ? '-' : '';
            return { kind, text: l.querySelector('.fx-code-text').textContent };
          }));
          await diff.locator('[data-fx-code-copy]').click();
          await page.waitForFunction(() => document.querySelector('#fxbody .fx-code [data-fx-code-copy]')?.textContent === 'Copied').catch(() => {});
          const copied = await page.evaluate(() => navigator.clipboard.readText());
          const cl = copied.replace(/\n$/, '').split('\n');
          assert.equal(cl.length, expected.length, label + ': copy contains every line');
          expected.forEach((l, i) => {
            if (l.kind) assert.equal(cl[i], l.kind + l.text, label + ': copied diff line');
          });

          // A long diff with additions, removals and unchanged lines.
          await page.evaluate(() => {
            const pre = document.createElement('pre');
            pre.className = 'fx-pre fx-diff';
            pre.id = 'test-long-diff';
            for (let i = 0; i < 32; i++) {
              const s = document.createElement('span');
              s.className = i % 3 === 0 ? 'add' : i % 3 === 1 ? 'del' : '';
              s.textContent = (i % 3 === 0 ? '+' : i % 3 === 1 ? '-' : ' ') + '  key' + i + ': value';
              pre.append(s);
            }
            document.getElementById('fxbody').append(pre);
          });
          const long = page.locator('.fx-code').filter({ has: page.locator('#test-long-diff') });
          await long.waitFor();
          assert.equal(await long.locator('.fx-code-line:visible').count(), 25);
          record(await contrast(page, '#test-long-diff', label + ' mixed diff'));
          const colours = await page.locator('#test-long-diff .fx-code-line').evaluateAll(ls => ls.slice(0, 3).map(l => getComputedStyle(l).backgroundColor));
          assert.equal(colours[2], 'rgba(0, 0, 0, 0)', 'unchanged lines have no tint');
          assert.notEqual(colours[0], colours[1]);
          if (local) {
            await long.locator('[data-fx-code-copy]').click();
            await page.waitForTimeout(100);
            assert.equal((await page.evaluate(() => navigator.clipboard.readText())).split('\n').length, 32, 'copy includes collapsed lines');
          }
          await long.locator('[data-fx-code-more]').click();
          assert.equal(await long.locator('.fx-code-line:visible').count(), 32);
          await long.locator('[data-fx-code-more]').click();
          assert.equal(await long.locator('.fx-code-line:visible').count(), 25);
        }
      }
      if (n === 'budgets' || n === 'egress') {
        await page.locator('#fxbody table.fx-t').first().evaluate(e => e.scrollIntoView({ block: 'start' }));
        await shot(page, w + '-' + theme + '-' + n);
      }
    }
    assert.ok(tables >= 3, label + ': Explore tables were checked');
    assert.deepEqual(state.errors, [], label + ' Explore');
    await ctx.close();
    console.log('ok   ' + label + ' Explore tables and diff checked (' + tables + ' tables)');
  }
} finally {
  await browser.close();
  if (server) await server.close();
}
if (failures.length) {
  console.error([...new Set(failures)].join('\n'));
  process.exit(1);
}
console.log('approvals and readability: all checks passed');
