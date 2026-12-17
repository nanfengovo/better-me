// With a production Web build, run via tsx using apps/web/tsconfig.json.
// The synthetic sandbox runs in a disposable browser with no network or real writes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { SandboxBuildService } from "../../agent-host/src/sandbox/build-service.ts";
import { PRESET_MICRO_APP_TEMPLATES } from "../src/services/sandbox-build-client.ts";

const root = process.env.WEB_ROOT
  ? path.resolve(process.env.WEB_ROOT)
  : fileURLToPath(new URL("../dist", import.meta.url)).replace(/\/$/, "");
const origin = "http://127.0.0.1:5489";
const appId = "offer-backcheck-radar";
const artifact = await new SandboxBuildService().build({ appId, ...PRESET_MICRO_APP_TEMPLATES[appId]! });
const app = { ...artifact, appId, name: "Offer 沙盘验收", nameEn: "Offer QA", icon: "⚖", pinnedToDock: true, installedAt: "2026-12-16T00:00:00Z" };

const principal={id:'2d0c94ed-55ff-4c70-8563-3ea4690779df',username:'qa',displayName:'切换验收'};
(async()=>{
const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',args:['--no-proxy-server']});
try {
for(const [w,h] of [[1440,900],[1280,700],[390,844]]){
 const p=await browser.newPage({viewport:{width:w,height:h},hasTouch:w<500,isMobile:w<500,reducedMotion:'reduce',locale:'zh-CN',serviceWorkers:'block'});
 try {
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(a=>{if(window===window.top)localStorage.setItem("better-me:micro-apps:v1",JSON.stringify([a]));},app);
 await p.route('**/*',async r=>{
  const req=r.request(),u=new URL(req.url()),pathname=u.pathname;
  if(u.origin!==origin)return r.abort();
  if(pathname.startsWith('/api/')||pathname.startsWith('/__better-me/')||req.method()!=='GET'){
   const json=pathname.endsWith('/identity/session')?{principal}:pathname.endsWith('/records/continuity')?{ownerId:principal.id,revision:0}:pathname.endsWith('/tasks/summary')?{tasks:[],total:0}:pathname.endsWith('/capabilities')?{runtimes:[]}:{};
   return r.fulfill({status:200,json,headers:{'X-BetterMe-Owner':principal.id}});
  }
  const f=path.resolve(root,'.'+(pathname==='/'?'/index.html':decodeURIComponent(pathname)));
  if(!f.startsWith(root+path.sep)||!fs.statSync(f,{throwIfNoEntry:false})?.isFile())return r.fulfill({status:404,body:''});
  return r.fulfill({path:f});
 });
 await p.goto(origin+'/?workspace=autopilot',{waitUntil:'domcontentloaded',timeout:45000});
 p.setDefaultTimeout(10000);
 const shell=p.locator('.os-desktop').first();
 await shell.waitFor({timeout:25000});
 const main=shell.locator('.os-window[data-layout-key=autopilot]'), offer=shell.locator('[data-dock-microapp=offer-backcheck-radar]'), auto=shell.locator('[data-dock-app=autopilot]'), home=shell.locator('[data-dock-app=home]'), settings=shell.locator('[data-dock-app=settings]');
 const dock=shell.locator('.os-dock');
 async function reveal(){
   if(w>=941) await p.mouse.move(w/2,h-2);
   await p.waitForFunction(()=>getComputedStyle(document.querySelector('.os-dock')).opacity==="1");
 }
 async function choose(btn){await reveal(); await (w<500?btn.tap():btn.click());}
 await main.waitFor();
 const originalTrack = await main.locator(".studio-nodes-track").elementHandle();
 await p.evaluate(qaApp=>window.dispatchEvent(new CustomEvent("betterme:micro-apps-changed",{detail:[qaApp]})),app);
 if(w>=941){
  const band=await shell.evaluate(el=>({wallpaper:getComputedStyle(el.querySelector('.os-wallpaper')).visibility, bg:getComputedStyle(el).backgroundColor, stage:el.querySelector('.os-stage').getBoundingClientRect().bottom}));
  console.log(w,'band',JSON.stringify(band));
  assert.equal(band.wallpaper,'hidden','filled workspace should not expose wallpaper under the Dock');
  const bottom=await main.locator('.studio-dock').boundingBox();
  await reveal();
  const dockBox=await dock.boundingBox();
  assert.ok(bottom&&dockBox&&bottom.y+bottom.height<=dockBox.y+1);
 }
 await choose(offer);
 const micro=shell.locator('[data-layout-key="microapp-offer-backcheck-radar"]');
 await micro.waitFor();
 await micro.locator("iframe").waitFor();
 if(w>=941){
  await micro.locator('.os-traffic button').nth(2).click();
  assert.match(await micro.getAttribute('class') ?? '', /is-maximized/);
  const backing=await shell.locator('.os-wallpaper').evaluate(el=>getComputedStyle(el).visibility);
  assert.equal(backing,'hidden','maximized Offer must share the same opaque Dock backing');
 }
 assert.equal(await offer.getAttribute('aria-pressed'),'true');
 assert.equal(await auto.getAttribute('aria-pressed'),'false');
 const companion=shell.locator('.os-dock-companion-pill');
 assert.equal(await companion.isVisible(),true,'Agent is still available in the bottom Dock');
 assert.equal(await p.locator('.agent-layout > .agent-pet-dock').isVisible(),false,'floating Agent must not cover Offer controls');
 const frame=micro.frameLocator('iframe');
 await frame.locator('#inCo').fill('合成测算一');
 await frame.locator('#inRole').fill('测试岗');
 await frame.locator('#btnAddOffer').click();
 await frame.locator('#cards .card').first().waitFor();
 await frame.locator('#inCo').fill('切换前未保存的输入');
 // Click the same underlying workspace first: this is a foreground switch, not minimize.
 await choose(auto);
 assert.equal(await auto.getAttribute('aria-pressed'),'true');
 assert.equal(await main.getAttribute('data-hidden'),'false');
 await micro.waitFor({state:'hidden'});
 assert.equal(await micro.count(),1,'hidden sandbox must stay mounted');
 await choose(offer);
 await micro.waitFor();
 assert.equal(await frame.locator('#inCo').inputValue(),'切换前未保存的输入');
 assert.equal(await frame.locator('#cards .card').count(),1);
 await choose(home);
 await shell.locator('[data-layout-key=home]:visible').waitFor();
 await micro.waitFor({state:'hidden'});
 await choose(offer);
 assert.equal(await frame.locator('#cards .card').count(),1);
 await choose(settings);
 await shell.locator('.os-settings-window:visible').waitFor();
 assert.equal(await settings.getAttribute('aria-pressed'),'true');
 await micro.waitFor({state:'hidden'});
 const settingsWindow = shell.locator('.os-settings-window');
 const appearance = settingsWindow.getByRole('button', { name: '外观', exact: true });
 const dark = settingsWindow.getByRole('button', { name: '深色', exact: true });
 if (!(await dark.isVisible())) await (w < 500 ? appearance.tap() : appearance.click());
 await settingsWindow.locator('[data-palette="graphite"]').click();
 await dark.click();
 await choose(offer);
 await settingsWindow.waitFor({state:'hidden'});
 await frame.locator('html[data-theme="dark-graphite"]').waitFor({state:'attached'});
 const colors = await frame.locator('body').evaluate(body => ({
   canvas: getComputedStyle(body).getPropertyValue('--bg').trim(),
   hostDocument: body.ownerDocument.documentElement.dataset.theme,
 }));
 assert.deepEqual(colors,{canvas:'#121418',hostDocument:'dark-graphite'});
 assert.equal(await frame.locator('#inCo').inputValue(),'切换前未保存的输入');
 assert.equal(await frame.locator('#cards .card').count(),1,'changing palette must not overwrite manually added comparisons');
 await choose(offer);
 await micro.waitFor({state:'hidden'});
 await choose(offer);
 await micro.waitFor();
 assert.equal(await frame.locator('#cards .card').count(),1);
 if (originalTrack) {
  assert.equal(await originalTrack.evaluate(el => el.isConnected), true, '2D Autopilot nodes must survive workspace switches');
 }
 assert.deepEqual(errors,[]);
 if (process.env.QA_OUTPUT) {
   const output = process.env.QA_OUTPUT;
   fs.mkdirSync(output, { recursive: true });
   await p.screenshot({path:path.join(output, `dock-switch-${w}.png`),animations:"disabled",timeout:15000});
 }
 console.log(w,h,'PASS switches and retained draft');
 } finally {await p.close();}
}
} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
