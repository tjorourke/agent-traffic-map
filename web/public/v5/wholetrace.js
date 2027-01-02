/* whole-trace view (item 4)
   One trace as a tree: who started it, every record under it, the pieces joined to it and what is missing.
   Live reads /api/wholetrace; Simulated builds the same shape here from the sample fleet (simWholeTrace).

   openWholeTrace({ trace, span, session, at, agent, from })   opens the panel; from is the element to give focus back to
   closeWholeTrace()
   simWholeTrace(key, span)                                    key: a sample trace id, 'sim-event.<n>' or 'sim-agent.<id>'
   Any element with data-wtrace="<trace>" (and data-wspan, data-wsession, data-wat) or data-wtrace-agent="<agent id>" opens it.
   wtEventLink(i, 'row' | 'modal') and wtAgentLink(id) return that markup for an event and an agent. */
(function () {
  const h = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = n => typeof ic === 'function' ? ic(n) : '';
  const PERSON = '<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/></svg>';
  const KIND = { agent: 'Agent', a2a: 'A2A', llm: 'Model call', mcp: 'MCP tool', tool: 'Tool', egress: 'Egress', denial: 'Denied', gateway: 'Gateway', other: 'Other' };
  const OF = { agent: 'agent run', a2a: 'A2A call', llm: 'model call', mcp: 'MCP tool call', tool: 'tool call', egress: 'egress', gateway: 'gateway call', other: 'call' };
  const WHO = {
    user: ['Person', PERSON], apiKey: ['API key', icon('key')], agent: ['Calling agent or sandbox', icon('bot')],
    service: ['Service', icon('gate')], unknown: ['Not identified', icon('search')],
  };
  const FILTERS = [['all', 'All'], ['agent', 'Agents'], ['a2a', 'A2A'], ['llm', 'Model'], ['mcp', 'MCP and tools'], ['egress', 'Egress'], ['denied', 'Denied']];
  const TAGS = {
    time: ['placed by time', 'No exported record names the parent of this one, so it is shown under the span that was running at the time. Its place in the tree is worked out, not recorded.'],
    root: ['no parent found', 'It names a parent that is in no record, and no span encloses it in time, so it hangs under the first span.'],
    orphan: ['parent not recorded', 'This record names a parent span that no service exported.'],
    joined: ['matched by session', 'This record carries no trace id of its own. It was matched to this trace by sandbox session and time.'],
  };
  const dur = ms => ms >= 60000 ? `${Math.floor(ms / 60000)} min ${(ms % 60000 / 1000).toFixed(1)} s` : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms >= 10 ? Math.round(ms) + ' ms' : ms >= 1 ? ms.toFixed(1) + ' ms' : ms > 0 ? ms.toFixed(2) + ' ms' : 'instant';
  const when = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
  const plural = (n, one, many = one + 's') => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
  const shortId = id => id.length > 14 ? id.slice(0, 8) + '…' + id.slice(-4) : id;
  const simulated = () => typeof mode !== 'undefined' && mode === 'party';
  const inReplay = () => typeof REPLAY !== 'undefined' && REPLAY;
  const realTrace = id => /^[0-9a-f]{16,32}$/.test(id || '');

  let S = null; // the open panel: { el, req, data, error, filter, open, shut, folds, trail, back, seq }

  /* ---------- reading ---------- */
  let activityAt = 0, activityData = null;
  async function activity() {
    if (activityData && Date.now() - activityAt < 60000) return activityData;
    const res = await fetch('/api/activity');
    if (!res.ok) throw new Error(`/api/activity answered ${res.status}`);
    activityData = await res.json(); activityAt = Date.now();
    return activityData;
  }
  /* The newest trace of an agent: the one /api/activity names, else the newest event on the page that has one. */
  async function agentTrace(id) {
    const a = typeof A !== 'undefined' ? A[id] : null, name = a?.name || id;
    try {
      const rec = (await activity()).agents?.[name];
      if (rec?.traceId && (!rec.namespace || !a?.namespace || rec.namespace === a.namespace)) return { trace: rec.traceId };
    } catch { /* the events on the page may still name one */ }
    const e = (typeof EVENTS !== 'undefined' ? EVENTS : []).find(e => e[1] === id && e[7]);
    if (e) return { trace: e[7], span: e[10] || '' };
    throw Object.assign(new Error(`No trace is recorded for ${name}.`), { status: 404 });
  }
  async function read(req) {
    if (simulated() && !realTrace(req.trace)) return simWholeTrace(req.agent ? 'sim-agent.' + req.agent : req.trace, req.span);
    if (req.agent && !req.trace) Object.assign(req, await agentTrace(req.agent));
    const q = new URLSearchParams();
    if (req.trace) q.set('trace', req.trace);
    if (/^[0-9a-f]{16}$/.test(req.span || '')) q.set('span', req.span);
    if (!req.trace && !q.has('span') && req.session) { q.set('session', req.session); q.set('at', req.at || new Date().toISOString()); }
    let res = await fetch('/api/wholetrace?' + q);
    // A span id that is not in this trace must not hide the trace itself.
    if (res.status === 404 && req.trace && q.has('span')) { q.delete('span'); const again = await fetch('/api/wholetrace?' + q); if (again.ok) res = again; }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(body?.error || `The server answered ${res.status}.`), { status: res.status });
    return body;
  }

  /* ---------- the tree ---------- */
  function shape(spans) {
    const by = new Map(spans.map(s => [s.id, s])), kids = new Map(), roots = [], up = new Map();
    for (const s of spans) {
      const p = s.parentId && s.parentId !== s.id && by.has(s.parentId) ? s.parentId : '';
      if (!p) roots.push(s); else { (kids.get(p) || kids.set(p, []).get(p)).push(s); up.set(s.id, p); }
    }
    return { by, kids, roots, up };
  }
  const taskStore = (s, T) => s.kind === 'egress' && s.status === 'ok' && /TaskStoreService\b/.test(s.name || '') && !T.kids.get(s.id)?.length;
  const fits = (s, f) => f === 'all' || (f === 'denied' ? s.status !== 'ok' || s.kind === 'denial'
    : f === 'mcp' ? ['mcp', 'tool'].includes(s.kind) || (s.kind === 'denial' && ['mcp', 'tool'].includes(s.of))
    : s.kind === f || (s.kind === 'denial' && s.of === f));
  /* A model call is recorded by the agent and again by the gateway beneath it: count the outermost only. */
  function modelCalls(spans, T) {
    let n = 0;
    for (const s of spans) {
      if (s.kind !== 'llm') continue;
      let p = T.up.get(s.id), inner = false;
      while (p) { if (T.by.get(p).kind === 'llm') { inner = true; break; } p = T.up.get(p); }
      if (!inner) n++;
    }
    return n;
  }
  /* The rows to draw, in order: spans, and one fold per parent for its task-store calls. */
  function rowsOf(T, st, hit) {
    const out = [], f = st.filter;
    let keep = null;
    if (f !== 'all') {
      keep = new Set();
      for (const s of T.by.values()) if (fits(s, f)) { keep.add(s.id); let p = T.up.get(s.id); while (p && !keep.has('^' + p)) { keep.add('^' + p); p = T.up.get(p); } }
    }
    const walk = (list, depth, parent) => {
      const folded = list.filter(s => taskStore(s, T)), fold = folded.length > 1 ? folded : [];
      let placed = false;
      for (const s of list) {
        if (fold.includes(s)) {
          if (placed) continue;
          placed = true;
          if (keep && !fold.some(x => keep.has(x.id))) continue;
          const id = 'fold:' + (parent || 'root'), open = st.folds.has(id) || fold.some(x => x.id === hit);
          out.push({ fold, id, depth, open });
          if (open) for (const x of fold) out.push({ s: x, depth: depth + 1, kids: 0 });
          continue;
        }
        const own = !keep || keep.has(s.id), via = keep && keep.has('^' + s.id);
        if (!own && !via) continue;
        const kids = T.kids.get(s.id) || [];
        out.push({ s, depth, kids: kids.length, dim: !own });
        if (kids.length && !st.shut.has(s.id)) walk(kids, depth + 1, s.id);
      }
    };
    walk(T.roots, 0, '');
    return out;
  }
  const bar = (start, ms, total) => { const t = Math.max(total, .001), l = Math.min(99.4, Math.max(0, start / t * 100)); return `left:${l.toFixed(2)}%;width:${Math.max(.6, Math.min(100 - l, ms / t * 100)).toFixed(2)}%`; };
  const tag = k => `<span class="wt-tag" title="${h(TAGS[k][1])}">${TAGS[k][0]}</span>`;
  function statusOf(s) {
    if (s.status === 'ok') return '';
    const word = s.status === 'denied' ? 'denied' : 'failed', why = s.reason || (s.httpStatus ? 'HTTP ' + s.httpStatus : '');
    const pol = s.policy && s.policy !== s.reason ? ` · policy ${h(s.policy)}` : '';
    return `<span class="wt-bad">${word}${why ? ': ' + h(why) : ''}${pol}</span>`;
  }
  function spanRow(r, st, total, off, hit) {
    const s = r.s, open = st.open.has(s.id), shut = st.shut.has(s.id), mine = s.id === hit;
    const tokens = (s.inputTokens || 0) + (s.outputTokens || 0);
    const sub = [s.service, s.name !== s.target ? s.name : '', s.kind === 'denial' && s.of ? 'refused ' + OF[s.of] : '', tokens ? tokens.toLocaleString('en-GB') + ' tokens' : ''].filter(Boolean).map(h).join(' · ');
    const tags = [s.placedBy === 'time' ? tag('time') : s.placedBy === 'root' ? tag('root') : s.orphan ? tag('orphan') : '', s.joinedBy && s.joinedBy !== 'trace id' ? tag('joined') : ''].join('');
    return `<div class="wt-row k-${h(s.kind)}${s.status !== 'ok' ? ' bad' : ''}${mine ? ' hit' : ''}${r.dim ? ' wt-dim' : ''}${open ? ' open' : ''}" data-wtrow="${h(s.id)}" data-kind="${h(s.kind)}" data-depth="${r.depth}" style="--d:${r.depth}" role="button" tabindex="0" aria-expanded="${open}" aria-label="${h(KIND[s.kind] || s.kind)}: ${h(s.target || s.name)}, ${dur(s.durationMs)}${s.status !== 'ok' ? ', ' + h(s.status) : ''}. Show its attributes.">
      <div class="wt-name">${r.kids ? `<button type="button" class="wt-caret" data-wttoggle="${h(s.id)}" aria-expanded="${!shut}" aria-label="${shut ? 'Show' : 'Hide'} the ${plural(r.kids, 'record')} under this one" title="${shut ? 'Show' : 'Hide'} what is under this record">${shut ? '▸' : '▾'}</button>` : '<i class="wt-caret"></i>'}
        <span class="wt-chip">${h(KIND[s.kind] || s.kind)}</span><span class="wt-what"><b>${h(s.target || s.name)}</b><small>${sub}</small></span></div>
      <div class="wt-track"><i style="${bar(s.startMs - off, s.durationMs, total)}"></i></div>
      <div class="wt-dur"><span>${dur(s.durationMs)}</span>${statusOf(s)}${mine ? '<span class="wt-here">you came from here</span>' : ''}${tags}</div></div>${open ? attrsOf(s, st) : ''}`;
  }
  function foldRow(r, total, off) {
    const sum = r.fold.reduce((n, s) => n + s.durationMs, 0);
    return `<div class="wt-row wt-fold k-egress${r.open ? ' open' : ''}" data-wtfold="${h(r.id)}" data-depth="${r.depth}" style="--d:${r.depth}" role="button" tabindex="0" aria-expanded="${r.open}" title="${r.open ? 'Fold these records away' : 'Show each record'}">
      <div class="wt-name"><span class="wt-caret" aria-hidden="true">${r.open ? '▾' : '▸'}</span><span class="wt-chip">Egress</span><span class="wt-what"><b>${plural(r.fold.length, 'task-store call')}</b><small>The agent runtime saving its task state, folded into one row</small></span></div>
      <div class="wt-track">${r.fold.map(s => `<i style="${bar(s.startMs - off, s.durationMs, total)}"></i>`).join('')}</div>
      <div class="wt-dur"><span>${dur(sum)} in all</span></div></div>`;
  }
  function attrsOf(s, st) {
    const rows = [
      ['Record id', s.id], ['Parent', s.parentId || 'none: this is the first record'],
      s.recordedParentId && s.recordedParentId !== s.parentId ? ['Parent it names', s.recordedParentId + ' (in no record)'] : null,
      ['Service', s.service], ['Name', s.name], ['Kind', (KIND[s.kind] || s.kind) + (s.of ? ', refused ' + OF[s.of] : '')],
      s.agent ? ['Agent', (s.agent.namespace ? s.agent.namespace + '/' : '') + s.agent.name + (s.agentBy ? ` (known from: ${s.agentBy})` : '')] : null,
      ['Starts', '+' + dur(s.startMs).replace('instant', '0 ms') + ' after the trace began'], ['Duration', dur(s.durationMs)],
      ['Status', [s.status, s.reason, s.policy && s.policy !== s.reason ? 'policy ' + s.policy : '', s.httpStatus ? 'HTTP ' + s.httpStatus : ''].filter(Boolean).join(' · ')],
      s.inputTokens != null || s.outputTokens != null ? ['Tokens', `${(s.inputTokens || 0).toLocaleString('en-GB')} in, ${(s.outputTokens || 0).toLocaleString('en-GB')} out`] : null,
      s.placedBy ? ['Placed by', s.placedBy === 'time' ? 'time: under the span that encloses it' : 'root: no span encloses it'] : null,
      s.joinedBy ? ['Joined by', s.joinedBy] : null,
      ['Read from', s.source === 'loki' ? 'Loki (a log line)' : s.source === 'clickhouse' ? 'ClickHouse' : s.source || 'not stated'],
    ].filter(Boolean);
    const attrs = Object.entries(s.attrs || {}).sort((a, b) => a[0].localeCompare(b[0]));
    return `<div class="wt-attrs" style="--d:${s.depth || 0}" data-wtattrs="${h(s.id)}"><dl>${rows.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join('')}</dl>
      ${attrs.length ? `<div class="wt-cap">Attributes</div><dl class="mono">${attrs.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join('')}</dl>` : '<div class="wt-quiet">No attributes are kept for this record.</div>'}
      <div class="wt-acts"><button type="button" class="wt-btn" data-wtcopy="${h(s.id)}">Copy record id</button>${st.linkable ? `<button type="button" class="wt-btn" data-wtcopy="${h(linkTo(st.key, s.id))}">Copy link to this record</button>` : ''}</div></div>`;
  }
  const treeHtml = (rows, st, total, off, hit) => rows.map(r => r.fold ? foldRow(r, total, off) : spanRow(r, st, total, off, hit)).join('');
  function linkTo(trace, span) {
    const u = new URL(location.href);
    for (const k of ['mode', 'view', 'open', 'fx', 'wf', 'at']) u.searchParams.delete(k);
    u.searchParams.set('trace', trace); span ? u.searchParams.set('span', span) : u.searchParams.delete('span');
    return u.origin + u.pathname + u.search;
  }

  /* ---------- the panel ---------- */
  /* Where this panel sits in the levels: fleet, the agent that started it, this request, then the record
     (span) you came from and its raw attributes. Each one above is a click away. */
  function trailHtml(d) {
    const sp = S.hit && d.spans.find(x => x.id === S.hit), root = d.spans.find(x => x.id === d.rootId);
    const agent = typeof A === 'object' ? [root, ...d.spans].map(x => x && (x.agent || (x.kind === 'agent' && x.target))).find(n => n && A[n]) : '';
    const l = [['Fleet', 'All agents', 'data-wtlv="fleet"']];
    if (agent) l.push(['Agent', A[agent].name, `data-wtlv="agent:${h(agent)}"`]);
    l.push(['Request', 'trace ' + shortId(d.traceId), 'data-wtlv="top"']);
    if (sp) { l.push([KIND[sp.kind] || 'Record', sp.target || sp.name, `data-wtgo="${h(sp.id)}"`]); if (S.open.has(sp.id)) l.push(['Raw record', 'attributes', '']); }
    return `<nav class="crumbs lvcrumbs wt-crumbs" aria-label="Where you are">${l.map(([cap, t, attr], i) => `${i ? '<span class="lvsep" aria-hidden="true">›</span>' : ''}${i === l.length - 1 ? `<span class="lvnow" aria-current="page"><small>${h(cap)}</small><b>${h(t)}</b></span>` : `<button type="button" class="crumb lvup" ${attr}><small>${h(cap)}</small>${h(t)}</button>`}`).join('')}</nav>`;
  }
  function headHtml() {
    const d = S.data, req = S.req;
    const back = S.trail.length ? `<button type="button" class="wt-btn" data-wtback>‹ Back to trace ${h(shortId(S.trail[S.trail.length - 1].label))}</button>` : '';
    const close = `<button type="button" class="x wt-x" data-wtclose aria-label="Close the whole trace" title="Close (Esc)">${icon('x') || '×'}</button>`;
    if (!d) return `<div class="wt-ico">${icon('pulse')}</div><div class="wt-title"><h2 id="wt-h">Whole trace</h2><div class="wt-sub">${h(req.trace ? 'trace ' + shortId(req.trace) : req.span ? 'span ' + req.span : req.agent ? 'newest trace of ' + req.agent : req.session ? 'sandbox ' + req.session : '')}</div></div><span class="wt-grow"></span>${back}${close}`;
    const bad = d.spans.filter(s => s.status === 'denied').length, err = d.spans.filter(s => s.status === 'error').length, root = d.spans.find(s => s.id === d.rootId);
    const out = d.outcome === 'denied' ? [root?.status === 'denied' ? 'Denied' : plural(bad, 'call') + ' denied', 'var(--red)'] : d.outcome === 'error' ? [root?.status === 'error' ? 'Failed' : plural(err, 'error'), 'var(--red)'] : ['No denial or error', 'var(--ok)'];
    return `<div class="wt-ico">${icon('pulse')}</div>
      <div class="wt-title">${trailHtml(d)}<h2 id="wt-h">Whole trace</h2>
        <div class="wt-sub"><button type="button" class="wt-id mono" data-wtcopy="${h(d.traceId)}" title="Copy the trace id ${h(d.traceId)}">${h(shortId(d.traceId))}<span aria-hidden="true"> ⧉</span></button><span>started ${h(when(d.start))}</span><span>${dur(d.durationMs)}</span><span>${plural(d.spanCount, 'record')}</span></div></div>
      <span class="badge wt-out" style="--b:${out[1]}" data-outcome="${h(d.outcome)}">${h(out[0])}</span><span class="wt-grow"></span>
      ${back}${!inReplay() && realTrace(d.traceId) ? `<a class="wt-btn" href="?mode=replay&trace=${encodeURIComponent(d.traceId)}" title="Play this trace hop by hop in Replay">Open in Replay</a>` : ''}${close}`;
  }
  function whoHtml(d) {
    const i = d.initiator || { kind: 'unknown', name: 'unknown', notRecorded: [] }, [label, svg] = WHO[i.kind] || WHO.unknown;
    const facts = [i.subject ? [i.kind === 'user' ? 'Token subject (shortened)' : 'Subject', i.subject] : null, i.source ? ['Read from', i.source] : null].filter(Boolean);
    return `<section class="wt-who tile" data-who="${h(i.kind)}" aria-labelledby="wt-who-h">
      <div class="wt-whomain"><div class="wt-whoico">${svg}</div>
        <div><div class="wt-cap" id="wt-who-h">Who started it</div><div class="wt-wholine"><span class="wt-whokind">${h(label)}</span><b class="wt-whoname">${h(i.kind === 'unknown' ? 'No caller is recorded' : i.name)}</b></div>
          ${facts.length ? `<dl>${facts.map(([k, v]) => `<dt>${h(k)}</dt><dd>${h(v)}</dd>`).join('')}</dl>` : ''}
          ${i.detail ? `<p>${h(i.detail)}</p>` : ''}
          ${i.spanId && d.spans.some(s => s.id === i.spanId) ? `<button type="button" class="wt-btn" data-wtgo="${h(i.spanId)}">Show the record that says so</button>` : ''}</div></div>
      <div class="wt-whonot"><div class="wt-cap">Not recorded</div>${(i.notRecorded || []).length ? `<ul>${i.notRecorded.map(t => `<li>${h(t)}</li>`).join('')}</ul>` : '<p class="wt-quiet">Nothing is known to be missing about the caller.</p>'}</div></section>`;
  }
  function chipsHtml(d, T) {
    const calls = modelCalls(d.spans, T);
    return `<div class="wt-filters" role="group" aria-label="Show only one kind of record">${FILTERS.map(([k, t]) => {
      const n = k === 'all' ? d.spans.length : d.spans.filter(s => fits(s, k)).length;
      if (k !== 'all' && !n) return '';
      const num = k === 'llm' ? plural(calls, 'call') : n.toLocaleString('en-GB');
      const title = k === 'llm' ? `${plural(calls, 'model call')}, ${plural(n, 'record')}: each call is recorded by the agent and again by the gateway beneath it` : k === 'all' ? 'Every record' : `${plural(n, 'record')}; the records above them stay, dimmed`;
      return `<button type="button" class="wt-f${S.filter === k ? ' on' : ''}" data-wtfilter="${k}" aria-pressed="${S.filter === k}" title="${h(title)}">${k === 'denied' && d.spans.some(s => s.status === 'error') ? 'Denied and failed' : t} <span>${num}</span></button>`;
    }).join('')}<span class="wt-grow"></span><button type="button" class="wt-btn" data-wtall="shut">Collapse all</button><button type="button" class="wt-btn" data-wtall="open">Expand all</button></div>`;
  }
  function joinsHtml(d) {
    if (!(d.joins || []).length) return '<p class="wt-quiet">No record with another trace id was matched to this request.</p>';
    return d.joins.map((j, n) => {
      const T = shape(j.spans || []), st = S.joins[n] || (S.joins[n] = { filter: 'all', open: new Set(), shut: new Set(), folds: new Set(), linkable: false, key: j.traceId });
      const off = Math.min(0, ...(j.spans || []).map(s => s.startMs)), total = Math.max(j.durationMs, ...(j.spans || []).map(s => s.startMs - off + s.durationMs), .001);
      return `<div class="tile wt-join" data-join="${h(j.traceId)}"><div class="wt-joinhead"><b>Trace <button type="button" class="wt-id mono" data-wtcopy="${h(j.traceId)}" title="Copy the trace id ${h(j.traceId)}">${h(shortId(j.traceId))}<span aria-hidden="true"> ⧉</span></button></b>
        <span class="badge" style="--b:var(--accent2)">joined by ${h(j.joinedBy)}</span><span class="wt-quiet">starts +${dur(j.startMs).replace('instant', '0 ms')} in · ${dur(j.durationMs)} · ${plural(j.spanCount, 'record')}${(j.services || []).length ? ' · ' + j.services.map(h).join(', ') : ''}</span>
        <span class="wt-grow"></span>${realTrace(j.traceId) ? `<button type="button" class="wt-btn" data-wtrace="${h(j.traceId)}">Open this trace</button>` : ''}</div>
        ${j.detail ? `<p>${h(j.detail)}</p>` : ''}<div class="wt-tree" data-wttree="${n}">${treeHtml(rowsOf(T, st, ''), st, total, off, '')}</div></div>`;
    }).join('');
  }
  function missingHtml(d) {
    const list = [...(d.truncated ? ['This trace is larger than the view reads: only its first 5,000 records are shown, and the rest are left out.'] : []), ...(d.missing || [])];
    return list.length ? `<ul class="tile wt-missing">${list.map(t => `<li>${h(t)}</li>`).join('')}</ul>` : '<p class="wt-quiet">Nothing is known to be missing from this trace.</p>';
  }
  function bodyHtml() {
    const d = S.data;
    if (S.error) {
      const e = S.error, gone = e.status === 404;
      return `<div class="wt-state" role="alert"><div class="wt-cap">${gone ? 'Trace not found' : 'The trace could not be read'}</div><b>${h(e.message)}</b>
        ${gone && !simulated() ? '<p>Traces are kept for 7 days. An older trace, or one that never reached ClickHouse, cannot be opened.</p>' : e.status === 503 ? '<p>The server has no ClickHouse login, so it cannot read traces.</p>' : ''}
        <div class="wt-acts"><button type="button" class="wt-btn" data-wtretry>Try again</button><button type="button" class="wt-btn" data-wtclose>Close</button></div></div>`;
    }
    if (!d) return '<div class="wt-state" role="status"><div class="wt-spin" aria-hidden="true"></div><span>Reading the trace…</span></div>';
    const T = S.T, names = (d.agents || []).map(a => (a.namespace ? a.namespace + '/' : '') + a.name);
    return `
      <div class="wt-meta"><span class="wt-cap">Services</span>${(d.services || []).map(s => `<span class="pill">${h(s)}</span>`).join('') || '<span class="wt-quiet">none named</span>'}
        <span class="wt-cap">Agents</span>${names.map(s => `<span class="pill">${icon('bot')}${h(s)}</span>`).join('') || '<span class="wt-quiet">no agent span shares this trace id</span>'}</div>
      ${whoHtml(d)}
      <div class="wt-cap wt-sec">Every record, in order</div>
      ${chipsHtml(d, T)}
      <div class="tile wt-treebox"><div class="wt-tree" data-wttree="main">${treeHtml(rowsOf(T, S, S.hit), S, d.durationMs, 0, S.hit)}</div></div>
      <div class="wt-cap wt-sec" id="wt-joins">Joined traces${(d.joins || []).length ? ` (${d.joins.length})` : ''}</div>${joinsHtml(d)}
      <div class="wt-cap wt-sec" id="wt-missing">What is missing</div>${missingHtml(d)}`;
  }
  function paint(keep) {
    if (!S) return;
    const body = S.el.querySelector('.wt-body'), top = body.scrollTop;
    S.el.querySelector('.wt-head').innerHTML = headHtml();
    body.innerHTML = bodyHtml();
    body.scrollTop = keep ? top : 0;
  }
  /* Redraws one tree only, and keeps the keyboard where it was. */
  function paintTree(which) {
    const box = S.el.querySelector(`[data-wttree="${which}"]`); if (!box) return;
    const a = document.activeElement, at = box.contains(a) ? ['wtrow', 'wtfold', 'wttoggle'].map(k => a.dataset[k] ? [k, a.dataset[k]] : null).find(Boolean) : null;
    if (which === 'main') {
      box.innerHTML = treeHtml(rowsOf(S.T, S, S.hit), S, S.data.durationMs, 0, S.hit);
      S.el.querySelectorAll('[data-wtfilter]').forEach(b => { const on = b.dataset.wtfilter === S.filter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    } else {
      const j = S.data.joins[+which], st = S.joins[+which], off = Math.min(0, ...j.spans.map(s => s.startMs));
      box.innerHTML = treeHtml(rowsOf(shape(j.spans), st, ''), st, Math.max(j.durationMs, ...j.spans.map(s => s.startMs - off + s.durationMs), .001), off, '');
    }
    if (at) box.querySelector(`[data-${at[0]}="${CSS.escape(at[1])}"]`)?.focus({ preventScroll: true });
  }
  function reveal(id, focus) {
    // Whatever hides the record is opened first.
    let p = S.T.up.get(id), changed = S.filter !== 'all' && !fits(S.T.by.get(id) || {}, S.filter);
    if (changed) S.filter = 'all';
    while (p) { if (S.shut.delete(p)) changed = true; p = S.T.up.get(p); }
    const s = S.T.by.get(id);
    if (s && taskStore(s, S.T) && !S.folds.has('fold:' + (S.T.up.get(id) || 'root'))) { S.folds.add('fold:' + (S.T.up.get(id) || 'root')); changed = true; }
    if (changed) paintTree('main');
    const row = S.el.querySelector(`[data-wttree="main"] [data-wtrow="${CSS.escape(id)}"]`);
    if (!row) return;
    // Only the panel's own body scrolls: scrollIntoView would also move the clipped panel around it.
    const body = S.el.querySelector('.wt-body'), r = row.getBoundingClientRect(), b = body.getBoundingClientRect();
    body.scrollTop += r.top - b.top - (b.height - r.height) / 2;
    row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
    if (focus) row.focus({ preventScroll: true });
  }
  function writeURL(on) {
    if (inReplay()) return; // Replay owns trace and span in the address while it is up
    const u = new URL(location.href), set = (k, v) => v ? u.searchParams.set(k, v) : u.searchParams.delete(k);
    set('trace', on ? S.key : ''); set('span', on ? S.hit : '');
    if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
  async function load() {
    const seq = ++S.seq, req = S.req;
    S.data = S.error = null; S.filter = 'all'; S.open = new Set(); S.shut = new Set(); S.folds = new Set(); S.joins = []; S.hit = ''; S.T = null;
    S.linkable = true;
    paint();
    try {
      const d = await read(req);
      if (!S || seq !== S.seq) return;
      d.spans = d.spans || []; d.joins = d.joins || [];
      S.data = d; S.T = shape(d.spans);
      // A sample trace is opened again by the key it was asked for; a real one by its id.
      S.key = realTrace(d.traceId) ? d.traceId : req.agent ? 'sim-agent.' + req.agent : req.trace || d.traceId;
      S.hit = d.matchedSpanId || d.spans.find(s => s.matched)?.id || (S.T.by.has(req.span) ? req.span : '');
      S.label = d.traceId;
    } catch (e) {
      if (!S || seq !== S.seq) return;
      S.error = e;
    }
    paint();
    if (S.data) { writeURL(true); if (S.hit) reveal(S.hit); }
    S.el.querySelector('.wt-x')?.focus({ preventScroll: true });
  }
  function openWholeTrace(o = {}) {
    const req = { trace: String(o.trace || o.traceId || ''), span: String(o.span || o.spanId || ''), session: String(o.session || ''), at: String(o.at || ''), agent: String(o.agent || '') };
    if (!req.trace && !req.span && !req.session && !req.agent) return;
    if (S) { // a joined trace opened from inside the panel: keep the way back
      if (S.data) S.trail.push({ req: S.req, label: S.label });
      S.req = req;
      return load();
    }
    const el = document.createElement('div');
    el.id = 'wtrace';
    el.innerHTML = `<div class="wt-veil" data-wtclose></div><section class="wt-panel" role="dialog" aria-modal="true" aria-labelledby="wt-h"><header class="wt-head"></header><div class="wt-body" tabindex="-1"></div></section>`;
    document.body.appendChild(el);
    const inert = ['stage', 'fx', 'fxbar'].map(id => document.getElementById(id)).filter(x => x && !x.inert);
    inert.forEach(x => { x.inert = true; });
    S = { el, req, trail: [], seq: 0, inert, back: o.from instanceof Element ? o.from : document.activeElement, joins: [] };
    el.addEventListener('click', onClick);
    el.addEventListener('keydown', onKey);
    return load();
  }
  function closeWholeTrace() {
    if (!S) return;
    const { el, inert, back } = S;
    writeURL(false);
    S = null;
    el.remove();
    inert.forEach(x => { x.inert = false; });
    if (back?.isConnected) back.focus?.({ preventScroll: true });
  }
  async function copy(t, text) {
    try { await navigator.clipboard.writeText(text); } catch {
      const a = document.createElement('textarea'); a.value = text; a.style.cssText = 'position:fixed;opacity:0'; S.el.appendChild(a); a.select();
      try { document.execCommand('copy'); } catch { /* the id is still on screen to select */ } a.remove();
    }
    t.classList.add('copied'); t.setAttribute('data-said', 'copied'); setTimeout(() => { t.classList.remove('copied'); t.removeAttribute('data-said'); }, 1400);
  }
  function onClick(e) {
    e.stopPropagation(); // the page under the panel must not take this as a click on itself
    const t = e.target, q = sel => t.closest?.(sel);
    let b;
    if (q('[data-wtrace],[data-wtrace-agent]')) return; // handled by the page-wide handler, which ran first
    if ((b = q('[data-wtclose]'))) return closeWholeTrace();
    if ((b = q('[data-wtback]'))) { const last = S.trail.pop(); S.req = last.req; return load(); }
    if ((b = q('[data-wtretry]'))) return load();
    if ((b = q('[data-wtcopy]'))) return copy(b, b.dataset.wtcopy);
    if ((b = q('[data-wtlv]'))) {
      const v = b.dataset.wtlv;
      if (v === 'top') { S.el.querySelector('.wt-body')?.scrollTo({ top: 0 }); return; }
      closeWholeTrace();
      if (typeof closeAll === 'function') closeAll();
      if (v.startsWith('agent:') && typeof openModal === 'function') openModal(v, null);
      return;
    }
    if ((b = q('[data-wtgo]'))) return reveal(b.dataset.wtgo, true);
    if ((b = q('[data-wtfilter]'))) { S.filter = b.dataset.wtfilter; return paintTree('main'); }
    if ((b = q('[data-wtall]'))) {
      S.shut = new Set(b.dataset.wtall === 'shut' ? [...S.T.kids.keys()].filter(id => S.T.up.has(id)) : []);
      return paintTree('main');
    }
    const tree = q('[data-wttree]'); if (!tree) return;
    const which = tree.dataset.wttree, st = which === 'main' ? S : S.joins[+which];
    const flip = (set, id) => { set.has(id) ? set.delete(id) : set.add(id); paintTree(which); };
    if ((b = q('[data-wttoggle]'))) return flip(st.shut, b.dataset.wttoggle);
    if ((b = q('[data-wtfold]'))) return flip(st.folds, b.dataset.wtfold);
    if (q('.wt-attrs')) return; // text in the attributes can be selected
    if ((b = q('[data-wtrow]'))) { const r = flip(st.open, b.dataset.wtrow); if (st === S && S.data) { const n = S.el.querySelector('.wt-crumbs'); if (n) n.outerHTML = trailHtml(S.data); } return r; }
  }
  function onKey(e) {
    if (e.key === 'Tab') { // focus stays in the panel
      const f = [...S.el.querySelectorAll('button, a[href], [tabindex="0"]')].filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.wt-row')) { e.preventDefault(); e.target.click(); }
    if (e.key !== 'Escape') e.stopPropagation();
  }
  // Escape closes this panel before anything under it hears the key.
  document.addEventListener('keydown', e => {
    if (!S || e.key !== 'Escape' || document.getElementById('helppanel')) return;
    e.preventDefault(); e.stopImmediatePropagation(); closeWholeTrace();
  }, true);
  document.addEventListener('keyup', e => { if (S && e.key === 'Escape') e.stopImmediatePropagation(); }, true);

  /* ---------- entry points ---------- */
  const fromEl = t => ({ trace: t.dataset.wtrace || '', span: t.dataset.wspan || '', session: t.dataset.wsession || '', at: t.dataset.wat || '', agent: t.dataset.wtraceAgent || '', from: t });
  document.addEventListener('click', e => {
    const t = e.target.closest?.('[data-wtrace],[data-wtrace-agent]'); if (!t) return;
    const inner = e.target.closest('button, a[href]');
    if (inner && inner !== t && t.contains(inner)) return; // a control inside a row that opens a trace keeps its own job
    e.preventDefault(); e.stopPropagation();
    openWholeTrace(fromEl(t));
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target; if (!t.matches?.('[data-wtrace],[data-wtrace-agent]') || t.matches('button, a[href]')) return;
    e.preventDefault(); e.stopPropagation();
    openWholeTrace(fromEl(t));
  }, true);
  // Replay runs in a frame of this page and asks for the panel by message.
  addEventListener('message', e => {
    if (e.origin !== location.origin || e.data?.type !== 'afui:wholetrace' || !(e.data.trace || e.data.span)) return;
    openWholeTrace({ trace: e.data.trace, span: e.data.span });
  });
  /* An event's link. In Live it needs a trace id, or the sandbox and the time; in Simulated every event has a sample trace. */
  function eventTarget(i) {
    const e = typeof EVENTS !== 'undefined' ? tlDetailEvent(+i) : null; if (!e) return '';
    if (simulated()) return `data-wtrace="sim-event.${+i}"`;
    if (e[7]) return `data-wtrace="${h(e[7])}"${e[10] ? ` data-wspan="${h(e[10])}"` : ''}`;
    if (e[11] && e[12]) return `data-wtrace="" data-wsession="${h(e[11])}" data-wat="${h(e[12])}"`;
    return '';
  }
  function wtEventLink(i, where = 'row') {
    const at = eventTarget(i); if (!at) return '';
    if (where === 'modal') return `<div class="tile wt-entry"><button type="button" class="fx-btn" ${at}>Open whole trace</button><span class="muted">who started it, and every step recorded under the same trace</span></div>`;
    return `<a class="wt-evlink" href="#" role="button" ${at} title="Open the whole trace this event belongs to">whole trace ›</a>`;
  }
  const wtAgentLink = id => `<button type="button" class="fx-btn wt-agentlink" data-wtrace-agent="${h(id)}" title="Open the whole trace of this agent’s newest run">Open whole trace</button>`;

  /* ---------- Simulated: the same shape, built from the sample fleet ---------- */
  const SIM_NOW = Date.UTC(2026, 11, 30, 14, 32, 8), SIM_USER = 'maria@example-bank.test';
  function simWholeTrace(key, wantSpan) {
    key = String(key || '');
    const agents = AGENTS.filter(a => a.id !== 'not-an-agent');
    let agentId = '', feat = null, runId = '', t0 = SIM_NOW - 95000, traceId = '';
    if (key.startsWith('sim-event.')) {
      const e = tlDetailEvent(+key.slice(10));
      if (!e) throw Object.assign(new Error('The sample has no event with this number.'), { status: 404 });
      agentId = e[1];
      feat = { to: e[5], item: e[6], denied: e[4] === 1, bypass: e[4] === 2 };
      const [hh, mm, ss] = String(e[0]).split(':').map(Number);
      if ([hh, mm, ss].every(Number.isFinite)) t0 = Date.UTC(2026, 11, 30, hh, mm, ss) - 1400;
    } else if (key.startsWith('sim-agent.')) agentId = key.slice(10);
    else {
      const rec = window.simData ? window.simData().records : { spans: [], events: [] }, sp = rec.spans.filter(s => s.trace === key);
      if (!sp.length) throw Object.assign(new Error('No sample trace has this id. Sample traces are built in the browser: open one from the waterfall, an event or an agent.'), { status: 404 });
      const run = sp.find(s => s.scope === 'agent') || sp[0], g = sp.find(s => s.scope === 'agentgateway');
      agentId = run.svc; runId = run.span; t0 = run.t - 300; traceId = key;
      if (g) {
        const r = ALLROUTES.find(r => r.agent === agentId && r.item === (g.tool || g.model) && (!g.target || r.to === g.target));
        feat = { id: g.span, to: g.target || r?.to || '', item: g.tool || g.model || '', denied: g.status === 403, bypass: false, kind: g.protocol };
      } else {
        const ev = rec.events.find(x => x.trace === key && x.kind === 'egress'), r = ALLROUTES.find(r => r.agent === agentId && r.bypass);
        if (ev && r) feat = { to: r.to, item: r.item, bypass: true, host: ev.host };
      }
    }
    const a = A[agentId] || agents[0];
    if (!a) throw Object.assign(new Error('The sample fleet has no agent to build a trace from.'), { status: 404 });
    agentId = a.id;
    const R = window.seeded(window.hashOf('wholetrace:' + key)), between = (lo, hi) => Math.round((lo + R() * (hi - lo)) * 10) / 10;
    const spans = [], ns = a.namespace || 'sim', session = 'session-sim-' + agentId, GW = 'agentgateway', GWHOST = 'agentgateway.sim:8080', sub = `actor/${ns}/${session}`;
    let n = 0;
    const newId = () => (window.hashOf(key + '#' + ++n) >>> 0).toString(16).padStart(8, '0') + n.toString(16).padStart(8, '0');
    traceId = traceId || 'sim' + (window.hashOf(key) >>> 0).toString(16).padStart(8, '0') + (window.hashOf(key + '~') >>> 0).toString(16).padStart(8, '0') + '0'.repeat(13);
    const who = name => ({ name, namespace: ns });
    const add = (parent, kind, service, name, target, startMs, durationMs, extra = {}) => {
      const s = { id: newId(), parentId: parent ? parent.id : '', depth: parent ? parent.depth + 1 : 0, service, name, kind, target, startMs, durationMs, status: 'ok', source: 'clickhouse', attrs: {}, ...extra };
      spans.push(s); return s;
    };
    const byTime = { source: 'loki', orphan: true, placedBy: 'time', agentBy: 'sandbox session' };
    const mine = ALLROUTES.filter(r => r.agent === agentId), destName = d => DEST[d]?.name || d;
    const llmR = mine.find(r => r.kind === 'llm' && !r.denied && !r.bypass) || { to: Object.keys(DEST).find(d => DEST[d].icon === 'spark') || 'llm-a', item: 'model-large', ask: 'chat-default' };
    const toolR = mine.filter(r => r.kind === 'mcp' && !r.denied && !r.bypass);
    const anyTool = () => { const s = SERVERS[0] || 'ledger-mcp'; return { to: s, item: (D.tools[s] || ['get_record'])[0] }; };
    const deniedR = mine.find(r => r.denied) || { kind: 'mcp', to: SERVERS.includes('ledger-mcp') ? 'ledger-mcp' : SERVERS[0] || 'ledger-mcp', item: 'post_journal', denied: { policy: 'tool-authz' } };
    const a2aR = mine.find(r => r.kind === 'a2a');
    const callee = a2aR?.to || Object.keys(DEST).find(d => DEST[d].icon === 'bot' && d !== agentId) || agents.find(x => x.id !== agentId)?.id || 'kyc-agent';
    const calleeTool = (() => { const s = SERVERS.includes('crm-mcp') ? 'crm-mcp' : SERVERS[SERVERS.length - 1] || 'crm-mcp'; return { to: s, item: (D.tools[s] || []).includes('get_account') ? 'get_account' : (D.tools[s] || ['get_account'])[0] }; })();
    const kindOf = f => f.kind || mine.find(r => r.to === f.to && r.item === f.item)?.kind || (String(f.to).startsWith('llm-') ? 'llm' : DEST[f.to]?.icon === 'bot' ? 'a2a' : 'mcp');
    const WHY = { 'tool-authz': ['Authorization', 403], 'token-budget': ['BudgetExceeded', 429], 'rate-limit': ['RateLimit', 429], 'prompt-guard': ['PromptGuard', 403], 'jwt-auth': ['JwtAuth', 401] };

    const store = (parent, at) => add(parent, 'egress', 'atenet-egress', 'POST /kagent.runtime.v1.TaskStoreService', 'tasks.example', at, between(4, 16), { ...byTime, agent: who(parent.agent?.name || agentId), attrs: { 'ate.actor.name': session, verdict: 'allow', sample: 'true' } });
    const model = (parent, at, name, r, ms, id) => {
      const tin = Math.round(between(700, 2600)), tout = Math.round(between(90, 520));
      const s = add(parent, 'llm', name, 'generate_content ' + r.item, r.item, at, ms, { agent: who(name), agentBy: 'own span', inputTokens: tin, outputTokens: tout, attrs: { 'gen_ai.request.model': r.item, 'gen_ai.operation.name': 'generate_content' } });
      const e = add(s, 'egress', 'atenet-egress', 'POST /v1/chat/completions', GWHOST, at + 6, ms - 11, { ...byTime, agent: who(name), attrs: { 'ate.actor.name': session, verdict: 'allow' } });
      const g = add(e, 'llm', GW, 'POST /v1/chat/completions', `${r.ask || r.item} → ${r.item}`, at + 9, ms - 17, { ...(id ? { id } : {}), agent: who(name), agentBy: 'shared trace', inputTokens: tin, outputTokens: tout, attrs: { route: 'llm-v1', 'agentgateway.keyName': 'sim-gateway-key', 'gen_ai.request.model': r.ask || r.item, 'gen_ai.response.model': r.item, 'http.response.status_code': '200' } });
      add(g, 'gateway', GW, 'POST ' + destName(r.to), destName(r.to), at + 11, ms - 21, { attrs: { upstream: r.to } });
      return g;
    };
    const tool = (parent, at, name, r, ms, id) => {
      const s = add(parent, 'tool', name, 'execute_tool ' + r.item, r.item, at, ms, { agent: who(name), agentBy: 'own span', attrs: { 'gen_ai.tool.name': r.item } });
      const e = add(s, 'egress', 'atenet-egress', `POST /mcp/${r.to}/`, GWHOST, at + 2, ms - 4, { ...byTime, agent: who(name), attrs: { 'ate.actor.name': session, verdict: 'allow' } });
      const g = add(e, 'mcp', GW, 'tools/call', `${r.to} / ${r.item}`, at + 4, ms - 8, { ...(id ? { id } : {}), agent: who(name), agentBy: 'sandbox identity', attrs: { route: 'mcp-' + r.to, 'jwt.sub': `actor/${ns}/session-sim-${name}`, 'mcp.method.name': 'tools/call', 'gen_ai.tool.name': r.item, 'http.response.status_code': '200' } });
      add(g, 'gateway', GW, `tools/call ${r.to}_${r.item}`, r.to, at + 5, ms - 10, { attrs: { upstream: r.to } });
      return g;
    };
    const refuse = (parent, at, name, r, id) => {
      const k = kindOf(r), pol = r.denied?.policy || (k === 'llm' ? 'token-budget' : 'tool-authz'), [reason, code] = WHY[pol] || ['PolicyDenied', 403], ms = between(3, 9);
      const s = k === 'llm' ? add(parent, 'llm', name, 'generate_content ' + r.item, r.item, at, ms + 14, { agent: who(name), agentBy: 'own span', status: 'error', reason: 'HTTP ' + code, httpStatus: code, attrs: { 'gen_ai.request.model': r.item, 'error.type': String(code) } })
        : add(parent, k === 'a2a' ? 'a2a' : 'tool', name, (k === 'a2a' ? 'a2a.send_message ' : 'execute_tool ') + r.item, k === 'a2a' ? r.to : r.item, at, ms + 14, { agent: who(name), agentBy: 'own span', status: 'error', reason: 'HTTP ' + code, httpStatus: code, attrs: { 'error.type': String(code) } });
      const e = add(s, 'egress', 'atenet-egress', k === 'llm' ? 'POST /v1/chat/completions' : k === 'a2a' ? `POST /agents/${ns}/${r.to}/` : `POST /mcp/${r.to}/`, GWHOST, at + 3, ms + 6, { ...byTime, agent: who(name), attrs: { 'ate.actor.name': session, verdict: 'allow' } });
      return add(e, 'denial', GW, k === 'llm' ? 'POST /v1/chat/completions' : k === 'a2a' ? `POST /agents/${ns}/${r.to}/` : 'tools/call', k === 'llm' ? r.item : k === 'a2a' ? `${ns}/${r.to}` : `${r.to} / ${r.item}`, at + 5, ms, { ...(id ? { id } : {}), of: k, status: 'denied', reason, policy: pol, httpStatus: code, agent: who(name), agentBy: 'sandbox identity', attrs: { route: k === 'llm' ? 'llm-v1' : k === 'a2a' ? 'sample-a2a' : 'mcp-' + r.to, 'jwt.sub': sub, reason, policy: pol, 'http.response.status_code': String(code) } });
    };
    const delegate = (parent, at, name, to, item, id) => {
      const start = spans.length, s = add(parent, 'a2a', name, 'a2a.send_message ' + to, to, at, 0, { agent: who(name), agentBy: 'own span', attrs: { 'a2a.task': item } });
      const e = add(s, 'egress', 'atenet-egress', `POST /agents/${ns}/${to}/`, GWHOST, at + 3, 0, { ...byTime, agent: who(name), attrs: { 'ate.actor.name': session, verdict: 'allow' } });
      const g = add(e, 'a2a', GW, `POST /agents/${ns}/${to}/`, `${ns}/${to}`, at + 6, 0, { ...(id ? { id } : {}), agent: who(name), agentBy: 'sandbox identity', attrs: { route: 'sample-a2a', 'jwt.sub': sub, 'a2a.method': 'message/send', 'http.response.status_code': '200' } });
      const run = add(g, 'agent', to, 'invoke_agent ' + to, to, at + 24, 0, { agent: who(to), agentBy: 'own span', attrs: { 'gen_ai.agent.name': to, 'gen_ai.conversation.id': 'sim-' + to, 'a2a.task': item } });
      let c = at + 40;
      const m1 = between(380, 760); model(run, c, to, llmR, m1); c += m1 + between(8, 20);
      const t1 = between(90, 260); tool(run, c, to, calleeTool, t1); c += t1 + between(8, 20);
      const m2 = between(300, 620); model(run, c, to, llmR, m2); c += m2 + 12;
      run.durationMs = c - run.startMs; g.durationMs = run.durationMs + 30; e.durationMs = g.durationMs + 6; s.durationMs = e.durationMs + 6;
      return { end: s.startMs + s.durationMs, n: spans.length - start, g };
    };

    const root = add(null, 'a2a', GW, `POST /agents/${ns}/${agentId}/`, `${ns}/${agentId}`, 0, 0, { orphan: true, attrs: { route: 'sample-a2a', listener: 'kagent', 'agentgateway.user': SIM_USER, 'jwt.sub': 'f7c1d2aa-5b0e-4c57-9a3e-51d28f3a91c2', 'a2a.method': 'message/send', 'http.response.status_code': '200', sample: 'true' } });
    const upstream = add(root, 'gateway', GW, `POST ${agentId}.${ns}:8080`, `${agentId}.${ns}`, 7, 0, { attrs: { upstream: `${agentId}.${ns}:8080` } });
    const sandbox = add(upstream, 'other', 'atenet-router', 'sandbox request', '', 38, 0, { ...byTime, agent: who(agentId), attrs: { 'ate.actor.name': session, 'ate.atespace': ns, resume: 'triggered' } });
    const request = add(sandbox, 'a2a', agentId, 'a2a.request', 'SendMessage COMPLETED', 120, 0, { orphan: true, placedBy: 'time', agent: who(agentId), agentBy: 'own span', attrs: { 'user.id': 'f7c1d2aa-5b0e-4c57-9a3e-51d28f3a91c2', 'a2a.response.outcome': 'COMPLETED' } });
    store(request, 131); store(request, 150);
    const run = add(request, 'agent', agentId, 'invoke_agent ' + agentId, agentId, 162, 0, { ...(runId ? { id: runId } : {}), agent: who(agentId), agentBy: 'own span', attrs: { 'gen_ai.agent.name': agentId, 'gen_ai.conversation.id': 'sim-' + agentId } });
    let c = 174, hit = '';
    const fk = feat && kindOf(feat), featured = k => feat && !feat.denied && !feat.bypass && fk === k;
    store(run, c); c += 18;
    { const ms = between(700, 1500), g = model(run, c, agentId, featured('llm') ? { ...llmR, to: feat.to || llmR.to, item: feat.item || llmR.item } : llmR, ms, featured('llm') ? feat.id : ''); if (featured('llm')) hit = g.id; c += ms + between(10, 30); }
    store(run, c); c += 20;
    const firstTool = featured('mcp') ? { to: feat.to, item: feat.item } : toolR[0] || anyTool();
    { const ms = between(110, 380), g = tool(run, c, agentId, firstTool, ms, featured('mcp') ? feat.id : ''); if (featured('mcp')) hit = g.id; c += ms + between(10, 30); }
    store(run, c); c += 20;
    const second = toolR.find(r => r.item !== firstTool.item);
    if (second) { const ms = between(90, 300); tool(run, c, agentId, second, ms); c += ms + between(10, 30); }
    { const ms = between(500, 1100); model(run, c, agentId, llmR, ms); c += ms + between(10, 30); }
    { const d = delegate(run, c, agentId, featured('a2a') ? feat.to : callee, featured('a2a') ? feat.item : a2aR?.item || 'verify_customer', featured('a2a') ? feat.id : ''); if (featured('a2a')) hit = d.g.id; c = d.end + between(10, 30); }
    store(run, c); c += 20;
    { // one call that left the sandbox without passing the gateway, and was allowed
      const direct = feat?.bypass, host = direct ? feat.host || `api.${feat.to}.example.sim:443` : ['code.example:443', 'weather.example:443', 'ledger.internal.sim:8443'][window.hashOf(agentId) % 3], ms = between(120, 420);
      const e = add(run, 'egress', 'atenet-egress', 'CONNECT ' + host, host, c, ms, { ...byTime, agent: who(agentId), attrs: { 'ate.actor.name': session, verdict: 'allow', policy: 'EgressPolicy allows this host', ...(direct ? { note: 'direct to the provider: no gateway span exists for this call' } : {}) } });
      if (direct) hit = e.id; c += ms + between(10, 30);
    }
    { const r = feat?.denied ? { kind: fk, to: feat.to, item: feat.item, denied: mine.find(r => r.denied && r.to === feat.to && r.item === feat.item)?.denied || deniedR.denied } : deniedR, d = refuse(run, c, agentId, r, feat?.denied ? feat.id : ''); if (feat?.denied) hit = d.id; c += 30 + between(10, 30); }
    { const ms = between(450, 950); model(run, c, agentId, llmR, ms); c += ms + 14; }
    store(run, c); c += 16; store(run, c); c += 14;
    run.durationMs = c - run.startMs; request.durationMs = run.durationMs + 52; sandbox.durationMs = request.durationMs + 96; upstream.durationMs = sandbox.durationMs + 40; root.durationMs = upstream.durationMs + 12;
    if (feat && !hit && feat.item === '' && feat.to === '') hit = sandbox.id; // a lifecycle event is the sandbox itself
    if (wantSpan && spans.some(s => s.id === wantSpan)) hit = wantSpan;
    if (!hit && runId) hit = runId;
    for (const s of spans) { s.startMs = Math.round(s.startMs * 10) / 10; s.durationMs = Math.max(0, Math.round(s.durationMs * 10) / 10); if (s.id === hit) s.matched = true; }
    // Tree order, as the server sends it.
    const T = shape(spans), ordered = [], walk = l => { for (const s of l) { ordered.push(s); walk(T.kids.get(s.id) || []); } };
    walk(T.roots);
    const counts = {}; for (const s of ordered) counts[s.kind] = (counts[s.kind] || 0) + 1;
    const placed = ordered.filter(s => s.placedBy === 'time').length, joinId = 'sim' + (window.hashOf(key + 'join') >>> 0).toString(16).padStart(8, '0') + 'f'.repeat(21);
    const stream = firstTool.to;
    return {
      traceId, start: new Date(t0).toISOString(), durationMs: root.durationMs, spanCount: ordered.length,
      services: [...new Set(ordered.map(s => s.service))].sort(), agents: [...new Set(ordered.filter(s => s.kind === 'agent').map(s => s.agent.name))].map(who), sessions: [session],
      outcome: 'denied', counts, rootId: root.id, matchedSpanId: hit || undefined,
      initiator: {
        kind: 'user', name: SIM_USER, subject: '8f3a91c2', spanId: root.id,
        source: 'agentgateway.user on the gateway’s A2A span (the gateway’s jwt-auth policy copies a readable claim into it)',
        detail: `Signed in through the identity provider; the gateway checked the JWT before the request reached ${agentId}. The token subject ends 8f3a91c2.`,
        notRecorded: ['This is sample data: nobody made this request, and maria@example-bank.test is an invented person.', 'The client application (the azp or client_id claim) is not in the sample, because Live does not record it either.'],
      },
      spans: ordered,
      joins: [{
        traceId: joinId, joinedBy: 'sandbox session and time', startMs: 205.4, durationMs: 46.2, spanCount: 2, services: [GW], start: new Date(t0 + 205).toISOString(),
        detail: 'Sample of what Live shows: a gateway call made with the same sandbox identity while this trace ran. The sandbox sent it without trace context, so the gateway gave it a trace id of its own.',
        spans: [
          { id: newId(), parentId: '', depth: 0, service: GW, name: `GET /mcp/${stream}/*`, kind: 'mcp', target: stream, startMs: 0, durationMs: 46.2, status: 'ok', source: 'clickhouse', agent: who(agentId), agentBy: 'sandbox identity', attrs: { route: 'mcp-' + stream, 'jwt.sub': sub } },
          { id: newId(), parentId: '', depth: 1, service: GW, name: 'GET ' + stream, kind: 'gateway', target: stream, startMs: 1.6, durationMs: .6, status: 'ok', source: 'clickhouse', attrs: { upstream: stream } },
        ].map((s, i, l) => i ? { ...s, parentId: l[0].id } : s),
      }],
      missing: [
        'Simulated data. This trace was built in the browser from the sample fleet: nothing in it happened, and its timings are invented.',
        `${placed} records are placed by time under the span that encloses them, as in Live: the agent runtime does not export its HTTP client spans, and atenet-egress logs a span id but not its parent.`,
        `Whether ${callee} continues its caller’s trace is not verified in Live. The sample shows it as one trace so the whole chain can be read.`,
      ],
    };
  }

  Object.assign(window, { openWholeTrace, closeWholeTrace, simWholeTrace, wtEventLink, wtAgentLink });

  /* ---------- a link reopens it ---------- */
  const q = new URLSearchParams(location.search);
  if (q.get('mode') !== 'replay' && (q.get('trace') || q.get('span'))) {
    const asked = { trace: q.get('trace') || '', span: q.get('span') || '' }, t = Date.now();
    const start = () => window.ready || Date.now() - t > 20000 ? openWholeTrace(asked) : setTimeout(start, 60);
    setTimeout(start, 0);
  }
})();
