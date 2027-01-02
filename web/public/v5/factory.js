/* The Factory tools: a drawer of views over the same records, plus the things that act on the page
   itself (deep links, incident mode, identity path, cost heat, keys, accessibility, phone).
   Real data comes from /api/factory/*; in Simulated (Party) it comes from factory-sim.js. */
(function () {
  const SNAP = window.SNAPSHOT || null;
  const q0 = new URLSearchParams(location.search);
  const F = { open: false, tool: 'waterfall', trace: '', a: '', b: '', secret: '', range: '7d', fix: '', heat: q0.get('heat') === '1', a11y: q0.get('a11y') === '1' || readLocal('a11y') === '1', incident: false, q: '', traceQ: '', demoMode: q0.get('demo') === 'goodbad' ? 'goodbad' : '' };
  let data = null, loadedAt = 0, loading = null, demo = null, demoTimer = 0, answer = null, asking = false, returnFocus = null;
  function readLocal(k) { try { return localStorage.getItem('afx.' + k); } catch { return null; } }
  function saveLocal(k, v) { try { localStorage.setItem('afx.' + k, v); } catch { /* not saved */ } }

  const TOOLS = [
    ['waterfall', 'Request waterfall'], ['diff', 'Time travel'], ['incident', 'Incident'], ['alerts', 'Alerts'], ['cost', 'Cost heat'], ['budgets', 'Budgets'],
    ['blast', 'Blast radius'], ['whatif', 'What-if and PR'], ['egress', 'Egress builder'], ['a2a', 'Delegation'], ['slots', 'Slot sizing'], ['fleet', 'Fleet'],
    ['ask', 'Ask a question'], ['demo', 'Run demo'], ['share', 'Share'], ['keys', 'Shortcuts'],
  ];
  /* The tabs under plain headings. Same order as TOOLS, so arrow keys walk them as drawn. */
  const TOOL_GROUPS = [['Investigate', ['waterfall', 'diff', 'incident', 'alerts', 'blast', 'a2a']], ['Cost and capacity', ['cost', 'budgets', 'slots']], ['Policy changes', ['whatif', 'egress']], ['Fleet and sharing', ['fleet', 'ask', 'demo', 'share', 'keys']]];
  const toolName = k => TOOLS.find(t => t[0] === k)[1];
  const simulated = () => mode === 'party';
  const fmt = n => Math.round(n).toLocaleString('en-GB');
  const money = n => n >= 1 ? '$' + n.toFixed(2) : n ? '$' + n.toFixed(n < .001 ? 6 : 4) : '$0';
  const when = t => t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'never';
  const dur = ms => ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms >= 10 ? Math.round(ms) + ' ms' : ms.toFixed(1) + ' ms';
  const table = (cols, rows, empty) => rows.length ? `<div class="fx-scroll"><table class="fx-t"><thead><tr>${cols.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="fx-empty">${empty}</p>`;
  const tile = (v, k, sub = '', cls = '') => `<div class="fx-tile ${cls}"><span>${k}</span><b>${v}</b><small>${sub}</small></div>`;
  const tiles = (...t) => `<div class="fx-tiles">${t.join('')}</div>`;
  const H = t => `<h3>${t}</h3>`;
  const note = t => `<p class="fx-note">${t}</p>`;
  const chip = (t, kind = '') => `<span class="fx-chip ${kind}">${t}</span>`;
  const btn = (act, label, extra = '') => `<button type="button" class="fx-btn" data-fx="${act}" ${extra}>${label}</button>`;
  const traceBtn = id => id ? btn('trace:' + id, 'waterfall') : '';
  const select = (name, options, value, label) => `<label class="fx-field">${label}<select data-fxset="${name}">${options.map(([v, t]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;

  /* ---------- data ---------- */
  const getJSON = async url => { const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r.json(); };
  /* data.full is every agent; data.ix is what the views read, held to the agent in context when one is set. */
  function rescope() { if (data && data.ctx !== (CTX || '')) { data.full ||= data.ix; data.ix = FX.scope(data.full, CTX); data.ctx = CTX || ''; } return data; }
  const load = async force => { await loadAll(force); return rescope(); };
  async function loadAll(force) {
    if (simulated()) { const s = window.simData(); data = { ...s, ix: FX.index(s.records) }; return data; }
    if (SNAP) { data = { sim: false, now: Date.parse(SNAP.at), records: SNAP.records, config: SNAP.config, snaps: SNAP.snaps, ix: FX.index(SNAP.records) }; return data; }
    if (!force && data && !data.sim && data.range === F.range && Date.now() - loadedAt < 15000) return data;
    const range = F.range;
    if (loading?.range === range) return loading.promise;
    const pending = { range };
    loading = pending;
    pending.promise = (async () => {
      const [records, config, snaps] = await Promise.all([getJSON('api/factory/records?range=' + range), getJSON('api/factory/config'), getJSON('api/factory/snapshots')]);
      if (loading !== pending || simulated()) return;
      data = { sim: false, range, now: Date.parse(records.generatedAt), records, config, snaps: snaps.snapshots, ix: FX.index(records) };
      loadedAt = Date.now();
      return data;
    })().finally(() => { if (loading === pending) loading = null; });
    return pending.promise;
  }
  const poolsNow = () => data.sim ? data.pools : (liveData?.pools || []);
  const nsOf = id => A[id]?.namespace || '';
  const nameOf = id => esc(A[id]?.name || id);
  const me = () => esc(ctxName());
  /* The objects that belong to the agent in context: its Agent, and the model configuration and MCP servers that Agent names. */
  function ownObjects() {
    const all = data.config?.objects || [], name = A[CTX]?.name || CTX, agent = all.find(o => o.kind === 'Agent' && o.name === name);
    const spec = JSON.stringify(agent?.spec || {});
    return all.filter(o => o === agent || (o.kind === 'Agent' && o.name === name) || (agent && /^(ModelConfig|RemoteMCPServer|MCPServer)$/.test(o.kind) && spec.includes(`"${o.name}"`)));
  }
  const configNow = () => CTX ? { ...data.config, objects: ownObjects() } : data.config;
  function ctxBar() {
    if (!CTX) return '';
    const u = FX.unplaced(data.full);
    return `<div class="fx-ctx" data-fxctx>${ctxChip()}<small>Requests are matched to ${me()} by the sandbox identity agentgateway recorded, or by a trace shared with the agent’s own spans.${u.total ? ` ${fmt(u.total)} call${u.total === 1 ? '' : 's'} in this range name no agent${u.keyed ? ` (${fmt(u.keyed)} arrived with an API key, which names the key and no caller)` : ''} and are hidden.` : ''}</small></div>`;
  }

  /* ---------- the drawer ---------- */
  const host = document.createElement('div');
  host.id = 'fxroot';
  host.innerHTML = `<div id="fxbar" role="toolbar" aria-label="Factory"><span id="fxheat" class="fx-chip" hidden></span>
      <button type="button" class="fx-btn" data-fx="tool:fleet" data-environment>Environment</button><button type="button" class="fx-btn primary" data-fx="rundemo">▶ Run demo</button><button type="button" class="fx-btn" data-fx="open" aria-haspopup="dialog">Explore</button></div>
    <aside id="fx" role="dialog" aria-label="Explore" aria-modal="false" hidden><header><b class="fx-title">Explore</b><nav role="tablist" aria-label="Tools">${TOOL_GROUPS.map(([g, ks]) => `<div class="fx-group" role="group" aria-label="${g}"><span class="fx-ghead">${g}</span>${ks.map(k => `<button type="button" role="tab" data-fx="tool:${k}">${toolName(k)}</button>`).join('')}</div>`).join('')}</nav><span class="fx-mode" role="group" aria-label="Data source"><button type="button" class="fx-btn" data-fx="real" title="Live: this cluster and its agentgateway">Live</button><button type="button" class="fx-btn" data-fx="sim">Simulated</button></span><button type="button" class="fx-btn" data-help="fx" aria-label="Help: what each tab does" title="What each tab does (?)">?</button><button type="button" class="fx-btn" data-fx="close" aria-label="Close Explore">✕</button></header><div id="fxbody" tabindex="0"></div></aside>
    <div id="fxid" role="status" hidden></div><div id="fxlive" class="sr-only" aria-live="polite"></div><div id="oncall" hidden></div>`;
  document.body.appendChild(host);
  const $ = s => host.querySelector(s);
  const drawer = $('#fx'), body = $('#fxbody');
  const announce = t => { $('#fxlive').textContent = t; };

  const toolbar = $('#fxbar');
  window.mountToolbar = () => {
    const slot = page.querySelector('[data-toolbar]');
    toolbar.querySelector("[data-environment]").hidden = !isLive();
    if (slot) slot.appendChild(toolbar);
    else host.appendChild(toolbar);
  };
  drawer.insertBefore(drawer.querySelector('nav'), body);
  let paintId = 0;
  async function paint(force) {
    const id = ++paintId;
    if (!drawer.hidden) {
      drawer.querySelector('[data-fx=real]').setAttribute('aria-pressed', !simulated()); drawer.querySelector('[data-fx=sim]').setAttribute('aria-pressed', simulated());
      drawer.querySelectorAll('[role=tab]').forEach(b => { const on = b.dataset.fx === 'tool:' + F.tool; b.setAttribute('aria-selected', on); b.classList.toggle('on', on); });
      // An alert needs records older than a day to compare with, whatever range another tool left.
      if (F.tool === 'alerts' && F.range !== '7d') { F.range = '7d'; loadedAt = 0; }
      const title = `<h2>${toolName(F.tool)}</h2>`;
      try {
      if (body.dataset.tool !== F.tool || force) {
        body.dataset.tool = F.tool;
        body.innerHTML = title + '<p role="status" class="fx-empty">Loading records…</p>';
      }
      if (['fleet', 'keys', 'ask', 'demo', 'share'].includes(F.tool)) {
        body.innerHTML = title + (CTX ? `<div class="fx-ctx" data-fxctx>${ctxChip()}</div>` : '') + VIEWS[F.tool]();
        writeURL();
        return;
      }
      await load(force);
      if (id !== paintId || drawer.hidden) return;
      const scroll = body.scrollTop, focus = body.contains(document.activeElement) && document.activeElement.dataset.fxset;
      body.innerHTML = `${title}${ctxBar()}${SNAP ? `<p class="fx-banner">Frozen snapshot of live data taken ${when(Date.parse(SNAP.at))}. Read only.</p>` : ''}${(data.records.notes || []).filter(n => !data.sim && n).map(n => note(esc(n))).join('')}${VIEWS[F.tool]()}`;
      body.scrollTop = scroll;
      if (focus) body.querySelector(`[data-fxset="${focus}"]`)?.focus();
      } catch (err) {
        if (id !== paintId || drawer.hidden) return;
        const message = err.name === 'TimeoutError' ? 'The request timed out.' : err.message;
        body.innerHTML = title + `<p class="fx-empty" role="alert">Unable to load this tool. ${esc(message)} ${btn('reload', 'Try again')}</p>`;
      }
    }
    writeURL();
  }
  function open(tool) {
    if (drawer.hidden) returnFocus = document.activeElement;
    F.tool = tool || F.tool; if (F.tool === 'demo') pollDemo(); drawer.hidden = false; F.open = true;
    closeAll(); body.replaceChildren(); delete body.dataset.tool;
    return paint().then(() => { drawer.querySelector('[role=tab].on')?.focus({ preventScroll: true }); });
  }
  function close() { drawer.hidden = true; F.open = false; writeURL(); returnFocus?.focus?.(); }

  /* ---------- 1. waterfall ---------- */
  const STAGE = { agent: 'Agent', llm: 'LLM call', mcp: 'MCP tool', egress: 'Egress', credential: 'Credential', gateway: 'Gateway' };
  function waterfallView() {
    const list = FX.traceList(data.ix, 500).filter(t => !F.traceQ || (t.id + t.agent + t.what).toLowerCase().includes(F.traceQ.toLowerCase())).slice(0, 60);
    const id = data.ix.traces.has(F.trace) ? F.trace : (list.find(t => t.agent && !t.agent.startsWith('key:')) || list[0])?.id;
    const w = id && FX.waterfall(data.ix, id);
    const rows = w ? w.rows.map(r => `<div class="fx-wf ${r.denied ? 'denied' : r.error ? 'error' : ''}${r.span === w.slowest ? ' slow' : ''}" data-stage="${r.stage}" data-wtrace="${esc(w.id)}" data-wspan="${esc(r.span || '')}" tabindex="0" role="button" title="Open whole trace at this step">
      <div class="fx-wfn" style="padding-left:${r.depth * 12}px"><b>${esc(r.name)}</b><small>${STAGE[r.stage]} · ${esc(r.gw || r.svc)}${r.guard ? ' · ' + r.guard : ''}</small></div>
      <div class="fx-wft"><i style="left:${(r.at / w.total * 100).toFixed(2)}%;width:${Math.max(.6, r.ms / w.total * 100).toFixed(2)}%"></i></div>
      <span>${dur(r.ms)}${r.denied ? ' ' + chip('denied: ' + esc(r.reason), 'bad') : r.error ? ' ' + chip('failed: ' + esc(r.reason || 'error'), 'warn') : ''}${r.span === w.slowest ? ' ' + chip('most time here') : ''}</span></div>`).join('') : '';
    return `<div class="fx-split"><div class="fx-list"><label class="fx-field">Find a trace<input data-fxset="traceQ" value="${esc(F.traceQ)}" placeholder="id, agent, tool"></label>
      ${list.map(t => `<button type="button" class="fx-row ${t.id === id ? 'on' : ''}" data-fx="pick:${t.id}"><b>${esc(t.what || t.id.slice(0, 12))}</b><small>${when(t.t)} · ${esc(t.agent || 'caller not identified')} · ${t.gateways.join(' + ')}</small>${t.denied ? chip('denied', 'bad') : t.error ? chip('error', 'warn') : ''}</button>`).join('') || `<p class="fx-empty"${CTX ? ' data-ctxempty' : ''}>${CTX ? `No trace of ${me()} in this range.` : 'No trace in this range.'}</p>`}</div>
      <div class="fx-main">${select('range', [['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Range ')}${w ? `${tiles(tile(dur(w.total), 'End to end'), tile(w.rows.length, 'Steps'), tile(w.gateways.length ? 'Yes' : 'No', 'Through agentgateway', w.gateways.length ? esc(w.gateways.join(', ')) : 'no gateway span in this trace'), tile(w.deniedAt ? 'Denied' : 'Allowed', 'Decision', w.deniedAt ? esc(w.rows.find(r => r.span === w.deniedAt).name) : '', w.deniedAt ? 'bad' : ''))}
      <div class="fx-wtopen"><button type="button" class="fx-btn" data-wtrace="${esc(w.id)}">Open whole trace</button><span class="fx-note">who started it, and every record under this trace id. A row opens it at that step.</span></div><div class="fx-wfbox" data-trace="${w.id}">${rows}</div>${note('Trace ' + esc(w.id) + '. Egress and credential steps appear only where their log record carries this trace id.')}` : '<p class="fx-empty">Pick a trace.</p>'}</div></div>`;
  }

  /* ---------- 2. time travel ---------- */
  function diffView() {
    const snaps = data.snaps || [], now = data.now;
    const moments = [['15 minutes ago', 9e5], ['1 hour ago', 36e5], ['6 hours ago', 216e5], ['1 day ago', 864e5], ['3 days ago', 2592e5], ['7 days ago', 6048e5]];
    const options = [...snaps.map(s => [s.at, 'Snapshot ' + when(Date.parse(s.at))]), ...moments.map(([n, d]) => [new Date(now - d).toISOString(), n])].sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
    options.push(['now', 'Now']);
    if (!F.a || !options.some(o => o[0] === F.a)) F.a = snaps.length > 1 ? snaps[0].at : (options.find(o => Date.parse(o[0]) >= now - 6048e5 - 1000)?.[0] || options[0][0]);
    if (!F.b || !options.some(o => o[0] === F.b)) F.b = 'now';
    const ta = Date.parse(F.a), tb = F.b === 'now' ? now : Date.parse(F.b);
    const sa = FX.snapAt(snaps, ta), sb = F.b === 'now' ? snaps[snaps.length - 1] : FX.snapAt(snaps, tb);
    const exact = sa && sb;
    const own = CTX && new Set(ownObjects().map(o => o.kind + '/' + o.name).concat('Agent/' + (A[CTX]?.name || CTX)));
    const changes = (exact ? FX.diff(sa.items, sb.items) : FX.sinceObjects(data.config.objects, Math.min(ta, tb), Math.max(ta, tb))).filter(c => !own || own.has(c.kind + '/' + c.name));
    const KIND = { Agent: 'Agents', AgentgatewayPolicy: 'Policies', EnterpriseAgentgatewayPolicy: 'Policies', EgressPolicy: 'Policies', HTTPRoute: 'Routes', Credential: 'Credentials' };
    const groups = FX.group(changes, c => KIND[c.kind] || 'Other configuration');
    const MARK = { added: '+ added', removed: '− removed', changed: '~ changed' };
    return `<div class="fx-controls">${select('a', options, F.a, 'From ')}${select('b', options, F.b, 'To ')}</div>
      ${CTX ? note(`Only ${me()}’s own objects are compared: its Agent, its model configuration and the MCP servers it names. Gateway policies and routes are shared by every agent, so they are left out while the filter is on.`) : ''}
      ${tiles(...['added', 'removed', 'changed'].map(k => tile(changes.filter(c => c.change === k).length, k[0].toUpperCase() + k.slice(1), '', 'chg-' + k)))}
      ${exact ? note(`Compared the snapshot of ${when(Date.parse(sa.at))} with that of ${when(Date.parse(sb.at))}. A snapshot is kept each time the configuration changes (checked every minute).`) : note(`No snapshot reaches back to the first moment${snaps[0] ? ' (the oldest is ' + when(Date.parse(snaps[0].at)) + ')' : ''}. Shown instead: objects the cluster says were created or rewritten between the two. Removals and credential changes cannot be known for that period.`)}
      ${['Agents', 'Policies', 'Routes', 'Credentials', 'Other configuration'].map(g => H(g) + table(['Change', 'Kind', 'Namespace', 'Name'], (groups.get(g) || []).map(c => [chip(MARK[c.change], 'chg-' + c.change), esc(c.kind), esc(c.ns), esc(c.name)]), 'No change.')).join('')}`;
  }

  /* ---------- 4. incident ---------- */
  const workersNow = () => poolsNow().flatMap(p => p.workers || []);
  const incidentNow = () => FX.incident(data.ix, configNow(), CTX ? [] : workersNow(), data.now - 86400000);
  function incidentView() {
    const x = incidentNow();
    return `<div class="fx-controls">${btn('incident', F.incident ? 'Leave incident mode (i)' : 'Filter the page to this (i)', `aria-pressed="${F.incident}"`)}</div>
      ${tiles(tile(x.agents.length, 'Failing agents', 'last 24 hours', x.agents.length ? 'bad' : ''), tile(x.denials.length, 'Denied requests', '', x.denials.length ? 'bad' : ''), tile(x.blocked.length, 'Egress blocked', '', x.blocked.length ? 'bad' : ''), CTX ? '' : tile(x.full.length, 'Workers with no free slot', `${workersNow().length} workers`, x.full.length ? 'bad' : ''))}
      ${CTX ? note(`Workers are shared by every agent, so the free-slot check is left out. The latest change is the latest to ${me()}’s own objects.`) : ''}
      ${H('Latest configuration change')}${x.change ? `<p><b>${esc(x.change.kind)} ${esc(x.change.namespace)}/${esc(x.change.name)}</b> at ${when(Date.parse(x.change.changed))}</p><pre class="fx-pre">${esc(x.change.yaml)}</pre>` : '<p class="fx-empty">None read.</p>'}
      ${H('Failing agents')}${table(['Agent', 'Denied', 'Errors', 'Egress blocked', 'Last'], x.agents.map(a => [nameOf(a.agent), a.denied, a.errors, a.egress, when(a.last)]), 'Nothing is failing.')}
      ${H('Denials and errors')}${table(['When', 'Agent', 'What', 'Why', ''], x.denials.concat(x.errors).sort((a, b) => b.t - a.t).slice(0, 25).map(c => [when(c.t), nameOf(c.agent), esc(`${c.route} ${c.tool || c.model}`), chip(esc(c.reason || c.outcome), c.outcome === 'denied' ? 'bad' : 'warn'), traceBtn(c.trace)]), 'None.')}
      ${x.full.length ? H('Full slots') + table(['Worker', 'Used'], x.full.map(w => [esc(w.id), `${w.used}/${w.capacity}`]), '') : ''}`;
  }

  /* ---------- 5. anomalies ---------- */
  const alertsNow = () => FX.anomalies(data.ix, data.now);
  const alertLink = a => { const u = new URL(location.href); u.searchParams.set('fx', 'waterfall'); if (a.trace) u.searchParams.set('wf', a.trace); return u.pathname + u.search; };
  function alertsView() {
    const list = alertsNow();
    return `${note('Each agent’s last 24 hours is compared with its earlier records from the last 7 days. An agent with no earlier record has no baseline and raises nothing.')}
      ${table(['Agent', 'Alert', 'Baseline', 'Seen', 'Link'], list.map(a => [nameOf(a.agent), esc(a.title), esc(a.baseline), esc(a.seen), `<a href="${esc(alertLink(a))}" data-fx="trace:${a.trace}">open</a>`]), 'No alert: nothing differs from its baseline.')}
      ${note('Webhook delivery: off. Alerts stay in this page; nothing is sent to Slack, PagerDuty or anywhere else.')}`;
  }

  /* ---------- 6. cost ---------- */
  const windowMs = () => ({ '1h': 36e5, '24h': 864e5, '7d': 6048e5 })[F.range];
  const spendNow = () => { const s = FX.spend(data.full, data.now - windowMs(), data.now); return CTX ? { ...s, rows: s.rows.filter(r => r.agent === CTX) } : s; };
  function costView() {
    const s = spendNow();
    return `<div class="fx-controls">${btn('heat', F.heat ? 'Turn heat layer off (h)' : 'Recolour the page by spend (h)', `aria-pressed="${F.heat}"`)}${select('range', [['1h', 'Last hour'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Range ')}</div>
      ${note(s.priced ? 'Cost is what agentgateway recorded for each model call. A call with no recorded price counts its tokens but no money.' : 'No price is recorded in this range, so the layer shows tokens per minute, not money.')}
      ${table(['Agent', 'Calls', 'Tokens', 'Cost', s.priced ? 'Per minute' : 'Tokens per minute', 'Heat'], s.rows.map(r => [nameOf(r.agent), r.calls, fmt(r.tokens), r.priced ? money(r.cost) : 'not priced', s.priced ? money(r.costPerMin) : r.tokensPerMin.toFixed(1), `<i class="fx-bar" style="width:${Math.max(2, r.heat * 100)}%;background:${heatColour(r.heat)}"></i>`]), CTX ? `No model call by ${me()} in this range.` : 'No model call in this range.')}
      ${CTX ? note('The heat bar is still scaled against the busiest agent, so it reads the same with or without the filter.') : ''}`;
  }
  const heatColour = h => `hsl(${Math.round(210 - 210 * Math.min(1, h))} 85% 48%)`;

  /* ---------- budgets ---------- */
  const figures = () => { try { return JSON.parse(readLocal('budgets') || '{}'); } catch { return {}; } };
  function budgetsView() {
    const teamOf = a => a.startsWith('key:') ? 'gateway ' + a : nsOf(a) || 'other callers';
    const f = FX.forecast(data.ix, teamOf, data.now), set = figures();
    const gatewayPolicies = data.config.objects.filter(o => /budget|ratelimit/i.test(JSON.stringify(o.spec || {})) && /Policy/.test(o.kind));
    const roll = (kind, list) => table([kind, 'Tokens so far', 'Per day', 'Month-end forecast', 'Cost forecast', 'Planning figure', 'Status'], list.map(r => {
      const key = kind + ':' + r.name, b = +set[key] || 0;
      return [esc(r.name), fmt(r.tokens), fmt(r.perDay), fmt(r.projected), r.projectedCost ? money(r.projectedCost) : 'not priced',
        `<input class="fx-num" type="number" min="0" data-fxbudget="${esc(key)}" value="${b || ''}" placeholder="tokens" aria-label="Planning budget for ${esc(r.name)}">`,
        !b ? '' : r.projected > b ? '<span class="fx-chip bad" title="Forecast over by ' + esc(fmt(r.projected - b)) + ' tokens">Over by ' + esc(fmt(r.projected - b)) + '</span>' : chip(Math.round(r.projected / b * 100) + '% forecast', 'ok')];
    }), 'No model call this month in the range.');
    return `${select('range', [['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Rate from ')}
      ${note(`Month to date from records since ${when(f.from)} (${f.days.toFixed(1)} days held; ${f.daysLeft.toFixed(1)} days left). Earlier days of the month are not in the records and are not guessed. A planning figure is yours, stored in this browser and enforced nowhere.`)}
      ${H('Teams (namespace or gateway key)')}${roll('Team', f.teams)}${H('Agents')}${roll('Agent', f.agents.map(r => ({ ...r })))}${H('Models')}${roll('Model', f.models)}
      ${H('Budgets and limits that are enforced (read only)')}${table(['Policy', 'Namespace'], gatewayPolicies.map(o => [esc(o.name), esc(o.namespace)]), 'No budget or rate limit policy read in the cluster.')}
      ${!data.sim ? note('agentgateway records its own budget checks on each call. This page changes none of them.') : ''}`;
  }

  /* ---------- 3 (feature). blast radius ---------- */
  function blastView() {
    const name = A[CTX]?.name || CTX, reach = c => FX.blast(data.config, data.full, c.secret).agents.some(a => a.name === name || a.name === CTX);
    const creds = FX.credentials(data.config).filter(c => !CTX || reach(c)), keys = FX.keyUse(data.ix);
    if (!creds.some(c => c.secret === F.secret)) F.secret = creds[0]?.secret || '';
    const b = F.secret && FX.blast(data.config, data.full, F.secret);
    if (b && CTX) b.agents = b.agents.filter(a => a.name === name || a.name === CTX);
    return `${note('Secret names, key names and who is given them. No value is ever read by this app.')}${CTX ? note(`Only the secrets ${me()} can reach are listed, and only the gateway keys seen on its own calls.`) : ''}
      ${select('secret', creds.map(c => [c.secret, `${c.secret} (${c.holders.length})`]), F.secret, 'Secret or token ')}
      ${b ? `${tiles(tile(b.agents.length, 'Agents'), tile(b.servers.length, 'MCP servers and workloads'), tile(b.providers.length, 'Providers and targets'), tile(b.egress.length, 'Egress destinations'), tile(b.last ? when(b.last) : 'no record', 'Last used', 'newest successful call by a holder or agent'))}
      ${H('Holders')}${table(['Object', 'Namespace', 'Key', 'Given as'], b.holders.map(h => [esc(h.type + ' ' + h.name), esc(h.ns), esc(h.key || 'whole secret'), esc(h.via)]), 'None.')}
      ${H('Agents that can use it')}${table(['Agent', 'Through', 'Last successful call'], b.agents.map(a => [nameOf(a.name), esc(a.why), when(a.last)]), 'No agent found through the objects read.')}
      ${H('MCP servers, providers and egress')}${table(['Type', 'Name'], [...b.servers.map(s => ['MCP server or workload', esc(s)]), ...b.providers.map(p => ['Provider or target', esc(p)]), ...b.egress.map(e => ['Egress destination', esc(e)])], 'None.')}` : `<p class="fx-empty"${CTX ? ' data-ctxempty' : ''}>${CTX ? `No Secret is given to ${me()} through the objects read.` : 'No Secret reference read.'}</p>`}
      ${H('Gateway API keys seen in traffic')}${table(['Key name', 'Calls', 'Denied', 'Models', 'Agents identified', 'Last used'], keys.map(k => [esc(k.key), k.calls, k.denied, esc(k.models.join(', ')), esc(k.agents.join(', ')) || 'none identified', when(k.last)]), 'No call with a named key.')}`;
  }

  /* ---------- 1 and 2 (features). what-if and the PR bundle ---------- */
  function fixes() {
    const out = [];
    for (const [who, list] of Object.entries(FIXES).concat([['wide', WIDE]])) list.forEach((f, i) => { if (f[8]) out.push({ id: `${who}:${i}`, title: `${who === 'wide' ? 'Gateway-wide' : who}: ${f[1]}`, yaml: f[8], evidence: f[6] }); });
    // Tool allow lists narrowed to what was actually called, which is what an Advisor tool fix does.
    const used = FX.group(data.full.calls.filter(c => c.kind === 'mcp' && c.tool && c.outcome === 'ok'), c => c.target);
    for (const [server, calls] of used) {
      const route = calls[0].route, policy = data.config.objects.find(o => /Policy$/.test(o.kind) && o.spec?.backend?.mcp?.authorization && (o.spec.targetRefs || []).some(t => t.name === route || t.name === 'mcp-' + server));
      const tools = FX.uniq(calls.map(c => c.tool)).sort();
      const name = policy?.name || `mcp-tools-${server.replace(/^mcp-/, '')}`, ns = policy?.namespace || (data.sim ? 'sim' : '<route namespace>'), target = policy?.spec.targetRefs?.[0]?.name || route;
      const kind = policy?.spec.targetRefs?.[0]?.kind || 'AgentgatewayBackend';
      out.push({ id: 'tools:' + server, title: `Narrow ${server} to the ${tools.length} tool${tools.length === 1 ? '' : 's'} used`, evidence: `${calls.length} successful calls used ${tools.join(', ')}`, current: policy?.yaml || '',
        yaml: `apiVersion: agentgateway.dev/v1alpha1\nkind: AgentgatewayPolicy\nmetadata:\n  name: ${name}\n  namespace: ${ns}\nspec:\n  backend:\n    mcp:\n      authorization:\n        action: Allow\n        policy:\n          matchExpressions:\n            - 'mcp.tool.name in [${tools.map(t => `"${t}"`).join(', ')}]'\n  targetRefs:\n    - group: ${kind === 'HTTPRoute' ? 'gateway.networking.k8s.io' : 'agentgateway.dev'}\n      kind: ${kind}\n      name: ${target}\n` });
    }
    return out;
  }
  /* The live object a proposed manifest would replace. */
  function currentFor(fix) {
    if (fix.current) return fix.current;
    const kind = (/^kind:\s*(\S+)/m.exec(fix.yaml) || [])[1], name = (/metadata:[\s\S]*?\n\s+name:\s*["']?([\w.-]+)/.exec(fix.yaml) || [])[1], ns = (/\n\s+namespace:\s*([\w.-]+)/.exec(fix.yaml) || [])[1];
    return data.config.objects.find(o => o.kind === kind && o.name === name && (!ns || o.namespace === ns))?.yaml || '';
  }
  function simulation() {
    const list = fixes(), checked = f => { const r = FX.parseFix(f.yaml); return r ? FX.whatIf(data.ix.calls, r, data.now - 864e5).checked : -1; };
    /* With nothing chosen, open on the fix that the most recorded requests can test. */
    const fix = list.find(f => f.id === F.fix) || [...list].sort((x, y) => checked(y) - checked(x))[0];
    if (!fix) return { list };
    F.fix = fix.id;
    const rule = FX.parseFix(fix.yaml);
    return { list, fix, rule, result: rule && FX.whatIf(data.ix.calls, rule, data.now - 864e5), current: currentFor(fix) };
  }
  function whatifView() {
    const s = simulation();
    if (!s.fix) return '<p class="fx-empty">The Advisor offers no fix with a manifest, and no tool call succeeded in the range to narrow a list to.</p>';
    const rows = l => table(['When', 'Agent', 'Request', 'Before', ''], l.slice(0, 50).map(c => [when(c.t), nameOf(c.agent), esc(`${c.route} ${c.tool || c.model || c.method}`), c.outcome === 'ok' ? 'allowed' : 'denied', traceBtn(c.trace)]), 'None.');
    const d = FX.lineDiff(s.current, s.fix.yaml).split('\n').map(l => `<span class="${l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : ''}">${esc(l)}</span>`).join('\n');
    return `${select('fix', s.list.map(f => [f.id, f.title]), F.fix, 'Advisor fix ')}
      ${s.rule ? `${note(`Replaying the last 24 hours of ${CTX ? me() + '’s' : 'recorded'} requests against: ${esc(FX.RULE_TEXT(s.rule))}. Nothing is applied.`)}
        ${tiles(tile(s.result.checked, 'Requests replayed'), tile(s.result.newlyDenied.length, 'Newly denied', '', s.result.newlyDenied.length ? 'bad' : ''), tile(s.result.newlyAllowed.length, 'Newly allowed'))}
        ${H('Newly denied')}${rows(s.result.newlyDenied)}${H('Newly allowed')}${rows(s.result.newlyAllowed)}` : note('This change cannot be replayed against recorded requests, so no result is claimed for it.')}
      ${H('GitOps bundle')}<div class="fx-controls"><label class="fx-field">Approver<input data-fxset="approver" value="${esc(F.approver || '')}" placeholder="who must approve"></label>${btn('bundle', 'Download PR bundle (.zip)')}</div>
      ${note('A local file only: no pull request is opened and nothing is pushed.')}<pre class="fx-pre fx-diff">${d}</pre>`;
  }
  function download(name, parts, type) {
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob(parts, { type }));
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function bundle() {
    const s = simulation(); if (!s.fix) return;
    const result = s.rule ? { rule: s.rule, window: 'last 24 hours', checked: s.result.checked, newlyDenied: s.result.newlyDenied.map(c => ({ at: new Date(c.t).toISOString(), agent: c.agent, route: c.route, tool: c.tool, trace: c.trace })), newlyAllowed: s.result.newlyAllowed.length } : { rule: null, note: 'not replayable' };
    const diff = FX.lineDiff(s.current, s.fix.yaml);
    const files = [['proposed.yaml', s.fix.yaml], ['current.yaml', s.current || '# no current object: this creates one\n'], ['change.diff', diff + '\n'], ['simulation.json', JSON.stringify({ simulated: data.sim, ...result }, null, 2)],
      ['PULL_REQUEST.md', `# ${s.fix.title}\n\n${data.sim ? '**SIMULATED DATA. Do not merge.**\n\n' : ''}Evidence: ${s.fix.evidence}\n\nReplay (last 24 hours): ${s.rule ? `${result.checked} requests checked, ${result.newlyDenied.length} newly denied, ${result.newlyAllowed} newly allowed.` : 'not replayable.'}\n\nApprover: ${F.approver || '________'}\nApproved: [ ]\n\nValidate: \`kubectl apply --dry-run=server -f proposed.yaml\`\n\n\`\`\`diff\n${diff}\n\`\`\`\n`]];
    download('pr-bundle.zip', [FX.zip(files)], 'application/zip');
  }

  /* ---------- 8 (feature). egress builder ---------- */
  const egressNow = () => FX.egressYaml(FX.destinations(data.ix, nsOf));
  function egressView() {
    const groups = FX.destinations(data.ix, nsOf), yaml = FX.egressYaml(groups);
    return `${select('range', [['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Destinations used in ')}
      ${CTX ? note(`Built from ${me()}’s connections alone. An EgressPolicy covers a whole namespace, so clear the filter before using this as one.`) : ''}
      ${egressEditorHtml({ sim: !!data.sim, frozen: !!SNAP, range: F.range, now: data.now, groups, agentName: id => A[id]?.name || id, ns: CTX ? nsOf(CTX) : '' })}
      ${yaml ? H('Allow list from what was reached') : ''}
      ${yaml ? `<div class="fx-controls">${btn('egressdl', 'Download YAML')}</div><pre class="fx-pre" id="egressyaml">${esc(yaml)}</pre>` : ''}
      ${note('This download holds only the destinations actually reached; blocked ones are left out. The scheme is read from the port (443 is https). It is a file to review, separate from the Allow and Deny changes above. Check it with:<code>kubectl apply --dry-run=server -f observed-egress.yaml</code>')}`;
  }

  /* ---------- 7 (feature). delegation graph ---------- */
  function a2aView() {
    const d = FX.delegationOf(data.ix, CTX);
    const names = FX.uniq(d.edges.flatMap(e => [e.from, e.to]));
    const level = new Map(names.map(n => [n, 0]));
    for (let i = 0; i < 6; i++) for (const e of d.edges) if (level.get(e.to) <= level.get(e.from) && level.get(e.from) < 5 && !d.loops.some(l => l.includes(e.from) && l.includes(e.to))) level.set(e.to, level.get(e.from) + 1);
    const columns = FX.group(names, n => level.get(n)), at = new Map();
    let height = 80;
    for (const [c, list] of columns) list.slice(0, 14).forEach((n, i) => { at.set(n, [20 + c * 200, 20 + i * 46]); height = Math.max(height, 70 + i * 46); });
    const looped = e => d.loops.some(l => l.some((n, i) => n === e.from && l[i + 1] === e.to));
    const svg = d.edges.length ? `<svg class="fx-graph" viewBox="0 0 1040 ${height}" role="img" aria-label="Delegation graph">${d.edges.filter(e => at.has(e.from) && at.has(e.to)).map(e => { const [x1, y1] = at.get(e.from), [x2, y2] = at.get(e.to); return `<path class="${looped(e) ? 'loop' : ''}" d="M${x1 + 160},${y1 + 16}C${x1 + 190},${y1 + 16} ${x2 - 30},${y2 + 16} ${x2},${y2 + 16}"><title>${esc(e.from)} to ${esc(e.to)}: ${e.n}</title></path>`; }).join('')}
      ${[...at].map(([n, [x, y]]) => `<g><rect x="${x}" y="${y}" width="160" height="32" rx="8"/><text x="${x + 80}" y="${y + 20}">${esc(n.length > 22 ? n.slice(0, 21) + '…' : n)}</text></g>`).join('')}</svg>` : '';
    return `${select('range', [['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Range ')}
      ${tiles(tile(d.edges.length, 'Delegations seen'), tile(d.loops.length, 'Loops', d.loops.map(l => esc(l.join(' → '))).join('; '), d.loops.length ? 'bad' : ''))}
      ${svg || `<p class="fx-empty"${CTX ? ' data-ctxempty' : ''}>${CTX ? `${me()} neither delegated nor was delegated to in this range.` : 'No A2A call or parent and child agent span is recorded in this range.'}</p>`}
      ${table(['From', 'To', 'Calls', 'Tokens down the chain', 'Cost down the chain', 'Trace'], d.edges.map(e => [esc(e.from), esc(e.to) + (looped(e) ? ' ' + chip('loop', 'bad') : ''), e.n, fmt(e.tokens), e.cost ? money(e.cost) : 'not priced', traceBtn(e.traces[e.traces.length - 1])]), 'None.')}
      ${note('Chain figures are the callee’s own model calls plus everything it delegated, over the whole range.')}`;
  }

  /* ---------- 9 (feature). slots ---------- */
  function slotsView() {
    const s = FX.slots(data.ix, poolsNow()), pools = poolsNow(), price = +readLocal('slotprice') || 0;
    const sec = v => v === null ? 'no record' : dur(v);
    return `${select('range', [['24h', 'Last 24 hours'], ['7d', 'Last 7 days']], F.range, 'Range ')}
      ${CTX ? note(`Restores, peak and running figures are ${me()}’s sandboxes alone. Pool capacity is shared by every agent, so the recommended size and idle figures say what ${me()} would need on its own.`) : ''}
      ${tiles(tile(sec(s.p50), 'Snapshot restore, median', `${s.restores} restores`), tile(sec(s.p95), 'Restore, p95'), tile(s.peak || 'no record', 'Peak actors running at once', `${s.events} lifecycle records`), tile(s.average.toFixed(2), 'Average running'), tile(fmt(s.idleSlots), 'Idle slots on average', `of ${fmt(s.capacity)} held now`))}
      ${H('Recommended pool size')}<p>${s.recommended ? `<b>${s.recommended} slots</b> (peak of ${s.peak} plus half again) against ${fmt(s.capacity)} today.` : 'No lifecycle record in this range, so no size is recommended.'}</p>
      ${table(['Pool', 'Workers', 'Slots'].concat(CTX ? [] : ['Used now']), pools.map(p => [esc(p.id), p.workers.length, fmt(FX.sum(p.workers, w => w.capacity))].concat(CTX ? [] : [fmt(FX.sum(p.workers, w => w.used))])), 'No worker pool read.')}
      ${H('Idle slot cost')}<label class="fx-field">Your price per slot-hour, US dollars<input class="fx-num" type="number" min="0" step="0.001" data-fxprice value="${price || ''}"></label>
      <p>${fmt(s.idleSlotHours)} idle slot-hours over the ${(s.span / 36e5).toFixed(1)} hours recorded.${price ? ` At your price: <b>${money(s.idleSlotHours * price)}</b>.` : ' No source prices a slot, so money is shown only at a price you enter.'}</p>`;
  }

  /* ---------- 10 (feature). fleet ---------- */
  function fleetView() {
    const facts = simulated() ? [] : liveData?.discovery || [];
    const value = x => esc(x || '–');
    const sources = facts.filter(x => !x.namespace).map(x => [value(x.gateway), value(x.listener), value(x.address || x.issuer), value(x.source)]);
    const namespaces = facts.filter(x => x.namespace);
    return tiles(tile(CTX ? 1 : realAgents().length, 'Agents'), tile(D.gateways.length, 'Gateways'), tile(fmt(callsOf(ROUTES)), 'Requests · ' + M.span), tile(fmt(denOf(ROUTES)), 'Denied · ' + M.span)) +
      H(simulated() ? 'Sample environment' : 'Discovered environment') +
      (simulated() ? note('Simulated agents use a single gateway. Switch to Live for discovery.') :
        (liveData?.gatewayRegistryError ? note(esc(liveData.gatewayRegistryError)) : '') +
        table(['Gateway', 'Listener', 'Address or issuer', 'Source'], sources, 'No gateways or issuers discovered.') +
        H('Namespaces · Kubernetes API') + (namespaces.map(x => chip(esc(x.namespace))).join(' ') || note('No namespaces reported.')));
  }

  /* ---------- 6 (feature). ask ---------- */
  const askExamples = [
    'Which agent made the most LLM calls today?',
    'Were any tool calls denied in the last 24 hours?',
    'Which models used the most tokens in the last 24 hours?',
    'What did each gateway key cost in the last 7 days?'
  ];
  const askSamples = [
    { answer: 'support-agent made the most LLM calls today, with 42 calls. refund-assistant followed with 18.', columns: ['agent', 'llm_calls'], rows: [{ agent: 'support-agent', llm_calls: 42 }, { agent: 'refund-assistant', llm_calls: 18 }, { agent: 'weather-agent', llm_calls: 7 }] },
    { answer: 'Yes, the delete_pipeline tool was denied 3 times because of missing authorisation in the last 24 hours.', columns: ['tool', 'reason', 'denied_calls'], rows: [{ tool: 'delete_pipeline', reason: 'Authorisation', denied_calls: 3 }] },
    { answer: 'showcase-guarded used the most tokens in the last 24 hours, with 12,400 tokens.', columns: ['model', 'tokens'], rows: [{ model: 'showcase-guarded', tokens: 12400 }, { model: 'small-model', tokens: 3800 }] },
    { answer: 'The support key cost $1.24 in the last 7 days, and the testing key cost $0.32.', columns: ['gateway_key', 'cost_usd'], rows: [{ gateway_key: 'support', cost_usd: 1.24 }, { gateway_key: 'testing', cost_usd: 0.32 }] }
  ];
  const askFailure = "I couldn't answer that from the recorded data";
  const askKnownErrors = [
    'Please ask a question of up to 500 characters.',
    'Questions are not available while the watched namespaces are limited.',
    'Please wait a moment before asking another question.'
  ];
  let askingSim = false;
  const askHasSQL = v => /\bselect\b[\s\S]*\bfrom\b|\b(?:sql|clickhouse)\b/i.test(String(v ?? '')) || String(v ?? '').includes(String.fromCharCode(96).repeat(3));
  const askSafe = v => askHasSQL(v) ? '[hidden]' : String(v ?? '');
  const askLabel = c => {
    const t = askSafe(c).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim();
    if (/^cost usd$/i.test(t)) return 'Cost (US$)';
    return t ? (t[0].toUpperCase() + t.slice(1)).replace(/\b(llm|mcp)\b/gi, m => m.toUpperCase()) : 'Value';
  };
  const askNumeric = v => typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/.test(v.trim());
  const askMeasure = c => /count|calls|requests|tokens|cost|total|denied|refused|number|amount|duration|errors|sum|average|avg|rate/i.test(c);
  function askDisplay(v, c) {
    if (v == null || v === '') return 'Not recorded';
    if (typeof v === 'number' || (typeof v === 'string' && askMeasure(c) && askNumeric(v))) {
      const n = Number(v);
      return n.toLocaleString('en-GB', { maximumFractionDigits: Math.abs(n) < 1 && n !== 0 ? 6 : 2 });
    }
    if (typeof v === 'object') return askSafe(JSON.stringify(v));
    return askSafe(v);
  }
  function askResult(a) {
    const rows = Array.isArray(a.rows) ? a.rows : [];
    const cols = Array.isArray(a.columns) ? a.columns : [];
    const text = a.answer && !askHasSQL(a.answer) ? a.answer : rows.length ? 'The recorded results are shown below.' : 'Nothing matched in this time window.';
    let details = '';
    let cat = -1, num = -1;
    if (cols.length === 2 && rows.length) {
      const isNum = c => rows.every(r => askNumeric(r[c]));
      const measures = cols.map(c => isNum(c) && (rows.every(r => typeof r[c] === 'number') || askMeasure(c)));
      if (measures[1] && !measures[0]) { cat = 0; num = 1; }
      else if (measures[0] && !measures[1]) { cat = 1; num = 0; }
      else if (isNum(1) && !isNum(0)) { cat = 0; num = 1; }
      else if (isNum(0) && !isNum(1)) { cat = 1; num = 0; }
    }
    if (cat >= 0 && rows.every(r => Number(r[cols[num]]) >= 0)) {
      const shown = rows.slice(0, 10), max = Math.max(...shown.map(r => Number(r[cols[num]])), 0);
      const caption = askLabel(cols[num]) + ' by ' + askLabel(cols[cat]).toLowerCase().replace(/\b(llm|mcp)\b/g, m => m.toUpperCase());
      details = '<figure class="fx-ask-chart"><figcaption>' + esc(caption) + '</figcaption><ul>' + shown.map(r => {
        const n = Number(r[cols[num]]), width = max > 0 ? n / max * 100 : 0;
        const category = r[cols[cat]] == null || r[cols[cat]] === '' ? 'Not recorded' : askSafe(r[cols[cat]]);
        return '<li><span class="fx-ask-cat">' + esc(category) + '</span><span class="fx-ask-track" aria-hidden="true"><i style="width:' + width.toFixed(2) + '%"></i></span><span class="fx-ask-num">' + esc(askDisplay(n, cols[num])) + '</span></li>';
      }).join('') + '</ul>' + (rows.length > shown.length ? '<p class="fx-note">Showing the first 10 of ' + fmt(rows.length) + ' results.</p>' : '') + '</figure>';
    } else if (rows.length) {
      const grid = list => '<div class="fx-ask-table fx-scroll"><table class="fx-t"><thead><tr>' + cols.map(c => '<th scope="col">' + esc(askLabel(c)) + '</th>').join('') + '</tr></thead><tbody>' +
        list.map(r => '<tr>' + cols.map(c => '<td data-label="' + esc(askLabel(c)) + '">' + esc(askDisplay(r[c], c)) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      details = grid(rows.slice(0, 10));
      if (rows.length > 10) details += '<details class="fx-ask-more"><summary>Show the other ' + fmt(rows.length - 10) + ' results</summary>' + grid(rows.slice(10)) + '</details>';
    }
    const foot = a.traceId && !a.simulated ? '<p class="fx-note fx-ask-foot">Answered in ' + dur(a.ms || 0) + '. ' + btn('trace:' + a.traceId, 'Open this question’s own waterfall', 'data-fxfresh="1"') + '</p>' : '';
    return '<section class="fx-ask-result" id="askresult"><p class="fx-ask-answer" id="askanswer">' + esc(text) + '</p>' + details + foot + '</section>';
  }
  function askView() {
    const sim = simulated();
    if (SNAP) return '<p class="fx-empty">Ask a question needs Live or Simulated mode.</p>';
    if (CTX) return '<p class="fx-empty" data-ctxempty>Ask a question looks across every agent’s recorded activity, so its answers cannot be held to ' + me() + '. It is not offered while the filter is on. ' + btn('ctxclear', 'Show all agents') + '</p>';
    const blocked = sim ? '' : mayNot('ask');
    const current = answer && !!answer.simulated === sim ? answer : null;
    const working = asking && askingSim === sim;
    const suggestions = '<div class="fx-ask-suggestions" aria-label="Suggested questions">' + askExamples.map((e, i) => btn('example:' + i, esc(e), blocked || asking ? 'disabled' : '')).join('') + '</div>';
    let result = '';
    if (working) result = '<p class="fx-ask-working" role="status">Working it out…</p>';
    else if (current?.error) result = '<p class="fx-banner bad fx-ask-error" role="alert">' + esc(askKnownErrors.includes(current.error) ? current.error : askFailure) + '</p>';
    else if (current) result = askResult(current);
    const intro = sim ? 'Simulated mode. Choose a suggested question to see a sample answer.' : 'Ask about your agents and their recorded activity. AI reads the records and explains what it finds.';
    const open = sim && current?.custom ? ' open' : '';
    const more = current || working ? '<details class="fx-ask-more"' + open + '><summary>Suggested questions</summary>' + suggestions + '</details>' : '<div class="fx-ask-suggest"><h3>Try a question</h3>' + suggestions + '</div>';
    return '<div id="askpanel">' + note(intro) +
      '<form id="fxask" class="fx-controls"><label class="fx-field grow">Your question<input data-fxset="q" value="' + esc(F.q) + '" maxlength="500" placeholder="For example, which agents were busiest today?"></label><button class="fx-btn primary" ' + (asking || blocked ? 'disabled' : '') + '>Ask</button></form>' +
      (blocked ? '<p class="fx-note" data-fxwho>' + blocked + '</p>' : '') + result + more + '</div>';
  }
  /* Asking and running the demo make real calls, so the server takes them from a signed-in admin only. */
  const mayNot = what => typeof adminWhy === 'function' ? adminWhy(what) : '';
  const adminPost = async (path, body) => {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': AUTH.csrf || '' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) await loadAuth();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  };
  window.onAuth = () => { if (F.open && (F.tool === 'ask' || F.tool === 'demo')) paint(); };
  async function ask() {
    const sim = simulated();
    if (asking || SNAP || !F.q.trim() || (!sim && mayNot('ask'))) return;
    const question = F.q.trim();
    asking = true; askingSim = sim; answer = null; paint();
    try {
      if (sim) {
        const i = askExamples.findIndex(e => e.toLowerCase() === question.toLowerCase());
        answer = i >= 0 ? { ...askSamples[i], simulated: true } : { simulated: true, custom: true, rows: [], answer: 'Simulated mode has sample answers for the suggested questions. Choose one below, or switch to Live to ask your own question.' };
      } else {
        const j = await adminPost('api/factory/ask', { question });
        // Copy only the fields this panel uses.
        answer = { answer: j.answer, columns: j.columns || [], rows: j.rows || [], error: j.error, traceId: j.traceId, ms: j.ms, simulated: false };
      }
    } catch (e) { answer = { error: askKnownErrors.includes(e.message) ? e.message : askFailure, rows: [], simulated: sim }; }
    asking = false; announce(answer.error ? 'The question failed' : 'Answer ready'); paint();
  }

  /* ---------- demo ---------- */
  function demoView() {
    if (simulated() || SNAP) return `<p class="fx-empty">Run demo makes live calls, so it is offered in Live only. ${simulated() ? btn('real', 'Switch to Live') : ''}</p>`;
    const gb = F.demoMode === 'goodbad', ran = demo && (demo.mode || '') === (gb ? 'goodbad' : ''), s = ran ? demo : { steps: [], configured: demo?.configured };
    const busy = !!demo?.running || !!mayNot('run the demo');
    const STATE = { waiting: ['waiting', ''], running: ['running…', ''], ok: ['as expected', 'ok'], failed: ['not as expected', 'bad'] };
    const toggle = `<div class="fx-seg" role="group" aria-label="Which demo">${[['steps', 'Five steps'], ['goodbad', 'Good vs Bad']].map(([k, t]) => `<button type="button" class="fx-btn${(k === 'goodbad') === gb ? ' on' : ''}" data-fx="demomode:${k}" aria-pressed="${(k === 'goodbad') === gb}">${t}</button>`).join('')}</div>`;
    const banners = !demo ? '<p role="status">Loading demo status…</p>' : `${s.configured === false ? '<p class="fx-banner bad">The demo login is not mounted on the server (connect-demo.sh).</p>' : ''}${s.error ? `<p class="fx-banner bad">${esc(s.error)}</p>` : ''}${mayNot('run the demo') ? `<p class="fx-note" data-fxwho>${mayNot('run the demo')}</p>` : ''}`;
    const trace = x => x.traceId && x.state !== 'waiting' ? btn('trace:' + x.traceId, 'waterfall', 'data-fxfresh="1"') : '';
    const started = s.startedAt ? note('Started ' + when(Date.parse(s.startedAt)) + '. Traces take a few seconds to arrive.') : '';
    const other = demo?.running && !ran ? note(`A ${gb ? 'five step' : 'Good vs Bad'} run is going; this one can start when it has finished.`) : '';
    if (!gb) return `${toggle}${note('Runs the configured tool and agent calls through the live gateway. Sign-in happens on the server.')}
      <div class="fx-controls">${btn('rundemo', s.running ? 'Running…' : 'Run demo now', busy || !demo || s.configured === false ? 'disabled' : '')}</div>${other}${banners}
      ${table(['Step', 'Expected', 'Result', 'HTTP', 'Note', ''], (s.steps || []).map(x => [esc(x.name), esc(x.expect), chip(STATE[x.state][0], STATE[x.state][1]), x.status || '', esc(x.note || ''), trace(x)]), s.startedAt ? 'No step.' : 'Not run since the server started.')}
      ${started}`;
    const done = (s.steps || []).filter(x => x.state === 'ok' || x.state === 'failed').length;
    return `${toggle}${note('Sends the configured test messages to the sample agents. Compare each result with its expected outcome.')}
      <div class="fx-controls">${btn('rundemo:goodbad', s.running ? `Running… ${done} of ${s.steps.length}` : 'Run Good vs Bad now', busy || !demo || s.configured === false ? 'disabled' : '')}</div>${other}${banners}
      ${table(['Pair', 'Twin', 'Agent and what it does', 'Should show', 'Result', 'HTTP', 'Note', ''], (s.steps || []).map((x, i, l) => [i && l[i - 1].group === x.group ? '' : `<b>${esc(x.group)}</b>`, chip(esc(x.twin), x.twin === 'good' ? 'ok' : 'bad'), esc(x.name), esc(x.expect), chip(STATE[x.state][0], STATE[x.state][1]), x.status || '', esc(x.note || ''), trace(x)]), s.startedAt ? 'No step.' : 'Good vs Bad has not run since the server started.')}
      ${started}${s.startedAt && !s.running ? note('Check the map for direct calls, blocked egress and gateway denials.') : ''}`;
  }
  async function pollDemo() {
    clearTimeout(demoTimer);
    const first = !demo;
    if (simulated() || SNAP) return;
    try { demo = await getJSON('api/factory/demo'); } catch { demo = {mode: F.demoMode === 'goodbad' ? 'goodbad' : '', error: 'Unable to read demo status. Reopen this tool to retry.', steps: []}; if (F.tool === 'demo') paint(); return; }
    // Opened while a Good vs Bad run is going, or after one: show that one.
    if (first && demo.mode === 'goodbad' && !F.demoMode) F.demoMode = 'goodbad';
    if (F.tool === 'demo') paint();
    if (demo.running) demoTimer = setTimeout(pollDemo, 2000);
    else if (demo.startedAt) { loadedAt = 0; announce('Demo run finished'); loadLive(false); }
  }
  async function runDemo(which) {
    const gb = which === 'goodbad';
    F.demoMode = gb ? 'goodbad' : 'steps';
    if (simulated()) await setMode('live');
    await open('demo');
    if (SNAP) return;
    try { demo = await adminPost('api/factory/demo', gb ? { mode: 'goodbad' } : {}); }
    catch (e) { demo = { ...(demo || {}), mode: gb ? 'goodbad' : '', steps: [], startedAt: null, running: false, error: e.message }; return paint(); }
    paint(); pollDemo();
  }

  /* ---------- share: deep link and frozen snapshot ---------- */
  function shareView() {
    return `${H('Link to this view')}<p><input class="fx-wide" readonly value="${esc(location.href)}" aria-label="Deep link"></p><div class="fx-controls">${btn('copy', 'Copy link')}</div>
      ${note('The address keeps the tool, trace, the two compared moments, filters, open cards and the moment the link was made. It opens the data as it is then, not as it was; use a snapshot to keep that.')}
      ${H('Frozen snapshot')}<p>One HTML file with the page and the data in it. It opens without the server and can change nothing.</p><div class="fx-controls">${btn('export', 'Export read-only snapshot')}</div>
      ${note('The file holds agent names, object manifests (literal credentials removed), Secret names and request records. Treat it as internal.')}
      ${H('Display')}<div class="fx-controls">${btn('a11y', F.a11y ? 'Accessibility mode: on' : 'Accessibility mode: off', `aria-pressed="${F.a11y}"`)}<a class="fx-btn" href="?oncall=1">On-call phone view</a></div>`;
  }
  async function exportSnapshot() {
    await load(true);
    const text = async u => (await fetch(u, { cache: 'no-cache' })).text();
    const names = ['backdrop', 'data', 'proto', 'links', 'help', 'typeahead', 'tools', 'pool', 'fleet', 'drag', 'advisor', 'model', 'live', 'factory-core', 'factory-sim', 'wholetrace', 'egressui', 'levels', 'fixit', 'factory', 'explore-readable', 'boot'];
    const [css, fx2, s2, ...js] = await Promise.all([text('v5/proto.css'), text('v5/factory.css'), text('v5/stage2.css').then(async t => t + '\n' + await text('v5/readable.css')), ...names.map(n => text(`v5/${n}.js`))]);
    const fx = fx2 + '\n' + s2;
    const snap = { at: new Date().toISOString(), v5: liveData, records: data.records, config: data.config, snaps: data.snaps };
    const inline = s => s.replace(/<\/(script|style)/gi, '<\\/$1');
    const html = `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>kagent Traffic Map snapshot ${snap.at}</title>
<style>${inline(css)}\n${inline(fx)}</style></head><body><div class="bg plain" id="bg-l"></div><div class="bg plain" id="bg-d"></div><div id="stage"><main id="page"></main><div id="layers"></div></div>
<script>window.SNAPSHOT=${JSON.stringify(snap).replace(/</g, '\\u003c')};</script>${js.map(s => `<script>${inline(s)}</script>`).join('\n')}</body></html>`;
    download(`agent-factory-snapshot-${snap.at.slice(0, 19).replace(/:/g, '')}.html`, [html], 'text/html');
  }

  const KEYS = [['?', 'Help: what each page and tab does'], ['o / v', 'Overview / Advisor'], ['← ↑ → ↓', 'Move between cards'], ['[ and ]', 'Previous or next floor of the page'], ['Space', 'Select the focused agent, or clear it'], ['Enter', 'Open the focused card, or the selected agent'], ['Esc', 'Close the card; with none open, clear the selected agent'], ['a / m / l', 'Agents / MCP / LLM card'],
    ['t', 'Explore'], ['w', 'Request waterfall'], ['d', 'Time travel'], ['i', 'Incident mode'], ['h', 'Cost heat'], ['x', 'Accessibility mode'], ['r', 'Live or Simulated'], ['⌘K', 'Search']];
  const keysView = () => H('Keyboard') + table(['Key', 'Does'], KEYS.map(([k, d]) => [`<kbd>${k}</kbd>`, d]), '');

  const VIEWS = { waterfall: waterfallView, diff: diffView, incident: incidentView, alerts: alertsView, cost: costView, budgets: budgetsView, blast: blastView, whatif: whatifView, egress: egressView, a2a: a2aView, slots: slotsView, fleet: fleetView, ask: askView, demo: demoView, share: shareView, keys: keysView };

  /* ---------- page layers: incident, heat, accessibility ---------- */
  const agentEls = id => stage.querySelectorAll(`[data-open="agent:${CSS.escape(id)}"], .agentrow[data-id="${CSS.escape(id)}"]`);
  async function layers() {
    stage.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.classList.contains('on')));
    const legend = toolbar.querySelector('#fxheat'); legend.hidden = !F.heat;
    if ((F.heat || F.incident) && M) { try { await load(); } catch { return; } }
    document.documentElement.classList.toggle('incident', F.incident);
    stage.querySelectorAll('.fx-hot,.fx-bad').forEach(e => { e.classList.remove('fx-hot', 'fx-bad'); e.style.removeProperty('--heat'); });
    stage.querySelectorAll('.ln[data-heat]').forEach(e => { e.style.stroke = e.dataset.heat; delete e.dataset.heat; });
    if (F.heat && data) {
      const s = spendNow();
      legend.innerHTML = `<i class="fx-ramp"></i> up to ${s.priced ? money(s.max) : s.max.toFixed(1) + ' tokens'}/min`;
      legend.title = 'Cost heat · ' + F.range;
      const heat = new Map(s.rows.map(r => [r.agent, r.heat]));
      for (const a of AGENTS) {
        if (CTX && a.id !== CTX) continue;
        const c = heatColour(heat.get(a.id) || 0);
        agentEls(a.id).forEach(e => { e.classList.add('fx-hot'); e.style.setProperty('--heat', c); });
        stage.querySelectorAll(`.ln[data-a="${CSS.escape(a.id)}"]`).forEach(e => { e.dataset.heat = e.style.stroke; e.style.stroke = c; });
      }
    }
    if (F.incident && data) {
      const bad = incidentNow().agents.map(a => a.agent).filter(a => A[a]);
      pick(bad.length ? bad : CTX || null, bad.length ? 'Incident: failing agents' : '');
      bad.forEach(id => agentEls(id).forEach(e => e.classList.add('fx-bad')));
    }
    if (F.a11y) accessible();
  }
  function setIncident(on) {
    F.incident = on; if (!on) pick(CTX || null);
    if (on) { closeAll(); layers().then(() => open('incident')); announce('Incident mode on'); }
    else { layers(); if (F.tool === 'incident' && F.open) paint(); announce('Incident mode off'); writeURL(); }
  }
  function setHeat(on) { F.heat = on; layers(); if (F.open) paint(); else writeURL(); announce('Cost heat ' + (on ? 'on' : 'off')); }
  const DASHES = ['none', '10 5', '2 5', '14 4 2 4', '6 3', '1 4', '18 6', '8 3 2 3 2 3'];
  function accessible() {
    AGENTS.forEach((a, i) => stage.querySelectorAll(`.ln[data-a="${CSS.escape(a.id)}"]`).forEach(e => { e.style.strokeDasharray = DASHES[i % DASHES.length]; e.setAttribute('aria-label', `${a.name}: ${a.calls} requests, line pattern ${i % DASHES.length + 1}`); }));
    stage.querySelectorAll('.kpi').forEach(e => e.setAttribute('aria-label', e.innerText.replace(/\s+/g, ' ').trim()));
    stage.querySelectorAll('g[data-open]').forEach(e => e.setAttribute('aria-label', e.textContent.replace(/\s+/g, ' ').trim()));
    stage.querySelectorAll('.pk').forEach(e => e.setAttribute('aria-hidden', 'true'));
  }
  let motionBefore = null;
  function setA11y(on, quiet) {
    F.a11y = on; saveLocal('a11y', on ? '1' : '0');
    document.documentElement.classList.toggle('a11y', on);
    if (on) { motionBefore ??= S.motion; S.motion = 'reduced'; }
    else if (motionBefore !== null) { S.motion = motionBefore; motionBefore = null; }
    applySettings();
    if (on) { cancelAnimationFrame(raf); window.frame(now); } else run();
    if (M) show(view);
    if (!quiet) { announce('Accessibility mode ' + (on ? 'on' : 'off')); paint(); }
  }

  /* ---------- 5 (UI). identity path ---------- */
  let idAgent = '';
  async function identity(agent) {
    const box = $('#fxid');
    if (!agent || (CTX && agent !== CTX)) { idAgent = ''; box.hidden = true; return; }
    if (agent === idAgent) return;
    idAgent = agent;
    try { await load(); } catch { return; }
    if (idAgent !== agent) return;
    const steps = FX.identityPath(data.full, agent);
    box.innerHTML = `<b>Identity path of ${nameOf(agent)}</b><ol>${steps.map(s => `<li class="${s.n ? 'seen' : 'unseen'}"><b>${esc(s.name)}</b><small>${esc(s.what)}</small><small>${esc(s.evidence)}</small></li>`).join('')}</ol>`;
    box.hidden = false;
  }

  /* ---------- 3 (UI). deep links ---------- */
  const OURS = ['fx', 'a', 'b', 'secret', 'frange', 'fix', 'heat', 'a11y', 'incident', 'open', 'at', 'step', 'agq', 'agf', 'ags', 'ctx'];
  // ?trace= is the trace Replay has open, so the parameter here is wf.
  function writeURL() {
    if (SNAP || !window.ready || document.getElementById('finance')) return;
    const u = new URL(location.href);
    for (const k of [...OURS, 'wf']) u.searchParams.delete(k);
    const set = (k, v) => { if (v) u.searchParams.set(k, v); };
    if (F.open) {
      set('fx', F.tool);
      if (F.tool === 'waterfall') set('wf', F.trace);
      if (F.tool === 'diff') { set('a', F.a); set('b', F.b); }
      if (F.tool === 'blast') set('secret', F.secret);
      if (F.tool === 'whatif') set('fix', F.fix);
      set('frange', F.range === '7d' ? '' : F.range);
    }
    if (F.heat) set('heat', '1'); if (F.a11y) set('a11y', '1'); if (F.incident) set('incident', '1');
    set('open', stack.map(l => l.key).join('|'));
    set('ctx', CTX); set('agq', AG.q); set('agf', [...AG.f].join('|')); set('ags', AG.sel.map(x => x.type + ':' + x.id).join('|'));
    if (stack.length || F.open || F.incident || CTX) set('at', new Date().toISOString().slice(0, 19) + 'Z');
    if (u.href !== location.href) history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
  function restore() {
    const q = q0;
    if (q.get('a11y') === '1' || readLocal('a11y') === '1') setA11y(true, true);
    if (q.get('frange')) F.range = q.get('frange');
    F.trace = q.get('wf') || ''; F.a = q.get('a') || ''; F.b = q.get('b') || ''; F.secret = q.get('secret') || ''; F.fix = q.get('fix') || '';
    if (q.get('agq')) AG.q = q.get('agq');
    if (q.get('agf') && agfRestoring) AG.f = new Set(agfParse(q.get('agf')));
    if (q.get('ags')) AG.sel = q.get('ags').split('|').map(x => ({ type: x.split(':')[0], id: x.split(':').slice(1).join(':') })).filter(x => x.type === 'ns' ? AGENTS.some(a => a.namespace === x.id) : A[x.id]);
    if (q.get('agq') || q.get('agf') || q.get('ags')) show(view);
    if (agfRecoverURL() && view === 'overview') {
      paintAgents(false); repaintTopo(); paintEvents(true);
      if (typeof paintFilteredKpis === 'function') paintFilteredKpis();
    }
    if (q.get('heat') === '1') F.heat = true;
    if (q.get('incident') === '1') { F.incident = true; }
    if (q.get('ctx')) setContext(q.get('ctx'), true);
    layers();
    for (const key of (q.get('open') || '').split('|').filter(Boolean)) { try { openModal(key, null); } catch { /* the card is gone */ } }
    if (q.get('fx') && VIEWS[q.get('fx')]) { F.tool = q.get('fx'); F.open = true; drawer.hidden = false; paint(); if (F.tool === 'demo') pollDemo(); }
    window.fixRestore?.();
    const at = q.get('at');
    if (at && q.get('fx')) announce('Link made ' + at);
    if (phone()) oncall();
  }

  /* ---------- 10 (UI). on-call phone view ---------- */
  // A link that opens Replay or the Exploded view is not asking for the on-call summary.
  const phone = () => q0.get('oncall') === '1' || (matchMedia('(max-width: 600px)').matches && q0.get('oncall') !== '0' && !q0.has('view') && !q0.has('mode') && !q0.has('trace'));
  async function oncall() {
    const box = $('#oncall');
    document.documentElement.classList.add('oncall');
    box.hidden = false;
    try { await load(true); } catch (e) { box.innerHTML = `<p class="fx-banner bad">The data could not be read: ${esc(e.message)}</p>`; return; }
    const x = incidentNow(), alerts = alertsNow(), calls = data.ix.calls.filter(c => c.t > data.now - 864e5);
    const worst = x.agents[0];
    box.innerHTML = `<header><b>On call</b>${data.sim ? '' : chip('live data', 'ok')}${ctxChip()}<small>${when(data.now)} · read only</small></header>
      ${tiles(tile(fmt(calls.length), 'Requests, 24 h'), tile(x.denials.length, 'Denied', '', x.denials.length ? 'bad' : ''), tile(x.errors.length, 'Errors', '', x.errors.length ? 'bad' : ''), tile(x.blocked.length, 'Egress blocked', '', x.blocked.length ? 'bad' : ''))}
      <h2>Affected agent</h2>${worst ? `<div class="fx-card bad"><b>${nameOf(worst.agent)}</b><small>${esc(nsOf(worst.agent) || 'outside the cluster')}</small><p>${worst.denied} denied · ${worst.errors} errors · ${worst.egress} egress blocked · last ${when(worst.last)}</p></div>` : `<div class="fx-card">${CTX ? me() + ' is not failing.' : 'No agent is failing.'}</div>`}
      ${x.agents.slice(1, 6).map(a => `<div class="fx-card"><b>${nameOf(a.agent)}</b><small>${a.denied} denied · ${a.errors} errors · ${a.egress} blocked</small></div>`).join('')}
      <h2>Active alerts</h2>${alerts.slice(0, 8).map(a => `<div class="fx-card"><b>${esc(a.title)}</b><small>${nameOf(a.agent)} · ${esc(a.seen)}</small></div>`).join('') || '<div class="fx-card">None.</div>'}
      <h2>Latest change</h2><div class="fx-card">${x.change ? `<b>${esc(x.change.name)}</b><small>${esc(x.change.kind)} · ${when(Date.parse(x.change.changed))}</small>` : 'None read.'}</div>
      <p><a class="fx-btn" href="?oncall=0">Open the full view</a></p>`;
  }

  /* ---------- 8 (UI). keyboard ---------- */
  const focusables = () => [...(stack.length ? stack[stack.length - 1].el : page).querySelectorAll('[data-open],[data-view],[data-ns]')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height; });
  function move(dir) {
    const all = focusables(); if (!all.length) return;
    const cur = all.includes(document.activeElement) ? document.activeElement : null;
    if (!cur) return all[0].focus();
    const c = e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    const [x, y] = c(cur), axis = dir[0] ? 0 : 1, sign = dir[0] || dir[1];
    let best = null, score = Infinity;
    for (const e of all) {
      if (e === cur) continue;
      const [a, b] = c(e), ahead = ((axis ? b - y : a - x)) * sign, side = Math.abs(axis ? a - x : b - y);
      if (ahead > 4 && ahead + side * 2.5 < score) { score = ahead + side * 2.5; best = e; }
    }
    best?.focus();
  }
  // Floors of the overview, top to bottom: the header, the headline figures, then the panels.
  function floor(d) {
    const rows = [...FX.group(focusables(), e => { const y = e.getBoundingClientRect().y / innerHeight * (1 + DY / 1080); return y < .08 ? 0 : y < .29 ? 1 : y < .65 ? 2 : 3; })].sort((a, b) => a[0] - b[0]);
    if (!rows.length) return;
    const at = rows.findIndex(([, l]) => l.includes(document.activeElement));
    rows[(at + d + rows.length) % rows.length][1][0].focus();
  }
  document.addEventListener('keydown', e => {
    const typing = e.target.matches('input,select,textarea');
    const used = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.metaKey || e.ctrlKey || e.altKey || sheet || palette) return;
    if (e.key === 'Escape' && !drawer.hidden && !stack.length) { used(); return close(); }
    if (typing) return;
    const inDrawer = drawer.contains(e.target);
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (dirs[e.key] && !inDrawer) { used(); return move(dirs[e.key]); }
    if (dirs[e.key] && e.target.matches('[role=tab]')) { used(); const tabs = [...drawer.querySelectorAll('[role=tab]')], i = tabs.indexOf(e.target); const next = tabs[(i + (dirs[e.key][0] || dirs[e.key][1]) + tabs.length) % tabs.length]; next.focus(); return next.click(); }
    const keys = {
      t: () => F.open ? close() : open(), w: () => open('waterfall'), d: () => open('diff'), i: () => setIncident(!F.incident), h: () => setHeat(!F.heat),
      x: () => setA11y(!F.a11y), r: () => setMode(simulated() ? 'live' : 'party'), o: () => go('overview'), v: () => go('advisor'),
      a: () => openModal('kpi:requests', null), m: () => openModal('kpi:mcp', null), l: () => openModal('llm:all', null), '[': () => floor(-1), ']': () => floor(1),
    };
    if (keys[e.key]) { used(); keys[e.key](); }
  }, true);

  /* ---------- events ---------- */
  function act(name, arg, el) {
    if (name === 'open') return F.open ? close() : open();
    if (name === 'close') return close();
    if (name === 'tool' && toolbar.contains(el)) return open(arg);
    if (name === 'tool') { F.tool = arg; if (arg === 'demo') pollDemo(); body.scrollTop = 0; return paint(); }
    if (name === 'reload') { if (F.tool === 'demo') pollDemo(); return paint(true); }
    if (name === 'pick') { F.trace = arg; return paint(); }
    if (name === 'trace') { F.trace = arg; F.traceQ = ''; F.tool = 'waterfall'; if (el?.dataset.fxfresh) loadedAt = 0; body.scrollTop = 0; drawer.hidden = false; F.open = true; return paint(); }
    if (name === 'incident') return setIncident(!F.incident);
    if (name === 'heat') return setHeat(!F.heat);
    if (name === 'a11y') return setA11y(!F.a11y);
    if (name === 'bundle') return bundle();
    if (name === 'egressdl') return download('observed-egress.yaml', [egressNow()], 'text/yaml');
    if (name === 'export') return exportSnapshot();
    if (name === 'copy') return navigator.clipboard?.writeText(location.href).then(() => announce('Link copied'));
    if (name === 'real') return SNAP ? null : setMode('live');
    if (name === 'sim') return SNAP ? null : setMode('party');
    if (name === 'rundemo' && toolbar.contains(el)) return open('demo');
    if (name === 'rundemo') return runDemo(arg);
    if (name === 'demomode') { F.demoMode = arg; return paint(); }
    if (name === 'example') { F.q = el.textContent; return ask(); }
    if (name === 'ctxclear') return setContext(null, true);
  }
  function handleAction(e) {
    e.stopPropagation();
    if (e.target.closest('[data-ctx-clear]')) return setContext(null, true);
    const t = e.target.closest('[data-fx]'); if (!t) return;
    e.preventDefault();
    const [name, ...rest] = t.dataset.fx.split(':');
    act(name, rest.join(':'), t);
  }
  toolbar.addEventListener('click', handleAction);
  host.addEventListener('click', handleAction);
  host.addEventListener('submit', e => { e.preventDefault(); ask(); });
  host.addEventListener('input', e => {
    if (e.target.dataset.fxset === 'q') F.q = e.target.value;
    if (e.target.dataset.fxset === 'approver') F.approver = e.target.value;
  });
  host.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.fxbudget) { const all = figures(); all[t.dataset.fxbudget] = +t.value || undefined; saveLocal('budgets', JSON.stringify(all)); return paint(); }
    if (t.hasAttribute('data-fxprice')) { saveLocal('slotprice', t.value); return paint(); }
    const k = t.dataset.fxset;
    if (!k || k === 'q' || k === 'approver') return;
    F[k] = t.value; if (k === 'range') loadedAt = 0;
    paint();
  });
  const agentUnder = e => e.target.closest?.('#page [data-open^="agent:"]')?.dataset.open.slice(6) || '';
  stage.addEventListener('mouseover', e => { if (M && !stack.length && view === 'overview') identity(agentUnder(e)); });
  // Only for focus that came from the keyboard: a click selects the agent and leaves the focus on it.
  stage.addEventListener('focusin', e => { if (M && !stack.length && view === 'overview' && e.target.matches?.(':focus-visible')) identity(agentUnder(e)); });
  stage.addEventListener('mouseleave', () => identity(''));
  stage.addEventListener('click', () => { identity(''); setTimeout(writeURL, 0); });
  document.addEventListener('keyup', e => { if (e.key === 'Escape') setTimeout(writeURL, 0); });

  /* ---------- hooks into the page ---------- */
  const baseShow = show;
  show = v => { baseShow(v); layers(); };
  const baseEnterLive = enterLive, baseEnterParty = enterParty, baseSetMode = setMode;
  enterLive = () => { data = null; loadedAt = 0; const p = baseEnterLive(); const done = () => { layers(); if (F.open && F.tool === 'demo') pollDemo(); if (F.open) paint(true); }; return p?.then ? p.then(done) : done(); };
  enterParty = n => { data = null; baseEnterParty(n); layers(); if (F.open) paint(); };
  setMode = (m, n) => {
    window.endFinance?.();
    if (m === 'replay') return baseSetMode(m);
    leaveReplay();
    const p = m === 'party' ? enterParty(n || S.fleet) : enterLive();
    syncEmbed();
    return p;
  };
  if (SNAP) {
    fetchLive = async () => SNAP.v5;
    toolbar.querySelector('[data-fx=rundemo]').hidden = true;
  }
  const wait = setInterval(() => { if (window.ready) { clearInterval(wait); restore(); } }, 100);
  setInterval(() => { if (mode === 'live' && !SNAP && window.ready) { if (F.heat || F.incident) layers(); if (document.documentElement.classList.contains('oncall')) oncall(); } }, 30000);
  window.onAgFilter = () => { if (!F.open) writeURL(); };
  window.onContext = () => { rescope(); layers(); if (document.documentElement.classList.contains('oncall')) oncall(); if (F.open) paint(); else writeURL(); };
  // The address follows the cards: each one opened or closed is a level, and the link opens the same level.
  { let last = ''; setInterval(() => { const k = stack.map(l => l.key).join('|'); if (window.ready && k !== last) { last = k; writeURL(); } }, 400); }
  window.FACTORY = { state: F, open, load: () => load(true), data: () => data };
})();
