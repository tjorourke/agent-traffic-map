/* Agent Substrate worker pools: overview card, drill-down (all pools > pool > worker > agent) and resume/suspend. */
const RANGES = [['1h', '1 hour', 'last hour'], ['24h', '24 hours', 'last 24 hours'], ['7d', '7 days', 'last 7 days'], ['30d', '30 days', 'last 30 days']];
let range = '1h', changed = new Map();
const rangeName = () => isLive() ? M.span : RANGES.find(r => r[0] === range)[2];
const poolOf = id => SUB.pools.find(p => p.id === id);
const workerById = id => SUB.workers.find(w => w.id === id);
const slotCount = ws => ws.reduce((n, w) => n + w.slots.length, 0);
/* With an agent filter on, a slot held by another agent reads as not this agent's. */
const mine = id => id && (!CTX || id === CTX);
const inScope = () => CTX ? realAgents().filter(a => a.id === CTX) : realAgents();
const usedIn = ws => ws.flatMap(w => w.slots.filter(mine));
const workerAgents = id => workerById(id).slots.filter(mine);
const hostedAgents = pool => usedIn(poolOf(pool).workers);
/* Slots in use: what the pool reports, which can be more than the agents it names. */
const usedCount = ws => CTX ? usedIn(ws).length : ws.reduce((n, w) => n + (w.used ?? w.slots.filter(Boolean).length), 0);
const poolFor = id => { const x = SUB.actors[id]; return x ? workerById(x.worker)?.pool ?? x.pool : null; };
const suspendedIn = pool => inScope().filter(a => !a.running && (!pool || poolFor(a.id) === pool)).sort((a, b) => SUB.actors[a.id].since - SUB.actors[b.id].since);
const pressure = ws => usedCount(ws) / Math.max(1, slotCount(ws));
const shortPool = id => isLive() ? (SUB.pools.filter(p => p.id.split('/').pop() === id.split('/').pop()).length > 1 ? id.split('/')[0] : id.split('/').pop()) : id.split('-')[id.startsWith('general') ? 1 : id.startsWith('sandbox') ? 1 : 0];
const pressureColour = p => p >= .9 ? 'var(--red)' : p >= .75 ? 'var(--amber)' : 'var(--accent)';
const minsAgo = m => m < 0 ? 'time not recorded' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
const upText = m => m < 1 ? 'less than a minute' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;

/* Slot use over the selected range. It always ends on what the slots show now. */
function slotHistory(ws, key) {
  const total = slotCount(ws), now_ = usedIn(ws).length, R = window.seeded(window.hashOf(key + range)), n = 40;
  const amp = Math.max(1, total * (range === '1h' ? .14 : range === '24h' ? .28 : .34)), phase = R() * 6;
  return Array.from({ length: n }, (_, i) => i === n - 1 ? now_ : Math.max(0, Math.min(total, Math.round(now_ + amp * (.6 * Math.sin(i * (range === '7d' ? .9 : .28) + phase) + (R() - .5) * .8) * Math.min(1, (n - 1 - i) / 6)))));
}
const historyChart = (ws, key, w, h) => {
  if (isLive()) return `<div class="faint nohist" data-hist="${key}" style="font-size:10.5px;line-height:${h}px">slot history unavailable: no source keeps it</div>`;
  const s = slotHistory(ws, key), total = slotCount(ws), pts = s.map((v, i) => `${(i * w / (s.length - 1)).toFixed(1)},${(h - 2 - v / total * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="hist" data-hist="${key}" data-last="${s[s.length - 1]}" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Slot use, ${rangeName()}"><polygon points="0,${h} ${pts} ${w},${h}" style="fill:var(--accent);opacity:.14"/><polyline points="${pts}" fill="none" style="stroke:var(--accent)" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
};

/* Radial pressure dial. The needle eases to its value with a CSS transition. */
function dial(ws, size, key) {
  const p = pressure(ws), c = pressureColour(p), r = 40, arc = (a0, a1) => { const pt = a => `${(50 + r * Math.cos(a * Math.PI / 180)).toFixed(2)},${(50 + r * Math.sin(a * Math.PI / 180)).toFixed(2)}`; return `M${pt(a0)}A${r},${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${pt(a1)}`; };
  return `<svg class="dial" data-dial="${key}" width="${size}" height="${size * .84}" viewBox="0 0 100 84" role="img" aria-label="Pressure ${Math.round(p * 100)}%">
    <path d="${arc(150, 390)}" fill="none" style="stroke:var(--track)" stroke-width="8" stroke-linecap="round"/>
    <path class="arc" d="${arc(150, 390)}" fill="none" pathLength="100" style="stroke:${c};stroke-dasharray:${p * 100} 100" stroke-width="8" stroke-linecap="round"/>
    ${Array.from({ length: 11 }, (_, i) => `<path d="M50,17v4" transform="rotate(${-120 + i * 24} 50 50)" style="stroke:var(--faint)" stroke-width="1"/>`).join('')}
    <g class="needle" style="transform:rotate(${-120 + p * 240}deg)"><path d="M48.4,50L50,18L51.6,50z" style="fill:var(--ink)"/></g><circle cx="50" cy="50" r="4.5" style="fill:var(--ink)"/>
    <text x="50" y="76" text-anchor="middle" font-size="13" font-weight="700" style="fill:var(--ink)">${Math.round(p * 100)}%</text></svg>`;
}
/* One pip per slot; for very large pools, forty pips share them out. */
function pips(ws, max = 48, n = 40) {
  const slots = ws.flatMap(w => w.slots.map(id => mine(id) ? id : null)), used = usedCount(ws);
  if (slots.length <= max && used === slots.filter(Boolean).length) return `<div class="pips">${slots.map(id => id ? `<i class="on" style="--c:${A[id].c}" title="${id}"></i>` : '<i title="free"></i>').join('')}</div>`;
  const on = used ? Math.max(1, Math.round(used / slots.length * n)) : 0;
  const each = `each pip is about ${fmtN(Math.round(slots.length / n))} slots`;
  return `<div class="pips" title="${each}">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? 'on' : ''}" style="--c:var(--accent)"></i>`).join('')}</div>${n < 30 ? '' : `<div class="faint" style="font-size:10.5px">${each}</div>`}`;
}

/* A pill per pool, whole: a name cut to a letter or two says nothing. The pills that fit beside the title are shown and
   one more pill counts the rest and opens them all. Widths are estimated from the text (10.5px Inter), since the card is
   drawn as a string; the ellipsis in the style sheet stays as the backstop. */
function poolChips(room = 312) {
  const count = p => `${fmtN(usedCount(p.workers))}/${fmtN(slotCount(p.workers))}`;
  const width = p => 22 + 6.1 * shortPool(p.id).length + 6.6 * count(p).length;
  const more = n => `<button class="pill" data-open="pool:all" title="${SUB.pools.slice(-n).map(p => p.id).join(', ')}"><b>+${n} ${n === 1 ? 'pool' : 'pools'}</b></button>`;
  let shown = 0, used = 0;
  for (const p of SUB.pools) { if (used + width(p) + 4 > room - (shown + 1 < SUB.pools.length ? 62 : 0)) break; used += width(p) + 4; shown++; }
  return SUB.pools.slice(0, shown).map(p => `<button class="pill" data-open="pool:${p.id}" data-lit="${p.id}" title="${p.id}, ${p.runtimeClass} runtime class"><span>${shortPool(p.id)}</span> <b>${count(p)}</b></button>`).join('') + (shown < SUB.pools.length ? more(SUB.pools.length - shown) : '');
}

function poolCardBody() {
  const ws = SUB.workers, total = slotCount(ws), used = usedCount(ws), sus = suspendedIn().length, running = inScope().length - sus;
  if (!ws.length) return `<h2 class="row" style="margin-top:6px">${ic('grid')}Worker pool</h2><div class="empty" style="margin-top:16px">Unavailable: no Agent Substrate worker was reported.</div>`;
  return `<div class="row sp" style="height:22px"><h2 class="row" title="Agent Substrate worker pool" style="flex:none">${ic('grid')}Worker pool</h2>
      <div class="row poolchips">${poolChips()}</div></div>
    <div class="row" style="gap:12px;margin-top:3px;align-items:flex-start">${dial(ws, 96, 'card')}
      <div style="min-width:0;flex:1"><div class="slotline"><b data-used>${fmtN(used)}</b> <span class="muted">/ ${fmtN(total)} slots · ${fmtN(total - used)} free</span></div>
        <div style="margin:3px 0 4px">${pips(ws, 24, 24)}</div>
        <div class="muted" style="font-size:11.5px;white-space:nowrap"><b style="color:var(--ink)">${fmtN(isLive() ? running : used)}</b> ${isLive() ? 'agents running' : 'running'} · <b style="color:var(--ink)">${fmtN(sus)}</b> ${isLive() ? 'suspended' : 'suspended actors'}</div></div></div>
    <div class="row" style="gap:8px;margin-top:1px"><div style="flex:1">${historyChart(ws, 'card', 360, 15)}</div><span class="faint" style="font-size:10.5px;white-space:nowrap">${rangeName()}</span></div>`;
}
const poolCard = () => `<div class="abs glass poolcard" data-open="pool:all" tabindex="0" role="button" aria-label="Worker pool" style="left:calc(1417px + 5 * var(--dx,0px) / 6);top:166px;width:calc(471px + var(--dx,0px) / 6);height:150px;padding:8px 14px 0">${poolCardBody()}</div>`;

const crumbs = l => `<nav class="crumbs" aria-label="Breadcrumb">${l.map(([t, key], i) => `${i ? '<span aria-hidden="true">›</span>' : ''}${key ? `<button class="crumb" data-open="${key}">${t}</button>` : `<b aria-current="page">${t}</b>`}`).join('')}</nav>`;
const events = pool => {
  const here = inScope().filter(a => (!pool || poolFor(a.id) === pool) && SUB.actors[a.id].since >= 0);
  const l = here.map(a => ({ a, x: SUB.actors[a.id] })).sort((p, q) => p.x.since - q.x.since).slice(0, 5);
  return section('Recent resume and suspend events') + tileOf(l.map(({ a, x }) => line({ key: 'agent:' + a.id, c: a.c, name: a.id, sub: (x.running ? `resumed from snapshot${x.resumeMs ? ` in ${x.resumeMs} ms` : ''}` : 'suspended, snapshot taken') + (x.worker ? ` · ${x.worker}` : ''), right: `<span class="evk ${x.running ? 'up' : ''}">${x.running ? '▲ resume' : '▼ suspend'}</span> <span class="faint">${minsAgo(x.since)}</span>` })).join(''));
};
const suspendedList = pool => {
  const l = suspendedIn(pool);
  return section(`Suspended actors ${pool ? 'in ' + pool : ''} (${fmtN(l.length)})`) + tileOf(l.slice(0, 5).map(a => `<div class="row sp susp" style="border-top:1px solid var(--hair);padding:7px 0;gap:12px">
    <div class="row hit" ${open('agent:' + a.id)} style="min-width:0"><i class="hollow" style="--c:${a.c}"></i><div><b>${a.name}</b><div class="faint" style="font-size:11.5px">suspended ${minsAgo(SUB.actors[a.id].since)}${SUB.actors[a.id].worker ? ' · ' + SUB.actors[a.id].worker : ''}</div></div></div>
    ${isLive() ? '' : `<button class="pill resume" data-resume="${a.id}" title="Sample action: resume this actor from its snapshot">${ic('undo', 'width:12px;height:12px;display:inline-block;vertical-align:-2px')} Resume from snapshot</button>`}</div>`).join('') + moreRow(l.length - 5) || '<div class="faint" style="padding:6px 0">None suspended.</div>');
};
const bars = (label, v) => v === null || v === undefined ? `<div class="row sp" style="gap:8px;font-size:11px"><span class="faint" style="width:52px">${label}</span><span class="faint">unavailable per worker</span></div>` : `<div class="row" style="gap:8px;font-size:11px"><span class="faint" style="width:52px">${label}</span><div class="bar" style="flex:1"><i style="width:${v}%"></i></div><span style="width:32px;text-align:right">${v}%</span></div>`;
const load = (w, k) => { if (isLive()) return k === 'cpu' ? w.cpu : w.memory; const used = w.slots.filter(Boolean).length / w.slots.length, j = window.hashOf(w.id + k) % 12; return Math.min(97, Math.round((k === 'cpu' ? 6 + used * 62 : 18 + used * 55) + j)); };
const counts = ws => { const u = usedCount(ws), sus = suspendedInWorkers(ws); return `<b>${fmtN(u)} / ${fmtN(slotCount(ws))}</b> slots used · ${fmtN(slotCount(ws) - u)} free<br><span class="muted">${fmtN(u)} running · ${fmtN(sus)} suspended actors</span>`; };
const suspendedInWorkers = ws => { const pools = new Set(ws.map(w => w.pool)); return inScope().filter(a => !a.running && pools.has(poolFor(a.id))).length; };

const liveModal = (w, label, html, extra = {}) => ({ w, c: 'var(--accent)', label, html: wrap(html()), refresh: box => {
  const top = box.scrollTop, had = box.contains(document.activeElement) && document.activeElement.dataset.open;
  box.querySelector('.stag').innerHTML = html(); box.scrollTop = top;
  if (had) box.querySelector(`[data-open="${had}"]`)?.focus({ preventScroll: true });
}, ...extra });

function poolModal(id) {
  if (id === 'all') return liveModal(1180, 'All pools', () => `
    ${crumbs([['All pools']])}
    ${head('grid', 'Worker pools', `Agent Substrate · ${plural(SUB.pools.length, 'pool')} · ${plural(SUB.workers.length, 'worker')} · actors resume from snapshot on demand`)}
    <div class="poolgrid">${SUB.pools.map(p => `<div class="tile poolone" ${open('pool:' + p.id)}><div class="row sp"><b style="font-size:15px">${p.id}</b><span class="badge" style="--b:var(--blue)">${p.runtimeClass} runtime class</span></div>
      <div style="display:flex;justify-content:center;margin:8px 0 2px">${dial(p.workers, 150, p.id)}</div>
      <div style="text-align:center;font-size:12.5px">${counts(p.workers)}</div><div style="margin-top:8px">${pips(p.workers)}</div></div>`).join('')}</div>
    <div class="tile" style="margin-top:12px"><div class="row sp" style="margin-bottom:6px"><span class="lab">Slot use over time, all pools</span><span class="faint">${rangeName()} · ${fmtN(usedCount(SUB.workers))} of ${fmtN(slotCount(SUB.workers))} now</span></div>${historyChart(SUB.workers, 'all', 1000, 56)}</div>
    <div class="two"><div>${suspendedList()}</div><div>${events()}</div></div>`);
  const p = poolOf(id);
  return liveModal(1180, id, () => `
    ${crumbs([['All pools', 'pool:all'], [id]])}
    ${head('grid', id, `worker pool · ${p.runtimeClass} runtime class · ${p.workers.length} workers`, `<span class="pill"><b>${fmtN(usedCount(p.workers))} / ${fmtN(slotCount(p.workers))}</b> slots used</span>`)}
    <div class="workergrid">${p.workers.map(w => { const u = w.slots.filter(mine); return `<div class="tile workerone" ${open('worker:' + w.id)}><div class="row sp"><b>${w.id}</b><span class="faint">›</span></div>
      <div class="muted" style="font-size:12px;margin:2px 0 6px"><b style="color:var(--ink)">${usedCount([w])} / ${w.slots.length}</b> slots used · ${w.slots.length - usedCount([w])} free</div>
      ${bars('CPU', load(w, 'cpu'))}${bars('Memory', load(w, 'mem'))}
      <div class="agdots" aria-label="Agents running">${u.slice(0, 14).map(a => `<i class="dot" style="--c:${A[a].c}" title="${a}"></i>`).join('')}${u.length > 14 ? `<small>+${u.length - 14}</small>` : ''}${u.length ? '' : '<small class="faint">no agent running</small>'}</div></div>`; }).join('')}</div>
    <div class="tile" style="margin-top:12px"><div class="row sp" style="margin-bottom:6px"><span class="lab">Pressure over time</span><span class="faint">${rangeName()}</span></div>${historyChart(p.workers, id, 1000, 56)}</div>
    <div class="two"><div>${suspendedList(id)}</div><div>${events(id)}</div></div>`);
}
function workerModal(id, lit) {
  const w = workerById(id), p = poolOf(w.pool);
  let chosen = lit;
  const html = () => {
    const u = usedCount([w]), many = w.slots.length > 48, held = w.slots.map((a, i) => [mine(a) ? a : null, i]).filter(([a]) => !many || a);
    return `${crumbs([['All pools', 'pool:all'], [w.pool, 'pool:' + w.pool], ...(chosen && SUB.actors[chosen]?.worker === id && A[chosen].running ? [[id], [`slot ${SUB.actors[chosen].slot + 1}`], [chosen, 'agent:' + chosen]] : [[id]])])}
    ${head('grid', id, `worker in ${w.pool} · ${p.runtimeClass} runtime class`, `${isLive() ? '' : `<span class="pill">${dot('var(--ok)', true)}Ready</span>`}<span class="pill"><b>${u} / ${w.slots.length}</b> slots used</span>`)}
    <div class="two" style="margin-top:14px"><div>${bars('CPU', load(w, 'cpu'))}</div><div>${bars('Memory', load(w, 'mem'))}</div></div>
    <div class="slotgrid">${held.map(([a, i]) => { const x = a && SUB.actors[a], ch = changed.get(id + ':' + i) || ''; return a
      ? `<div class="tile slot used ${ch} ${a === chosen ? 'lit' : ''}" data-slot="${i}" data-agent="${a}" ${open('agent:' + a)} style="--c:${A[a].c}"><div class="row sp"><span class="cap">Slot ${i + 1}</span>${dot(A[a].c, true)}</div><b class="nm">${a}</b><div class="muted" style="font-size:11.5px">${isLive() ? `last change ${minsAgo(x.since)}${x.resumeMs ? `<br>resume took ${x.resumeMs} ms` : ''}` : `up ${upText(x.since)}<br>resumed from snapshot ${minsAgo(x.since)}, ${x.resumeMs} ms`}</div>${isLive() ? '' : `<button class="pill suspend" data-suspend="${a}" title="Sample action: snapshot and suspend this actor">Suspend</button>`}</div>`
      : `<div class="tile slot free ${ch}" data-slot="${i}"><span class="cap">Slot ${i + 1}</span><b class="nm faint">free</b></div>`; }).join('')}${many ? `<div class="tile slot free"><span class="cap">${fmtN(w.slots.length - held.length)} more slots</span><b class="nm faint">${fmtN(w.slots.length - u)} free</b></div>` : ''}</div>
    <div class="two"><div>${suspendedList(w.pool)}</div><div>${events(w.pool)}</div></div>`;
  };
  return liveModal(1180, id, html, { reselect: (box, v) => { chosen = v; box.querySelector('.stag').innerHTML = html(); if (v) pick(v); }, mount: box => requestAnimationFrame(() => box.querySelector('.slot.lit')?.scrollIntoView({ block: 'nearest' })) });
}

/* "Hosted on" links, used by the agent modal and the agent cards. */
function hostedOn(id) {
  const x = SUB.actors[id], w = x && workerById(x.worker), c = A[id].c;
  if (id === OUTSIDERS) return '<span class="faint">Not an agent: calls from people and API clients</span>';
  const pool = poolFor(id), poolBtn = pool ? `<button class="crumb" data-open="pool:${pool}">${shortPool(pool)}</button>` : '<span class="faint">pool not recorded</span>';
  if (!w) return `<span class="faint">${A[id].running ? 'Hosted on:' : 'Suspended · pool'}</span> ${poolBtn} <span class="faint">· worker not recorded</span>`;
  return A[id].running
    ? `<span class="faint">Hosted on:</span> ${poolBtn} › <button class="crumb" data-open="worker:${w.id}">${w.id}</button>${x.slot === null ? '' : ` › <button class="crumb" data-open="worker:${w.id}:${id}" style="--c:${c}">slot ${x.slot + 1}</button>`}`
    : `<span class="faint">Suspended ${minsAgo(x.since)} · snapshot on</span> <button class="crumb" data-open="worker:${w.id}">${w.id}</button>${isLive() ? '' : ` <button class="crumb" data-resume="${id}">Resume from snapshot</button>`}`;
}
const hostChip = id => {
  const x = SUB.actors[id];
  if (!x || id === OUTSIDERS) return '';
  if (!x.worker) return `<span class="hostchip off">${A[id].running ? 'worker not recorded' : '⏸ suspended'}</span>`;
  return A[id].running ? `<button class="hostchip" data-open="worker:${x.worker}:${id}" style="--c:${A[id].c}" title="Hosted on ${x.worker}">Hosted on ${x.worker}</button>` : `<button class="hostchip off" data-open="worker:${x.worker}" title="Snapshot on ${x.worker}">⏸ suspended ${minsAgo(x.since)}</button>`;
};

/* ---------- resume and suspend (sample actions, and a slow background rhythm in Live) ---------- */
function setRunning(id, on) {
  const x = SUB.actors[id];
  if (x.running === on) return false;
  changed = new Map();
  if (on) {
    let w = workerById(x.worker);
    if (!w.slots.includes(null)) w = SUB.workers.find(v => v.pool === w.pool && v.slots.includes(null)) || SUB.workers.find(v => v.slots.includes(null));
    if (!w) return false;
    x.worker = w.id; x.slot = w.slots.indexOf(null); w.slots[x.slot] = id; changed.set(w.id + ':' + x.slot, 'fill');
  } else {
    workerById(x.worker).slots[x.slot] = null; changed.set(x.worker + ':' + x.slot, 'empty'); x.slot = null;
  }
  x.running = on; x.since = 0;
  refreshPool(id);
  return true;
}
function refreshPool(id) {
  const card = document.querySelector('.poolcard');
  if (card) {
    const old = card.querySelector('.needle')?.style.transform;
    card.innerHTML = poolCardBody();
    const n = card.querySelector('.needle'), to = n.style.transform;
    if (old && old !== to) { n.style.transform = old; n.getBoundingClientRect(); n.style.transform = to; }
  }
  stack.forEach(r => r.refresh?.());
  document.querySelectorAll(`[data-hosted="${id}"]`).forEach(e => { e.innerHTML = hostedOn(id); });
  document.querySelectorAll(`[data-runstate="${id}"]`).forEach(e => { e.textContent = A[id].running ? 'running' : 'suspended'; });
  paintAgents();
  if (lodOn()) paintTopoLOD();
  if (picked) raise(picked);
}
/* Every nine seconds one actor changes state: suspend one, then resume it. */
let ambientAt = 0, ambientId = null;
function ambient(t) {
  if (!M || isLive() || window.AMBIENT === false || manual || motion() === 'off') return;
  if (!ambientAt) ambientAt = t;
  if (t - ambientAt < 9) return;
  ambientAt = t;
  // At five agents the suspended one wakes first; larger fleets turn over different actors.
  const idle = ambientId && A[ambientId] && !A[ambientId].running ? ambientId : FLEET === 5 ? AGENTS.find(a => !a.running)?.id : null;
  if (idle) { setRunning(idle, true); ambientId = null; return; }
  const busy = AGENTS.filter(a => a.running && !(picked || []).includes(a.id) && a.id !== CTX);
  const a = busy[Math.floor(Math.random() * busy.length)];
  if (a && setRunning(a.id, false)) ambientId = a.id;
}
