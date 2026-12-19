// Manual Chromium regression against the local dev entry (pnpm dev, port 5173).
// From apps/web: node --import tsx tests/atlas-collection-interactivity-smoke.mts
// Use --before on a pre-fix checkout to reproduce the blocked read.
// Isolated Chrome profile, isolated SQLite, fixture source writes only.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startLocalJobService } from "../../job-service/src/lifecycle";
import { createJobHttpServer } from "../../job-service/src/http";
import { openJobRepository } from "../../job-service/src/repository";
import { syntheticAtlas } from "../../job-service/tests/synthetic-atlas";
import { ATLAS_CONNECTION_SESSION_KEY } from "../src/components/atlas/connection-session";

const directory=await mkdtemp(join(tmpdir(),"atlas-busy-browser-")), origin="http://localhost:5173";
const data=syntheticAtlas(Number(process.env.FIXTURE_SIZE??11_822));
for(let i=1;i<=16;i++)data.sources.push({...data.sources[0]!,sourceId:"mock-jobs-"+i,name:"Fixture "+i,entryUrl:"https://careers.example.test/jobs",capabilities:["list-jobs"],enabled:true,status:"active",attribution:{...data.sources[0]!.attribution,label:"Fixture "+i}});
const repo=openJobRepository(join(directory,"jobs.sqlite"));
try {await repo.importSnapshot(data,{actorScope:"fixture",idempotencyKey:"test-atlas-busy",ownerId:"2d0c94ed-55ff-4c70-8563-3ea4690779df"});} finally {repo.close();}
let inFlight=0,peak=0, sync=0, searchAt=0, timedReadMs=-1, queryReads=0;
const held=new Set<()=>void>();
const before=process.argv.includes("--before");
const timeoutBanner=process.argv.includes("--timeout-banner");
const progressStop=process.argv.includes("--progress-stop");
const expected=before?6:4;
const s=await startLocalJobService({dataDirectory:directory,port:0,allowedOrigins:[origin]},{
  createHttpServer(options){
   const http=createJobHttpServer(options), handler=http.server.listeners("request")[0]!;
   http.server.removeListener("request",handler as (...args:unknown[])=>void);
   http.server.on("request",(req,res)=>{
    if(req.method==="POST"&&req.url?.match(/^\/api\/v1\/sources\/mock-jobs-\d+\/sync$/)){
      sync++;inFlight++;peak=Math.max(peak,inFlight);
      const end=()=>{res.writeHead(503,{"Access-Control-Allow-Origin":origin,"Content-Type":"application/json"});res.end(JSON.stringify({ok:false,error:{code:"internal-error"},requestId:"fixture"}));};
      held.add(end);res.on("close",()=>{inFlight--;held.delete(end);});req.resume();return;
    }
    if(req.url==="/api/v1/atlas/query"&&req.method==="POST"){
     queryReads++;
     if(searchAt&&timedReadMs<0)timedReadMs=Date.now()-searchAt;
    }
    handler.call(http.server,req,res);
   }); return http;
  },
});
const token=(await readFile(s.tokenPath,"utf8")).trim();
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
 await (async()=>{
 const context=await browser.newContext({viewport:{width:Number(process.env.FIXTURE_WIDTH??1440),height:900}});
 // The normal browser socket pool remains in use on the local index HTTP server.
 await context.route("**/*",route=>{
   const u=new URL(route.request().url());
   if(["127.0.0.1","localhost"].includes(u.hostname)&&u.pathname.startsWith("/api/v1/agent/")){
     const cors={"access-control-allow-origin":origin,"access-control-allow-credentials":"true","access-control-allow-methods":"GET,OPTIONS","access-control-allow-headers":route.request().headers()["access-control-request-headers"]??"content-type"};
     if(route.request().method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
     if(u.pathname.endsWith("/identity/session"))return route.fulfill({headers:cors,json:{principal:{id:"2d0c94ed-55ff-4c70-8563-3ea4690779df",displayName:"Atlas fixture",username:"2d0c94ed-55ff-4c70-8563-3ea4690779df"}}});
     return route.fulfill({headers:cors,json:u.pathname.endsWith("/records/continuity")?{ownerId:"2d0c94ed-55ff-4c70-8563-3ea4690779df",revision:0}:{}});
   }
   if(![origin,s.url].includes(u.origin))return route.abort();
   if(u.origin===origin&&u.pathname.startsWith("/api/")){
     if(u.pathname.endsWith("/identity/session"))return route.fulfill({json:{principal:{id:"2d0c94ed-55ff-4c70-8563-3ea4690779df",displayName:"Atlas fixture",username:"2d0c94ed-55ff-4c70-8563-3ea4690779df"}}});
     if(u.pathname.endsWith("/records/continuity"))return route.fulfill({json:{ownerId:"2d0c94ed-55ff-4c70-8563-3ea4690779df",revision:0}});
     return route.fulfill({json:{}});
   }
   return route.continue();
 });
 const page=await context.newPage();
 await page.addInitScript(({key,endpoint,token,timeoutBanner})=>{
  sessionStorage.setItem(key,JSON.stringify({schemaVersion:1,dataMode:"live",endpoint,token}));
  localStorage.setItem("better-me:atlas-concurrency","16");
  if(timeoutBanner){
    const timer=window.setTimeout.bind(window);
    window.setTimeout=(handler:TimerHandler, delay?:number, ...args:unknown[])=>timer(
      handler,delay===120_000&&new Error().stack?.includes("execute-atlas-harvest-runs")?700:delay,...args);
  }
 },{key:ATLAS_CONNECTION_SESSION_KEY,endpoint:s.url,token,timeoutBanner});
 await page.goto(origin+"/?workspace=atlas",{waitUntil:"domcontentloaded"});
 console.log("page",await page.title());
 const search=page.locator('input[placeholder*="搜索已收录"],input[placeholder="岗位、技能或公司"]');
 await search.waitFor({timeout:18000}).catch(async e=>{console.log((await page.locator("body").innerText()).slice(0,500));throw e;});
 await page.locator(".atlas-job-card").first().waitFor({timeout:25000}).catch(async e=>{console.log((await page.locator("body").innerText()).slice(0,600));throw e;});
 console.log("loaded", queryReads);
 const initial=queryReads;
 await page.getByRole("button",{name:"采集新岗位",exact:true}).click();
 await page.getByRole("dialog").getByRole("button",{name:"确认开始采集"}).click();
 for(let i=0;i<180&&sync<expected;i++)await page.waitForTimeout(22);
 assert.ok(sync>=expected,await page.locator("body").innerText().then(s=>s.slice(-1350)));
 if(progressStop){
   const progress=page.locator(".atlas-acquisition.is-inline");
   const stop=progress.getByRole("button",{name:"停止采集",exact:true});
   assert.equal(await page.getByRole("button",{name:"停止采集",exact:true}).count(),1);
   await progress.getByRole("button",{name:"查看逐源进度",exact:true}).click({timeout:6500});
   const rows=progress.getByRole("list",{name:"逐来源读取状态"});
   await rows.waitFor();
   assert.equal(await rows.locator("li.is-running").count(),4);
   assert.equal(await rows.locator("li.is-queued").count(),12);
   const styles=await progress.evaluate(e=>({own:e.scrollWidth,width:e.clientWidth,
     contained:e.getBoundingClientRect().width<=document.documentElement.clientWidth+2}));
   assert.ok(styles.contained&&styles.own<=styles.width+1);
   await stop.click();
   await progress.getByText("本轮等待已取消",{exact:true}).waitFor();
   await page.waitForFunction(()=>!document.querySelector(".atlas-acquisition.is-inline .atlas-acquisition-cancel"));
   assert.equal(await rows.locator("li.is-unknown").count(),4);
   assert.equal(await rows.locator("li.is-cancelled").count(),12);
   const sent=sync;
   await progress.getByRole("button",{name:"重新读取索引",exact:true}).click();
   await page.waitForTimeout(600);
   assert.equal(sync,sent,"stop and index check must not start a new source");
   console.log(JSON.stringify({width:process.env.FIXTURE_WIDTH??1440,started:sent,stoppedPending:12,overflow:false,additionalWrites:sync-sent}));
   return;
 }
 if(timeoutBanner){
   const banner=page.locator(".atlas-source-status-banner");
   await banner.getByText("16 个官网来源本次未完成，已保留其余结果",{exact:true}).waitFor({timeout:15000});
   const refresh=banner.getByRole("button",{name:"重新读取索引",exact:true});
   assert.ok(await refresh.isEnabled());
   await banner.locator("summary").click();
   assert.equal(await banner.getByText("等待超时，未收到最终回执",{exact:true}).count(),16);
   assert.equal(await banner.getByText("可保留回执继续核对。",{exact:true}).count(),0);
   const starts=sync;
   await refresh.click();
   await banner.waitFor({state:"hidden",timeout:10000});
   assert.equal(sync,starts,"refresh checks the index without dispatching another collection");
   console.log(JSON.stringify({timeoutBanner:true,uncertainSources:starts,collectionWritesOnRefresh:sync-starts}));
   return;
 }
 searchAt=Date.now(); await search.fill("TypeScript");
 await page.waitForTimeout(950);
 const queryDuringPending=timedReadMs>=0;
 const filter=page.getByRole("button",{name:"筛选与设置",exact:true});
 await filter.click({timeout:3500});
 const settingsWorks=await page.getByRole("dialog").isVisible();
 await page.keyboard.press("Escape");
 let switchWorks=false, mapZoomWorks=false, resultsUpdated=false;
 if(!before){
   await page.locator(".atlas-job-card").first().getByText("TypeScript engineer",{exact:true}).waitFor({timeout:7000});
   resultsUpdated=true;
   const zoom=page.getByRole("button",{name:/^(放大地图|放大)$/}).first();
   if(await zoom.isVisible()){
     const telemetry=page.locator(".atlas-zoom-telemetry small").first();
     const initialZoom=await telemetry.count()?await telemetry.textContent():undefined;
     await zoom.click({timeout:3500});
     if(initialZoom)await page.waitForFunction(v=>document.querySelector(".atlas-zoom-telemetry small")?.textContent!==v,initialZoom,{timeout:4000});
     mapZoomWorks=true;
   }
   const modes=page.getByRole("group",{name:"岗位应用",exact:true});
   const jobs=modes.getByRole("button",{name:"岗位与投递",exact:true});
   await jobs.click({timeout:3500});
   await page.waitForFunction(()=>new URL(location.href).searchParams.get("workspace")==="opportunities",null,{timeout:5000});
   await modes.getByRole("button",{name:"地图",exact:true}).click({timeout:5000});
   await search.waitFor({timeout:5000});
   switchWorks=true;
 }
 console.log(JSON.stringify({expected,peak,sync,queryReads:queryReads-initial,queryDuringPending,queryDelayMs:timedReadMs,settingsWorks,resultsUpdated,mapZoomWorks,switchWorks}));
 if(!before){assert.equal(peak,4);assert.ok(queryDuringPending);assert.ok(settingsWorks);}
 else {assert.equal(peak,6);assert.equal(queryDuringPending,false);assert.ok(settingsWorks);}
 })();
}finally{
 for(const end of held)end();
 await browser.close();
 await s.close();
 await rm(directory,{recursive:true,force:true});
}
