/* MCP tool lists: every tool on a server, most used first, with filter, search, sort and keyboard. */
const CLOCK = 14 * 60 + 32;
const toolHistory = (s, t, calls) => {
  if (isLive()) {
    // No per-tool time series: only when it was last called.
    const last = Math.max(0, ...routesTool(s, t).map(r => Date.parse(r.last)));
    return { series: null, last: last ? Math.max(0, Math.round((Date.parse(M.at) - last) / 60000)) : null };
  }
  // Twelve five-minute buckets that add up to the tool's requests in the hour.
  const R = window.seeded(window.hashOf(s + t)), b = Array(12).fill(0);
  const ev = EVENTS.find(e => e[5] === s && e[6] === t);
  const ago = ev ? CLOCK - (+ev[0].slice(0, 2) * 60 + +ev[0].slice(3, 5)) : null;
  const newest = !calls ? null : ago !== null && ago < 60 ? ago : Math.floor(R() * Math.max(2, 50 / Math.sqrt(calls)));
  if (calls) {
    const top = 11 - Math.floor(newest / 5);
    b[top] = 1;
    for (let i = 1; i < calls; i += Math.max(1, Math.ceil(calls / 200))) b[Math.floor(R() * (top + 1))] += Math.min(Math.max(1, Math.ceil(calls / 200)), calls - i);
  }
  return { series: b, last: newest };
};
const toolStats = servers => servers.flatMap(s => D.tools[s].map(t => {
  const r = routesTool(s, t), calls = callsOf(r), denied = denOf(r);
  return { server: s, name: t, routes: r, calls, denied, allowed: calls - denied, agents: byCalls(r).map(x => x[0]), ...toolHistory(s, t, calls) };
}));
const TOOL_FILTERS = [['all', 'All', () => true], ['allowed', 'Allowed', o => o.allowed > 0], ['denied', 'Denied', o => o.denied > 0], ['unused', 'Unused', o => !o.calls]];
const TOOL_SORTS = {
  name: [(a, b) => a.name.localeCompare(b.name), 'Tool'],
  calls: [(a, b) => b.calls - a.calls, 'Calls'],
  denied: [(a, b) => b.denied - a.denied, 'Denied'],
  last: [(a, b) => (a.last ?? 1e9) - (b.last ?? 1e9), 'Last used'],
};
const TL = new Map();
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mark = (text, q) => { if (!q) return esc(text); const i = text.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, i + q.length))}</mark>${esc(text.slice(i + q.length))}`; };
const agoText = m => m === null ? (isLive() ? 'not in window' : 'never') : m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
const miniLine = (series, color, w = 76, h = 22) => { if (!series) return '<small class="faint">n/a</small>'; const max = Math.max(1, ...series); return `<svg width="${w}" height="${h}" aria-hidden="true"><polyline fill="none" style="stroke:${color}" stroke-width="1.5" stroke-linejoin="round" points="${series.map((v, i) => `${(i * w / (series.length - 1)).toFixed(1)},${(h - 2 - v / max * (h - 4)).toFixed(1)}`).join(' ')}"/></svg>`; };

function toolList(servers, height) {
  const id = 'tl' + (++uid);
  TL.set(id, { rows: toolStats(servers), servers, q: '', filter: 'all', sort: 'calls', flip: false });
  return `<div class="tl tile${servers.length > 1 ? ' multi' : ''}" data-tl="${id}">
    <div class="tlbar"><label class="tlsearch">${ic('search')}<input data-tlq type="text" autocomplete="off" spellcheck="false" placeholder="Search tools" aria-label="Search tools by name"><kbd>/</kbd></label>
      <div class="seg mini tlpills" role="group" aria-label="Filter tools"></div></div>
    <div class="tlscroll" style="height:${height}px"><div class="tlhead tlgrid"></div><div class="tlbody"></div></div>
    <div class="tlfoot faint" aria-live="polite"></div></div>`;
}
function paintTools(el) {
  const st = TL.get(el.dataset.tl), q = st.q.trim().toLowerCase();
  const found = st.rows.filter(o => o.name.toLowerCase().includes(q));
  const rows = found.filter(TOOL_FILTERS.find(f => f[0] === st.filter)[2]).sort((a, b) => (st.flip ? -1 : 1) * TOOL_SORTS[st.sort][0](a, b) || b.calls - a.calls || a.name.localeCompare(b.name));
  el.querySelector('.tlpills').innerHTML = TOOL_FILTERS.map(([k, n, f]) => `<button data-tlf="${k}" class="${st.filter === k ? 'on' : ''}" aria-pressed="${st.filter === k}">${n} <b>${found.filter(f).length}</b></button>`).join('');
  const hb = (k, cls, label = TOOL_SORTS[k][1]) => `<button class="${cls}" data-tls="${k}" aria-sort="${st.sort === k ? ((k === 'name') !== st.flip ? 'ascending' : 'descending') : 'none'}">${label}${st.sort === k ? ((k === 'name') !== st.flip ? ' ↑' : ' ↓') : ''}</button>`;
  el.querySelector('.tlhead').innerHTML = `${hb('name', 'c-name')}<span class="c-spark">${isLive() ? 'Trend' : 'Last hour'}</span>${hb('calls', 'c-calls')}<span class="c-ok">Allowed</span>${hb('denied', 'c-den')}${hb('last', 'c-last')}<span class="c-ag">Used by</span>`;
  el.querySelector('.tlbody').innerHTML = rows.map(o => `<div class="tlrow tlgrid hit" ${open(`tool:${o.server}:${o.name}`)} data-ca-list="${o.agents.slice(0, 12).map(a => a.id).join(' ')}" aria-label="${o.name}: ${reqs(o.calls)}, ${denied(o.denied)}">
      <span class="c-name"><b>${mark(o.name, q)}</b>${st.servers.length > 1 ? `<small>${destName(o.server)}</small>` : ''}</span>
      <span class="c-spark">${miniLine(o.series, o.denied ? 'var(--red)' : o.calls ? 'var(--accent)' : 'var(--faint)')}</span>
      <span class="c-calls"><b>${fmtN(o.calls)}</b><small>${o.calls === 1 ? 'request' : 'requests'}</small></span>
      <span class="c-ok"><b>${fmtN(o.allowed)}</b><small>requests allowed</small></span>
      <span class="c-den${o.denied ? ' bad' : ''}"><b>${fmtN(o.denied)}</b><small>requests denied</small></span>
      <span class="c-last">${agoText(o.last)}</span>
      <span class="c-ag">${o.agents.slice(0, 5).map(a => `<i class="dot" style="--c:${a.c}" title="${a.id}"></i>`).join('')}${o.agents.length > 5 ? `<small>+${o.agents.length > 999 ? (o.agents.length / 1000).toFixed(1) + 'k' : o.agents.length - 5}</small>` : ''}${o.agents.length ? '' : '<small>no agent</small>'}</span>
    </div>`).join('') || `<div class="empty" style="margin:12px">No tools match</div>`;
  el.querySelector('.tlfoot').textContent = `Showing ${rows.length} of ${plural(st.rows.length, 'tool')}`;
}
/* Raise the lines from the agents that used a tool. */
function consumers(box, ids) {
  const set = new Set(ids), any = [...box.querySelectorAll('[data-ca]')].some(e => set.has(e.dataset.ca));
  box.querySelectorAll('[data-ca]').forEach(e => { e.classList.toggle('hi', set.has(e.dataset.ca)); e.classList.toggle('lo', any && !set.has(e.dataset.ca)); });
}
const rowAgents = row => row.dataset.caList.split(' ').filter(Boolean);
function mountTools(box) {
  box.querySelectorAll('.tl').forEach(el => {
    paintTools(el);
    let held = [];
    el.querySelector('[data-tlq]').addEventListener('input', e => { TL.get(el.dataset.tl).q = e.target.value; el.querySelector('.tlscroll').scrollTop = 0; paintTools(el); });
    const body = el.querySelector('.tlbody');
    for (const ev of ['mouseover', 'focusin']) body.addEventListener(ev, e => { const r = e.target.closest('.tlrow'); if (r) consumers(box, rowAgents(r)); });
    for (const ev of ['mouseleave', 'focusout']) body.addEventListener(ev, () => consumers(box, held));
    body.addEventListener('click', e => { const r = e.target.closest('.tlrow'); if (r) { held = rowAgents(r); consumers(box, held); body.querySelectorAll('.tlrow').forEach(x => x.classList.toggle('sel', x === r)); } });
  });
}
function toolClick(t) {
  const el = t.closest('.tl'); if (!el) return false;
  const st = TL.get(el.dataset.tl), f = t.closest('[data-tlf]'), s = t.closest('[data-tls]');
  if (f) { st.filter = f.dataset.tlf; paintTools(el); el.querySelector(`[data-tlf="${st.filter}"]`).focus({ preventScroll: true }); }
  else if (s) { st.flip = st.sort === s.dataset.tls ? !st.flip : false; st.sort = s.dataset.tls; paintTools(el); el.querySelector(`[data-tls="${st.sort}"]`).focus({ preventScroll: true }); }
  else return false;
  el.querySelector('.tlscroll').scrollTop = 0;
  return true;
}
function toolKey(e) {
  if (!stack.length) return false;
  const el = layers.lastElementChild?.querySelector('.tl'); if (!el) return false;
  const input = el.querySelector('[data-tlq]'), rows = [...el.querySelectorAll('.tlrow')], at = rows.indexOf(document.activeElement);
  if (e.key === '/' && document.activeElement !== input) { e.preventDefault(); input.focus(); return true; }
  if (e.key === 'Escape' && document.activeElement === input && input.value) { input.value = ''; input.dispatchEvent(new Event('input')); return true; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const d = e.key === 'ArrowDown' ? 1 : -1, next = at < 0 ? (d > 0 ? rows[0] : null) : rows[at + d];
    if (next) { next.focus({ preventScroll: true }); revealRow(el, next); }
    else if (at === 0 && d < 0) input.focus();
    return true;
  }
  if (e.key === 'Enter' && document.activeElement === input && rows[0]) { e.preventDefault(); rows[0].click(); return true; }
  return false;
}
/* Keep the focused row clear of the sticky header. */
function revealRow(el, row) {
  const sc = el.querySelector('.tlscroll'), head = el.querySelector('.tlhead').offsetHeight;
  if (row.offsetTop - head < sc.scrollTop) sc.scrollTop = row.offsetTop - head;
  else if (row.offsetTop + row.offsetHeight > sc.scrollTop + sc.clientHeight) sc.scrollTop = row.offsetTop + row.offsetHeight - sc.clientHeight;
}

/* ---------- MCP server modal ---------- */
function mcpModal(s) {
  const R = routesTo(s), used = byCalls(R), top = used.slice(0, 5), n = D.tools[s].length;
  const H = 560, slots = top.length + (used.length > 5 ? 1 : 0), CY = top.map((_, i) => H / Math.max(slots, 1) * (i + .5)), hub = H / 2;
  const allDenied = l => l.every(r => r.denied);
  const P = top.map(([, r], i) => `M0,${CY[i]} C70,${CY[i]} 40,${hub} 110,${hub}`);
  const pid = 'mc' + (++uid);
  anim.push(t => P.forEach((_, i) => {
    const el = document.getElementById(pid + 'p' + i); if (!el) return;
    const q = el.getPointAtLength(((t * .45 + i * .27) % 1) * el.getTotalLength());
    document.getElementById(pid + 'd' + i).setAttribute('transform', `translate(${q.x},${q.y})`);
  }));
  const unused = unusedTools(s).length;
  // The advisory that is about this server, if there is one.
  const about = Object.entries(FIXES).concat([['wide', WIDE]]).flatMap(([who, l]) => l.map((f, i) => ({ f, key: `fix:${who}:${i}` }))).find(x => `${x.f[1]} ${x.f[4]}`.includes(destName(s)));
  const advice = about && [about.f[1], about.f[2], about.key, about.f[3]];
  const through = R.length && !R.some(r => r.via.length) ? 'called without a gateway' : 'reached through agentgateway';
  return { w: 1400, c: 'var(--accent)', label: destName(s), mount: mountTools, html: wrap(`
    ${head('tool', destName(s), `${DEST[s].sub} · ${through}`, `${isLive() ? '' : `<span class="pill">${dot('var(--ok)', true)}Healthy</span>`}<span class="pill"><b>${reqs(callsOf(R))}</b> · <b style="color:${denOf(R) ? 'var(--red)' : 'var(--muted)'}">${denied(denOf(R))}${denOf(R) ? ', ' + fromAgents(R, false) : ''}</b></span>`)}
    <div class="mcpgrid">
      <div class="mcpagents"><div class="cap">Consuming agents (${fmtN(used.length)})</div>
        <div class="mcpcol" style="height:${H}px">
        ${top.map(([a, r, c], i) => `<div class="tile conc" data-ca="${a.id}" ${open('agent:' + a.id)} style="--c:${a.c};top:${CY[i] - 40}px">
          <div class="row">${dot(a.c, true)}<b>${a.name}</b></div>
          <div class="row sp" style="margin:6px 0 0 17px"><span><b>${fmtN(c)}</b> <span class="muted">${c === 1 ? 'request' : 'requests'}</span></span>${denOf(r) ? badge(denied(denOf(r)), 'var(--red)') : badge('all allowed', 'var(--ok)')}</div></div>`).join('')}
        ${used.length > 5 ? `<div class="conc faint" style="top:${H / slots * 5.5 - 10}px;border:0">and ${plural(used.length - 5, 'more agent')}</div>` : ''}
        </div></div>
      <svg class="mcplines" width="150" height="${H}" viewBox="0 0 150 ${H}">
        ${P.map((d, i) => `<g data-ca="${top[i][0].id}"><path id="${pid}p${i}" d="${d}" fill="none" style="stroke:${top[i][0].c}" stroke-width="2" ${allDenied(top[i][1]) ? 'stroke-dasharray="3 5"' : ''}/><g id="${pid}d${i}"><circle r="9" style="fill:${top[i][0].c};opacity:.25"/><circle r="3.8" style="fill:${top[i][0].c}"/></g></g>`).join('')}
        <circle cx="120" cy="${hub}" r="28" style="fill:var(--solid);stroke:var(--accent)" stroke-width="1.5"/>
        <g transform="translate(108,${hub - 12})" fill="none" style="stroke:var(--ink)" stroke-width="1.5" stroke-linejoin="round">${I.tool}</g>
      </svg>
      <div class="mcptools"><div class="cap">All ${n} tools · ${fmtN(n - unused)} used in the ${M.span}</div>${toolList([s], H - 74)}</div>
    </div>
    ${advice ? `<div class="tile row sp" ${open(advice[2])} style="margin-top:14px;border-color:color-mix(in srgb,var(--accent) 45%,transparent)">
      <div class="row" style="gap:14px">${ic('wand', 'width:20px;height:20px;color:var(--accent)')}<div><b style="font-size:14px">${advice[0]}</b><div class="muted">${advice[1]}</div></div></div>
      <div class="row">${where(advice[3])}<span class="pill">Preview change</span></div></div>` : ''}`) };
}
/* The MCP zoom level: every server, and every tool across them. */
function mcpAllModal() {
  return { w: 1200, c: 'var(--accent)', label: 'MCP tool calls', mount: mountTools, html: wrap(`
    ${head('tool', 'MCP tool calls', `${SERVERS.length} servers, ${NTOOLS} tools · ${reqs(TOOLCALLS)} in the ${M.span}`)}
    <div class="srvgrid">${SERVERS.map(s => { const r = routesTo(s); return `<div class="tile" ${open('mcp:' + s)}><div class="row sp"><b style="font-size:14px">${destName(s)}</b><span class="faint">›</span></div>
      <div class="muted" style="font-size:12px">${D.tools[s].length} tools · ${plural(agentsIn(r).length, 'agent')}</div><div style="margin-top:4px"><b>${reqs(callsOf(r))}</b>${denOf(r) ? ` · <span style="color:var(--red)">${denied(denOf(r))}, ${fromAgents(r, false)}</span>` : ''}</div></div>`; }).join('')}</div>
    <div style="margin-top:14px">${toolList(SERVERS, 500)}</div>`) };
}
