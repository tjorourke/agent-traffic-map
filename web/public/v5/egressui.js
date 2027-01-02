/* egress allow and deny (item 5) */
/* The Egress builder tab of the Explore drawer: what each namespace reached and what was blocked,
   an Allow / Deny toggle a host, a preview (the server's dry run and diff) and, for a signed-in
   admin, Apply, History and Revert. An EgressPolicy is an allow list, so Deny removes an origin.
   factory.js calls egressEditorHtml(ctx) from egressView(). Everything the user has chosen lives in
   EG, so a repaint of the drawer draws the same thing again and does not close what is being read.
   In Simulated the same page runs over sample data and nothing is written. */
const EG = {
  ctx: null, sim: false, frozen: false, range: '', data: null, error: '', loadedAt: 0, loading: null, timer: 0,
  ns: '',        // the namespace shown; '' is all of them
  pending: {},   // namespace -> { host: 'allow' | 'deny' }
  typed: {},     // namespace -> the text in "Allow another host"
  policy: {},    // namespace -> the policy to change, when it has several
  preview: {},   // namespace -> { busy, res, error }
  busy: {},      // namespace -> 'preview' | 'apply'
  msg: {},       // namespace -> { kind: 'ok' | 'bad', text }
  open: {},      // disclosure -> open
  hist: [], histError: '',
  revert: {},    // namespace -> { id, busy, view, error }
};
const egRole = () => egE(egAuth().adminRole || 'agent-flow-ui-admin'), EG_KEEP = 'afx.egress';
const egE = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const egK = ns => (EG.sim ? 'sim:' : '') + ns;
const egN = (n, w) => `${n.toLocaleString('en-GB')} ${w}${n === 1 ? '' : 's'}`;
const egWhen = t => { const d = t ? new Date(t) : null; return d && d.getFullYear() > 2000 ? d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'no record'; };
const egSignIn = label => `<a class="eg-signin" data-eg-signin href="auth/login?return=${encodeURIComponent(location.pathname + location.search + location.hash)}">${label}</a>`;
const egAuth = () => (typeof AUTH === 'object' && AUTH) || { configured: false, signedIn: false, admin: false, name: '', csrf: '' };

/* ---------- what survives a sign-in round trip ---------- */
function egSave() {
  if (EG.sim) return;
  try { sessionStorage.setItem(EG_KEEP, JSON.stringify({ ns: EG.ns, pending: EG.pending, policy: EG.policy })); } catch { /* not kept */ }
}
(function egRestoreKept() {
  try {
    const j = JSON.parse(sessionStorage.getItem(EG_KEEP) || 'null'); if (!j) return;
    EG.ns = typeof j.ns === 'string' ? j.ns : '';
    for (const [k, v] of Object.entries(j.pending || {})) if (!k.startsWith('sim:') && v && typeof v === 'object') EG.pending[k] = Object.fromEntries(Object.entries(v).filter(([, x]) => x === 'allow' || x === 'deny'));
    for (const [k, v] of Object.entries(j.policy || {})) if (typeof v === 'string') EG.policy[k] = v;
  } catch { /* starts empty */ }
})();

/* ---------- requests ---------- */
async function egGet(path) {
  const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(30000) }), j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}
/* Like write() in gwadmin.js (same CSRF header), but the status is kept: 409, 403 and 422 each need their own words. */
async function egPost(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': egAuth().csrf || '' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && typeof loadAuth === 'function') await loadAuth();
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}
const egSentence = s => { s = String(s || '').trim().replace(/[.;\s]+$/, ''); return s ? s[0].toUpperCase() + s.slice(1) + '.' : ''; };
function egWhy(e, doing) {
  const m = egSentence(e.message), a = egAuth();
  if (e.status === 401) return `Your sign-in has ended, so nothing was written. Sign in again, then ${doing === 'revert' ? 'revert' : 'preview and apply'}.`;
  if (e.status === 403 && doing === 'preview') return `The preview was refused. ${m}`;
  if (e.status === 403 && a.signedIn && !a.admin) return `Nothing was written. This account may not change egress policies: that needs the Keycloak role ${egRole()}.`;
  if (e.status === 403) return `Refused, so nothing was written. ${m}`;
  if (e.status === 409 && doing === 'apply') return `This preview is out of date, so nothing was written. ${egSentence(e.message.replace(/;?\s*preview again\s*$/i, ''))} Preview again.`;
  if (e.status === 409) return `Nothing was written. ${m}`;
  if (e.status === 422) return `The API server refused the change, so nothing was written. ${m}`;
  if (e.status === 400) return `This change cannot be made. ${m}`;
  if (e.status === 503) return `Nothing was written. ${m}`;
  return `The request failed${e.status ? ` (HTTP ${e.status})` : ''}. ${m}`;
}

/* ---------- data ---------- */
async function egLoad(force) {
  if (EG.sim || EG.frozen) return;
  if (!force && EG.data && Date.now() - EG.loadedAt < 15000) return;
  const range = EG.range;
  EG.loading ||= (async () => {
    try {
      const [rep, hist] = await Promise.all([egGet('api/egress?range=' + encodeURIComponent(range)), egGet('api/egress/history').catch(e => ({ error: e.message }))]);
      if (range !== EG.range || EG.sim) return;
      EG.data = rep; EG.error = ''; EG.loadedAt = Date.now();
      EG.hist = hist.revisions || EG.hist; EG.histError = hist.error || '';
    } catch (e) { EG.error = e.status === 404 ? 'This server does not have the egress editor yet (it answers 404 for /api/egress).' : `The egress report could not be read: ${e.message}.`; EG.loadedAt = Date.now(); }
  })().finally(() => { EG.loading = null; egRender(); });
  return EG.loading;
}
function egTick() {
  clearInterval(EG.timer);
  EG.timer = setInterval(() => {
    if (!document.getElementById('egroot')?.isConnected) { clearInterval(EG.timer); EG.timer = 0; return; }
    if (!document.hidden && !Object.values(EG.busy).some(Boolean)) egLoad();
  }, 30000);
}

/* Sample data in the server's own shape, built on the simulated records the other tools read. */
const egOrigin = key => { if (key.includes('://')) return key; const [h, p] = key.split(':'); return !p || p === '443' ? `https://${h}` : p === '80' ? `http://${h}` : `https://${h}:${p}`; };
function egSimData(ctx) {
  const now = ctx.now || Date.now(), name = ctx.agentName || (x => x), POL = 'allowed-egress';
  let groups = (ctx.groups || []).filter(g => g.ns && g.ns !== 'unknown' && g.hosts.length);
  if (!groups.length) groups = [{ ns: 'sim', hosts: [{ host: 'code.example:443', n: 14, agents: ['support'], last: now - 240000 }, { host: 'weather.example:443', n: 6, agents: ['analyst'], last: now - 900000 }] }];
  const namespaces = groups.map((g, gi) => {
    const agents = [...new Set(g.hosts.flatMap(h => h.agents.map(name)))].sort();
    const origins = [...new Set(g.hosts.map(h => egOrigin(h.host)))];
    const destinations = g.hosts.map(h => {
      const [host, port] = h.host.split(':');
      return { host, port: port && port !== '443' ? port : '', external: !/\.internal\.|\.svc\b/.test(host), allowed: h.n, blocked: 0, errors: 0, lastSeen: new Date(h.last).toISOString(), agents: h.agents.map(name).sort(), granted: true, grantedBy: [{ policy: POL, origin: egOrigin(h.host) }], grantedFor: [], canAllow: false, canDeny: true };
    });
    if (!gi) destinations.push(
      { host: 'blocked.example.sim', external: true, allowed: 0, blocked: 3, errors: 0, lastSeen: new Date(now - 500000).toISOString(), agents: agents.slice(0, 1), granted: false, grantedBy: [], canAllow: true, canDeny: false },
      { host: '203.0.113.7', external: true, allowed: 0, blocked: 2, errors: 0, lastSeen: new Date(now - 1300000).toISOString(), agents: agents.slice(0, 1), granted: false, grantedBy: [], canAllow: false, canDeny: false, note: 'An IP address cannot be granted: an EgressPolicy origin is a DNS name.' });
    destinations.sort((a, b) => (b.external - a.external) || (Date.parse(b.lastSeen) - Date.parse(a.lastSeen)));
    return { namespace: g.ns, editable: true, agents, policies: [{ name: POL, kind: 'EgressPolicy', resourceVersion: 'sample', origins, agents }], destinations };
  });
  const why = 'a system namespace is never changed from here';
  namespaces.push({ namespace: 'kube-system', editable: false, reason: why, agents: [], policies: [], destinations: [
    { host: 'registry.k8s.io', external: true, allowed: 4, blocked: 0, errors: 0, lastSeen: new Date(now - 3600000).toISOString(), agents: [], granted: false, grantedBy: [], canAllow: false, canDeny: false, note: `This namespace is not changed from here: ${why}.` }] });
  const first = namespaces[0], o = first.policies[0].origins, spec = l => ({ destinations: l.map(origin => ({ origin })) });
  const hist = [
    { id: 'rev-sample-2', time: new Date(now - 3 * 3600000).toISOString(), user: 'Sample Admin', namespace: first.namespace, policy: POL, action: 'update', summary: 'denied https://tracker.example.sim', existed: true, previous: spec([...o, 'https://tracker.example.sim']), applied: spec(o) },
    { id: 'rev-sample-1', time: new Date(now - 26 * 3600000).toISOString(), user: 'Sample Admin', namespace: first.namespace, policy: POL, action: 'update', summary: `allowed ${o[o.length - 1]}`, existed: true, previous: spec(o.slice(0, -1)), applied: spec([...o, 'https://tracker.example.sim']) }];
  return { sample: true, placeholder: 'https://no-egress.invalid', namespaces, hist, notes: [
    'An EgressPolicy is an allow list. Denying a host removes its origin from the list; there is no deny rule.',
    'A name that no policy grants does not resolve inside the sandbox and may leave no record, so a denied host can show no blocked count.'] };
}
const egYaml = (ns, policy, origins) => `apiVersion: api.kagent.dev/v1alpha3\nkind: EgressPolicy\nmetadata:\n  name: ${policy}\n  namespace: ${ns}\nspec:\n  destinations:\n${origins.map(x => `  - origin: ${x}`).join('\n')}\n`;
function egLocalDiff(a, b, from, to) {
  const lines = typeof FX === 'object' && FX.lineDiff ? FX.lineDiff(a, b).split('\n') : [...a.trimEnd().split('\n').map(l => '-' + l), ...b.trimEnd().split('\n').map(l => '+' + l)];
  return lines.some(l => l[0] !== ' ') ? `--- ${from}\n+++ ${to}\n${lines.join('\n')}\n` : '';
}
/* A preview worked out in the page, for Simulated only: the same shape as POST /api/egress/preview. */
function egSimPreview(n, policy, allow, deny) {
  const live = n.policies.find(p => p.name === policy)?.origins || [], ph = EG.data.placeholder;
  const gone = deny.map(egOrigin), removed = live.filter(x => gone.includes(x)), added = allow.map(egOrigin).filter(x => !live.includes(x));
  let next = [...live.filter(x => !gone.includes(x) && x !== ph), ...added];
  const warnings = [];
  if (!next.length) { next = [ph]; warnings.push(`Nothing is left to grant. The schema wants at least one destination and the app never deletes a policy, so the policy keeps the placeholder ${ph}, which resolves nowhere.`); }
  const liveYaml = egYaml(n.namespace, policy, live), yaml = egYaml(n.namespace, policy, next);
  const summary = [removed.length ? 'denied ' + removed.join(', ') : '', added.length ? 'allowed ' + added.join(', ') : ''].filter(Boolean).join('; ') || 'no change';
  return { namespace: n.namespace, policy, action: added.length || removed.length ? 'update' : 'none', changed: !!(added.length || removed.length), summary, added, removed, liveYaml, yaml,
    diff: egLocalDiff(liveYaml, yaml, `sample ${n.namespace}/${policy}`, `proposed ${n.namespace}/${policy}`), dryRun: { passed: true }, warnings, sample: true };
}

/* ---------- the model of one namespace ---------- */
const egPolicies = n => (n.policies || []).filter(p => !p.kind || p.kind === 'EgressPolicy');
function egPolicyOf(n) {
  const ps = egPolicies(n), k = egK(n.namespace);
  if (ps.some(p => p.name === EG.policy[k])) return EG.policy[k];
  return ps[0]?.name || '';
}
function egRows(n) {
  const rows = (n.destinations || []).map(d => ({ ...d, key: d.port ? `${d.host}:${d.port}` : d.host }));
  const covered = new Set(rows.flatMap(d => (d.grantedBy || []).map(g => g.policy + '\n' + g.origin)));
  // An origin of a policy that nothing used in this range still has to be deniable.
  for (const p of egPolicies(n)) for (const o of p.origins || []) {
    if (o === EG.data.placeholder || covered.has(p.name + '\n' + o)) continue;
    rows.push({ key: o, host: o, external: true, allowed: 0, blocked: 0, errors: 0, lastSeen: null, agents: p.agents || [], granted: true, grantedBy: [{ policy: p.name, origin: o }], canAllow: false, canDeny: !!n.editable, unused: true,
      note: n.editable ? 'Granted by the policy, with no connection recorded in this range.' : `This namespace is not changed from here: ${n.reason}.` });
  }
  for (const [key, v] of Object.entries(EG.pending[egK(n.namespace)] || {})) {
    if (v === 'allow' && !rows.some(r => r.key === key)) rows.push({ key, host: key, external: true, allowed: 0, blocked: 0, errors: 0, lastSeen: null, agents: [], granted: false, grantedBy: [], canAllow: true, canDeny: false, typed: true, note: 'Typed in here; no connection to it is recorded in this range.' });
  }
  return rows;
}
/* The newest change made from this page that took this host off the list, when no policy grants it now. */
function egDeniedHere(ns, r) {
  if (r.granted) return null;
  const host = o => { try { return new URL(o).hostname; } catch { return ''; } }, has = (spec, h) => (spec?.destinations || []).some(d => host(d.origin) === h);
  const h = r.key.includes('://') ? host(r.key) : r.host;
  return EG.hist.find(v => v.namespace === ns && has(v.previous, h) && !has(v.applied, h)) || null;
}
function egCounts(ns) {
  const v = Object.values(EG.pending[egK(ns)] || {});
  return { allow: v.filter(x => x === 'allow').length, deny: v.filter(x => x === 'deny').length };
}
function egSet(ns, key, want) {
  const k = egK(ns), n = EG.data?.namespaces.find(x => x.namespace === ns); if (!n || !n.editable) return;
  const row = egRows(n).find(r => r.key === key); if (!row) return;
  const p = EG.pending[k] ||= {}, policy = egPolicyOf(n);
  const mine = !row.granted || egPolicies(n).length < 2 || row.grantedBy.some(g => g.policy === policy);
  if (want === 'allow') { if (row.granted) delete p[key]; else if (p[key] === 'allow') delete p[key]; else if (row.canAllow) p[key] = 'allow'; }
  else if (!row.granted) delete p[key];
  else if (p[key] === 'deny') delete p[key];
  else if (row.canDeny && mine) p[key] = 'deny';
  egChanged(ns);
}
function egChanged(ns) { const k = egK(ns); delete EG.preview[k]; delete EG.msg[k]; egSave(); egRender(); }

/* ---------- actions ---------- */
async function egPreview(ns) {
  const k = egK(ns), n = EG.data?.namespaces.find(x => x.namespace === ns), p = EG.pending[k] || {}; if (!n || EG.busy[k]) return;
  const allow = Object.keys(p).filter(x => p[x] === 'allow'), deny = Object.keys(p).filter(x => p[x] === 'deny');
  if (!allow.length && !deny.length) return;
  const policy = egPolicyOf(n);
  delete EG.msg[k];
  if (EG.sim) { EG.preview[k] = { res: egSimPreview(n, policy || 'allowed-egress', allow, deny) }; return egRender(); }
  EG.busy[k] = 'preview'; egRender();
  try { EG.preview[k] = { res: await egPost('api/egress/preview', { namespace: ns, ...(egPolicies(n).length > 1 ? { policy } : {}), allow, deny }) }; }
  catch (e) { EG.preview[k] = { error: egWhy(e, 'preview') }; }
  EG.busy[k] = ''; egRender();
}
const egCanApply = ns => { const a = egAuth(), r = EG.preview[egK(ns)]?.res; return !EG.sim && a.signedIn && a.admin && !!r && r.changed && r.dryRun?.passed && !!r.previewToken && !EG.busy[egK(ns)]; };
async function egApply(ns) {
  const k = egK(ns); if (!egCanApply(ns)) return;
  const pv = EG.preview[k];
  EG.busy[k] = 'apply'; delete EG.msg[k]; egRender();
  try {
    const j = await egPost('api/egress/apply', { namespace: ns, previewToken: pv.res.previewToken });
    EG.msg[k] = { kind: 'ok', text: `Applied to EgressPolicy ${j.policy}: ${j.summary}. Revision ${j.revision?.id || ''} is in History below, where it can be reverted.${j.note ? ' ' + j.note : ''}` };
    delete EG.pending[k]; delete EG.preview[k]; egSave();
  } catch (e) {
    EG.msg[k] = { kind: 'bad', text: egWhy(e, 'apply') };
    // The token is spent or refused either way: Apply stays off until the next preview.
    if (e.status === 409 || e.status === 403 || e.status === 422) pv.res = { ...pv.res, previewToken: '', stale: true };
  }
  EG.busy[k] = ''; egRender();
  await egLoad(true); setTimeout(() => egLoad(true), 2500);
}
const egSpecYaml = (ns, rev, spec) => egYaml(ns, rev.policy, (spec?.destinations || []).map(d => d.origin));
async function egRevert(ns, id, confirm) {
  const k = egK(ns), rev = EG.hist.find(r => r.id === id && r.namespace === ns); if (!rev) return;
  const cur = EG.revert[k];
  if (cur?.busy) return;
  if (EG.sim) {
    const liveYaml = egSpecYaml(ns, rev, rev.applied), yaml = egSpecYaml(ns, rev, rev.previous);
    EG.revert[k] = { id, view: { policy: rev.policy, summary: `reverted ${rev.id}`, liveYaml, yaml, diff: egLocalDiff(liveYaml, yaml, `sample ${ns}/${rev.policy}`, `as it was before ${rev.id}`), dryRun: { passed: true }, sample: true } };
    return egRender();
  }
  EG.revert[k] = { id, busy: confirm ? 'apply' : 'preview', view: confirm ? cur?.view : null }; delete EG.msg[k]; egRender();
  try {
    const j = await egPost('api/egress/revert', { namespace: ns, revision: id, preview: !confirm });
    if (confirm) { delete EG.revert[k]; EG.msg[k] = { kind: 'ok', text: `Reverted EgressPolicy ${j.policy} to what it was before ${id}: ${String(j.summary || '').replace(/^reverted [^:]+:\s*/, '') || 'restored'}.${j.note ? ' ' + j.note : ''}` }; delete EG.preview[k]; }
    else EG.revert[k] = { id, view: j };
  } catch (e) { EG.revert[k] = { id, error: egWhy(e, 'revert'), view: confirm && e.status !== 409 ? cur?.view : null }; }
  egRender();
  if (confirm) { await egLoad(true); setTimeout(() => egLoad(true), 2500); }
}
function egAddHost(ns) {
  const k = egK(ns), n = EG.data?.namespaces.find(x => x.namespace === ns); if (!n?.editable) return;
  const key = (EG.typed[k] || '').trim().toLowerCase().replace(/\/+$/, '');
  if (!key) return;
  if (/\s/.test(key) || key.length > 270) { EG.msg[k] = { kind: 'bad', text: 'Type one host, such as api.example.com or https://api.example.com:8443.' }; return egRender(); }
  const row = egRows(n).find(r => r.key === key || egOrigin(r.key) === egOrigin(key));
  if (row?.granted) { EG.msg[k] = { kind: 'bad', text: `${key} is already allowed by ${row.grantedBy.map(g => g.policy).join(', ')}.` }; return egRender(); }
  (EG.pending[k] ||= {})[row ? row.key : key] = 'allow'; EG.typed[k] = '';
  egChanged(ns);
}

/* ---------- drawing ---------- */
const egBtn = (act, label, o = {}) => `<button type="button" class="fx-btn ${o.cls || ''}" data-eg="${act}" data-egk="${egE([act, o.ns, o.key, o.v].filter(x => x != null).join('|'))}"${o.ns != null ? ` data-ns="${egE(o.ns)}"` : ''}${o.key != null ? ` data-key="${egE(o.key)}"` : ''}${o.v != null ? ` data-v="${egE(o.v)}"` : ''}${o.pressed != null ? ` aria-pressed="${!!o.pressed}"` : ''}${o.expanded != null ? ` aria-expanded="${!!o.expanded}"` : ''}${o.disabled ? ' disabled' : ''}${o.title ? ` title="${egE(o.title)}"` : ''}${o.label ? ` aria-label="${egE(o.label)}"` : ''}>${label}</button>`;
const egChip = (t, kind = '') => `<span class="fx-chip ${kind}">${t}</span>`;
function egDiff(diff, key) {
  if (!diff) return '<p class="fx-note">No difference.</p>';
  const cls = l => l.startsWith('+++') || l.startsWith('---') ? 'h' : l.startsWith('@@') ? 'at' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : '';
  return `<pre class="eg-diff" data-egs="${egE(key)}" tabindex="0" aria-label="Difference against the live policy">${diff.replace(/\n$/, '').split('\n').map(l => `<span class="${cls(l)}">${egE(l) || ' '}</span>`).join('\n')}</pre>`;
}
function egDisclose(key, label, body) {
  const on = !!EG.open[key];
  return `<div class="eg-more">${egBtn('open', `<span class="eg-caret" aria-hidden="true">${on ? '▾' : '▸'}</span> ${label}`, { key, expanded: on, cls: 'eg-link' })}${on ? body() : ''}</div>`;
}
/* Who may write, in the words the Add gateway form uses. Empty for an admin. */
function egWho(what) {
  const a = egAuth();
  if (EG.sim) return '';
  if (!a.configured) return `Sign-in is not set up on this server (connect-auth.sh), so nothing can be ${what === 'revert' ? 'reverted' : 'applied'} from here. The YAML below can be applied with kubectl.`;
  if (!a.signedIn) return `${egSignIn(`Sign in to ${what}`)}. Listing and previewing need no sign-in.`;
  if (!a.admin) return `Signed in as ${egE(a.name)}. This account may not change egress policies: that needs the Keycloak role ${egRole()}.`;
  return '';
}
function egApplyCtl(n) {
  const ns = n.namespace, k = egK(ns), r = EG.preview[k]?.res;
  if (EG.sim) return `<span class="eg-who" data-egsimnote>Simulated: nothing is written. Switch to Live to apply a change.</span>`;
  const who = egWho('apply'), a = egAuth();
  const hint = who || (!r ? 'Preview the change before applying it.' : r.stale ? 'Preview again before applying.' : !r.changed ? 'There is nothing to apply.' : !r.dryRun?.passed ? 'The dry run failed, so this cannot be applied.' : `Writes EgressPolicy ${egE(r.policy)} in ${egE(ns)} as ${egE(a.name)}.`);
  return `${egBtn('apply', EG.busy[k] === 'apply' ? 'Applying…' : 'Apply', { ns, cls: 'primary', disabled: !egCanApply(ns) })}<span class="eg-who">${hint}</span>`;
}
function egPreviewPanel(n) {
  const ns = n.namespace, k = egK(ns), pv = EG.preview[k]; if (!pv) return '';
  if (pv.error) return `<div class="eg-preview" data-egpreview="${egE(ns)}"><p class="fx-banner bad" role="alert">${egE(pv.error)}</p></div>`;
  const r = pv.res, verb = r.action === 'create' ? 'create' : r.action === 'none' ? 'no change to' : 'update';
  const dry = !r.changed ? egChip('nothing to change') : r.sample ? egChip('Dry run: not sent in Simulated', 'warn') : r.dryRun?.passed ? egChip('Dry run passed', 'ok') : egChip('Dry run failed', 'bad');
  return `<div class="eg-preview" data-egpreview="${egE(ns)}">
    <div class="eg-row"><b>Preview: ${verb} EgressPolicy ${egE(r.policy)}</b><span data-egdry="${r.sample ? 'sample' : !r.changed ? 'none' : r.dryRun?.passed ? 'passed' : 'failed'}">${dry}</span></div>
    <p class="eg-sum">${egE(egSentence(r.summary))}${r.action === 'create' ? ` The namespace has no EgressPolicy yet, so ${egE(r.policy)} would be created.` : ''}</p>
    ${(r.warnings || []).length ? `<ul class="eg-warn">${r.warnings.map(w => `<li>${egE(w)}</li>`).join('')}</ul>` : ''}
    ${r.changed && !r.sample && !r.dryRun?.passed ? `<p class="fx-banner bad" role="alert">The API server refused the dry run: ${egE(r.dryRun?.error || 'no reason given')}</p>` : ''}
    ${r.changed && !r.sample && r.dryRun?.passed ? `<p class="fx-note">The API server accepted this object with dryRun=All. Nothing has been written.</p>` : ''}
    ${r.changed ? egDiff(r.diff, 'diff:' + k) : ''}
    ${egDisclose('yaml:' + k, 'Full YAML after the change', () => `<pre class="fx-pre" data-egs="yaml:${egE(k)}">${egE(r.yaml)}</pre>`)}
    <div class="eg-row eg-applyrow">${egApplyCtl(n)}</div></div>`;
}
function egHistory(n) {
  const ns = n.namespace, k = egK(ns), revs = EG.hist.filter(r => r.namespace === ns), rv = EG.revert[k], a = egAuth();
  const may = EG.sim || (a.signedIn && a.admin), who = egWho('revert');
  const body = () => {
    if (EG.histError && !revs.length) return `<p class="fx-note">The history could not be read: ${egE(EG.histError)}.</p>`;
    if (!revs.length) return '<p class="fx-note">No change has been applied from this page in this namespace.</p>';
    const row = r => {
      const mine = rv?.id === r.id, v = mine && rv.view;
      const panel = !mine ? '' : `<tr class="eg-revrow"><td colspan="5">${rv.error ? `<p class="fx-banner bad" role="alert">${egE(rv.error)}</p>` : ''}${v ? `<div class="eg-preview" data-egrevert="${egE(r.id)}">
          <div class="eg-row"><b>Revert ${egE(r.policy)} to what it was before this change</b>${v.sample ? egChip('Dry run: not sent in Simulated', 'warn') : v.dryRun?.passed ? egChip('Dry run passed', 'ok') : egChip('Dry run failed', 'bad')}</div>
          ${v.note ? `<ul class="eg-warn"><li>${egE(v.note)}</li></ul>` : ''}${!v.sample && v.dryRun && !v.dryRun.passed ? `<p class="fx-banner bad" role="alert">The API server refused the dry run: ${egE(v.dryRun.error || 'no reason given')}</p>` : ''}
          ${egDiff(v.diff, 'rdiff:' + k)}
          <div class="eg-row eg-applyrow">${v.sample ? '<span class="eg-who" data-egsimnote>Simulated: nothing is written. Switch to Live to revert a change.</span>' : egBtn('revertgo', rv.busy === 'apply' ? 'Reverting…' : 'Confirm revert', { ns, key: r.id, cls: 'primary', disabled: !!rv.busy || !v.dryRun?.passed })}${egBtn('revertno', v.sample ? 'Close' : 'Cancel', { ns, disabled: !!rv.busy })}</div></div>` : rv.busy ? '<p class="fx-note">Reading what a revert would change…</p>' : egBtn('revertno', 'Close', { ns })}</td></tr>`;
      return `<tr data-egrev="${egE(r.id)}"><td data-th="Time">${egWhen(r.time)}</td><td data-th="User">${egE(r.user || 'unknown')}</td><td data-th="Policy">${egE(r.policy)}</td><td data-th="Change">${egE(r.summary)}${r.action === 'create' ? ' (created the policy)' : ''}</td>
        <td data-th="">${egBtn('revert', 'Revert to previous', { ns, key: r.id, disabled: !may || !!rv?.busy, title: may ? `Put ${r.policy} back to what it was before this change. A preview is shown first.` : 'Needs a signed-in admin.' })}</td></tr>${panel}`;
    };
    return `${who ? `<p class="fx-note eg-who">${who}</p>` : ''}<div class="fx-scroll eg-scroll" data-egs="hist:${egE(k)}"><table class="fx-t eg-t eg-hist"><thead><tr><th scope="col">Time</th><th scope="col">User</th><th scope="col">Policy</th><th scope="col">Change</th><th scope="col"><span class="sr-only">Revert</span></th></tr></thead><tbody>${revs.map(row).join('')}</tbody></table></div>`;
  };
  return `<div class="eg-history" data-eghistory="${egE(ns)}">${egDisclose('hist:' + k, `History (${revs.length})`, body)}</div>`;
}
function egNamespace(n) {
  const ns = n.namespace, k = egK(ns), rows = egRows(n), pend = EG.pending[k] || {}, c = egCounts(ns), ps = egPolicies(n), policy = egPolicyOf(n), busy = EG.busy[k];
  const notes = [], mark = t => { if (!t) return ''; let i = notes.indexOf(t); if (i < 0) i = notes.push(t) - 1; return `<sup class="eg-fn" title="${egE(t)}">${i + 1}</sup>`; };
  const line = r0 => {
    let r = r0;
    const p = pend[r.key], by = [...new Set((r.grantedBy || []).map(g => g.policy))];
    const mine = !r.granted || ps.length < 2 || by.includes(policy);
    const gone = r.allowed > 0 && egDeniedHere(ns, r);
    if (gone) r = { ...r, note: `Taken off ${gone.policy} from this page on ${egWhen(gone.time)} by ${gone.user || 'unknown'}. The allowed count is from before that.` };
    const stateText = r.granted ? 'Allowed by ' + by.join(', ') : r.allowed > 0 && !gone ? 'Reached without a policy' : 'Not allowed';
    const state = '<span class="fx-chip ' + (r.granted ? 'ok' : r.allowed > 0 && !gone ? '' : 'bad') + '" title="' + egE(stateText) + '">' + (r.granted ? 'Allowed' : r.allowed > 0 && !gone ? 'No policy' : 'Blocked') + '</span>';
    const allowOn = p ? p === 'allow' : r.granted, denyOn = p ? p === 'deny' : !r.granted && (!(r.allowed > 0) || !!gone);
    const why = !n.editable ? `Read only: ${n.reason}.` : r.note || '';
    const noAllow = !n.editable || (!r.granted && !r.canAllow), noDeny = !n.editable || (r.granted ? !r.canDeny || !mine : false);
    const denyWhy = r.granted && r.canDeny && !mine ? `Granted by ${by.join(', ')}. Choose that policy above to deny it.` : r.granted ? why : !r.granted && r.allowed > 0 ? why : '';
    const seg = `<span class="fx-seg eg-seg" role="group" aria-label="Egress to ${egE(r.key)}">${egBtn('set', 'Allow', { ns, key: r.key, v: 'allow', pressed: allowOn, cls: allowOn ? 'on allow' : '', disabled: noAllow, title: noAllow ? why : r.granted ? 'Allowed now' : 'Add this host to the policy' })}${egBtn('set', 'Deny', { ns, key: r.key, v: 'deny', pressed: denyOn, cls: denyOn ? 'on deny' : '', disabled: noDeny || (!r.granted && !p), title: noDeny ? denyWhy : r.granted ? 'Remove this host from the policy' : denyWhy || 'Not allowed now' })}</span>`;
    return `<tr data-eghost="${egE(r.key)}" class="${p ? 'eg-pending' : ''}"><td data-th="Destination"><b>${egE(r.key)}</b>${r.external ? '' : ' <small class="eg-in">in cluster</small>'}</td><td data-th="Allowed" class="eg-num">${r.allowed.toLocaleString('en-GB')}${r.errors ? ` <small title="Let out, then failed upstream">(${r.errors} failed)</small>` : ''}</td><td data-th="Blocked" class="eg-num${r.blocked ? ' eg-bad' : ''}">${r.blocked.toLocaleString('en-GB')}</td><td data-th="Agents">${(r.agents || []).length > 3 ? '<span class="eg-agent" title="' + egE(r.agents.join(', ')) + '">' + egE(r.agents[0]) + ' +' + (r.agents.length - 1) + '</span>' : (r.agents || []).map(a => '<span class="eg-agent">' + egE(a) + '</span>').join('') || '<span class="eg-none">none recorded</span>'}</td><td data-th="Last seen">${egWhen(r.lastSeen).split(', ').map((t, i, all) => '<span class="fx-keep">' + egE(t + (i < all.length - 1 ? ',' : '')) + '</span>').join(' ')}</td>
      <td data-th="State" data-egstate title="${egE(stateText)}"><div class="eg-state"><div class="eg-state-top">${state}${mark(r.note)}${p ? ` ${egChip(p === 'allow' ? 'to allow' : 'to deny', 'warn')}` : ''}</div>${r.granted && by.length ? `<small class="eg-detail">${egE(by[0])}${by.length > 1 ? ' +' + (by.length - 1) : ''}</small>` : ''}</div></td><td data-th="Change">${seg}</td></tr>`;
  };
  const table = rows.length ? `<div class="fx-scroll eg-scroll" data-egs="t:${egE(k)}"><table class="fx-t eg-t"><thead><tr>${['Destination', 'Allowed', 'Blocked', 'Agents', 'Last seen', 'State', 'Change'].map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.map(line).join('')}</tbody></table></div>` : '<p class="fx-empty">No egress connection, allowed or blocked, is recorded for this namespace in this range, and it has no EgressPolicy.</p>';
  const pols = ps.length ? ps.map(p => `<b>${egE(p.name)}</b> grants ${(p.origins || []).map(o => `<code>${egE(o)}</code>`).join(', ') || 'nothing'}${(p.agents || []).length ? `, used by ${p.agents.map(egE).join(', ')}` : ', named by no Agent, so it applies to no sandbox'}`).join('; ') + '.' : n.editable ? 'No EgressPolicy yet. Allowing a host creates <b>allowed-egress</b>; an Agent has to name it in spec.egressPolicyRefs before it applies.' : 'No EgressPolicy.';
  const other = (n.policies || []).filter(p => p.kind && p.kind !== 'EgressPolicy');
  const pending = c.allow + c.deny ? [c.allow ? `${c.allow} to allow` : '', c.deny ? `${c.deny} to deny` : ''].filter(Boolean).join(', ') : 'No pending change';
  const msg = EG.msg[k];
  return `<section class="eg-ns" data-egns="${egE(ns)}" aria-label="Egress for namespace ${egE(ns)}">
    <div class="eg-row eg-head"><h3>${egE(ns)}</h3>${egChip(egN((n.agents || []).length, 'agent'))}${n.editable ? '' : egChip('read only', 'warn')}</div>
    ${n.editable ? '' : `<p class="fx-note" data-egreadonly>Read only: ${egE(n.reason || 'this namespace is not changed from here')}.</p>`}
    <p class="fx-note eg-pols">${pols}${other.length ? ` Also ${other.map(p => `${egE(p.kind)} ${egE(p.name)}`).join(', ')}, which this page does not change.` : ''}</p>
    ${ps.length > 1 && n.editable ? `<label class="fx-field eg-field">Policy to change<select data-egset="policy" data-ns="${egE(ns)}" data-egk="policy|${egE(ns)}">${ps.map(p => `<option value="${egE(p.name)}"${p.name === policy ? ' selected' : ''}>${egE(p.name)}</option>`).join('')}</select></label>` : ''}
    ${table}
    ${notes.length ? `<ol class="eg-notes">${notes.map(t => `<li>${egE(t)}</li>`).join('')}</ol>` : ''}
    ${n.editable ? `<div class="eg-row eg-add"><label class="fx-field eg-field">Allow another host<input type="text" data-egset="host" data-ns="${egE(ns)}" data-egk="host|${egE(ns)}" value="${egE(EG.typed[k] || '')}" placeholder="api.example.com" spellcheck="false" autocomplete="off" autocapitalize="none" maxlength="270"></label>${egBtn('addhost', 'Add to allow', { ns })}</div>
    <div class="eg-row eg-bar"><b class="eg-count${c.allow + c.deny ? ' on' : ''}" data-egpending role="status">${pending}</b>${egBtn('preview', busy === 'preview' ? 'Previewing…' : 'Preview', { ns, cls: 'primary', disabled: !(c.allow + c.deny) || !!busy })}${c.allow + c.deny ? egBtn('clear', 'Clear', { ns, disabled: !!busy }) : ''}${EG.preview[k]?.res ? '' : egApplyCtl(n)}</div>` : ''}
    ${msg ? `<p class="fx-banner eg-msg ${msg.kind === 'ok' ? 'ok' : 'bad'}" role="${msg.kind === 'ok' ? 'status' : 'alert'}" data-egmsg="${msg.kind}">${egE(msg.text)}</p>` : ''}
    ${egPreviewPanel(n)}
    ${egHistory(n)}</section>`;
}
function egHtml() {
  const ctx = EG.ctx || {};
  if (EG.frozen) return '<p class="fx-empty">A frozen snapshot is read only: allowing and denying egress is offered in Live.</p>';
  if (EG.sim) { EG.data = egSimData(ctx); EG.hist = EG.data.hist; }
  const d = EG.data;
  if (!d) return EG.error ? `<p class="fx-empty" role="alert">${egE(EG.error)} ${egBtn('reload', 'Try again')}</p>` : '<p class="fx-empty" role="status">Loading egress policies and destinations…</p>';
  const all = d.namespaces || [];
  if (EG.ns && !all.some(n => n.namespace === EG.ns)) EG.ns = '';
  const shown = EG.ns ? all.filter(n => n.namespace === EG.ns) : all;
  const pendingNs = all.filter(n => { const c = egCounts(n.namespace); return c.allow + c.deny; }).length;
  return `${EG.sim ? '<p class="fx-banner eg-sim" data-egsim>Simulated: sample destinations and a sample policy. The toggles and the preview work, and nothing is written.</p>' : ''}
    ${EG.error ? `<p class="fx-banner bad" role="alert">${egE(EG.error)} Showing the last answer.</p>` : ''}
    <div class="fx-controls eg-top">${all.length > 1 ? `<label class="fx-field">Namespace<select data-egset="ns" data-egk="ns">${[['', `All ${all.length} namespaces`], ...all.map(n => [n.namespace, n.namespace + (n.editable ? '' : ' (read only)')])].map(([v, t]) => `<option value="${egE(v)}"${v === EG.ns ? ' selected' : ''}>${egE(t)}</option>`).join('')}</select></label>` : ''}
      ${EG.sim ? '' : egBtn('reload', EG.loading ? 'Reading…' : 'Refresh', { disabled: !!EG.loading })}${pendingNs > 1 || (pendingNs && EG.ns) ? `<span class="eg-who">${egN(pendingNs, 'namespace')} with a pending change. Each namespace is previewed and applied on its own.</span>` : ''}</div>
    <p class="fx-note">Allow adds a host to the namespace’s EgressPolicy and Deny removes it. A policy is an allow list, so there is no deny rule: a host is denied by not being on the list.</p>
    ${shown.map(egNamespace).join('') || '<p class="fx-empty">No namespace with a kagent Agent is in view.</p>'}
    ${(d.notes || []).length ? `<ul class="eg-foot">${d.notes.map(t => `<li>${egE(t)}</li>`).join('')}</ul>` : ''}`;
}
/* Focus and the scroll position of each scrolling part, read before the HTML is replaced and put back after. */
function egKeep() {
  const r = document.getElementById('egroot'); if (!r) return null;
  const a = document.activeElement, on = a && r.contains(a) && a.dataset.egk;
  return { focus: on || '', at: on && a.tagName === 'INPUT' ? a.selectionStart : null, scroll: [...r.querySelectorAll('[data-egs]')].map(e => [e.dataset.egs, e.scrollTop, e.scrollLeft]) };
}
function egPut(k) {
  const r = document.getElementById('egroot'); if (!r || !k) return;
  const find = (attr, v) => [...r.querySelectorAll(`[${attr}]`)].find(e => e.getAttribute(attr) === v);
  for (const [key, top, left] of k.scroll) { const e = find('data-egs', key); if (e) { e.scrollTop = top; e.scrollLeft = left; } }
  if (k.focus && !r.contains(document.activeElement)) {
    const e = find('data-egk', k.focus);
    if (e && !e.disabled) { e.focus({ preventScroll: true }); if (k.at != null) try { e.setSelectionRange(k.at, k.at); } catch { /* not a text field */ } }
  }
}
function egRender() {
  const r = document.getElementById('egroot'); if (!r) return;
  const k = egKeep(); r.innerHTML = egHtml(); egPut(k);
}
/* Called by factory.js each time it paints the Egress builder tab.
   ctx: { sim, frozen, range, now, groups (FX.destinations of the simulated records), agentName(id), ns (namespace of the agent in context) } */
function egressEditorHtml(ctx) {
  const sim = !!ctx.sim, range = ctx.range || '24h';
  if (sim !== EG.sim || range !== EG.range || !!ctx.frozen !== EG.frozen) { EG.sim = sim; EG.frozen = !!ctx.frozen; EG.range = range; EG.data = null; EG.error = ''; EG.loadedAt = 0; EG.hist = []; }
  if (ctx.ns && ctx.ns !== EG.ctx?.ns) EG.ns = ctx.ns;
  EG.ctx = ctx;
  const keep = egKeep();
  queueMicrotask(() => { egPut(keep); egressEditorRefresh(); });
  return `<div id="egroot">${egHtml()}</div>`;
}
/* Reads the report again when it is older than 15 seconds (always with force), and keeps it fresh while the tab is on screen. */
function egressEditorRefresh(force) {
  if (EG.sim || EG.frozen) return;
  if (!EG.timer) egTick();
  return egLoad(force);
}

/* ---------- events: capture phase, because the drawer stops clicks from reaching the document ---------- */
document.addEventListener('click', e => {
  const t = e.target.closest?.('#egroot [data-eg]'); if (!t || t.disabled) return;
  e.preventDefault();
  const { eg, ns, key, v } = t.dataset;
  if (eg === 'set') return egSet(ns, key, v);
  if (eg === 'preview') return egPreview(ns);
  if (eg === 'apply') return egApply(ns);
  if (eg === 'clear') { delete EG.pending[egK(ns)]; return egChanged(ns); }
  if (eg === 'addhost') return egAddHost(ns);
  if (eg === 'open') { EG.open[key] = !EG.open[key]; return egRender(); }
  if (eg === 'reload') { egRender(); return egressEditorRefresh(true); }
  if (eg === 'revert') return egRevert(ns, key, false);
  if (eg === 'revertgo') return egRevert(ns, key, true);
  if (eg === 'revertno') { delete EG.revert[egK(ns)]; return egRender(); }
}, true);
document.addEventListener('change', e => {
  const t = e.target, k = t.closest?.('#egroot') && t.dataset?.egset; if (!k) return;
  if (k === 'ns') { EG.ns = t.value; egSave(); return egRender(); }
  if (k === 'policy') {
    const ns = t.dataset.ns, key = egK(ns), n = EG.data?.namespaces.find(x => x.namespace === ns);
    EG.policy[key] = t.value;
    // A deny belongs to the policy that grants the host.
    const p = EG.pending[key] || {}, rows = n ? egRows(n) : [];
    for (const h of Object.keys(p)) if (p[h] === 'deny' && !rows.find(r => r.key === h)?.grantedBy.some(g => g.policy === t.value)) delete p[h];
    return egChanged(ns);
  }
}, true);
document.addEventListener('input', e => { const t = e.target; if (t.dataset?.egset === 'host' && t.closest('#egroot')) EG.typed[egK(t.dataset.ns)] = t.value; }, true);
document.addEventListener('keydown', e => { const t = e.target; if (e.key === 'Enter' && t.dataset?.egset === 'host' && t.closest('#egroot')) { e.preventDefault(); e.stopPropagation(); egAddHost(t.dataset.ns); } }, true);
