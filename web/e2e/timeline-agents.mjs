// The timeline and agents: highlighting, bucket popover, filtering, sparklines and agent lanes.
// Usage: node e2e/timeline-agents.mjs [base url] [screenshot directory]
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

async function panelShot(page, label, name) {
  if (!out) return;
  await page.locator('#timeline').evaluate(e => {
    for (let p = e.parentElement; p; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(p).overflowY)) {
        p.scrollTop += e.getBoundingClientRect().top - p.getBoundingClientRect().top - 8;
        return;
      }
    }
    window.scrollBy(0, e.getBoundingClientRect().top - 8);
  });
  await waitSettled(page, 150);
  await page.screenshot({ path:join(out, label + '-' + name + '.png') });
}


let failed = false;
try {
  const configs = process.env.LINKS_ALL === '1'
    ? [[1024,720,'light'],[1024,720,'dark'],[1440,900,'light'],[1440,900,'dark'],[390,844,'light'],[390,844,'dark']]
    : [[1440,900,'light'],[1024,720,'dark'],[390,844,'light']];
  for (const [w,h,theme] of configs) {
    if (process.env.LINKS_ONLY && process.env.LINKS_ONLY !== w+'x'+h+'-'+theme) continue;
    const label=w+'x'+h+'-'+theme, touch=w<1100;
    let opened, page;
    try {
      opened=await openPage(w,h,theme);
      page=opened.page;
      const {f,errors}=opened;
      const press=async locator=>{
        // Live updates can replace a list row before it is pressed.
        for(let attempt=0;;attempt++){
          try{
            await locator.scrollIntoViewIfNeeded();
            if(touch) await locator.tap(); else await locator.click();
            break;
          }catch(e){
            if(attempt>=2||!String(e.message).includes('Element is not attached to the DOM'))throw e;
            await waitSettled(page,250);
          }
        }
        await waitSettled(page,100);
      };
      const visible=selector=>page.locator(selector).filter({visible:true});

      await panelShot(page,label,'after-live');
      assert.equal(await page.locator('#timeline .tl-agent-lane').count(),0,label+': agent lanes start collapsed');
      await press(page.locator('[data-tla-toggle]'));
      let lanes=await page.evaluate(()=>{
        const l=document.querySelector('#timeline [data-tl-lanes]');
        const main=l.querySelector('.tl-lane[data-lane="agents"] .tl-cells').getBoundingClientRect();
        const rows=[...l.querySelectorAll('.tl-agent-lane')];
        const d=tlaData();
        const ticks=[...document.querySelectorAll('#timeline [data-tl-axis] .tl-tick')].map(e=>+e.dataset.time);
        const tl=document.querySelector('#timeline').getBoundingClientRect();
        return {
          total:d.ranked.length,
          rows:rows.map(r=>{
            const c=r.querySelector('.tl-cells').getBoundingClientRect();
            return {id:r.dataset.agentLane,name:r.querySelector('button').textContent,
              count:[...r.querySelectorAll('i')].reduce((s,e)=>s+(+e.dataset.count),0),
              expected:d.agents.get(r.dataset.agentLane).count,
              cells:r.querySelectorAll('i').length,left:c.left,right:c.right};
          }),
          main:{left:main.left,right:main.right},n:d.n,start:+l.dataset.start,end:+l.dataset.start+(+l.dataset.span)*(+l.dataset.n),
          ticks, timelineBottom:tl.bottom,
          following:[...document.querySelectorAll('#page>.topo,#page>.agents,#page>.events')].map(e=>e.getBoundingClientRect()).filter(r=>r.height&&r.bottom>tl.bottom-1).map(r=>r.top),
          order:[...l.querySelectorAll('.tl-lane')].map(e=>e.dataset.lane||'agent')
        };
      });
      const initial=w<=600?3:5;
      assert.equal(lanes.rows.length,Math.min(initial,lanes.total),label+': initial number of agent lanes');
      assert.deepEqual(lanes.order.slice(0,4),['agents','mcp','llm','agent'],label+': agent lanes follow the existing lanes');
      for(const r of lanes.rows){
        assert.ok(r.name.length>0,label+': agent lane has a name');
        assert.equal(r.cells,lanes.n,label+': agent lane shares the timeline buckets');
        assert.equal(r.count,r.expected,label+': agent lane counts');
        assert.ok(Math.abs(r.left-lanes.main.left)<1.5 && Math.abs(r.right-lanes.main.right)<1.5,label+': agent lane aligns with the axis '+JSON.stringify(r));
      }
      assert.ok(lanes.ticks.every(t=>t>=lanes.start-1000&&t<=lanes.end+1000),label+': shared axis');
      assert.ok(lanes.following.every(t=>t>=lanes.timelineBottom-1),label+': expanded timeline does not overlap the panels below '+JSON.stringify(lanes));
      if(lanes.total>initial){
        await press(page.locator('[data-tla-more="more"]'));
        assert.ok(await page.locator('#timeline .tl-agent-lane').count()>initial,label+': show more adds agent lanes');
        await press(page.locator('[data-tla-toggle]'));
        await press(page.locator('[data-tla-toggle]'));
        assert.equal(await page.locator('#timeline .tl-agent-lane').count(),initial);
      } else assert.ok(!server,label+': fixture has enough agents to show more');

      await page.evaluate(()=>window.scrollTo(0,0));
      await page.evaluate(t=>{tlScrub(t);TLA.focus=null;tlaRender();},f.busy);
      await waitSettled(page,150);

      const highlight=()=>page.evaluate(()=>{
        const b=tlCurrentBucket(), idx=tlaIndex();
        const active=new Set(tlaSource().filter(e=>tlIn(e.ts,b)).map(e=>tlaEventId(e,idx)).filter(Boolean));
        const result=[];
        for(const el of document.querySelectorAll(TLA_SELECTOR)){
          const id=el.dataset.open.slice(6);
          const root=el.closest('#topo')?'topology':el.closest('.agents')?'agents':'phone';
          const st=getComputedStyle(el);
          result.push({id,root,expected:active.has(id),active:el.classList.contains('tla-active'),dim:el.classList.contains('tla-dim'),opacity:+st.opacity});
        }
        return result;
      });
      const checkHighlights=async (when)=>{
        // Idle agents are hidden by default; show them to check their dimmed state.
        const idle=page.locator('#page > .agents [data-tla-idle]');
        if(await idle.count() && await idle.isVisible() && await idle.getAttribute('aria-expanded')!=='true'){
          await idle.dispatchEvent('click');
          await waitSettled(page,100);
        }
        const rows=await highlight();
        assert.ok(rows.some(r=>r.root==='agents'),label+': Agents panel is present');
        for(const r of rows){
          assert.equal(r.active,r.expected,label+': '+when+' highlight '+JSON.stringify(r));
          assert.equal(r.dim,!r.expected,label+': '+when+' dimming '+JSON.stringify(r));
          if(r.dim) assert.ok(r.opacity>.4&&r.opacity<1,label+': gentle dimming');
        }
        return rows;
      };
      let hs=await checkHighlights('scrubbing');
      assert.ok(hs.some(r=>r.active),label+': busy bucket highlights agents');
      if(out){
        await page.evaluate(()=>{TLA.open=false;paintTimeline();});
        await panelShot(page,label,'after-replay');
        await page.evaluate(()=>{TLA.open=true;paintTimeline();});
        await panelShot(page,label,'expanded');
      }

      const spark=async()=>page.evaluate(()=>{
        const w=tlWindow(),d=tlaData();
        return [...document.querySelectorAll('#topo g[data-open^="agent:"]')].map(g=>{
          const s=g.querySelector('.tla-spark'),name=g.querySelector(':scope > text'),count=g.querySelector(':scope > text.count');
          const card=g.querySelector(':scope > rect');
          const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height};};
          return {id:g.dataset.open.slice(6),text:name?.firstChild?.nodeValue,original:name?._tlaOriginal??name?.firstChild?.nodeValue,exists:!!s,visible:!!s&&getComputedStyle(s).display!=='none',
            start:s?+s.dataset.start:0,end:s?+s.dataset.end:0,window:[Math.round(w.start),Math.round(w.end)],
            count:s?+s.dataset.count:0,expected:d.agents.get(g.dataset.open.slice(6))?.count||0,
            spark:box(s),name:box(name),counter:box(count),card:box(card),badge:box(g.querySelector('.statebadge > rect'))};
        });
      });
      if(w<=600){
        await page.evaluate(()=>{phoneDiagram=true;repaintTopo();});
        await waitSettled(page,100);
        const sp=await spark();
        assert.ok(sp.length&&sp.every(s=>!s.visible),label+': phone hides sparklines');
        await page.evaluate(()=>{phoneDiagram=false;repaintTopo();});
      }else{
        for(const grouped of [false,true]){
          if(grouped){
            await page.evaluate(()=>{
              TG.grouped=true;TG.open=new Set(topoAgents().map(a=>a.namespace));repaintTopo();tlPaintTopo();
            });
            await waitSettled(page,100);
          }
          if(grouped&&out&&w===1024)await panelShot(page,label,'namespaces');
          const sp=await spark();
          assert.ok(sp.length,label+': topology has agents');
          for(const s of sp){
            assert.ok(s.exists&&s.visible,label+': sparkline exists '+s.id);
            assert.deepEqual([s.start,s.end],s.window,label+': sparkline uses timeline window');
            assert.equal(s.count,s.expected,label+': sparkline counts');
            assert.ok(s.spark.w>=(w>=1100?14:24),label+': sparkline is readable '+JSON.stringify(s));
            assert.ok(s.spark.l>=s.card.l-1&&s.spark.r<=s.card.r+1,label+': sparkline stays inside its row '+JSON.stringify(s));
            const overlap=(a,b)=>a&&b&&Math.min(a.r,b.r)-Math.max(a.l,b.l)>1&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>1;
            assert.ok(!overlap(s.spark,s.name)&&!overlap(s.spark,s.counter)&&!overlap(s.spark,s.badge),label+': sparkline does not overlap labels '+JSON.stringify(s));
            assert.equal(s.text,s.original,label+': sparkline preserves the original agent name '+s.id);
          }
        }
        await page.evaluate(()=>{TG.grouped=false;repaintTopo();tlPaintTopo();});
      }

      await page.evaluate(t=>{
        tlScrub(t);
        tlSetWindow(t-30*60000,t+30*60000,null,false);
        tlScrub(t);
      },f.busy);
      await waitSettled(page,100);
      if(w>600){
        const sp=await spark();
        for(const s of sp) assert.deepEqual([s.start,s.end],s.window,label+': zoom updates sparklines');
      }
      await panelShot(page,label,'popover');

      const openPopover=async()=>{
        const i=await page.evaluate(()=>{
          const l=document.querySelector('#timeline [data-tl-lanes]'),d=tlaData();
          return Math.max(0,Math.min(d.n-1,Math.floor((ACT.at-d.start)/d.span)));
        });
        // Choose a lane with activity where possible.
        const lane=await page.evaluate(i=>{
          const l=document.querySelector('#timeline [data-tl-lanes]');
          const k=l._kinds[i];
          return k.mcp?'mcp':k.llm?'llm':'agents';
        },i);
        const cell=page.locator('#timeline .tl-lane[data-lane="'+lane+'"] .tl-cells i').nth(i);
        await cell.scrollIntoViewIfNeeded();
        // Use the centre of the bucket, because very narrow cells have small gaps between them.
        const p=await cell.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};});
        if(touch) await page.touchscreen.tap(p.x,p.y); else await page.mouse.click(p.x,p.y);
        await waitSettled(page,150);
        return i;
      };
      await openPopover();
      const pop=page.locator('#timeline [data-tl-tip].tla-pop');
      assert.equal(await pop.isVisible(),true,label+': bar opens the agent popover');
      const popData=await page.evaluate(()=>{
        const b=tlCurrentBucket(),idx=tlaIndex(),counts={};
        for(const e of tlaSource()) if(tlIn(e.ts,b)){const id=tlaEventId(e,idx);if(id)counts[id]=(counts[id]||0)+1;}
        const p=document.querySelector('.tla-pop'),r=p.getBoundingClientRect();
        return {counts,items:[...p.querySelectorAll('[data-tla-jump]')].map(e=>[e.dataset.tlaJump,+e.querySelector('b').textContent.replace(/,/g,'')]),
          bounds:[r.left,r.top,r.right,r.bottom],width:innerWidth,height:innerHeight};
      });
      assert.ok(popData.items.length>0&&popData.items.length<=5,label+': popover is a short list');
      for(const [id,n] of popData.items) assert.equal(n,popData.counts[id],label+': popover count for '+id);
      assert.ok(popData.bounds[0]>=0&&popData.bounds[1]>=0&&popData.bounds[2]<=popData.width+1&&popData.bounds[3]<=popData.height+1,label+': popover fits in the viewport '+JSON.stringify(popData.bounds));
      if(out) await page.screenshot({path:join(out,label+'-popover-open.png')});

      const chosen=popData.items[popData.items.length-1][0];
      await press(pop.locator('[data-tla-jump]').last());
      await waitSettled(page,200);
      assert.equal(await pop.count(),0,label+': choosing an agent closes the popover');
      const jumped=await page.evaluate(id=>{
        const els=[...document.querySelectorAll('[data-open^="agent:"]')].filter(e=>e.dataset.open==='agent:'+id);
        const inspect=el=>{
          if(!el)return null;
          const r=el.getBoundingClientRect();
          let visible=tlaVisible(el);
          const panel=el.closest('.agents,.topo');
          for(let p=el.parentElement;p&&visible;p=p.parentElement){
            if(p===panel)break;
            const cs=getComputedStyle(p);
            if(/(auto|scroll|hidden)/.test(cs.overflowY)||/(auto|scroll|hidden)/.test(cs.overflowX)){
              const q=p.getBoundingClientRect();
              if(r.bottom<=q.top||r.top>=q.bottom||r.right<=q.left||r.left>=q.right)visible=false;
            }
          }
          return {focused:el.classList.contains('tla-focus'),visible,inViewport:r.bottom>0&&r.top<innerHeight};
        };
        return {topo:inspect(els.find(e=>e.closest('.topo')&&tlaVisible(e))),list:inspect(els.find(e=>e.closest('.agents'))),ctx:CTX};
      },chosen);
      assert.ok(jumped.topo?.focused&&jumped.topo.visible&&jumped.topo.inViewport,label+': jump shows the agent in Topology '+JSON.stringify(jumped));
      assert.ok(jumped.list?.focused&&jumped.list.visible,label+': jump shows the agent in the list '+JSON.stringify(jumped));
      assert.equal(jumped.ctx,null,label+': jumping does not filter the page');

      const assertFilter=async id=>{
        await waitSettled(page,350);
        const state=await page.evaluate(id=>{
          const chip=[...document.querySelectorAll('#page [data-ctxchip]')];
          const l=document.querySelector('#timeline [data-tl-lanes]');
          const idx=tlaIndex(),w=tlWindow();
          const own=tlaSource().filter(e=>e.ts>=w.start&&e.ts<=w.end+(ACT.zoom?0:60000)&&tlaEventId(e,idx)===id);
          return {ctx:CTX,chips:chip.map(e=>e.textContent.replace(/\s+/g,' ').trim()),name:BASE.agents.find(a=>a.id===id)?.name,
            total:l._kinds.reduce((s,k)=>s+k.agents+k.mcp+k.llm,0),
            lanes:[...l._agents.reduce((s,m)=>{for(const k of m.keys())s.add(idx.map.get(k)||k);return s;},new Set())],
            own:own.length};
        },id);
        assert.equal(state.ctx,id,label+': agent tap filters timeline');
        assert.equal(state.chips.length,1,label+': one filter chip '+JSON.stringify(state));
        assert.ok(state.chips[0].includes('Timeline: '+state.name),label+': filter chip text '+state.chips[0]);
        assert.equal(state.total,state.own,label+': timeline contains only that agent '+JSON.stringify(state));
      };
      const clearFilter=async()=>{
        await press(page.locator('#timeline [data-ctx-clear]'));
        await waitSettled(page,200);
        assert.equal(await page.evaluate(()=>CTX),null,label+': removing the chip clears the filter');
        assert.equal(await page.locator('#page [data-ctxchip]').count(),0);
      };

      const topoAgent=visible('.topo [data-open^="agent:"]').first();
      const topoId=(await topoAgent.getAttribute('data-open')).slice(6);
      await press(topoAgent);
      await assertFilter(topoId);
      await panelShot(page,label,'filtered');
      await clearFilter();

      const firstCard=visible('#page .agents .agentrow').first();
      const cardId=await firstCard.getAttribute('data-id');
      const card=page.locator('#page .agents .agentrow').filter({has:page.locator('.nm')}).and(page.locator('#page .agents [data-id='+JSON.stringify(cardId)+']')).filter({visible:true}).first();
      await press(card.locator('.nm'));
      await assertFilter(cardId);
      await clearFilter();

      await page.evaluate(t=>{TLA.focus=null;tlResetZoom();tlScrub(t);},f.empty);
      await waitSettled(page,150);
      hs=await checkHighlights('empty bucket');
      assert.ok(hs.every(r=>!r.active),label+': empty bucket highlights no agents');

      await page.evaluate(t=>{tlScrub(t);tlPlay();},f.busy);
      await page.waitForTimeout(350);
      await page.evaluate(()=>{tlStop();tlPaintTopo();});
      await checkHighlights('playback');

      await press(page.locator('[data-tla-toggle]'));
      assert.equal(await page.locator('#timeline .tl-agent-lane').count(),0,label+': agent lanes collapse again');
      await page.evaluate(()=>{tlBackLive();});
      await waitSettled(page,250);
      assert.equal(await page.locator('#page .tla-active,#page .tla-dim').count(),0,label+': live view clears replay highlighting');
      const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(overflow<=1,label+': no horizontal page overflow ('+overflow+'px)');
      assert.deepEqual(errors,[],label+': no script errors');
      console.log('ok   '+label+': timeline and agent links'+(touch?' (touch)':''));
    } catch(e) {
      failed=true;
      console.error('failed '+label,e);
      if(page&&out) await page.screenshot({path:join(out,label+'-failed.png')}).catch(()=>{});
      if(opened?.errors.length) console.error('page errors',opened.errors);
      break;
    } finally {
      if(opened) await opened.ctx.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(failed?1:0);
