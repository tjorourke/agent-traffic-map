/* Sign-in, and adding, changing and removing external gateways.
   Reads are open. A write needs a session from Keycloak whose account holds the role
   named by AUTH_ADMIN_ROLE, and carries the session's CSRF token. The admin token of a gateway is
   write-only: it is typed here, sent once, and never comes back from the server. */
let AUTH = { configured: false, signedIn: false, name: '', admin: false, csrf: '' };
const GWA = { list: null, error: '', form: null, busy: false, note: '' };

async function loadAuth() {
  try { const r = await fetch('api/auth/me', { cache: 'no-store' }); if (r.ok) AUTH = await r.json(); } catch { /* stays signed out */ }
  paintAuth();
  window.onAuth?.();
}
/* The role that makes an account an admin here: AUTH_ADMIN_ROLE on the server. */
const adminRole = () => AUTH.adminRole || 'agent-flow-ui-admin';
/* Why this visitor may not do what only an admin may, as HTML; empty for an admin. */
function adminWhy(what) {
  if (!AUTH.configured) return `Sign-in is not set up on this server (connect-auth.sh), so nobody can ${what} from here.`;
  if (!AUTH.signedIn) return `<a href="auth/login?return=${encodeURIComponent(here())}" data-admin-signin>Sign in</a> as an admin to ${what}.`;
  return AUTH.admin ? '' : `Signed in as ${esc(AUTH.name)}. This account may not ${what}: that needs the Keycloak role ${esc(adminRole())}.`;
}
/* Signing in sends the browser to the identity provider. When that host does not answer from this device
   (it can sit on another network path than this app), the browser would wait on it with the page frozen
   behind, so it is asked first, and a provider that stays silent is reported here instead. */
const SIGNIN = { busy: false, note: '' };
const SIGNIN_WAIT = 6000;
const issuerHost = () => { try { return new URL(AUTH.issuer).host; } catch { return 'the identity provider'; } };
const issuerAnswers = () => !AUTH.issuer ? Promise.resolve(true)
  : fetch(AUTH.issuer + '/.well-known/openid-configuration', { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(SIGNIN_WAIT) }).then(() => true, () => false);
async function startSignIn(href) {
  if (SIGNIN.busy) return;
  SIGNIN.busy = true; SIGNIN.note = ''; paintAuth();
  const ok = await issuerAnswers();
  if (ok) { location.assign(href); return; }
  SIGNIN.busy = false;
  SIGNIN.note = `Sign-in did not start: ${issuerHost()} gave no answer from this device within ${SIGNIN_WAIT / 1000} seconds. Check that this device can reach it, then try again. Everything here still works without signing in.`;
  paintAuth();
}
// Coming back with the browser's Back button shows the page as it was left: not still "opening".
addEventListener('pageshow', e => { if (e.persisted && SIGNIN.busy) { SIGNIN.busy = false; paintAuth(); } });
const here = () => location.pathname + location.search + location.hash;
const initials = n => (n.match(/\b[\p{L}\p{N}]/gu) || ['?']).slice(0, 2).join('').toUpperCase();
/* The header's sign-in state. */
function authChip() {
  if (!AUTH.configured) return '';
  if (!AUTH.signedIn) return `<a class="pill glass authchip${SIGNIN.busy ? ' busy' : ''}" id="auth" href="auth/login?return=${encodeURIComponent(here())}" ${SIGNIN.busy ? 'aria-busy="true"' : ''} title="Sign in through Keycloak to add or change gateways and egress policies">${ic('shield', 'width:14px;height:14px')}${SIGNIN.busy ? 'Opening sign-in…' : 'Sign in'}</a>${SIGNIN.note ? `<div id="authnote" class="authmenu authnote" role="alert"><div>${esc(SIGNIN.note)}</div><button type="button" data-signin-retry>Try again</button><button type="button" data-signin-dismiss>Close</button></div>` : ''}`;
  const first = AUTH.name.split(/[\s@]/)[0], role = AUTH.admin ? 'admin: may change gateways and egress policies' : 'read only';
  // The chip is a menu button. On a narrow screen only the avatar shows; the name, the role and Sign out are in the menu.
  return `<button type="button" class="pill glass authchip on" id="auth" data-authmenu aria-haspopup="menu" aria-expanded="false" aria-label="Signed in as ${esc(AUTH.name)}, ${role}. Account menu" title="Signed in as ${esc(AUTH.name)}"><i class="avatar" aria-hidden="true">${esc(initials(AUTH.name))}</i><span class="who"><b>${esc(first.length > 10 ? first.slice(0, 9) + '…' : first)}</b></span><span class="role">${AUTH.admin ? badge('admin', 'var(--ok)') : badge('read only')}</span></button>
    <div id="authmenu" class="authmenu" role="menu" aria-label="Account" hidden><div class="who"><b>${esc(AUTH.name)}</b><small>${esc(role)}</small></div>${typeof phoneMenuItem === 'function' ? phoneMenuItem() : ''}<button type="button" role="menuitem" data-signout>Sign out</button></div>`;
}
function authMenu(open) {
  const m = document.getElementById('authmenu'), b = document.getElementById('auth'); if (!m || !b) return;
  m.hidden = !open; b.setAttribute('aria-expanded', !!open);
  if (open) m.querySelector('[data-signout]').focus({ preventScroll: true });
}
function paintAuth() {
  const slot = document.getElementById('authslot');
  // Redrawing the chip closes its menu, so a QR code that was showing is dropped with it.
  if (typeof PHONE === 'object') { PHONE.open = false; PHONE.data = null; }
  if (slot) slot.innerHTML = authChip();
  drawGateways();
  if (typeof loadApprovals === 'function') loadApprovals(true);
}
async function signOut() {
  const r = await fetch('auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': AUTH.csrf }, body: '{}' }).catch(() => null);
  if (!r) return loadAuth();
  const j = await r.json().catch(() => ({}));
  // Keycloak ends its own session too, then sends the browser back here.
  if (r.ok && j.logoutUrl) location.href = j.logoutUrl; else loadAuth();
}

/* ---------- the registry ---------- */
async function loadGateways() {
  try {
    const r = await fetch('api/gateways', { cache: 'no-store' }), j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    GWA.list = j; GWA.error = '';
  } catch (e) { GWA.list = GWA.list || []; GWA.error = e.message; }
  drawGateways();
}
const write = async (method, path, body) => {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': AUTH.csrf }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { await loadAuth(); throw new Error('Your sign-in has ended. Sign in again.'); }
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const words = s => s.split(/[\s,]+/).map(x => x.trim()).filter(Boolean);
const formBody = f => ({ name: f.name.trim(), trafficUrls: words(f.traffic), listeners: words(f.listeners), keys: words(f.keys), adminUrl: f.adminUrl.trim(), adminToken: f.token, uiUrl: (f.uiUrl || '').trim() });
/* What a test covered: a change to either invalidates it. */
const tested = f => f.test && f.test.ok && f.test.for === f.adminUrl.trim() + '\n' + f.token;

function gatewayForm() {
  const f = GWA.form, edit = !!f.editing, t = f.test;
  const field = (k, label, hint, attrs = '') => `<label class="gwf"><span>${label}</span><input data-gwf="${k}" value="${esc(f[k])}" spellcheck="false" autocomplete="off" ${attrs}><small>${hint}</small></label>`;
  const result = !t ? '' : t.ok
    ? `<div class="gwtest ok" role="status">Connected${t.version ? `, agentgateway ${esc(t.version)}` : ''}. ${plural(t.listeners.length, 'listener')}: ${t.listeners.map(l => `${esc(l.name || '(unnamed)')} :${esc(l.port)} (${plural(l.routes, 'route')})`).join(', ') || 'none'}.${tested(f) ? '' : ' The admin URL or token has changed since: test again.'}</div>`
    : `<div class="gwtest bad" role="alert">Not connected: ${esc(t.error)}.</div>`;
  return `<form class="tile gwform" id="gwform" novalidate>
    <div class="row sp"><b>${edit ? `Change ${esc(f.name)}` : 'Add gateway'}</b><button type="button" class="opt" data-gw="cancel" style="padding:4px 10px"><span>Cancel</span></button></div>
    ${edit ? '' : field('name', 'Name', 'Lower-case letters, digits and hyphens. It cannot be changed later.', 'placeholder="edge-gateway" maxlength="50"')}
    <label class="gwf"><span>Traffic URLs</span><textarea data-gwf="traffic" rows="3" spellcheck="false" >${esc(f.traffic)}</textarea><small>Every address agents reach it on, one a line. A call to any other address for a model or MCP server is drawn as a bypass.</small></label>
    ${field('listeners', 'Listeners', 'Names of the listeners that carry this cluster’s traffic, separated by commas. Empty means all of them.', '')}
    ${field('keys', 'API key names', 'Model calls made with any other key are left out. Empty means all of them.', '')}
    ${field('adminUrl', 'Admin URL', 'Where this server reads the gateway: the read-only admin proxy (admin-proxy.sh), or its admin API.', ' inputmode="url"')}
    ${field('uiUrl', 'Gateway UI address', 'Optional. The gateway’s own web UI, for the Open in agentgateway UI link on its card. Only a link: this server never calls it. Not the admin port.', ' inputmode="url"')}
    <label class="gwf"><span>Admin token</span><input data-gwf="token" type="password" value="${esc(f.token)}" autocomplete="new-password" placeholder="${edit && f.hasToken ? 'stored; leave empty to keep it' : 'bearer token for the admin URL'}"><small>Write-only. It is kept in a Secret in the cluster and is never shown here again.</small></label>
    ${result}${GWA.note ? `<div class="gwtest bad" role="alert">${esc(GWA.note)}</div>` : ''}
    <div class="row" style="gap:8px;margin-top:10px"><button type="button" class="opt" data-gw="test" ${GWA.busy ? 'disabled' : ''} style="padding:7px 12px"><span>${GWA.busy === 'test' ? 'Testing…' : 'Test connection'}</span></button>
      <button type="submit" class="opt primary" data-gw="save" ${tested(f) && !GWA.busy ? '' : 'disabled'} style="padding:7px 12px"><span>${GWA.busy === 'save' ? 'Saving…' : edit ? 'Save changes' : 'Save gateway'}</span></button>
      <span class="faint" style="font-size:11.5px">${tested(f) ? '' : 'Test the connection before saving.'}</span></div></form>`;
}
function gatewayList() {
  const status = Object.fromEntries((D.gateways || []).filter(g => g.kind === 'external').map(g => [g.name, g]));
  const rows = (GWA.list || []).map(g => {
    const s = status[g.name], st = !s ? badge('just added, reading…') : s.error ? badge('unreachable', 'var(--red)') : badge('connected', 'var(--ok)');
    return `<div class="tile gwrow" data-gwname="${esc(g.name)}" style="padding:9px 12px;margin-bottom:8px;font-size:12px"><div class="row sp"><b>${esc(typeof gwLabel === 'function' ? gwLabel(g) : g.name)}</b>${st}</div>
      <div class="muted" style="word-break:break-all">traffic ${g.trafficUrls.map(esc).join(', ')}<br>admin ${esc(g.adminUrl)}${g.uiUrl ? `<br>UI ${esc(g.uiUrl)}` : ''}<br>${g.tokenSecret.name ? `token in Secret ${esc(g.tokenSecret.name)}${g.hasToken ? '' : ' (missing)'}, never shown` : 'no admin token'}${g.listeners.length ? `<br>listeners ${g.listeners.map(esc).join(', ')}` : ''}${g.keys.length ? `<br>keys ${g.keys.map(esc).join(', ')}` : ''}${s && !s.error ? `<br>carries ${carries(s)}` : ''}${s?.error ? `<br><span style="color:var(--red)">${esc(s.error)}</span>` : ''}</div>
      ${AUTH.admin ? `<div class="row" style="gap:8px;margin-top:8px"><button type="button" class="opt" data-gw="edit:${esc(g.name)}" style="padding:4px 10px"><span>Change</span></button>${GWA.confirm === g.name
        ? `<span style="color:var(--red)">Remove ${esc(g.name)}?</span><button type="button" class="opt" data-gw="remove:${esc(g.name)}" style="padding:4px 10px;border-color:var(--red)"><span>Yes, remove</span></button><button type="button" class="opt" data-gw="keep" style="padding:4px 10px"><span>No</span></button>`
        : `<button type="button" class="opt" data-gw="ask:${esc(g.name)}" style="padding:4px 10px"><span>Remove</span></button>`}</div>` : ''}</div>`;
  }).join('');
  const can = !AUTH.configured ? '<div class="muted" id="gwwho" style="font-size:12px">Sign-in is not set up on this server (connect-auth.sh), so gateways can only be changed in the ConfigMap external-gateways.</div>'
    : !AUTH.signedIn ? `<div class="muted" id="gwwho" style="font-size:12px"><a href="auth/login?return=${encodeURIComponent(here())}" data-gw-signin>Sign in</a> to add, change or remove a gateway. Reading needs no sign-in.</div>`
    : !AUTH.admin ? `<div class="muted" id="gwwho" style="font-size:12px">Signed in as ${esc(AUTH.name)}. This account may not change gateways: that needs the Keycloak role ${esc(adminRole())}.</div>`
    : `<button type="button" class="opt primary" data-gw="add" style="padding:7px 12px"><span>Add gateway</span></button>`;
  return `<div id="extgw">${rows || `<div class="muted" style="font-size:12px">${esc(GWA.error || M?.registryError || 'None registered.')}</div>`}</div>${GWA.error && rows ? `<div class="gwtest bad">${esc(GWA.error)}</div>` : ''}${GWA.note && !GWA.form ? `<div class="gwtest bad" role="alert">${esc(GWA.note)}</div>` : ''}${can}
    <div class="muted" style="font-size:12px;margin-top:8px">Saved as an entry in the ConfigMap external-gateways of this app’s namespace and, for the token, a Secret beside it. The token never reaches this page.</div>`;
}
/* The settings section. proto.js calls this when it draws the sheet. */
function gatewaySettings() {
  const head_ = `<div class="cap" style="margin:18px 0 7px">External gateways (agentgateway, outside the cluster)</div>`;
  if (!isLive()) return `${head_}<div class="muted" style="font-size:12px">Shown in Live.</div>`;
  if (!GWA.list) loadGateways();
  return `${head_}<div id="gwadmin">${GWA.form ? gatewayForm() : gatewayList()}</div>`;
}
function drawGateways(keepFocus) {
  const el = document.getElementById('gwadmin'); if (!el) return;
  const a = keepFocus && document.activeElement?.dataset?.gwf, pos = a ? document.activeElement.selectionStart : 0;
  el.innerHTML = GWA.form ? gatewayForm() : gatewayList();
  if (a) { const i = el.querySelector(`[data-gwf="${a}"]`); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch { /* not a text field */ } } }
}
const blank = () => ({ editing: '', name: '', traffic: '', listeners: '', keys: '', adminUrl: '', uiUrl: '', token: '', hasToken: false, test: null });
async function gwAct(name, arg) {
  GWA.note = '';
  if (name === 'add') { GWA.form = blank(); drawGateways(); return document.querySelector('#gwform [data-gwf=name]')?.focus(); }
  if (name === 'cancel') { GWA.form = null; return drawGateways(); }
  if (name === 'ask') { GWA.confirm = arg; return drawGateways(); }
  if (name === 'keep') { GWA.confirm = ''; return drawGateways(); }
  if (name === 'edit') {
    const g = GWA.list.find(x => x.name === arg); if (!g) return;
    GWA.form = { editing: g.name, name: g.name, traffic: g.trafficUrls.join('\n'), listeners: g.listeners.join(', '), keys: g.keys.join(', '), adminUrl: g.adminUrl, uiUrl: g.uiUrl || '', token: '', hasToken: g.hasToken, test: null };
    return drawGateways();
  }
  if (name === 'remove') {
    GWA.confirm = '';
    try { const j = await write('DELETE', 'api/gateways/' + encodeURIComponent(arg)); GWA.note = j.warning || ''; } catch (e) { GWA.note = e.message; }
    return loadGateways();
  }
  const f = GWA.form; if (!f) return;
  if (name === 'test') {
    GWA.busy = 'test'; drawGateways();
    const key = f.adminUrl.trim() + '\n' + f.token;
    try { f.test = { ...(await write('POST', 'api/gateways/test', { name: f.editing, adminUrl: f.adminUrl.trim(), adminToken: f.token })), for: key }; }
    catch (e) { f.test = { ok: false, error: e.message, listeners: [], for: key }; }
    GWA.busy = false; return drawGateways();
  }
  if (name === 'save') {
    if (!tested(f)) return;
    GWA.busy = 'save'; drawGateways();
    try {
      await (f.editing ? write('PUT', 'api/gateways/' + encodeURIComponent(f.editing), formBody(f)) : write('POST', 'api/gateways', formBody(f)));
      f.token = ''; GWA.form = null; GWA.busy = false;
      return loadGateways();
    } catch (e) { GWA.note = e.message; GWA.busy = false; return drawGateways(); }
  }
}
document.addEventListener('click', e => {
  const t = e.target.closest?.('[data-gw]');
  if (t && !t.disabled) { e.preventDefault(); e.stopPropagation(); const [name, ...rest] = t.dataset.gw.split(':'); return gwAct(name, rest.join(':')); }
  if (e.target.closest?.('[data-signin-dismiss]')) { e.preventDefault(); e.stopPropagation(); SIGNIN.note = ''; return paintAuth(); }
  const signin = e.target.closest?.('a[href^="auth/login"]') || (e.target.closest?.('[data-signin-retry]') && { getAttribute: () => 'auth/login?return=' + encodeURIComponent(here()) });
  if (signin && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); return startSignIn(signin.getAttribute('href')); }
  if (e.target.closest?.('[data-signout]')) { e.preventDefault(); e.stopPropagation(); return signOut(); }
  // The overflow menu of the narrow header: its items are the header's own controls, so each does what it does there.
  const more = document.getElementById('moremenu'), moreBtn = e.target.closest?.('[data-more]');
  const moreSet = open => { if (!more) return; more.innerHTML = open ? moreMenuHtml() : ''; more.hidden = !open; document.querySelector('[data-more]')?.setAttribute('aria-expanded', !!open); };
  if (moreBtn) { e.preventDefault(); e.stopPropagation(); authMenu(false); return moreSet(more.hidden); }
  if (more && !more.hidden) { if (!e.target.closest?.('#moremenu')) moreSet(false); else if (e.target.closest?.('#moremenu button')) setTimeout(() => moreSet(false), 0); }
  const chip = e.target.closest?.('[data-authmenu]'), menu = document.getElementById('authmenu');
  if (chip) { e.preventDefault(); e.stopPropagation(); moreSet(false); return authMenu(menu?.hidden); }
  if (menu && !menu.hidden && !e.target.closest?.('#authmenu')) authMenu(false);
}, true);
document.addEventListener('keydown', e => { const mm = document.getElementById('moremenu'); if (e.key === 'Escape' && mm && !mm.hidden) { e.preventDefault(); e.stopImmediatePropagation(); mm.hidden = true; mm.innerHTML = ''; const b = document.querySelector('[data-more]'); b?.setAttribute('aria-expanded', 'false'); b?.focus({ preventScroll: true }); } }, true);
document.addEventListener('keydown', e => { const m = document.getElementById('authmenu'); if (e.key === 'Escape' && m && !m.hidden) { e.preventDefault(); e.stopImmediatePropagation(); authMenu(false); document.getElementById('auth')?.focus({ preventScroll: true }); } }, true);
document.addEventListener('submit', e => { if (e.target.id === 'gwform') { e.preventDefault(); gwAct('save'); } }, true);
document.addEventListener('input', e => {
  const k = e.target.dataset?.gwf; if (!k || !GWA.form) return;
  const was = tested(GWA.form); GWA.form[k] = e.target.value;
  // Only the Save button and the hint depend on what is typed, so the field keeps its caret.
  if (was !== tested(GWA.form) || k === 'adminUrl' || k === 'token') drawGateways(true);
}, true);
loadAuth();
