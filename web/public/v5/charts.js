/* Charts tab, and small charts in the MCP, Agents and LLM views. All values come from
   the same routes, servers and events the lists use, under the same period and filters. */
const CH = { all: new Set() };
const CH_COL = { agents: 'var(--blue, #3b82f6)', mcp: 'var(--accent)', llm: 'var(--g3, #f59e0b)', in: 'var(--accent)', out: 'var(--g3, #f59e0b)', denied: 'var(--red)' };

function chAgentOk(id) {
  const a = A[id];
  if (!a) return !LFA.cluster;
  if (LFA.cluster && lfClusterOfAgent(a) !== LFA.cluster) return false;
  return true;
}
function chServerOk(id) {
  if (!(LFM.q || LFM.cluster || LFM.ns)) return true;
  const row = lfServerRows().find(r => r.id === id);
  return !!row && lfMcpMatch(row);
}
const chFiltered = () => !!(LFM.q || LFM.cluster || LFM.ns || LFA.cluster);

function chTop(rows, key, title, sub, openKey) {
  const sorted = rows.filter(r => r.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const all = CH.all.has(key);
  const shown = all ? sorted : sorted.slice(0, 10);
  const max = Math.max(1, ...sorted.map(r => r.value));
  const body = shown.map(r => `<button type="button" class="lf-brow" ${r.open ? `data-ch-open="${esc(r.open)}"` : 'disabled'} data-ch-name="${esc(r.name)}" title="${esc(r.name)}: ${esc(r.text || fmtN(r.value))}">
      <span class="lf-bl">${esc(r.name)}</span><span class="lf-track"><i style="width:${(r.value / max * 100).toFixed(1)}%;background:${r.color || 'var(--accent)'}"></i>${r.extra ? `<i style="width:${(r.extra / max * 100).toFixed(1)}%;background:${CH_COL.out}"></i>` : ''}</span><span class="lf-bv">${esc(r.text || fmtN(r.value))}</span></button>`).join('')
    || `<div class="lf-cempty">${esc(openKey || 'Nothing recorded in this window.')}</div>`;
  const more = sorted.length > 10 ? `<button type="button" class="lf-more" data-ch-all="${key}">${all ? 'Show top 10' : `Show all ${fmtN(sorted.length)}`}</button>` : '';
  return `<section class="lf-chart" data-ch="${key}"><h3>${esc(title)}</h3><div class="lf-sub">${esc(sub)}</div>${body}${more}</section>`;
}

function chBuckets() {
  const w = lfWindow();
  const span = w.end - w.start;
  const n = span <= 3600e3 + 1000 ? 60 : span <= 86400e3 + 1000 ? 96 : span <= 7 * 86400e3 + 1000 ? 84 : 90;
  return { ...w, n, size: span / n };
}

function chTime(key, title, series, unit) {
  const b = chBuckets();
  const total = series.reduce((n, s) => n + s.values.reduce((x, y) => x + y, 0), 0);
  if (!total) return `<section class="lf-chart wide" data-ch="${key}"><h3>${esc(title)}</h3><div class="lf-cempty">Nothing recorded in this window${chFiltered() ? ' for these filters' : ''}.</div></section>`;
  const W = 640, H = 150, L = 36, B = 20;
  const sums = Array.from({ length: b.n }, (_, i) => series.reduce((n, s) => n + s.values[i], 0));
  const max = Math.max(1, ...sums);
  const bw = (W - L - 4) / b.n;
  let bars = '';
  for (let i = 0; i < b.n; i++) {
    let y = H - B;
    const t0 = b.start + i * b.size;
    for (const s of series) {
      const v = s.values[i]; if (!v) continue;
      const h = v / max * (H - B - 8);
      y -= h;
      bars += `<rect x="${(L + i * bw + 0.5).toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - 1).toFixed(1)}" height="${h.toFixed(1)}" style="fill:${s.color}"><title>${esc(lfShort(t0))} · ${esc(s.name)} ${fmtN(v)}</title></rect>`;
    }
  }
  const ticks = [0, 0.5, 1].map(f => { const t = b.start + f * (b.end - b.start); const x = L + f * (W - L - 4); return `<text x="${x.toFixed(1)}" y="${H - 5}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}" style="fill:var(--muted);font-size:10px">${esc(lfShort(t))}</text>`; }).join('');
  const svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(title)}" style="display:block"><line x1="${L}" x2="${W - 4}" y1="${H - B}" y2="${H - B}" style="stroke:var(--hair)"/><text x="${L - 4}" y="12" text-anchor="end" style="fill:var(--muted);font-size:10px">${fmtN(max)}</text>${bars}${ticks}</svg>`;
  const legend = `<div class="lf-legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)} ${fmtN(s.values.reduce((x, y) => x + y, 0))}</span>`).join('')}<span>${esc(unit)}</span></div>`;
  return `<section class="lf-chart wide" data-ch="${key}"><h3>${esc(title)}</h3><div class="lf-sub">${esc(lfSpanText())}, ${b.n} buckets, as on the timeline</div>${svg}${legend}</section>`;
}

function chBucketise(events, pick) {
  const b = chBuckets();
  const vals = Array(b.n).fill(0);
  for (const e of events) {
    const i = Math.min(b.n - 1, Math.max(0, Math.floor((e.ts - b.start) / b.size)));
    vals[i] += pick(e);
  }
  return vals;
}

const chKind = e => {
  if (e.rk === 'llm' || String(e.to).startsWith('llm-')) return 'llm';
  if (e.rk === 'mcp' || /^mcp-|^direct-/.test(e.to) || /mcp/.test(e.to)) return 'mcp';
  if (typeof eventType === 'function' && Array.isArray(e.row)) return eventType(e.row);
  return 'agents';
};

function chData() {
  const routes = ROUTES.filter(r => chAgentOk(r.agent));
  const servers = lfServerRows().filter(r => lfMcpMatch(r));
  const serverIds = new Set(servers.map(s => s.id));
  const mcpRoutes = routes.filter(r => SERVERS.includes(r.to) && serverIds.has(r.to));
  const agents = lfAgentRows().filter(lfAgentMatch);
  const agentIds = new Set(agents.map(r => r.id));
  return { routes, servers, mcpRoutes, agents, agentIds };
}

function chEventsFor(d) {
  return lfEvents().filter(e => e.kind !== 3 && chAgentOk(e.agent) && (!SERVERS.includes(e.to) || chServerOk(e.to)) && (!chFiltered() || !d.agentIds || d.agentIds.has(e.agent) || !A[e.agent]));
}

function chartsHtml(scope) {
  const d = chData();
  const span = lfSpanText();
  const parts = [];
  const evs = chEventsFor(d);
  if (scope !== 'llm') {
    parts.push(chTop(d.servers.map(s => ({ name: s.name, value: s.calls, open: 'mcp:' + s.id })), 'servers', 'Top MCP servers by requests', `${reqs(d.servers.reduce((n, s) => n + s.calls, 0))}, ${span}`, 'No MCP requests in this window.'));
    const tools = new Map();
    for (const r of d.mcpRoutes) {
      if (!r.item || r.item === '(no tool)' || r.bypass) continue;
      const k = r.to + ' · ' + r.item;
      const t = tools.get(k) || { name: r.item, sub: r.to, value: 0, open: 'tool:' + r.to + ':' + r.item };
      t.value += r.calls; tools.set(k, t);
    }
    parts.push(chTop([...tools.values()], 'tools-' + scope, 'Top tools by calls', `tool calls, ${span}`, 'No tool calls in this window.'));
  }
  if (scope === 'charts' || scope === 'agents') {
    parts.push(chTop(d.agents.map(r => ({ name: r.name, value: r.calls, open: 'agent:' + r.id })), 'agents', 'Top agents by requests', `${reqs(d.agents.reduce((n, r) => n + r.calls, 0))}, ${span}`, 'No agent requests in this window.'));
  }
  if (scope === 'charts' || scope === 'llm') {
    const models = Object.entries(M.models || {}).map(([name, m]) => ({ name, value: m.tokens || 0, text: `${fmtN(m.tokens || 0)} tokens`, open: 'model:' + name, extra: 0 }));
    const llmRoutes = new Map();
    for (const r of d.routes.filter(isLLM)) { const x = llmRoutes.get(r.to) || { name: destName(r.to), value: 0, open: 'llm:' + r.to }; x.value += r.calls; llmRoutes.set(r.to, x); }
    parts.push(chTop(models, 'models', 'Top models by tokens', `tokens, ${span}`, 'No model tokens recorded in this window.'));
    parts.push(chTop([...llmRoutes.values()].map(x => ({ ...x, text: reqs(x.value) })), 'llmroutes', 'Model routes by calls', `calls, ${span}`, 'No model calls in this window.'));
    const byAgent = d.agents.filter(r => r.a.tokens?.total).map(r => ({ name: r.name, value: r.a.tokens.total, text: `${fmtN(r.a.tokens.total)} tokens`, open: 'agent:' + r.id }));
    if (!isLive()) {
      for (const r of d.agents) { const v = M.tokens?.[r.id]; if (v) byAgent.push({ name: r.name, value: v, text: `${fmtN(v)} tokens`, open: 'agent:' + r.id }); }
    }
    parts.push(chTop(byAgent, 'tokagents', 'Tokens by agent', `tokens, ${span}`, 'No tokens recorded in this window.'));
    const pts = isLive() ? (LF.tokens?.points || []) : evs.filter(e => e.tokens).map(e => ({ ts: new Date(e.ts).toISOString(), input: e.tokens, output: 0, agent: e.agent }));
    const inWin = pts.filter(p => { const t = Date.parse(p.ts); const w = lfWindow(); return t >= w.start - 1000 && t <= w.end + 60000 && chAgentOk(p.agent) ; });
    const mk = f => chBucketise(inWin.map(p => ({ ts: Date.parse(p.ts), p })), x => f(x.p));
    const series = isLive() ? [{ name: 'In', color: CH_COL.in, values: mk(p => p.input) }, { name: 'Out', color: CH_COL.out, values: mk(p => p.output) }]
      : [{ name: 'Tokens', color: CH_COL.in, values: mk(p => p.input) }];
    parts.push(chTime('tokens-time', isLive() ? 'Tokens over time, in and out' : 'Tokens over time', series, isLive() ? '' : 'Simulated events record total tokens only.'));
  }
  if (scope !== 'llm' || true) {
    const groups = [['agents', 'Agents', CH_COL.agents], ['mcp', 'MCP', CH_COL.mcp], ['llm', 'LLM', CH_COL.llm]];
    const routed = evs.filter(e => e.to);
    if (scope === 'charts') parts.push(chTime('requests-time', 'Requests over time', groups.map(([k, n, c]) => ({ name: n, color: c, values: chBucketise(routed.filter(e => chKind(e) === k), () => 1) })), ''));
    if (scope === 'mcp') parts.push(chTime('mcp-time', 'MCP requests over time', [{ name: 'MCP', color: CH_COL.mcp, values: chBucketise(routed.filter(e => chKind(e) === 'mcp' && SERVERS.includes(e.to)), () => 1) }], ''));
    if (scope === 'agents') parts.push(chTime('agents-time', 'Requests over time', groups.map(([k, n, c]) => ({ name: n, color: c, values: chBucketise(routed.filter(e => chKind(e) === k), () => 1) })), ''));
  }
  if (scope !== 'mcp') {
    const den = new Map();
    for (const r of d.routes.filter(r => r.denied)) { const x = den.get(r.agent) || { name: A[r.agent]?.name || r.agent, value: 0, open: A[r.agent] ? 'agent:' + r.agent : '' , color: CH_COL.denied }; x.value += r.calls; den.set(r.agent, x); }
    const pol = new Map();
    for (const r of d.routes.filter(r => r.denied)) { const k = r.denied.policy || 'policy not recorded'; const x = pol.get(k) || { name: k, value: 0, color: CH_COL.denied }; x.value += r.calls; pol.set(k, x); }
    if (scope !== 'llm' || pol.size) parts.push(chTop([...den.values()], 'denagents', 'Denials by agent', `denied requests, ${span}`, 'No denied requests in this window.'));
    if (scope !== 'llm' || pol.size) parts.push(chTop([...pol.values()], 'denpolicy', 'Denials by policy', `denied requests, ${span}`, 'No denied requests in this window.'));
  } else {
    // MCP panel: requests over time is added above; top tools already included.
  }
  return parts.join('');
}

function lfMountCharts(key, box) {
  const scope = key === 'kpi:mcp' ? 'mcp' : key === 'kpi:requests' ? 'agents' : key === 'llm:all' ? 'llm' : '';
  if (!scope || box.querySelector(`[data-lf-charts="${scope}"]`)) { if (scope) lfPaintCharts(); return; }
  const host = document.createElement('div');
  host.className = 'lf-charts'; host.dataset.lfCharts = scope;
  if (scope === 'mcp') box.querySelector('[data-lf-mcp]')?.appendChild(host);
  else {
    const wrap = box.querySelector('.mbody') || box;
    wrap.appendChild(host);
  }
  if (scope === 'llm' || scope === 'agents') {
    if (!box.querySelector('[data-lf-period-for]')) {
      const p = document.createElement('div'); p.innerHTML = lfPeriodHtml(scope);
      const head = box.querySelector('.mhead') || box.firstElementChild;
      const anchor = box.querySelector('.stag > div.row') || head; if (anchor) anchor.after(p.firstElementChild); else box.prepend(p.firstElementChild);
    }
  }
  if (scope === 'llm') { lfCompactLlm(box); box.querySelector('.lf-kpis')?.after(host); }
  if (scope === 'agents' && !box.querySelector('[data-lf-agents-filter]')) {
    const f = document.createElement('div'); f.dataset.lfAgentsFilter = '';
    f.className = 'lf-bar';
    f.innerHTML = lfChartFilters();
    box.querySelector('[data-lf-charts="agents"]')?.before(f);
  }
  lfPaintCharts();
}

function lfChartFilters() {
  const rows = lfServerRows();
  return `<label class="lf-search">${ic('search')}<input type="search" data-lf-mq value="${esc(LFM.q)}" placeholder="Search MCP servers, tools, clusters, namespaces" aria-label="Search" autocomplete="off"></label>
    <label class="lf-sel"><span>Cluster</span><select data-lf-mc aria-label="Cluster">${lfOptions(rows.map(r => r.clusters), LFM.cluster, 'All clusters')}</select></label>
    <label class="lf-sel"><span>Namespace</span><select data-lf-mn aria-label="Namespace">${lfOptions(rows.map(r => r.namespaces), LFM.ns, 'All namespaces')}</select></label>`;
}

function lfCompactLlm(box) {
  const stats = [...box.querySelectorAll('div')].find(d => /^display:grid/.test((d.getAttribute('style') || '').replace(/\s/g, '')) && d.querySelector('.lab') && /Tokens, /.test(d.textContent));
  if (!stats || stats.classList.contains('lf-kpis')) return;
  stats.classList.add('lf-kpis');
}

function lfPaintCharts() {
  document.querySelectorAll('[data-lf-charts]').forEach(host => { host.innerHTML = chartsHtml(host.dataset.lfCharts); });
}

function lfMountChartsPage() {
  if (view !== 'charts') return;
  lfPaintCharts();
}

if (typeof show === 'function') {
  const baseShow = show;
  show = function (v) {
    if (v !== 'charts') return baseShow(v);
    view = 'charts';
    page.innerHTML = topbar('Charts') + title('Charts', `Most used MCP servers, tools, agents and models · ${esc(lfSpanText())}`, '', 'charts') + `<div class="abs lf-page" data-lf-page>${lfPeriodHtml('charts')}<div class="lf-bar" data-lf-chartfilters>${lfChartFilters()}</div><div class="lf-charts" data-lf-charts="charts"></div></div>`;
    lfPaintCharts();
    lfLoadHistory(); lfLoadTokens();
    window.mountToolbar?.();
  };
}

document.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  const all = t.closest('[data-ch-all]');
  if (all) { const k = all.dataset.chAll; CH.all.has(k) ? CH.all.delete(k) : CH.all.add(k); lfPaintCharts(); return; }
  const b = t.closest('[data-ch-open]');
  if (b) { openModal(b.dataset.chOpen, b); }
}, true);
