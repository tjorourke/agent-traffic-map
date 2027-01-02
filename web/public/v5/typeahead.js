/* Find an agent or namespace: one search box used by the Agents panel, the command palette and the
   agent lists inside cards. As you type it offers the matching namespaces and agents in two groups;
   each pick becomes a chip, and several chips filter to any of them. Picking a namespace means every
   agent in it. Up, Down, Enter and Esc work the list; Backspace on an empty box removes the last chip. */
const TA = new Map();
const TA_NS = 6, TA_AG = 8;
/* The status every list shows, instead of fading a card. */
function agentState(a) {
  if (a.id === OUTSIDERS) return ['Not an agent', 'var(--muted)'];
  if (a.running) return ['Running', 'var(--ok)'];
  const s = String(a.state || 'Suspended').toLowerCase();
  /* The server says Idle for an agent whose sandboxes exist but none runs (they are suspended), and Ready for one with no sandbox at all. */
  if (s === 'ready') return ['Idle', 'var(--muted)'];
  if (s === 'idle' || s === 'suspended' || s === 'snapshotting' || s === 'suspending') return ['Suspended', 'var(--blue)'];
  if (s === 'solving') return ['Running', 'var(--ok)'];
  if (s === 'initialising') return ['Starting', 'var(--ok)'];
  if (s === 'starting' || s === 'resuming') return [s[0].toUpperCase() + s.slice(1), 'var(--ok)'];
  return [s === 'n/a' ? 'Unknown' : s[0].toUpperCase() + s.slice(1), 'var(--muted)'];
}
const stateBadge = a => { const [t, c] = agentState(a); return `<span class="badge st" data-state="${t.toLowerCase()}" style="--b:${c}">${t === 'Running' ? '<i class="stdot"></i>' : ''}${t}</span>`; };
const taKey = x => x.type + ':' + x.id;
/* Does an agent pass the chips and the text? No chip means everyone; several chips mean any of them. */
function taMatch(a, st) {
  const q = (st.q || '').trim().toLowerCase();
  if (st.sel?.length && !st.sel.some(x => x.type === 'ns' ? a.namespace === x.id : a.id === x.id)) return false;
  return !q || a.id.toLowerCase().includes(q) || (a.name || '').toLowerCase().includes(q) || a.namespace.toLowerCase().includes(q) || String(a.instance || '').toLowerCase().includes(q);
}
function taOptions(st) {
  const q = (st.q || '').trim().toLowerCase(), pool = st.agents ? st.agents() : AGENTS, has = new Set((st.sel || []).map(taKey));
  const ns = new Map();
  for (const a of pool) { const g = ns.get(a.namespace) || { type: 'ns', id: a.namespace, n: 0, run: 0 }; g.n++; if (a.running) g.run++; ns.set(a.namespace, g); }
  const rank = (t, q) => t.startsWith(q) ? 0 : 1;
  const nss = [...ns.values()].filter(g => !has.has(taKey(g)) && (!q || g.id.toLowerCase().includes(q))).sort((a, b) => rank(a.id.toLowerCase(), q) - rank(b.id.toLowerCase(), q) || b.n - a.n || a.id.localeCompare(b.id));
  const ags = pool.filter(a => !has.has('agent:' + a.id) && (!q || a.id.toLowerCase().includes(q) || (a.name || '').toLowerCase().includes(q))).map(a => ({ type: 'agent', id: a.id, a }))
    .sort((x, y) => rank(x.a.name.toLowerCase(), q) - rank(y.a.name.toLowerCase(), q) || (y.a.calls || 0) - (x.a.calls || 0) || x.a.name.localeCompare(y.a.name));
  return { nss, ags, rows: [...nss.slice(0, TA_NS), ...ags.slice(0, TA_AG)] };
}
function taHtml(id, placeholder = 'Find an agent or namespace', cls = '') {
  const st = TA.get(id) || {};
  return `<div class="ta ${cls}" data-ta="${id}"><label class="tlsearch tabox">${ic('search')}<span class="tachips"></span><input data-taq type="text" role="combobox" aria-expanded="false" aria-controls="${id}-list" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(st.q || '')}"><button type="button" class="taclear" data-taclear aria-label="Clear the search" hidden>×</button></label>
    <div class="talist" id="${id}-list" role="listbox" aria-label="Matching namespaces and agents" hidden></div></div>`;
}
function taPaint(el, keepList) {
  const id = el.dataset.ta, st = TA.get(id); if (!st) return;
  el.querySelector('.tachips').innerHTML = (st.sel || []).map(x => `<span class="tachip" data-tachip="${esc(taKey(x))}">${x.type === 'ns' ? '<small>ns</small>' : dot(COL[x.id] || 'var(--accent)', false, 'width:7px;height:7px')}<b>${esc(x.type === 'ns' ? x.id : A[x.id]?.name || x.id)}</b><button type="button" data-tadrop="${esc(taKey(x))}" aria-label="Remove ${esc(x.id)} from the filter">×</button></span>`).join('');
  el.querySelector('[data-taclear]').hidden = !(st.q || st.sel?.length);
  const input = el.querySelector('[data-taq]'), list = el.querySelector('.talist');
  input.placeholder = st.sel?.length ? 'Add another' : input.getAttribute('aria-label');
  if (keepList) return;
  if (!st.open) { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); return; }
  const o = taOptions(st); st.rows = o.rows; st.at = Math.max(0, Math.min(st.at || 0, o.rows.length - 1));
  let i = 0;
  const opt = (x, inner) => { const k = i++; return `<div class="taopt${k === st.at ? ' on' : ''}" role="option" id="${id}-o${k}" aria-selected="${k === st.at}" data-taopt="${k}">${inner}</div>`; };
  const nsRows = o.nss.slice(0, TA_NS).map(g => opt(g, `<span class="tans">ns</span><b>${mark(g.id, st.q.trim())}</b><small>${plural(g.n, 'agent')} · ${fmtN(g.run)} running</small>`)).join('');
  const agRows = o.ags.slice(0, TA_AG).map(x => opt(x, `${dot(x.a.c || COL[x.id] || 'var(--accent)')}<b>${mark(x.a.name, st.q.trim())}</b><small>${esc(x.a.namespace)}</small>${stateBadge(x.a)}`)).join('');
  list.innerHTML = (o.nss.length ? `<div class="tagroup" role="group" aria-label="Namespaces"><div class="tahead">Namespaces <b>${fmtN(o.nss.length)}</b></div>${nsRows}${o.nss.length > TA_NS ? `<div class="tamore">${fmtN(o.nss.length - TA_NS)} more. Keep typing.</div>` : ''}</div>` : '')
    + (o.ags.length ? `<div class="tagroup" role="group" aria-label="Agents"><div class="tahead">Agents <b>${fmtN(o.ags.length)}</b></div>${agRows}${o.ags.length > TA_AG ? `<div class="tamore">${fmtN(o.ags.length - TA_AG)} more. Keep typing.</div>` : ''}</div>` : '')
    || '<div class="tamore">No namespace or agent matches.</div>';
  list.hidden = false; input.setAttribute('aria-expanded', 'true');
  if (o.rows.length) input.setAttribute('aria-activedescendant', `${id}-o${st.at}`); else input.removeAttribute('aria-activedescendant');
  list.querySelector('.taopt.on')?.scrollIntoView({ block: 'nearest' });
}
/* Register a box. state is any object that holds q and sel; changed() runs after either moves. */
function taBind(id, state, changed, agents) {
  state.sel ||= []; state.q ||= '';
  Object.assign(state, { open: false, at: 0, changed, agents });
  TA.set(id, state);
  // Boxes of cards that have closed are dropped.
  for (const k of TA.keys()) if (k !== id && k.startsWith('al') && !document.querySelector(`[data-ta="${k}"]`) && !document.querySelector(`[data-al="${k}"]`)) TA.delete(k);
  return state;
}
function taPick(el, x) {
  const st = TA.get(el.dataset.ta); if (!x) return;
  if (!st.sel.some(y => taKey(y) === taKey(x))) st.sel.push({ type: x.type, id: x.id });
  st.q = ''; st.open = false; st.at = 0;
  el.querySelector('[data-taq]').value = '';
  taPaint(el); st.changed?.();
  el.querySelector('[data-taq]').focus({ preventScroll: true });
}
function taDrop(el, key) {
  const st = TA.get(el.dataset.ta);
  st.sel = st.sel.filter(x => taKey(x) !== key);
  taPaint(el); st.changed?.();
}
document.addEventListener('input', e => {
  const el = e.target.matches?.('[data-taq]') && e.target.closest('[data-ta]'); if (!el) return;
  const st = TA.get(el.dataset.ta); if (!st) return;
  st.q = e.target.value; st.open = true; st.at = 0;
  taPaint(el); st.changed?.();
}, true);
document.addEventListener('focusin', e => {
  const el = e.target.matches?.('[data-taq]') && e.target.closest('[data-ta]'); if (!el) return;
  const st = TA.get(el.dataset.ta); if (!st || st.open) return;
  st.open = true; st.at = 0; taPaint(el);
});
document.addEventListener('focusout', e => {
  const el = e.target.closest?.('[data-ta]'); if (!el || el.contains(e.relatedTarget)) return;
  const st = TA.get(el.dataset.ta); if (st?.open) { st.open = false; taPaint(el); }
});
document.addEventListener('keydown', e => {
  const el = e.target.matches?.('[data-taq]') && e.target.closest('[data-ta]'); if (!el) return;
  const st = TA.get(el.dataset.ta); if (!st) return;
  const used = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    used();
    if (!st.open) { st.open = true; st.at = 0; return taPaint(el); }
    const n = st.rows?.length || 0; if (n) st.at = (st.at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    return taPaint(el);
  }
  if (e.key === 'Enter') { if (st.open && st.rows?.length) { used(); taPick(el, st.rows[st.at]); } return; }
  if (e.key === 'Escape') {
    if (st.open) { used(); st.open = false; return taPaint(el); }
    if (st.q || st.sel.length) { used(); st.q = ''; st.sel = []; e.target.value = ''; taPaint(el); st.changed?.(); }
    return;
  }
  if (e.key === 'Backspace' && !e.target.value && st.sel.length) { used(); taDrop(el, taKey(st.sel[st.sel.length - 1])); return; }
  // Letters typed here are text, not the page's shortcuts.
  if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) e.stopPropagation();
}, true);
document.addEventListener('mousedown', e => { if (e.target.closest?.('.taopt,[data-tadrop],[data-taclear]')) e.preventDefault(); }, true);
document.addEventListener('click', e => {
  const el = e.target.closest?.('[data-ta]'); if (!el) return;
  const st = TA.get(el.dataset.ta); if (!st) return;
  const o = e.target.closest('[data-taopt]'), d = e.target.closest('[data-tadrop]');
  if (o) { e.stopPropagation(); return taPick(el, st.rows[+o.dataset.taopt]); }
  if (d) { e.stopPropagation(); e.preventDefault(); return taDrop(el, d.dataset.tadrop); }
  if (e.target.closest('[data-taclear]')) { e.stopPropagation(); e.preventDefault(); st.q = ''; st.sel = []; st.open = false; el.querySelector('[data-taq]').value = ''; taPaint(el); st.changed?.(); el.querySelector('[data-taq]').focus({ preventScroll: true }); }
}, true);

/* ---------- every agent in a card: a scrolling list with the search box, a namespace select and a sort ---------- */
const AL_SORTS = [['requests', 'Most requests', (x, y) => y.n - x.n || x.a.name.localeCompare(y.a.name)], ['denied', 'Most denied', (x, y) => y.d - x.d || y.n - x.n], ['name', 'Name', (x, y) => x.a.name.localeCompare(y.a.name)]];
function agentList(rows, { height = 320, bar = false, unit = 'request' } = {}) {
  const id = 'al' + (++uid);
  rows = rows.filter(x => x.a);
  taBind(id, { items: rows, ns: '', sort: 'requests', bar, unit }, () => { const el = document.querySelector(`[data-al="${id}"]`); if (el) paintAgentList(el); }, () => rows.map(x => x.a));
  const nss = [...new Set(rows.map(x => x.a.namespace))].sort();
  return `<div class="al" data-al="${id}">
    <div class="albar">${taHtml(id, 'Find an agent or namespace', 'alsearch')}
      <label class="alsel"><span class="sr">Namespace</span><select data-alns aria-label="Namespace"><option value="">All namespaces (${nss.length})</option>${nss.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label>
      <label class="alsel"><span class="sr">Sort</span><select data-alsort aria-label="Sort">${AL_SORTS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label></div>
    <div class="alscroll" style="max-height:${height}px" tabindex="0" role="list" aria-label="Agents"><div class="albody"></div></div>
    <div class="alfoot faint" aria-live="polite"></div></div>`;
}
function paintAgentList(el) {
  const st = TA.get(el.dataset.al); if (!st) return;
  const list = st.items.filter(x => (!st.ns || x.a.namespace === st.ns) && taMatch(x.a, st)).sort(AL_SORTS.find(s => s[0] === st.sort)[2]);
  const max = Math.max(1, ...st.items.map(x => x.n));
  el.querySelector('.albody').innerHTML = list.map(x => `<div class="alrow hit" role="listitem" ${open(x.key || 'agent:' + x.a.id)} data-alrow="${esc(x.a.id)}" aria-label="${esc(x.a.name)}">
      ${dot(x.a.c)}<div class="alname"><b>${mark(x.a.name, st.q.trim())}</b><small>${esc(x.sub ?? `${RUNTIME[x.a.id] || ''} · ${x.a.namespace}`)}</small></div>${stateBadge(x.a)}
      <div class="alnum">${x.right ?? `<b>${fmtN(x.n)}</b> ${x.n === 1 ? st.unit : st.unit + 's'}${x.d ? ` · <span style="color:var(--red)">${fmtN(x.d)} denied</span>` : ''}`}<span class="faint" aria-hidden="true"> ›</span></div>
      ${st.bar ? `<div class="bar albar2"><i style="width:${(x.n / max * 100).toFixed(1)}%;background:${x.a.c}"></i></div>` : ''}</div>`).join('') || '<div class="empty" style="margin:10px 0">No agent matches</div>';
  el.querySelector('.alfoot').textContent = `Showing ${fmtN(list.length)} of ${plural(st.items.length, 'agent')}`;
}
function mountAgentLists(box) {
  box.querySelectorAll('[data-al]').forEach(el => {
    const st = TA.get(el.dataset.al); if (!st) return;
    taPaint(el.querySelector('[data-ta]')); paintAgentList(el);
    el.querySelector('[data-alns]').addEventListener('change', e => { st.ns = e.target.value; el.querySelector('.alscroll').scrollTop = 0; paintAgentList(el); });
    el.querySelector('[data-alsort]').addEventListener('change', e => { st.sort = e.target.value; el.querySelector('.alscroll').scrollTop = 0; paintAgentList(el); });
  });
}
/* Rows for a set of routes: one per agent, with its requests and denials on them. */
const agentRows = (routes, extra) => byCalls(routes).map(([a, r, n]) => ({ a, n, d: denOf(r), sub: extra && a ? extra(a, r) : undefined }));
