// Timeline panning with touch, mouse wheel, buttons and keyboard.
// Usage: node e2e/timeline-pan.mjs [base url] [screenshot directory]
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

let failed=false;
try {
  const configs=process.env.PAN_ALL==='1'||process.env.PAN_ONLY
    ? [[1024,720,'light'],[1024,720,'dark'],[1440,900,'light'],[1440,900,'dark'],[390,844,'light'],[390,844,'dark']]
    : [[1440,900,'light'],[1024,720,'dark'],[390,844,'light']];
  for(const [width,height,theme] of configs){
    const label=width+'x'+height+'-'+theme;
    if(process.env.PAN_ONLY && process.env.PAN_ONLY!==label)continue;
    const touch=width<1100;
    let ctx;
    try{
      ctx=await browser.newContext({viewport:{width,height},colorScheme:theme,hasTouch:true,reducedMotion:'no-preference'});
      const page=await ctx.newPage(),errors=[],requests=[];
      page.on('pageerror',e=>errors.push(e.message));
      const f=fixtures();
      page.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/timeline')requests.push(u.href);});
      if(server){
        await page.route(url=>url.pathname.startsWith('/api/'),async route=>{
          const u=new URL(route.request().url());
          if(u.pathname==='/api/v5')return route.fulfill({json:{...f.v,range:u.searchParams.get('range')||'7d'}});
          if(u.pathname==='/api/timeline'){
            const h=f.history(u.searchParams.has('from')?'30d':(u.searchParams.get('range')||'7d'));
            if(u.searchParams.has('from')){
              const from=Date.parse(u.searchParams.get('from')),to=Date.parse(u.searchParams.get('to'));
              h.from=new Date(from).toISOString();h.to=new Date(to).toISOString();
              h.events=h.events.filter(e=>Date.parse(e.ts)>=from&&Date.parse(e.ts)<=to);
              h.earliest=h.events.length?h.events.map(e=>e.ts).sort()[0]:undefined;
              h.truncated=false;h.warnings=[];
            }else{
              // Represent a live history that reached a source limit.
              h.truncated=true;
            }
            return route.fulfill({json:h});
          }
          if(u.pathname==='/api/snapshot')return route.fulfill({json:{events:[]}});
          return route.fulfill({status:404,json:{error:'not available in this test'}});
        });
      }
      await page.goto(base+'?oncall=0&theme='+theme);
      await page.waitForFunction(()=>window.ready&&window.FACTORY&&document.querySelector('.agents'),null,{timeout:30000});
      await page.waitForFunction(()=>typeof ACT!=='undefined'&&ACT.historyData&&!ACT.historyLoading,null,{timeout:server?15000:130000});
      await waitSettled(page,300);
      const toast=page.locator('#approvals-toast');
      for(let i=0;i<20&&await toast.isVisible();i++)await toast.locator('[data-approval-toast-dismiss]').click();

      await page.evaluate(()=>tlPreset('30d'));
      await page.waitForFunction(()=>ACT.historyData?.range==='30d'&&!ACT.historyLoading,null,{timeout:server?15000:130000});

      const read=()=>page.evaluate(()=>{
        const l=document.querySelector('#timeline [data-tl-lanes]'),w=document.querySelector('[data-tl-window]');
        const start=+l.dataset.start,end=start+(+l.dataset.span)*(+l.dataset.n);
        return {start:ACT.zoom?.start??start,end:ACT.zoom?.end??end,label:w.textContent,
          expected:tlFullWindow(tlWindow()),labelStart:+w.dataset.start,labelEnd:+w.dataset.end,
          laneStart:start,laneEnd:end,at:ACT.at,replay:tlScrubbed(),history:ACT.zoomHistory.length,
          scroll:document.getElementById('page').scrollTop+window.scrollY};
      });
      const prepare=async(kind='middle')=>{
        await page.evaluate(kind=>{
          tlStop();tlStopPanMomentum();
          if(typeof tlaClosePop==='function')tlaClosePop();
          tlResetZoom();
          const b=tlPanBounds(),span=6*3600e3;
          let rows=tlReplayRows().filter(e=>A[e[1]]&&tlTs(e)>b.start+span&&tlTs(e)<b.end-span);
          const chosen=rows.find(e=>e[1]&&tlTs(e)<Date.now()-3600e3)||rows[0];
          let centre=chosen?tlTs(chosen):Date.now()-12*3600e3;
          let start=Math.round(centre-span/2);
          if(kind==='left')start=Math.ceil(b.start)+10*60000;
          if(kind==='right')start=b.end-span-10*60000;
          ACT.zoom={start,end:start+span,range:dataRange,selection:true};
          tlScrub(start+span/2);
          ACT.zoomHistory=[];tlZoomGroup=null;
          TLA.open=true;paintTimeline();
        },kind);
        await page.locator('#timeline [data-tl-lanes]').evaluate(e=>e.scrollIntoView({block:'center'}));
        await waitSettled(page,100);
      };
      const sameWidth=(a,b,name)=>{
        assert.equal(b.end-b.start,a.end-a.start,label+': '+name+' keeps width');
        assert.equal(b.labelStart,Math.round(b.start),label+': label start follows '+name);
        assert.equal(b.labelEnd,Math.round(b.end),label+': label end follows '+name);
        assert.ok(b.label.includes(b.expected),label+': window label '+name);
        assert.equal(b.laneStart,b.start,label+': bars follow '+name);
        assert.ok(Math.abs(b.laneEnd-b.end)<1,label+': bar end follows '+name);
      };
      const checkLinked=async()=>{
        const c=await page.evaluate(()=>{
          const w=tlWindow(),b=tlCurrentBucket(),d=tlaData();
          const ticks=[...document.querySelectorAll('#timeline [data-tl-axis] .tl-tick')].map(e=>+e.dataset.time);
          const lanes=[...document.querySelectorAll('#timeline .tl-agent-lane')].map(l=>({
            id:l.dataset.agentLane,count:[...l.querySelectorAll('i')].reduce((s,e)=>s+Number(e.dataset.count||0),0),
            expected:d.agents.get(l.dataset.agentLane)?.count||0
          }));
          const note=document.querySelector('[data-tl-topo-note]');
          const all=document.querySelector('[data-evfilter="all"] .evn');
          return {w,b,d:{start:d.start,end:d.end},ticks,lanes,note:note?{start:+note.dataset.start,end:+note.dataset.end}:null,
            events:eventsShown().map(tlTs),ew:tlEventsWindow(),all:all?+all.textContent.replace(/[^0-9]/g,''):null};
        });
        assert.equal(c.d.start,c.w.start);
        assert.equal(c.d.end,c.w.end);
        assert.ok(c.ticks.every(t=>t>=c.w.start-1000&&t<=c.w.end+1000),label+': axis follows pan');
        for(const l of c.lanes)assert.equal(l.count,l.expected,label+': agent lane follows pan');
        assert.ok(c.note,label+': replay topology is shown');
        assert.equal(c.note.start,Math.round(c.b.start),label+': topology follows pan');
        assert.equal(c.note.end,Math.round(c.b.end),label+': topology end follows pan');
        assert.ok(c.events.every(t=>t>=c.ew.start&&t<=c.ew.end),label+': Events follows pan');
        if(c.all!=null)assert.equal(c.all,c.events.length,label+': Events count');
      };
      const press=async selector=>{
        const loc=page.locator(selector);
        await loc.scrollIntoViewIfNeeded();
        if(touch)await loc.tap();else await loc.click();
        await waitSettled(page,80);
      };
      const cdp=await ctx.newCDPSession(page);
      const send=(type,points=[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map((p,i)=>({x:p[0],y:p[1],id:i+1}))});
      const plot=async()=>{
        await page.locator('#timeline [data-tl-lanes]').evaluate(e=>e.scrollIntoView({block:'center'}));
        return page.locator('#timeline .tl-lane[data-lane="agents"] .tl-cells').boundingBox();
      };
      const swipe=async(dxFraction,dy=0)=>{
        const p=await plot(),x=p.x+p.width*(dxFraction>=0?.3:.7),y=p.y+p.height/2;
        await send('touchStart',[[x,y]]);
        const steps=6;
        for(let i=1;i<=steps;i++){
          await send('touchMove',[[x+p.width*dxFraction*i/steps,y+dy*i/steps]]);
          await page.waitForTimeout(20);
        }
        await page.waitForTimeout(130);
        await send('touchEnd');
        await waitSettled(page,100);
        return p.width*dxFraction;
      };

      await prepare();
      await panelShot(page,label,'before');
      let a=await read();
      const beforeRequests=requests.length;
      let p=await plot();
      await swipe(.25);
      let b=await read();
      sameWidth(a,b,'touch swipe');
      assert.ok(Math.abs((a.start-b.start)-(a.end-a.start)*.25)<2000,label+': touch swipe moves by drag distance '+JSON.stringify({a,b}));
      assert.equal(b.at-a.at,b.start-a.start,label+': playhead moves with window');
      await checkLinked();
      await panelShot(page,label,'after');

      if(server){
        await page.waitForTimeout(650);
        const custom=requests.slice(beforeRequests).filter(u=>new URL(u).searchParams.has('from'));
        assert.equal(custom.length,1,label+': one debounced history request for the swiped window '+JSON.stringify(custom));
      }

      a=await read();
      await swipe(-.1);
      b=await read();
      sameWidth(a,b,'reverse touch swipe');
      assert.ok(b.start>a.start,label+': swiping left moves later');

      // Group continuous pans, but keep a later, separate pan in another step.
      await prepare();
      a=await read();
      await page.evaluate(()=>{
        const w=tlWindow();
        tlPan(-(w.end-w.start)/10);
      });
      const lanesLoc=page.locator('#timeline [data-tl-lanes]');
      await lanesLoc.focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowRight');
      b=await read();
      assert.equal(b.history,1,label+': continuous pans form one history step');
      sameWidth(a,b,'arrow keys');
      assert.ok(Math.abs(b.start-(a.start-(a.end-a.start)/10))<=1,label+': left and right arrows');
      await page.waitForTimeout(1100);

      a=await read();
      await press('[data-tl-pan="-1"]');
      b=await read();
      assert.equal(b.start,a.start-(a.end-a.start)/2,label+': earlier button moves half a window');
      sameWidth(a,b,'earlier button');
      await press('[data-tl-pan="1"]');
      const c=await read();
      assert.equal(c.start,a.start,label+': later button returns half a window');
      sameWidth(a,c,'later button');
      // Returning to the same place does not change the grouped history.
      await press('[data-tl-pan="-1"]');
      assert.equal((await read()).history,2,label+': separate pan creates another history step');
      await press('[data-tl-back]');
      assert.equal((await read()).start,a.start,label+': Back restores the previous group');

      const wheel=async(options)=>{
        const p=await plot();
        await page.mouse.move(p.x+p.width/2,p.y+p.height/2);
        if(options.shift){
          await page.keyboard.down('Shift');
          await page.mouse.wheel(0,options.y||0);
          await page.keyboard.up('Shift');
        }else await page.mouse.wheel(options.x||0,options.y||0);
        await page.waitForTimeout(150);
        await waitSettled(page,50);
      };
      a=await read();
      p=await plot();
      await wheel({shift:true,y:-80});
      b=await read();
      sameWidth(a,b,'Shift wheel');
      assert.ok(b.start<a.start,label+': Shift wheel pans earlier '+JSON.stringify({a,b}));
      a=b;
      p=await plot();
      await wheel({x:100});
      b=await read();
      sameWidth(a,b,'trackpad');
      assert.ok(Math.abs((b.start-a.start)-100/p.width*(a.end-a.start))<2000,label+': horizontal wheel follows delta '+JSON.stringify({a,b}));
      a=b;
      await wheel({y:50});
      b=await read();
      assert.equal(b.start,a.start,label+': plain vertical wheel does not pan');
      await checkLinked();

      // Long press and mouse drag still select; pinch still zooms.
      await prepare();
      a=await read();p=await plot();
      const yy=p.y+p.height/2;
      if(touch){
        await send('touchStart',[[p.x+p.width*.2,yy]]);
        await page.waitForTimeout(400);
        for(let i=1;i<=4;i++){await send('touchMove',[[p.x+p.width*(.2+.1*i),yy]]);await page.waitForTimeout(20);}
        await send('touchEnd');
      }else{
        await page.mouse.move(p.x+p.width*.2,yy);await page.mouse.down();
        await page.mouse.move(p.x+p.width*.6,yy,{steps:5});await page.mouse.up();
      }
      b=await read();
      assert.ok(Math.abs((b.end-b.start)/(a.end-a.start)-.4)<.06,label+': drag selection still zooms '+JSON.stringify({a,b}));
      await page.evaluate(()=>{if(typeof tlaClosePop==='function')tlaClosePop();});

      await prepare();
      a=await read();p=await plot();
      const cx=p.x+p.width/2,cy=p.y+p.height/2;
      await send('touchStart',[[cx-35,cy],[cx+35,cy]]);
      for(let i=1;i<=5;i++){await send('touchMove',[[cx-35-i*7,cy],[cx+35+i*7,cy]]);await page.waitForTimeout(20);}
      await send('touchEnd');
      await waitSettled(page,100);
      b=await read();
      assert.ok(b.end-b.start<a.end-a.start,label+': pinch still zooms');

      // A pan started from Live changes the visible history to replay.
      await page.evaluate(()=>{tlBackLive();});
      await waitSettled(page,100);
      const live=await page.evaluate(()=>!tlScrubbed());
      assert.ok(live);
      // Use a zoomed live window without entering replay.
      await page.evaluate(()=>{const end=Date.now();ACT.zoom={start:end-3600e3,end,range:dataRange,selection:false};ACT.zoomHistory=[];tlZoomGroup=null;paintTimeline();});
      a=await read();
      await swipe(.2);
      b=await read();
      sameWidth(a,b,'swipe starting in Live');
      assert.ok(b.replay&&b.start<a.start,label+': Live swipe opens replay and completes');
      await press('[data-tl-back]');
      assert.equal((await read()).replay,false,label+': Back restores Live');

      await prepare('left');
      a=await read();
      const left=await page.evaluate(()=>tlPanBounds().start);
      await press('[data-tl-pan="-1"]');
      b=await read();
      sameWidth(a,b,'left boundary');
      assert.ok(Math.abs(b.start-left)<=2,label+': cannot pan before the data start '+JSON.stringify({b,left}));
      assert.equal(await page.locator('[data-tl-pan="-1"]').isDisabled(),true);
      await swipe(.25);
      const leftAgain=await read();
      assert.equal(leftAgain.start,b.start,label+': repeated left swipe stays at boundary');

      await prepare('right');
      a=await read();
      await press('[data-tl-pan="1"]');
      b=await read();
      sameWidth(a,b,'right boundary');
      assert.ok(b.end<=Date.now()+1000&&b.end>Date.now()-10000,label+': right boundary is the present');
      await swipe(-.25);
      const right=await read();
      assert.ok(right.end>=b.end&&right.end<=Date.now()+1000,label+': cannot pan into the future');
      sameWidth(a,right,'right swipe boundary');

      await prepare();
      if(touch){
        await page.locator('#timeline [data-tl-lanes]').evaluate(e=>{
          const pg=document.getElementById('page');
          pg.scrollTop+=e.getBoundingClientRect().top-100;
        });
        await waitSettled(page,150);
        p=await page.locator('#timeline .tl-lane[data-lane="mcp"] .tl-cells').boundingBox();
        a=await read();
        const x=p.x+p.width/2,y=p.y+p.height/2;
        await send('touchStart',[[x,y]]);
        for(let i=1;i<=8;i++){await send('touchMove',[[x+i*2,y-i*12]]);await page.waitForTimeout(20);}
        await send('touchEnd');
        await page.waitForTimeout(400);
        b=await read();
        assert.ok(b.scroll>a.scroll+10,label+': vertical swipe scrolls the page '+JSON.stringify({a,b}));
        assert.equal(b.start,a.start,label+': vertical swipe does not pan');
        assert.equal(b.end,a.end);
        assert.equal(b.at,a.at,label+': vertical swipe does not move playhead');
      }

      await prepare();
      await page.evaluate(()=>{TLA.open=false;paintTimeline();});
      await panelShot(page,label,'collapsed');
      const layout=await page.evaluate(()=>{
        const box=document.getElementById('timeline').getBoundingClientRect();
        const els=[...document.querySelectorAll('#timeline .tl-head > *, #timeline .tl-zoom > *')].filter(e=>{
          const s=getComputedStyle(e);return s.display!=='none'&&s.display!=='contents'&&e.getClientRects().length;
        }).map(e=>{const r=e.getBoundingClientRect();return {name:e.className+' '+(e.textContent||'').trim().slice(0,30),l:r.left,r:r.right,t:r.top,b:r.bottom,el:e};});
        const outside=els.filter(e=>e.l<box.left-1||e.r>box.right+1||e.t<box.top-1||e.b>box.bottom+1).map(e=>({...e,el:undefined}));
        const overlaps=[];
        for(let i=0;i<els.length;i++)for(let j=i+1;j<els.length;j++){
          const a=els[i],b=els[j];
          if(a.el.contains(b.el)||b.el.contains(a.el))continue;
          if(Math.min(a.r,b.r)-Math.max(a.l,b.l)>1&&Math.min(a.b,b.b)-Math.max(a.t,b.t)>1)overlaps.push([a.name,b.name]);
        }
        return {outside,overlaps};
      });
      assert.deepEqual(layout,{outside:[],overlaps:[]},label+': controls fit without overlapping');
      assert.deepEqual(errors,[],label+': no browser errors');
      console.log('ok   '+label+': timeline panning');
    }catch(e){
      failed=true;
      console.error('FAIL '+label+': '+(e.stack||e));
    }finally{
      if(ctx)await ctx.close();
    }
  }
}finally{
  await browser.close();
  if(server)await new Promise(resolve=>server.httpServer.close(resolve));
}
process.exit(failed?1:0);
