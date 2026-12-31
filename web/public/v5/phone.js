/* "Connect a phone", in the account menu: a QR code the phone app scans to set itself up.
   The code holds this server's address and its read-only status token, so the server draws it for a
   signed-in session only (GET api/phone/connect) and this page asks for it when the panel is opened,
   keeps it nowhere else, and drops it when the panel closes. */
const PHONE = { open: false, busy: false, error: '', data: null };

function phonePanel() {
  if (PHONE.busy) return '<div class="muted" role="status">Drawing the code…</div>';
  if (PHONE.error) return `<div class="gwtest bad" role="alert">${esc(PHONE.error)}</div>`;
  const d = PHONE.data; if (!d) return '';
  // The picture comes from this server as an SVG of plain squares; it is shown as an image, so nothing in it can run.
  return `<img class="phoneqr" alt="QR code that connects the phone app to ${esc(d.host)}" src="data:image/svg+xml;base64,${btoa(d.qr)}">
    <div class="who"><b>${esc(d.host)}</b><small>In the Agent Traffic app, open Settings and press Scan QR code. The phone's own camera works too.</small></div>
    <small class="phonewarn">The code carries the read-only status token. Anyone who photographs it can read this server's status, so close this when you are done.</small>`;
}
function paintPhone() {
  const el = document.getElementById('phonepanel'); if (!el) return;
  el.hidden = !PHONE.open;
  el.innerHTML = PHONE.open ? phonePanel() : '';
  document.querySelector('[data-phone]')?.setAttribute('aria-expanded', PHONE.open);
}
function closePhone() { PHONE.open = false; PHONE.data = null; PHONE.error = ''; paintPhone(); }
async function openPhone() {
  PHONE.open = true; PHONE.busy = true; PHONE.error = ''; PHONE.data = null; paintPhone();
  try {
    const r = await fetch('api/phone/connect', { cache: 'no-store', headers: { 'X-CSRF-Token': AUTH.csrf } });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { PHONE.busy = false; PHONE.open = false; return loadAuth(); }
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    PHONE.data = j;
  } catch (e) { PHONE.error = `The code could not be drawn: ${e.message}.`; }
  PHONE.busy = false;
  // The menu may have been closed while the server answered: then the code is not kept.
  if (document.getElementById('authmenu')?.hidden !== false) return closePhone();
  paintPhone();
}
/* The menu's own markup, added by authChip() for a signed-in visitor only. */
const phoneMenuItem = () => '<button type="button" role="menuitem" data-phone aria-expanded="false" aria-controls="phonepanel">Connect a phone</button><div id="phonepanel" class="phonepanel" hidden></div>';
document.addEventListener('click', e => {
  if (e.target.closest?.('[data-phone]')) { e.preventDefault(); e.stopPropagation(); return PHONE.open ? closePhone() : openPhone(); }
  // Any click that closes the account menu takes the code with it.
  if (PHONE.open && !e.target.closest?.('#authmenu')) closePhone();
}, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && PHONE.open) closePhone(); }, true);
