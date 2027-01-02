// With no live traffic, Live Flow does not draw a notice card.
// Usage: node e2e/idle-live.mjs [base url] [screenshot directory]
import { fileURLToPath } from 'node:url';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { waitSettled } from './settled.mjs';

let base=process.argv[2],server=null;
const out=process.argv[3]||'';
const local=!base;
if(local){
 const {preview}=await import('vite');
 server=await preview({root:fileURLToPath(new URL('..',import.meta.url)),preview:{port:0,host:'127.0.0.1'}});
 base=server.resolvedUrls.local[0];
}
base=base.replace(/\/?$/,'/');
if(out)mkdirSync(out,{recursive:true});
const fixture=JSON.parse(readFileSync(new URL('./idle-live-fixture.json',import.meta.url),'utf8'));
const browser=await chromium.launch();
try{
 for(const [w,h] of [[1440,900],[390,844]]){
  for(const layout of ['agents','ns']){
   for(const history of [false,true]){
    const ctx=await browser.newContext({viewport:{width:w,height:h},hasTouch:w<600,reducedMotion:'reduce'});
    const page=await ctx.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route(url=>url.pathname==='/api/v5',async route=>{
     const v=local?structuredClone(fixture):await (await route.fetch()).json();
     // Only this browser sees the old timestamps, so the idle case is always tested.
     for(const r of v.routes)r.last=new Date(Date.parse(v.generatedAt)-120000).toISOString();
     await route.fulfill({json:v});
    });
    await page.goto(base+'?oncall=0&topo='+layout+(history?'&history=1':''));
    await page.waitForFunction(()=>window.ready&&document.querySelector('#topo .gwbox'),null,{timeout:30000});
    await waitSettled(page,200);
    const label=w+'px '+layout+(history?' history':'') ;
    const inspect=()=>page.evaluate(()=>{
      const s=document.querySelector('#topo'),t=s.textContent;
      return {live:isLive(),recent:ROUTES.filter(recent).length,card:document.querySelectorAll('#topoquiet').length,
        text:/No live traffic right now|No request in the last/.test(t),gateway:!!s.querySelector('.gwbox')};
    });
    let s=await inspect();
    assert.deepEqual(s,{live:true,recent:0,card:0,text:false,gateway:true},label);
    const toggle=page.locator('.topo [data-history]');
    assert.equal(await toggle.isVisible(),true,label+': traffic history button remains visible');

    if(w<600&&await page.locator('.topo .topomobile [data-phone-diagram]').count()){
      await page.locator('.topo .topomobile [data-phone-diagram]').tap();
      await waitSettled(page,150);
    }
    const gw=page.locator('#topo .gwbox > rect').first();
    await gw.evaluate(e=>e.scrollIntoView({block:'center',inline:'center'}));
    const box=await gw.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+Math.min(15,box.height/4));
    await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+20,box.y+Math.min(15,box.height/4)-15,{steps:5});
    await page.mouse.up();
    await waitSettled(page,100);
    assert.ok(await page.locator('#topo .gwbox').first().getAttribute('transform'),label+': gateway moved');
    assert.deepEqual(await inspect(),s,label+': no card after dragging');
    // Dismiss any approval notifications covering the reset button.
    const toast=page.locator('#approvals-toast');
    for(let i=0;i<20&&await toast.isVisible();i++) await toast.locator('[data-approval-toast-dismiss]').click();
    await page.locator('[data-topo-reset]').click();

    if(!history){
      await toggle.click();await waitSettled(page,100);
      assert.equal(await toggle.getAttribute('aria-pressed'),'true',label+': traffic history turns on');
      assert.deepEqual(await inspect(),s,label+': no card with history');
      await toggle.click();await waitSettled(page,100);
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    }
    if(out&&layout==='agents'&&!history){
      await page.mouse.move(1,1);
      await page.evaluate(()=>window.scrollTo(0,0));
      if(w<600)await page.locator('#page .topo').evaluate(e=>e.scrollIntoView({block:'center'}));
      await page.screenshot({path:join(out,'no-live-card-'+w+'.png')});
    }
    assert.deepEqual(errors,[],label+': no script errors');
    console.log('ok   '+label+': idle Live has no notice card, and traffic history still works');
    await ctx.close();
   }
  }
 }
}finally{
 await browser.close();
 if(server)await new Promise(done=>server.httpServer.close(done));
}
