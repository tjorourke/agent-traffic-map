/* Links out of this page: an agent's own page in the kagent UI, and a gateway's own web UI.
   Both open in a new tab and are only ever links: this page sends nothing to either.
   The kagent address comes with /api/v5 (kagentUiUrl, from KAGENT_UI_URL on the server); a gateway's
   comes from its entry in the external-gateways registry (uiUrl). No address, no link.
   They are for Live only: sample agents and the "not an agent" callers exist in neither console. */
const linkHref = u => { try { const x = new URL(String(u || '')); return /^https?:$/.test(x.protocol) && !x.username && !x.password ? x.href : ''; } catch { return ''; } };
const linksLive = () => typeof isLive === 'function' && isLive();
const outArrow = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" style="flex:none;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
const outLink = (kind, href, text, label) => `<a class="pill extlink" data-extlink="${kind}" href="${esc(href)}" target="_blank" rel="noopener" aria-label="${esc(label)} (opens in a new tab)" title="${esc(href)}" style="cursor:pointer;pointer-events:auto;text-decoration:none;color:var(--ink);gap:6px">${text}${outArrow}</a>`;

/* The base address of the kagent UI, or '' when the server has none or the page is not Live. */
function kagentBase() {
  if (!linksLive() || typeof liveData === 'undefined' || !liveData) return '';
  return linkHref(liveData.kagentUiUrl).replace(/\/+$/, '');
}
/* An agent's page in the kagent UI: <base>/agents/<namespace>/<name>. Takes an agent or its id.
   '' for anything that is not a kagent Agent in the cluster. */
function kagentUrl(agent) {
  const a = typeof agent === 'string' ? (typeof A === 'undefined' ? null : A[agent]) : agent, base = kagentBase();
  if (!base || !a || !a.name || !a.namespace || a.namespace === 'outside' || (typeof OUTSIDERS !== 'undefined' && a.id === OUTSIDERS)) return '';
  return `${base}/agents/${encodeURIComponent(a.namespace)}/${encodeURIComponent(a.name)}`;
}
/* The anchor for kagentUrl, or ''. */
function kagentLink(agent, text = 'Open in kagent') {
  const href = kagentUrl(agent), a = typeof agent === 'string' && typeof A !== 'undefined' ? A[agent] : agent;
  return href ? outLink('kagent', href, text, `Open ${a.name} in kagent`) : '';
}
/* The same link on the canvas: a pill beside the Open pill of the selected agent in the Topology. */
function kagentPill(agent, x, y, h) {
  const href = kagentUrl(agent), a = typeof agent === 'string' && typeof A !== 'undefined' ? A[agent] : agent;
  if (!href) return '';
  return `<a class="extpill" data-extlink="kagent" href="${esc(href)}" target="_blank" rel="noopener" aria-label="Open ${esc(a.name)} in kagent (opens in a new tab)" style="cursor:pointer"><title>${esc(href)}</title><rect x="${x}" y="${y - h / 2}" width="62" height="${h}" rx="${h / 2}" style="fill:var(--solid);stroke:var(--accent);stroke-width:1.5"/><text x="${x + 31}" y="${y + 4}" text-anchor="middle" font-size="11.5" font-weight="600" style="fill:var(--ink);pointer-events:none">kagent ↗</text></a>`;
}
/* A gateway's own web UI, when its registry entry has one. Takes a gateway of D.gateways or its id. */
function gatewayUiUrl(gw) {
  const g = typeof gw === 'string' ? (typeof D === 'undefined' ? null : (D.gateways || []).find(x => x.id === gw || x.name === gw)) : gw;
  return linksLive() && g ? linkHref(g.uiUrl) : '';
}
function gatewayUiLink(gw, text = 'Open in agentgateway UI') {
  const href = gatewayUiUrl(gw);
  return href ? outLink('agentgateway', href, text, 'Open this gateway in the agentgateway UI') : '';
}
/* The Exploded view moves the Open pill with its agent and knows nothing of this one, so the canvas pill
   is put away while the Topology is exploded. The link beside Open details stays. */
document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '#topo.xp a.extpill{display:none}a.extpill:focus-visible{outline:none}a.extpill:focus-visible rect{stroke:var(--ink) !important;stroke-width:2 !important}a.extlink:hover{border-color:var(--accent)}a.extlink:focus-visible{outline:2px solid var(--ink);outline-offset:2px}' }));
/* A click or a key on one of these links is the link's alone: it must not also select the agent row or
   open the card it sits in. The browser still follows the link. */
for (const type of ['click', 'dblclick', 'pointerdown', 'mousedown', 'keydown']) {
  document.addEventListener(type, e => {
    if (!e.target.closest?.('a[data-extlink]')) return;
    if (type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.stopPropagation();
  }, true);
}
