/* Advisor page: filter pills, search, cards or list, and filters kept in the URL. */
const KINDS = ['Token budget', 'Tool access', 'Gateway bypass', 'Unused tools', 'Model routing', 'Credentials', 'Rate limits', 'Identity', 'Guardrails'];
const LOCS = ['agentgateway', 'kagent', 'both'];
const SEVERITY = { 3: 'High', 2: 'Medium', 1: 'Low', 0: 'Note' };
const slug = t => t.toLowerCase().replace(/ /g, '-');
const VIEWKEY = 'afv5.advisorView', PAGE = 12;
const readView = () => { try { return localStorage.getItem(VIEWKEY) === 'list' ? 'list' : 'cards'; } catch { return 'cards'; } };
const ADV = { types: new Set(), locs: new Set(), ns: '', q: '', view: readView(), group: 'agent', sort: { k: 'sev', d: -1 }, page: 0 };
let advCache = null, advFor = null;

function advisories() {
  if (advFor === FIXES) return advCache;
  advFor = FIXES;
  return advCache = Object.entries(FIXES).concat([['wide', WIDE]]).flatMap(([who, l]) => l.map(([kind, title, desc, loc, before, after, ev, sev], i) => {
    const sevName = SEVERITY[sev];
    const tools = who !== 'wide' ? [] : SERVERS.filter(s => title.includes(destName(s))).flatMap(unusedTools);
    return { key: `${who}:${i}`, who, i, kind, title, desc, loc, before, after, ev, sev, sevName, name: who === 'wide' ? 'Gateway-wide' : A[who]?.name || who,
      text: [who === 'wide' ? 'gateway-wide' : who, kind, title, desc, ev, before, after, ...tools].join(' ').toLowerCase() };
  }));
}
const passes = (x, skip) => (skip === 'type' || !ADV.types.size || ADV.types.has(x.kind)) && (skip === 'loc' || !ADV.locs.size || ADV.locs.has(x.loc)) && (!ADV.ns || (x.who !== 'wide' && A[x.who]?.namespace === ADV.ns)) && (!ADV.q.trim() || x.text.includes(ADV.q.trim().toLowerCase()));
const shown = () => advisories().filter(x => passes(x));
const agentCount = l => new Set(l.filter(x => x.who !== 'wide').map(x => x.who)).size;
const groupsOf = (l, by) => { const m = new Map(); for (const x of l) { const k = by === 'type' ? x.kind : x.who; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };

function hashOfFilters() {
  const p = [];
  if (ADV.types.size) p.push('type=' + [...ADV.types].map(slug).join(','));
  if (ADV.locs.size) p.push('in=' + [...ADV.locs].join(','));
  if (ADV.ns) p.push('ns=' + encodeURIComponent(ADV.ns));
  if (ADV.q) p.push('q=' + encodeURIComponent(ADV.q));
  if (ADV.view === 'list') p.push('view=list');
  return '#advisor' + (p.length ? '?' + p.join('&') : '');
}
const writeHash = () => history.replaceState(null, '', hashOfFilters());
function readHash() {
  if (!location.hash.startsWith('#advisor')) return false;
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  ADV.types = new Set((p.get('type') || '').split(',').map(s => KINDS.find(k => slug(k) === s)).filter(Boolean));
  ADV.locs = new Set((p.get('in') || '').split(',').filter(s => LOCS.includes(s)));
  ADV.ns = p.get('ns') || '';
  ADV.q = p.get('q') || '';
  ADV.view = p.get('view') === 'list' ? 'list' : p.toString() ? 'cards' : readView();
  ADV.page = 0;
  return true;
}
/* Page changes from the header: the hash follows the page. */
function go(v) {
  leaveEmbed();
  closeAll();
  if (v === 'overview') history.replaceState(null, '', location.pathname + location.search);
  show(v);
  if (v === 'advisor') writeHash();
}

/* Where the Advisor is: every advisory, then one category, then one namespace. The cards under it are the agents. */
function advTrail() {
  const kind = ADV.types.size === 1 ? [...ADV.types][0] : '';
  const l = [['Advisor', 'All advisories', 'all']]; if (kind) l.push(['Category', kind, 'kind']); if (ADV.ns) l.push(['Namespace', ADV.ns, '']);
  return `<nav class="crumbs lvcrumbs onpage" aria-label="Where you are">${l.map(([cap, t, k], i) => `${i ? '<span class="lvsep" aria-hidden="true">›</span>' : ''}${i === l.length - 1 ? `<span class="lvnow" aria-current="page"><small>${cap}</small><b>${esc(t)}</b></span>` : `<button type="button" class="crumb lvup" data-advlv="${k}"><small>${cap}</small>${esc(t)}</button>`}`).join('')}</nav>`;
}
const advNamespaces = () => [...new Set(advisories().filter(x => x.who !== 'wide' && A[x.who]).map(x => A[x.who].namespace))].sort();
function advisor() {
  return topbar('Advisor') +
    title('Advisor', `<span id="advsub"></span> Nothing is applied from this page.`, `<div class="row" style="gap:12px">${isLive() ? '' : fleetSeg()}<div class="row" id="advlocs" role="group" aria-label="Filter by where the fix goes"></div></div>`, 'advisor') +
    `<div class="abs advbar" style="left:32px;right:32px;top:170px"><div class="seg glass" id="advtypes" role="group" aria-label="Filter by advisory type"></div>
      <div class="row" style="margin-left:auto;gap:10px"><button type="button" class="pill fixgo" data-fixit="start" title="Pick a namespace, pick agents, see the exact change, verify">Fix it ›</button><label class="alsel advns"><span class="sr">Namespace</span><select data-advns aria-label="Namespace"></select></label><label class="tlsearch advsearch glass">${ic('search')}<input data-advq type="text" autocomplete="off" spellcheck="false" placeholder="Agent, advisory or tool" aria-label="Search advisories" value="${esc(ADV.q)}"><kbd>/</kbd></label>
      <div class="seg glass mini" role="group" aria-label="View">${[['cards', 'Cards'], ['list', 'List']].map(([k, n]) => `<button data-advview="${k}">${n}</button>`).join('')}</div></div></div>
    <div class="abs row" id="advchips" style="left:32px;right:32px;top:222px;min-height:28px"></div>
    <div class="abs advbody" id="advbody" style="left:32px;right:32px;top:262px;bottom:16px"></div>`;
}

const pill = (attr, on, inner) => `<button ${attr} class="${on ? 'on' : ''}" aria-pressed="${on}">${inner}</button>`;
function paintAdvisor(animate) {
  const all = advisories(), list = shown();
  document.getElementById('advsub').textContent = `${fmtN(all.length)} suggested changes across ${plural(agentCount(all), 'agent')}.`;
  const forTypes = all.filter(x => passes(x, 'type')), forLocs = all.filter(x => passes(x, 'loc'));
  const had = document.activeElement?.closest?.('#advtypes,#advlocs') && ['data-advtype', 'data-advloc'].map(a => document.activeElement.hasAttribute(a) && `[${a}="${document.activeElement.getAttribute(a)}"]`).find(Boolean);
  document.getElementById('advtypes').innerHTML = pill('data-advtype=""', !ADV.types.size, `All <b>${fmtN(forTypes.length)}</b>`)
    + KINDS.map(k => pill(`data-advtype="${k}"`, ADV.types.has(k), `${k} <b>${fmtN(forTypes.filter(x => x.kind === k).length)}</b>`)).join('');
  document.getElementById('advlocs').innerHTML = LOCS.map(w => `<button class="pill locpill glass${ADV.locs.has(w) ? ' on' : ''}" data-advloc="${w}" aria-pressed="${ADV.locs.has(w)}">${where(w)}<b>${fmtN(forLocs.filter(x => x.loc === w).length)}</b></button>`).join('');
  if (had) document.querySelector(had)?.focus({ preventScroll: true });
  const nsSel = page.querySelector('[data-advns]'), nss = advNamespaces();
  if (nsSel) { nsSel.innerHTML = `<option value="">All namespaces (${nss.length})</option>` + nss.map(n => `<option value="${esc(n)}"${n === ADV.ns ? ' selected' : ''}>${esc(n)} (${fmtN(all.filter(x => A[x.who]?.namespace === n).length)})</option>`).join(''); nsSel.value = nss.includes(ADV.ns) ? ADV.ns : ''; }
  const trail = page.querySelector('.pagecrumbs'); if (trail) trail.innerHTML = advTrail();
  page.querySelectorAll('[data-advview]').forEach(b => { const on = b.dataset.advview === ADV.view; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  const chips = [...[...ADV.types].map(k => [`data-advtype="${k}"`, k]), ...[...ADV.locs].map(w => [`data-advloc="${w}"`, 'fix in ' + w]), ...(ADV.ns ? [['data-advnsclear', 'namespace ' + esc(ADV.ns)]] : []), ...(ADV.q ? [['data-advclearq', `“${esc(ADV.q)}”`]] : [])];
  document.getElementById('advchips').innerHTML = `<span class="muted" id="advcount" data-n="${list.length}">Showing ${plural(list.length, 'advisory').replace('advisorys', 'advisories')} for ${plural(agentCount(list), 'agent')}${list.some(x => x.who === 'wide') ? ' and gateway-wide' : ''}</span>`
    /* On this row, not beside the page's buttons: there it pushed Explore onto a second line. */
    + (isLive() ? idChecksPill() : '')
    + chips.map(([attr, t]) => `<button class="pill chip" ${attr} aria-label="Remove filter ${t}">${t} ×</button>`).join('')
    + (chips.length ? '<button class="pill clear" data-advclear>Clear filters</button>' : '')
    + (ADV.view === 'list' ? `<div class="seg glass mini" style="margin-left:auto" role="group" aria-label="Group by">${['agent', 'type'].map(g => pill(`data-advgroup="${g}"`, ADV.group === g, `Group by ${g}`)).join('')}</div>` : '');
  const body = document.getElementById('advbody');
  const k = stage.getBoundingClientRect().width / stage.offsetWidth;
  const before = new Map([...body.querySelectorAll('[data-card]')].map(e => [e.dataset.card, e.getBoundingClientRect()]));
  if (!list.length) body.innerHTML = `<div class="glass advempty"><b>No advisories match these filters</b><span class="muted">Remove a filter or change the search.</span><button class="pill clear" data-advclear>Clear filters</button></div>`;
  else ADV.view === 'list' ? paintList(body, list) : paintCards(body, list);
  if (animate && motion() === 'on') body.querySelectorAll('[data-card]').forEach(e => {
    const o = before.get(e.dataset.card);
    if (!o) return tween(e, [{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], 260);
    const n = e.getBoundingClientRect(), dx = (o.left - n.left) / k, dy = (o.top - n.top) / k;
    if (dx || dy) tween(e, [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], 300, { easing: 'cubic-bezier(.22,1,.36,1)' });
  });
  else if (animate && motion() === 'reduced') tween(body, [{ opacity: 0 }, { opacity: 1 }], 150);
}
function paintCards(body, list) {
  const groups = [...groupsOf(list, 'agent')].sort((a, b) => (a[0] === 'wide') - (b[0] === 'wide'));
  // The gateway-wide card stays on the first page.
  const w = groups.findIndex(g => g[0] === 'wide'); if (w >= PAGE) groups.splice(PAGE - 1, 0, ...groups.splice(w, 1));
  const pages = Math.ceil(groups.length / PAGE); ADV.page = Math.min(ADV.page, pages - 1);
  const head = who => {
    if (who === 'wide') return `<div class="row hit" ${open('gateway:gw-a')} style="gap:14px"><div class="x" style="width:52px;height:52px;border-radius:14px">${ic('gate', 'width:24px;height:24px;color:var(--accent)')}</div><div><b style="font-size:17px">Gateway-wide</b><div class="muted" style="font-size:12px">not tied to one agent</div></div>`;
    const a = A[who];
    return `<div class="row hit" ${open('agent:' + who)} style="gap:14px"><div class="art art-${ART[who]}" style="--c:${a.c};position:relative;width:52px;height:52px;border-radius:14px;background-position:center 42%;background-size:150%;border:2px solid ${a.c};flex:none">${avatar(who)}</div>
      <div style="min-width:0"><div class="row">${a.running ? dot(a.c, true) : `<i class="hollow" style="--c:${a.c}"></i>`}<b style="font-size:16px">${a.name}</b></div><div class="muted" style="font-size:12px;margin-left:17px">${RUNTIME[who]} · ${a.namespace}${a.denied ? ` · <span style="color:var(--red)">${denied(a.denied)}</span>` : ''}</div></div>`;
  };
  body.innerHTML = `<div class="advgrid">${groups.slice(ADV.page * PAGE, (ADV.page + 1) * PAGE).map(([who, l]) => `<article class="glass advcard" data-card="${who}">${head(who)}<div style="margin-left:auto;text-align:right"><div style="font-size:22px;font-weight:700">${l.length}</div><div class="faint" style="font-size:11px">${l.length > 1 ? 'advisories' : 'advisory'}</div></div></div>${who !== 'wide' && typeof agentIssueCount === 'function' && agentIssueCount(who) ? `<button type="button" class="pill fixgo small" data-fixit="agent:${esc(who)}" style="margin-top:8px">Fix it: ${plural(agentIssueCount(who), 'issue')} ›</button>` : ''}
    <div style="margin-top:12px">${l.map(x => `<div class="hit advitem" data-kind="${x.kind}" data-loc="${x.loc}" ${open('fix:' + x.key)} style="border-top:1px solid var(--hair);padding:11px 0 10px"><b style="font-size:14px">${x.title}</b>
      <div class="muted" style="font-size:12.5px;margin:2px 0 8px">${x.desc}</div>
      <div class="row sp"><div class="row" style="flex-wrap:wrap">${badge(x.kind, x.kind === 'Gateway bypass' ? 'var(--amber)' : 'var(--muted)')}<span class="faint" style="font-size:11.5px;margin-left:4px">fix in</span>${where(x.loc)}</div><span style="color:var(--accent2);font-weight:600;font-size:12px">Preview</span></div></div>`).join('')}</div></article>`).join('')}</div>`
    + (pages > 1 ? `<div class="row pager"><button class="pill" data-advpage="-1"${ADV.page ? '' : ' disabled'}>‹ Previous</button><span class="muted">Page ${fmtN(ADV.page + 1)} of ${fmtN(pages)} · ${plural(groups.length, 'card')}</span><button class="pill" data-advpage="1"${ADV.page < pages - 1 ? '' : ' disabled'}>Next ›</button></div>` : '');
}
const COLS = [['agent', 'Agent', x => x.name], ['type', 'Advisory', x => x.kind], ['sev', 'Severity', x => x.sev], ['loc', 'Fix in', x => x.loc], ['ev', 'Evidence', x => x.ev]];
const LROW = 52, LHEAD = 34;
let listItems = [], listTotal = 0;
function paintList(body, list) {
  const col = COLS.find(c => c[0] === ADV.sort.k)[2], cmp = (a, b) => ADV.sort.d * (typeof col(a) === 'number' ? col(a) - col(b) : col(a).localeCompare(col(b))) || a.name.localeCompare(b.name) || a.i - b.i;
  // Sorting orders the rows, and the groups follow their first row.
  const groups = groupsOf([...list].sort(cmp), ADV.group);
  listItems = []; let y = 0;
  for (const [k, l] of groups) {
    listItems.push({ head: ADV.group === 'type' ? k : l[0].name, n: l.length, agents: agentCount(l), who: ADV.group === 'agent' ? k : null, y, h: LHEAD }); y += LHEAD;
    for (const x of l) { listItems.push({ x, y, h: LROW }); y += LROW; }
  }
  listTotal = y;
  body.innerHTML = `<div class="glass advtable" role="table" aria-label="Advisories"><div class="advrow advhead" role="row">${COLS.map(([k, n]) => `<button role="columnheader" data-advsort="${k}" aria-sort="${ADV.sort.k === k ? (ADV.sort.d > 0 ? 'ascending' : 'descending') : 'none'}">${n}${ADV.sort.k === k ? (ADV.sort.d > 0 ? ' ↑' : ' ↓') : ''}</button>`).join('')}<span></span></div>
    <div class="vl" data-vl="advisor"><div class="vlpad"></div></div></div>`;
  body.querySelector('.vl').addEventListener('scroll', () => paintListRows());
  paintListRows(true);
}
function paintListRows(force) {
  const box = document.querySelector('.vl[data-vl=advisor]'); if (!box) return;
  windowed(box, listItems, listTotal, it => {
    if (!it.x) return `<div class="advgroup" style="top:${it.y}px">${it.who && it.who !== 'wide' ? dot(A[it.who].c) : ''}<b>${it.head}</b><span class="faint">${plural(it.n, 'advisory').replace('advisorys', 'advisories')}${it.who ? '' : `, ${plural(it.agents, 'agent')}`}</span></div>`;
    const x = it.x;
    return `<div class="advrow hit" role="row" data-kind="${x.kind}" data-loc="${x.loc}" ${open('advice:' + x.key)} style="top:${it.y}px">
      <span class="row" style="min-width:0">${x.who === 'wide' ? ic('gate', 'color:var(--muted)') : dot(A[x.who].c)}<b class="nm">${x.name}</b></span>
      <span class="two-l"><b>${x.kind}</b><small title="${esc(x.title)}">${x.title}</small></span>
      <span>${badge(x.sevName, x.sev === 3 ? 'var(--red)' : x.sev === 2 ? 'var(--amber)' : 'var(--muted)')}</span>
      <span>${where(x.loc)}</span><span class="muted ev">${x.ev}</span>
      <button class="pill" data-open="fix:${x.key}">Preview</button></div>`;
  }, force);
}
/* The agent's advisories with the chosen one opened out. */
function adviceModal(who, i) {
  const l = advisories().filter(x => x.who === who);
  return { w: 820, c: 'var(--accent)', label: 'advisories', html: wrap(`
    ${head('wand', who === 'wide' ? 'Gateway-wide' : who, `${plural(l.length, 'advisory').replace('advisorys', 'advisories')} from the Advisor`)}
    ${l.map(x => `<div class="tile advdetail${x.i === +i ? ' chosen' : ''}" ${x.i === +i ? 'aria-current="true"' : ''} style="margin-top:12px"><div class="row sp"><b style="font-size:15px">${x.title}</b><div class="row">${badge(x.sevName + ' severity', x.sev === 3 ? 'var(--red)' : x.sev === 2 ? 'var(--amber)' : 'var(--muted)')}${where(x.loc)}</div></div>
      <div class="muted" style="margin-top:3px">${x.kind} · ${x.ev}</div>
      ${x.i === +i ? `<div class="two" style="margin-top:10px"><div class="tile"><div class="cap" style="margin-bottom:5px">Now</div>${x.before}</div><div class="tile" style="border-color:color-mix(in srgb,var(--ok) 55%,transparent)"><div class="cap" style="margin-bottom:5px;color:var(--ok)">After the change</div>${x.after}</div></div>` : ''}
      <div style="margin-top:10px"><button class="pill" data-open="fix:${x.key}">Preview change</button></div></div>`).join('')}
    ${who === 'wide' ? '' : section('Agent') + tileOf(line({ key: 'agent:' + who, c: A[who].c, name: who, sub: RUNTIME[who], right: 'open agent' }))}`) };
}
function mountAdvisor() {
  page.querySelector('[data-advns]').addEventListener('change', e => { ADV.ns = e.target.value; ADV.page = 0; writeHash(); paintAdvisor(true); });
  page.querySelector('[data-advq]').addEventListener('input', e => { ADV.q = e.target.value; ADV.page = 0; writeHash(); paintAdvisor(true); });
  paintAdvisor(false);
}
function advisorClick(t) {
  const ty = t.closest('[data-advtype]'), lo = t.closest('[data-advloc]');
  const toggle = (set, k) => set.has(k) ? set.delete(k) : set.add(k);
  if (ty) ty.dataset.advtype ? toggle(ADV.types, ty.dataset.advtype) : ADV.types.clear();
  else if (lo) toggle(ADV.locs, lo.dataset.advloc);
  else if (t.closest('[data-advlv]')) { if (t.closest('[data-advlv]').dataset.advlv === 'all') ADV.types.clear(); ADV.ns = ''; }
  else if (t.closest('[data-advnsclear]')) ADV.ns = '';
  else if (t.closest('[data-advclear]')) { ADV.types.clear(); ADV.locs.clear(); ADV.ns = ''; ADV.q = ''; page.querySelector('[data-advq]').value = ''; }
  else if (t.closest('[data-advclearq]')) { ADV.q = ''; page.querySelector('[data-advq]').value = ''; }
  else if (t.closest('[data-advview]')) { ADV.view = t.closest('[data-advview]').dataset.advview; try { localStorage.setItem(VIEWKEY, ADV.view); } catch { /* not saved */ } }
  else if (t.closest('[data-advgroup]')) ADV.group = t.closest('[data-advgroup]').dataset.advgroup;
  else if (t.closest('[data-advsort]')) { const k = t.closest('[data-advsort]').dataset.advsort; ADV.sort = { k, d: ADV.sort.k === k ? -ADV.sort.d : k === 'sev' ? -1 : 1 }; }
  else if (t.closest('[data-advpage]')) { ADV.page += +t.closest('[data-advpage]').dataset.advpage; paintAdvisor(true); document.getElementById('advbody').scrollTop = 0; return true; }
  else return !!t.closest('.advbar,.advbody,#advchips,.pagecrumbs');
  ADV.page = 0; writeHash(); paintAdvisor(true);
  return true;
}
function advisorKey(e) {
  if (e.key === '/' && !e.target.matches('input')) { e.preventDefault(); page.querySelector('[data-advq]').focus(); return true; }
  if (e.key === 'Escape' && e.target.matches('[data-advq]') && ADV.q) { e.target.value = ''; e.target.dispatchEvent(new Event('input')); return true; }
  return false;
}
addEventListener('hashchange', () => { if (readHash()) { closeAll(); show('advisor'); } else if (view === 'advisor') { closeAll(); show('overview'); } });
