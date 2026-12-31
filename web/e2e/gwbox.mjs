// Checks: smaller centred agentgateway box, no text overlap in Topology, Replay matches Simulated layout.
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { waitSettled } from './settled.mjs'

let base = process.argv[2], server = null
if (!base) {
  const { preview } = await import('vite')
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } })
  base = server.resolvedUrls.local[0]
}
const browser = await chromium.launch()
let bad = 0
const ok = (c, m, note = '') => { console.log(`${c ? 'ok   ' : 'FAIL '}${m}${!c && note ? ` (${note})` : ''}`); if (!c) bad++ }

const checkNoOverlap = async (page, label) => {
  const res = await page.evaluate(() => {
    const svg = document.getElementById('topo');
    if (!svg) return { err: 'no #topo' };
    const texts = [...svg.querySelectorAll('text')].filter(t => {
      const s = getComputedStyle(t); if (s.display === 'none' || s.visibility === 'hidden' || !t.textContent.trim()) return false;
      const b = t.getBoundingClientRect(); return b.width > 1 && b.height > 1;
    }).map(t => ({ text: t.textContent.trim().slice(0, 30), r: t.getBoundingClientRect() }));
    const overlaps = [];
    for (let i = 0; i < texts.length; i++) {
      for (let j = i + 1; j < texts.length; j++) {
        const a = texts[i].r, b = texts[j].r;
        const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ix > 2 && iy > 2) overlaps.push(`${texts[i].text} vs ${texts[j].text}`);
      }
    }
    const gw = svg.querySelector('.gwbox rect');
    const quiet = svg.querySelector('#topoquiet rect');
    const gwR = gw ? gw.getBoundingClientRect() : null;
    const svgR = svg.getBoundingClientRect();
    const quietOverlap = gwR && quiet ? (() => { const q = quiet.getBoundingClientRect(); return Math.min(gwR.right, q.right) > Math.max(gwR.left, q.left) && Math.min(gwR.bottom, q.bottom) > Math.max(gwR.top, q.top); })() : false;
    return { textCount: texts.length, overlaps, gwRatio: gwR ? +(gwR.height / svgR.height).toFixed(2) : 0, quietOverlap, credKeys: svg.querySelectorAll('.credkey').length };
  });
  ok(!res.err && res.overlaps.length === 0, `${label}: no text overlaps in Topology`, res.overlaps?.slice(0, 3).join('; ') || res.err);
  ok(res.gwRatio > 0.15 && res.gwRatio < 0.62, `${label}: gateway box is compact and centred (ratio ${res.gwRatio})`);
  ok(!res.quietOverlap, `${label}: quiet note does not overlap gateway box`);
  return res;
};

for (const [w, h] of [[1280, 1024], [1440, 900], [1920, 1080], [1920, 1200], [2560, 1440], [720, 900], [390, 844]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${base}?oncall=0&fleet=5`);
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  await waitSettled(page, 500);
  const r = await checkNoOverlap(page, `${w}x${h} Flow`);
  if (w === 1440) ok(r.credKeys > 0, '1440x900: credential key markers drawn');
  if (w === 1440) {
    const kb = await page.locator('#topo .kagentbox').count();
    ok(kb >= 2, '1440x900: draws ' + kb + ' kagent instance boxes');
    await page.locator('[data-agf="egress-den"]').click();
    await waitSettled(page, 250);
    ok(new URL(page.url()).searchParams.get('agf') === 'egress-den', '1440x900: agent filter persists in URL (?agf=egress-den)');
    const faded = await page.locator('#topo .faded').count();
    ok(faded > 0, '1440x900: non-matching agent paths faded (' + faded + ' elements)');
    await page.locator('[data-agf-clear]').click();
    await waitSettled(page, 200);
    ok(!new URL(page.url()).searchParams.has('agf'), '1440x900: Clear all removes filter from URL');
  }
  if (w === 1440 || w === 390) {
    const simNav = await page.locator('#page nav.seg').boundingBox();
    await page.locator('#page button[data-mode="replay"]').click();
    await page.locator('#replaybar').waitFor({ timeout: 15000 });
    await waitSettled(page, 300);
    const repNav = await page.locator('#page nav.seg').boundingBox();
    ok(await page.locator('#embed').count() === 0 && await page.locator('#topo').isVisible(), `${w}x${h} Replay: uses v5 shell with #topo and #replaybar`);
    ok(Math.abs(simNav.y - repNav.y) < 4 && Math.abs(simNav.width - repNav.width) < 4, `${w}x${h} Replay: header layout matches Simulated`);
    await checkNoOverlap(page, `${w}x${h} Replay`);
  }
  ok(!errors.length, `${w}x${h}: no page errors`, errors.join('; '));
  await ctx.close();
}
await browser.close();
if (server) await new Promise(done => server.httpServer.close(done));
console.log(bad ? `${bad} FAILED` : 'ALL GWBOX CHECKS PASSED');
process.exit(bad ? 1 : 0);
