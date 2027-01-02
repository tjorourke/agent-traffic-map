/* Starts the page, and checks that the numbers on screen agree with each other. */
const BUILD = { ...BUILD_BASE, mcp: mcpModal, pool: poolModal, worker: workerModal, advice: adviceModal };

window.selfCheck = () => {
  const bad = [];
  let n = 0;
  const eq = (name, got, want) => { n++; const ok = got === want; if (!ok) bad.push(`${name}: got ${got}, expected ${want}`); };
  const add = l => l.reduce((s, v) => s + v, 0);
  const gwIds = [...D.gateways.map(g => g.id), 'egress'];
  eq('denied = sum over agents', add(AGENTS.map(a => a.denied)), DENIED);
  eq('denied = sum over gateways and egress', add(gwIds.map(g => callsOf(deniedAt(g)))), DENIED);
  eq('denied = sum over destinations', add(Object.keys(DEST).map(d => deniedTo(d))), DENIED);
  eq('requests = sum over agents', add(AGENTS.map(a => a.calls)), TOTAL);
  eq('requests = sum over destinations', add(Object.keys(DEST).map(d => callsOf(routesTo(d)))), TOTAL);
  eq('MCP requests = sum over servers', add(SERVERS.map(s => callsOf(routesTo(s).filter(isMCP)))), TOOLCALLS);
  // A call with no tool name (refused before one was read) belongs to no tool.
  eq('MCP requests = sum over tools', add(SERVERS.flatMap(s => D.tools[s].map(t => callsOf(routesTool(s, t))))) + callsOf(ROUTES.filter(r => isMCP(r) && r.item === '(no tool)')), TOOLCALLS);
  const txt = s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim();
  if (view === 'overview' && !embedOn()) {
    eq('KPI card', txt('[data-open="kpi:denied"] .kv'), `${fmtN(DENIED)} requests`);
    if (SUB.workers.length) eq('pool card used slots', txt('.poolcard [data-used]'), fmtN(usedCount(SUB.workers)));
    eq('agents panel live count', txt('.agents .livecount'), liveCount());
    if (CTX) { eq('every route is the filtered agent', ROUTES.every(r => r.agent === CTX), true); eq('every event is the filtered agent', EVENTS.every(e => e[1] === CTX), true); }
    for (const g of D.gateways) eq(`${g.id} card`, txt(`#topo [data-open="gateway:${g.id}"] .count`), countLines(gwSeen(g.id))[0]);
    if (lodOn()) eq('namespace nodes add up to the fleet', add(lodNamespaces().map(g => g.agents.length)), topoAgents().length);
  }
  return { checked: n, failed: bad };
};

const asked = { '5': 5, '50': 50, '1k': 1000, '1000': 1000, '10k': 10000, '10000': 10000 }[Q.get('fleet')];
if (asked) S.fleet = asked;
fit();
applySettings();
if (['light', 'dark'].includes(Q.get('theme'))) S.theme = Q.get('theme');
const onAdvisor = readHash();
view = onAdvisor ? 'advisor' : 'overview';
window.capture = () => { manual = true; cancelAnimationFrame(raf); };
const started = () => {
  setTheme(S.theme, false);
  document.body.offsetHeight;
  window.firstRenderMs = performance.now();
  // The loading screen stays until the fonts and the backdrop are in, then fades away over the drawn page.
  Promise.all([document.fonts.ready, window.bgReady]).then(([, bg]) => {
    window.frame(now); window.bgMs = bg; window.ready = true; run();
    const el = document.getElementById('loading');
    window.shownMs = performance.now();
    if (el) { el.classList.add('done'); setTimeout(() => el.remove(), manual || motion() === 'off' ? 0 : 450); }
    setTimeout(() => { paintBackdrop(true); window.loadArt(); }, 1200);
  });
};
// A link to Replay, the Exploded view or the finance story opens it here. Links to the old classic page land here too.
REPLAY = Q.get('mode') === 'replay'; // ?trace= and ?span= without mode=replay open the whole-trace panel (wholetrace.js)
// An old ?view=exploded link opens Flow; the parameter is dropped from the address.
const financeLink = Q.get('mode') === 'party' || Q.get('story') === 'finance';
const linked = ['trace', 'span'].filter(k => Q.get(k)).map(k => `&${k}=${encodeURIComponent(Q.get(k))}`).join('') + (location.hash.startsWith('#agent=') ? location.hash : '');
if (asked || Q.has('party') || financeLink) { mode = 'party'; derive(S.fleet); show(view); started(); }
else {
  setTheme(S.theme, false);
  loadLive(true).then(() => { if (REPLAY && !M) { mode = 'party'; derive(S.fleet); show(view); } if (REPLAY) { RECORDED = true; show(view); writeEmbedURL(); } started(); });
}
if (embedOn()) syncEmbed(linked);
if (financeLink) startFinance();
// Exploded view is gone: drop ?view= from the address once the page has decided what to show.
if (Q.has('view')) { const u = new URL(location.href); u.searchParams.delete('view'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
