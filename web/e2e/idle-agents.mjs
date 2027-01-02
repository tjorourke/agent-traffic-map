// The Agents list hides agents with no activity in the timeline window.
// Usage: node e2e/idle-agents.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { waitSettled } from './settled.mjs';

let base = process.argv[2], server = null;
const out = process.argv[3] || '';
if (!base) {
  const { preview } = await import('vite');
  server = await preview({ root: fileURLToPath(new URL('..', import.meta.url)), preview: { port: 0, host: '127.0.0.1' } });
  base = server.resolvedUrls.local[0];
}
base = base.replace(/\/?$/, '/');
if (out) mkdirSync(out, { recursive: true });
const browser = await chromium.launch();

function fixtures() {
  const v = JSON.parse(readFileSync(new URL('./idle-live-fixture.json', import.meta.url), 'utf8'));
  const now = Date.now(), delta = now - Date.parse(v.generatedAt);
  const shift = s => s ? new Date(Date.parse(s) + delta).toISOString() : s;
  v.generatedAt = new Date(now).toISOString();
  v.range = '7d';
  for (const e of v.events) e.ts = shift(e.ts);
  for (const r of v.routes) r.last = shift(r.last);
  const route = structuredClone(v.routes.find(r => !r.historicalGateway && !r.bypass && r.kind !== 'egress' && v.agents.some(a => a.id === r.agent)) ||
    v.routes.find(r => !r.historicalGateway && v.agents.some(a => a.id === r.agent)));
  assert.ok(route, 'fixture has a route');
  const event = (ts, extra = {}) => ({
    ts: new Date(ts).toISOString(), agent: route.agent, title: route.kind === 'llm' ? 'LLM call · ' + route.item : 'Recorded tool call',
    detail: 'allowed', kind: 0, to: route.to, item: route.item, route: { ...route, calls: 1, last: new Date(ts).toISOString() }, ...extra
  });
  const events = [];
  for (let i = 0; i < 12; i++) {
    const ts = now - 2 * 86400e3 + i * 1000;
    events.push(event(ts, i === 0 ? { title:'sandbox resumed', detail:'Agent Substrate', kind:3, to:'', item:'', route:undefined } : {}));
  }
  events.push(event(now - 20 * 86400e3, { title:'Twenty days earlier' }));
  events.push(event(now - 10 * 60000, { title:'Recent event' }));
  let zoomWindow;
  const zoomEvents = [];
  {
    const start = now - 4 * 86400e3;
    const other = v.agents.find(a => a.id !== route.agent)?.id || route.agent;
    const gw = route.via?.[0] || v.gateways[0].id;
    const definitions = [
      [1, { agent:route.agent, to:'bypass-test', kind:'mcp', item:'direct-test', calls:31, via:[], bypass:true }, 2],
      [1, { agent:other, to:'egress-test', kind:'egress', item:'egress-test', calls:3, via:[], denied:{ at:'egress', policy:'atenet-egress' } }, 1],
      [2, { agent:route.agent, to:'mcp-ledger', kind:'mcp', item:'read_ledger', calls:3, via:[gw], denied:{ at:gw, policy:'tool-authz' } }, 1]
    ];
    for (const [count, r, kind] of definitions) {
      v.routes.push({ ...r, last:new Date(start + 8 * 60000).toISOString() });
      for (let i = 0; i < count; i++) {
        const ts = start + 8 * 60000 + zoomEvents.length * 100;
        zoomEvents.push({ ts:new Date(ts).toISOString(), agent:r.agent, title:'Zoomed request', detail:'', kind, to:r.to, item:r.item,
          route:{ ...r, calls:1, last:new Date(ts).toISOString() } });
      }
    }
    zoomWindow = { start, busy:start + 8 * 60000 + 200, empty:start + (14 * 60 + 43) * 1000 };
  }
  for (let j = 0; j < 5; j++) {
    const a = structuredClone(v.agents[j % 4]);
    a.id = 'extra-agent-' + (j + 1); a.name = a.id;
    a.identity.subject = a.namespace + '/' + a.id;
    v.agents.push(a);
  }
  for (let j = 0; j < Math.min(9, v.agents.length); j++) {
    const a = v.agents[j];
    for (let k = 0; k <= j % 4; k++) {
      const ts = now - 2 * 86400e3 + 2000 + k * (j < 3 ? 100 : 3600e3 * 3);
      events.push(event(ts, { agent:a.id, route:{ ...route, agent:a.id, calls:1, last:new Date(ts).toISOString() } }));
    }
  }
  events.push(...zoomEvents);
  events.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
  // The live feed contains only recent events, as the capped server feed does.
  const recent = events.filter(e => Date.parse(e.ts) > now - 3600e3).map(({ route, ...e }) => e);
  v.events = recent;
  v.eventTotal = events.length;
  const history = range => {
    const ms = { '1h':3600e3, '24h':86400e3, '7d':7 * 86400e3, '30d':30 * 86400e3 }[range];
    const list = events.filter(e => Date.parse(e.ts) >= now - ms);
    return { from:new Date(now - ms).toISOString(), to:new Date(now).toISOString(), earliest:list.at(-1)?.ts,
      events:list, servers:v.servers, llms:v.llms, coverage:[], truncated:false,
      retention:[{ source:'ClickHouse traces', hours:168, detail:'ClickHouse traces are kept for 7 days' }], warnings:[] };
  };
  return { v, history, zoomWindow, busy:now - 2 * 86400e3 + 5000, empty:now - 2 * 86400e3 - 12 * 3600e3 };
}

async function openPage(w, h, theme) {
  const ctx = await browser.newContext({ viewport:{ width:w, height:h }, colorScheme:theme, reducedMotion:'no-preference', hasTouch:w < 1100 });
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const f = fixtures();
  if (server) {
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v5') return route.fulfill({ json:{ ...f.v, range:u.searchParams.get('range') || '7d' } });
      if (u.pathname === '/api/timeline') return route.fulfill({ json:f.history(u.searchParams.get('range') || '7d') });
      if (u.pathname === '/api/snapshot') return route.fulfill({ json:{ events:[] } });
      return route.fulfill({ status:404, json:{ error:'not available in this test' } });
    });
  }
  await page.goto(base + '?oncall=0&theme=' + theme);
  await page.waitForFunction(() => window.ready && window.FACTORY && document.querySelector('.agents'), null, { timeout:30000 });
  await page.waitForFunction(() => typeof ACT !== 'undefined' && ACT.historyData && !ACT.historyLoading, null, { timeout:server ? 15000 : 130000 });
  await waitSettled(page, 300);
  const toast = page.locator('#approvals-toast');
  for (let i = 0; i < 20 && await toast.isVisible(); i++) await toast.locator('[data-approval-toast-dismiss]').click();
  if (!server) {
    const all = await page.evaluate(() => {
      tlResetZoom();
      const rows = tlReplayRows(), w = tlWindow(), n = tlBuckets(), span = (w.end - w.start) / n;
      const b = rows.find(e => e[5] && e[4] !== 3 && A[e[1]] && tlTs(e) >= w.start && tlTs(e) <= w.end && !DEST[e[5]]?.historicalGateway);
      let empty = null;
      for (let i = 1; i < n - 1; i++) {
        const a = w.start + i * span, z = a + span;
        if (!rows.some(e => tlTs(e) >= a && tlTs(e) < z)) { empty = a + span / 2; break; }
      }
      return { b:b ? tlTs(b) : null, empty };
    });
    f.busy = all.b; f.empty = all.empty;
  }
  return { ctx, page, errors, f };
}

let failed=false;
try{
 const all=[[1024,720,'light'],[1024,720,'dark'],[1440,900,'light'],[1440,900,'dark'],[390,844,'light'],[390,844,'dark']];
 const configs=process.env.IDLE_ALL==='1'||process.env.IDLE_ONLY?all:[[1024,720,'light'],[1440,900,'dark'],[390,844,'light']];
 for(const [width,height,theme] of configs){
   const label=width+'x'+height+'-'+theme;
   if(process.env.IDLE_ONLY&&process.env.IDLE_ONLY!==label)continue;
   let opened;
   try{
     opened=await openPage(width,height,theme);
     const {page,f,errors}=opened;
     const touch=width<1100;
     const press=async selector=>{
       const l=page.locator(selector);
       await l.scrollIntoViewIfNeeded();
       if(touch)await l.tap();else await l.click();
       await waitSettled(page,100);
     };
     const read=()=>page.evaluate(()=>{
       const toggle=document.querySelector('#page > .agents [data-tla-idle]');
       const panel=document.querySelector('#page > .agents'),w=tlaIdleWindow();
       const index=tlaIndex();
       const active=new Set();
       if(w)for(const e of tlaSource()){
         if(e.ts>=w.start&&(e.ts<w.end||(w.last&&e.ts===w.end))){
           for(const raw of [e.agent,tlaEventId(e,index)])if(raw)active.add(index.map.get(raw)||raw);
         }
       }
       return {
         full:matchAgents().map(a=>a.id),
         shown:agItems.filter(i=>i.a).map(i=>i.a.id),
         groups:agItems.filter(i=>i.g).map(i=>({name:i.g.ns,count:i.g.agents.length})),
         active:[...active],ctx:CTX,w,
         toggle:toggle&&!toggle.hidden?toggle.textContent:'',
         empty:panel.querySelector('.ag-empty-message')?.textContent||'',
         dom:[...panel.querySelectorAll('.agentrow')].map(e=>e.dataset.id)
       };
     });
     const same=(a,b,msg)=>assert.deepEqual([...a].sort(),[...b].sort(),label+': '+msg);
     const filtered=async name=>{
       await waitSettled(page,100);
       const s=await read();
       assert.ok(s.w,label+': '+name+' uses the timeline');
       const expected=s.full.filter(id=>s.active.includes(id)||id===s.ctx);
       same(s.shown,expected,name);
       const n=s.full.length-expected.length;
       assert.equal(s.toggle,n?'Show '+n+' idle '+(n===1?'agent':'agents'):'',label+': '+name+' toggle');
       assert.ok(s.dom.every(id=>expected.includes(id)),label+': rendered rows are active');
       return s;
     };
     const full=async name=>{
       await waitSettled(page,100);
       const s=await read();
       same(s.shown,s.full,name);
       assert.equal(s.toggle,'',label+': '+name+' has no idle control');
       return s;
     };

     await page.evaluate(()=>{tlBackLive();AG.group=true;AG.shut=new Set();paintAgents(true);});
     const initial=await full('initial live list');
     const times=await page.evaluate(()=>{
       const rows=tlReplayRows().filter(e=>A[e[1]]&&tlTs(e)>Date.now()-29*86400e3);
       const t=tlTs(rows[Math.min(rows.length-1,Math.floor(rows.length/2))]||rows[0]);
       return {t};
     });
     const t=server?f.zoomWindow.busy:times.t;

     await page.evaluate(t=>{tlSetWindow(t-15*60000,t+15*60000);},t);
     let s=await filtered('zoomed range');
     assert.ok(s.shown.length>0&&s.shown.length<initial.full.length,label+': some agents remain and idle agents are hidden '+JSON.stringify({shown:s.shown.length,full:initial.full.length}));

     const showPanel=async name=>{
       if(!out)return;
       await page.locator('#page > .agents').evaluate(e=>e.scrollIntoView({block:'start'}));
       await waitSettled(page,150);
       await page.screenshot({path:join(out,label+'-'+name+'.png')});
     };
     await showPanel('hidden');

     await press('#page > .agents [data-tla-idle]');
     s=await read();
     same(s.shown,s.full,'showing idle agents');
     assert.equal(s.toggle,'Hide idle agents');
     await showPanel('shown');
     await press('#page > .agents [data-tla-idle]');
     await filtered('hiding idle agents again');

     await press('[data-tl-pan="-1"]');
     await filtered('panned range');

     await page.evaluate(t=>{tlBackLive();tlScrub(t);},t);
     await filtered('replay position');

     await page.evaluate(t=>{tlBackLive();tlSetWindow(t-10*60000,t+20*60000,null,true);},t);
     await filtered('selected period');

     // Empty windows leave the control available.
     await page.evaluate(()=>{
       const b=tlPanBounds();
       const rows=tlReplayRows().map(tlTs).sort((a,b)=>a-b);
       let start=null;
       for(let i=1;i<rows.length;i++)if(rows[i]-rows[i-1]>20*60000&&rows[i-1]>Date.now()-29*86400e3){start=rows[i-1]+5*60000;break;}
       if(start==null)start=b.end-60000;
       tlSetWindow(start,start+5*60000,null,true);
     });
     s=await filtered('another window');
     if(!s.shown.length)assert.equal(s.empty,'No agents active in this window');

     await page.evaluate(t=>{tlScrub(t);tlSetWindow(t-15*60000,t+15*60000,null,true);},t);
     await press('#page > .agents [data-tla-idle]');
     await press('[data-tl-reset]');
     await full('Reset restores the full list during replay');

     await page.evaluate(t=>{tlScrub(t);tlSetWindow(t-15*60000,t+15*60000);},t);
     await filtered('new zoom after Reset');
     await press('[data-tl-live]');
     await full('Back to live restores the full list');
     assert.deepEqual(errors,[],label+': no browser errors');
     console.log('ok   '+label+': idle agents');
   }catch(e){
     failed=true;
     console.error('FAIL '+label+': '+(e.stack||e));
   }finally{
     if(opened)await opened.ctx.close();
   }
 }
}finally{
 await browser.close();
 if(server)await new Promise(resolve=>server.httpServer.close(resolve));
}
process.exit(failed?1:0);
