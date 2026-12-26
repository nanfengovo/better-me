import {randomUUID} from "node:crypto";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {Browser, Page} from "playwright-core";
import {buildIsolatedHtmlAppSrcDoc, INTERACTIVE_HTML_CSP, scanInteractiveUiMarkdown, validateInteractiveHtmlApp} from "@better-me/agent-contracts";
import {observeHtmlFrame, type HtmlObservation} from "./html-interaction-observation.js";

/** Ephemeral, host-measured capabilities of a single isolated HTML surface.
 * No author assertion, markup, text or captured value is a receipt. */
export type HtmlInteractionProof={
  working:boolean; numericLinked:boolean; linkedInput:boolean; chartTypes:readonly string[];
  chartLinked:boolean; linkedChartTypes:readonly string[]; tableLinked:boolean; timelineLinked:boolean; selection:boolean; localAction:boolean;
  linkedNumbers:number; linkedSliders:number; plottedNumbers:number; plottedSliders:number; comparison:boolean;
};
const MAX_ACTIONS=8, WALL_MS=12_000;
// A single observer can inspect authored content at any time. At most one
// previous, unrelated browser may still be shutting down when it starts.
let active=false, retiring=0;

async function readFrame(page:Page){
  const frame=page.mainFrame().childFrames()[0];
  if(!frame || frame.url()!=="about:srcdoc")throw new Error("missing_html_frame");
  // An opaque, out-of-process iframe has its own DevTools target.
  const cdp=await page.context().newCDPSession(frame).catch(()=>page.context().newCDPSession(page));
  const {frameTree}=await cdp.send("Page.getFrameTree");
  const child=frameTree.frame.url==="about:srcdoc"?frameTree.frame:frameTree.childFrames?.[0]?.frame;
  if (!child || child.url!=="about:srcdoc") throw new Error("missing_html_frame");
  const {executionContextId}=await cdp.send("Page.createIsolatedWorld",{
    frameId:child.id, worldName:"betterme-observer", contentSecurityPolicy:"default-src 'none'",
  });
  // Only our fixed observer runs here. An isolated world keeps the DOM but
  // not guest-patched prototypes. tsx may decorate nested functions with __name.
  const expression="((__name)=>("+observeHtmlFrame.toString()+")())(fn=>fn)";
  return async()=>{
    const {result,exceptionDetails}=await cdp.send("Runtime.evaluate",{contextId:executionContextId,
      expression, returnByValue:true, allowUnsafeEvalBlockedByCSP:false, timeout:750});
    if (exceptionDetails || !result.value) throw new Error("invalid_html_observation");
    return result.value as HtmlObservation;
  };
}

const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const hasResult=(before:HtmlObservation, after:HtmlObservation)=>
  after.text.length>0&&!same(before.text,after.text) || graphChanged(before,after);
const graphChanged=(a:HtmlObservation,b:HtmlObservation)=>
  b.lines.length>0&&!same(a.lines,b.lines) || b.bars.length>0&&!same(a.bars,b.bars);
const numbers=(snapshot:HtmlObservation)=>snapshot.text.join(" ").match(/[+-]?\d+(?:\.\d+)?/gu)?.map(Number)??[];

async function measure(page:Page):Promise<HtmlInteractionProof|undefined>{
  const read=await readFrame(page), initial=await read();
  const chartTypes=[...(initial.lines.length?["line"]:[]),...(initial.bars.length?["bar"]:[])];
  const linkedChartTypes:string[]=[];
  const proof:HtmlInteractionProof={working:false,numericLinked:false,linkedInput:false,chartTypes,chartLinked:false,linkedChartTypes,
    tableLinked:false,timelineLinked:false,selection:false,localAction:false,linkedNumbers:0,linkedSliders:0,
    plottedNumbers:0,plottedSliders:0,comparison:false};
  const controls=page.mainFrame().childFrames()[0]!.locator("input,select,button");
  function recordChanges(before:HtmlObservation,after:HtmlObservation){
    for(const [key,kind] of [["lines","line"],["bars","bar"]] as const){
      if(before[key].length && after[key].length && !same(before[key],after[key]) && !linkedChartTypes.includes(kind))linkedChartTypes.push(kind);
    }
    proof.chartLinked=linkedChartTypes.length>0;
    proof.tableLinked ||= after.tables.length>0 && !same(before.tables,after.tables);
  }
  // Apply numeric inputs in sequence, so an action that resets an earlier
  // parameter cannot prove independent control of both. Undo in reverse and
  // require every intermediate state to match, without extra guest events.
  const rank=(type:string)=>type==="button"?2:type==="number"||type==="range"?0:1;
  const candidates=[...initial.fields].sort((a,b)=>rank(a.type)-rank(b.type)).slice(0,MAX_ACTIONS);
  const pending: {field:HtmlObservation["fields"][number]; before:HtmlObservation}[]=[];
  let previous=initial;
  async function restore(){
    while(pending.length){
      const {field,before}=pending.pop()!;
      const control=controls.nth(field.index);
      if(field.type==="number")await control.fill(field.value);
      else await control.press(field.up?"ArrowDown":"ArrowUp");
      previous=await read();
      if(!same(before,previous))return false;
    }
    return true;
  }
  for(const field of candidates){
    if(rank(field.type)>0 && !await restore())return;
    const {index,type,value}=field;
    const control=controls.nth(index), before=previous;
    if(!before.fields.some(f=>f.index===index&&f.type===type&&f.value===value))continue;
    if(type==="button"){
      await control.click();
      const after=previous=await read();
      if(hasResult(before,after)&&same(after,await read())){
        proof.localAction=true;
        recordChanges(before,after);
      }
      continue;
    }
    if(type==="number"||type==="range")await control.press(field.up?"ArrowUp":"ArrowDown");
    else if(type==="checkbox")await control.click();
    else if(field.other!==undefined)await control.selectOption({index:field.other});
    else continue;
    const after=await read();
    const changed=after.fields.find(f=>f.index===index && f.type===type);
    if(type==="number"||type==="range"){
      if(!changed || changed.value===value){if(!same(before,after))return;continue;}
      if(before.fields.some(other=>other.index!==index && rank(other.type)===0 &&
        !after.fields.some(f=>f.index===other.index&&f.type===other.type&&f.value===other.value)))return;
      pending.push({field,before});
      previous=after;
    }else{
      if(type==="checkbox")await control.click();
      else if(field.original!==undefined)await control.selectOption({index:field.original});
      previous=await read();
      if(!same(before,previous))return;
    }
    if(!changed || changed.value===value || !hasResult(before,after))continue;
    const plotted=graphChanged(before,after);
    if(type==="number"||type==="range"){
      const prior=numbers(before), next=numbers(after);
      const numeric=next.some((n,i)=>n!==prior[i]&&(n!==Number(changed.value)||prior[i]!==Number(value)));
      if(!numeric && !plotted && same(before.text.map(s=>s.replace(/[-+.\d]+/gu,"")),after.text.map(s=>s.replace(/[-+.\d]+/gu,""))))continue;
      proof.numericLinked ||=numeric;
      proof.linkedNumbers++;
      if(type==="range")proof.linkedSliders++;
      if(plotted){proof.plottedNumbers++;if(type==="range")proof.plottedSliders++;}
      proof.timelineLinked ||=type==="range" && after.times.length>0&&!same(before.times,after.times);
    }else proof.selection=true;
    recordChanges(before,after);
    proof.linkedInput=true;
  }
  if(!await restore())return;
  proof.working=proof.localAction||proof.linkedInput;
  proof.comparison=proof.tableLinked||linkedChartTypes.includes("line")&&new Set(initial.lines).size>=2;
  return proof.working||chartTypes.length?proof:undefined;
}

async function isolatedPage(browser:Browser,html:string){
  const context=await browser.newContext({offline:true,bypassCSP:false,serviceWorkers:"block",
    acceptDownloads:false,permissions:[],viewport:{width:900,height:1240}});
  context.setDefaultTimeout(1200);
  await context.route("**/*",route=>route.abort());
  await context.routeWebSocket(/.*/,socket=>socket.close());
  await context.addInitScript(()=>{
    for (const key of ["RTCPeerConnection","webkitRTCPeerConnection","RTCPeerConnectionIceEvent","WebTransport"])
      Object.defineProperty(globalThis,key,{value:undefined,writable:false,configurable:false});
  });
  const page=await context.newPage();
  page.on("popup",popup=>void popup.close().catch(()=>{}));
  // Commit a local parent document before creating the opaque child.
  await page.goto("data:text/html,<!doctype html><body>",{waitUntil:"commit",timeout:3000});
  const doc=buildIsolatedHtmlAppSrcDoc({html,nonce:randomUUID(),isDark:false});
  // Pin a mandatory policy ahead of any authored markup, even a malformed
  // full document. No same-origin, forms, downloads or top navigation.
  await page.evaluate(({doc,csp})=>{
    const box=document.createElement("iframe");
    box.sandbox.add("allow-scripts");
    box.width="860";box.height="1200";
    box.referrerPolicy="no-referrer";
    box.srcdoc='<!doctype html><meta http-equiv="Content-Security-Policy" content="'+csp+'">'+doc;
    document.body.append(box);
  },{doc,csp:INTERACTIVE_HTML_CSP});
  await page.frameLocator("iframe").locator("body").waitFor({state:"attached",timeout:3000});
  return measure(page);
}

/** A missing browser, concurrent probe, failed sandbox, unsupported markup
 * or deadline never promotes HTML. Do not fall back to an unsandboxed run. */
export async function probeHtmlInteraction(content:string,signal:AbortSignal):Promise<HtmlInteractionProof|undefined>{
  signal.throwIfAborted();
  if(active || retiring>=2 || content.length>126000)return;
  const segments=scanInteractiveUiMarkdown(content);
  if(segments.some(s=>s.kind==="prose" && /^ {0,3}(?:\x60{3}|~{3})(?:bm-form|bm-ui|betterme-ui|reply-ui)\b/imu.test(s.text)))return;
  const surfaces=segments.filter(s=>s.kind!=="prose");
  const item=surfaces[0];
  if(surfaces.length!==1 || item?.kind!=="interactive-html" || !item.closed)return;
  const validated=validateInteractiveHtmlApp(item.code);
  if(!validated.ok || !/<(?:button|input|select|svg|script)\b/iu.test(validated.html))return;
  active=true;
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(WALL_MS)]);
  let browser:Browser|undefined, closing:Promise<void>|undefined;
  function closeBrowser(){
    if(browser)closing??=browser.close().catch(()=>{});
    return closing;
  }
  let receipt:HtmlInteractionProof|undefined;
  const run=async()=>{
    let directory:string|undefined;
    try{
      directory=await mkdtemp(join(tmpdir(),"bm-html-"));
      const {chromium}=await import("playwright-core");
      bounded.throwIfAborted();
      browser=await chromium.launch({channel:"chrome",headless:true,chromiumSandbox:true,timeout:6000,
        env:{HOME:directory,USERPROFILE:directory,TMPDIR:directory,TMP:directory,TEMP:directory,PATH:"/usr/bin:/bin",
          XDG_CACHE_HOME:join(directory,"cache"),XDG_CONFIG_HOME:join(directory,"config")},
        ignoreDefaultArgs:["--disable-ipc-flooding-protection","--disable-popup-blocking","--disable-hang-monitor","--enable-unsafe-swiftshader"],
        args:["--disable-3d-apis","--dns-prefetch-disable","--no-pings","--disable-background-networking","--disable-component-update","--disable-sync","--disable-extensions",
          "--host-resolver-rules=MAP * ~NOTFOUND","--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--disable-breakpad","--disable-gpu","--js-flags=--max-old-space-size=48"]});
      bounded.throwIfAborted();
      const observed=await isolatedPage(browser,validated.html);
      // The deadline bounds observation. Slow process shutdown must not
      // invalidate a result that was already measured within that budget.
      if(!bounded.aborted)receipt=observed;
    }finally{
      const stopped=closeBrowser();
      active=false;
      retiring++;
      try{
        await stopped;
        if(directory)await rm(directory,{recursive:true,force:true});
      }finally{retiring--;}
    }
  };
  let stop:()=>void;
  const deadline=new Promise<undefined>(resolve=>{
    stop=()=>{void closeBrowser();resolve(undefined);};
    bounded.addEventListener("abort",stop,{once:true});
  });
  try{
    await Promise.race([run().catch(()=>undefined),deadline]);
    signal.throwIfAborted();
    return receipt;
  }finally{bounded.removeEventListener("abort",stop!);}
}
