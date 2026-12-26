/** @jsxRuntime automatic */
/** Opt-in real browser test. Synthetic declarative fixture, no Agent Host or
 * model calls. Run only when system headroom permits: pnpm exec tsx --tsconfig
 * tsconfig.json tests/reply-composition-layout.browser.tsx /tmp/bm-layout-qa */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import { chromium } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { CompositionBlockSchema } from "@better-me/agent-contracts";
registerHooks({load(url,context,next){ return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context); }});
const dom=new Window({url:"https://synthetic-layout.invalid/"});
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,CustomEvent:dom.CustomEvent}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const { ReplyDocumentBlock }=await import("../src/components/agent-workspace/ReplyDocumentBlock");
const fixture=CompositionBlockSchema.parse({kind:"composition",title:"Pipeline observability",subtitle:"Synthetic layout fixture · model-independent rendering test",root:"root",
  inputs:[{id:"rate",label:"Request rate",min:100,max:500,step:10,defaultValue:240},{id:"workers",label:"Active workers",min:1,max:8,step:1,defaultValue:4}],
  nodes:[
    {id:"root",kind:"section",children:["hero","main","controls","note"],gap:"lg"},
    {id:"hero",kind:"heading",level:1,text:"A workload at a glance"},
    {id:"main",kind:"grid",columns:2,columnWidths:[2,1],children:["scene","details"],gap:"md"},
    {id:"scene",kind:"scene",title:"Illustrative utilization",viewBox:[0,0,320,180],height:240,background:"surface",shapes:[
      {id:"box",kind:"rect",x:30,y:30,width:260,height:100,cornerRadius:10,fill:"subtle",fillTone:"neutral",stroke:"muted",strokeTone:"neutral"},
      {id:"bar",kind:"rect",x:30,y:30,width:"rate/2",height:100,cornerRadius:10,fill:"solid",fillTone:"info",stroke:"none"},
      {id:"tick",kind:"line",x1:210,y1:24,x2:210,y2:136,stroke:"strong",strokeTone:"warning",dash:"dashed"},
      {id:"label",kind:"text",x:35,y:154,text:"Requests per second",textSize:12,weight:"medium",fillTone:"neutral"},
      {id:"threshold",kind:"text",x:214,y:20,text:"Guide",textSize:10,weight:"semibold",fillTone:"warning"}]},
    {id:"details",kind:"section",title:"Live readout",children:["nested","workersControl"]},
    {id:"nested",kind:"grid",columns:3,children:["rateMetric","workerMetric","shareMetric"]},
    {id:"rateMetric",kind:"metric",label:"Incoming",formula:"rate",unit:"/s"},
    {id:"workerMetric",kind:"metric",label:"Workers",formula:"workers"},
    {id:"shareMetric",kind:"metric",label:"Per worker",formula:"rate/workers",unit:"/s"},
    {id:"workersControl",kind:"slider",input:"workers"},
    {id:"controls",kind:"stack",direction:"row",align:"stretch",gap:"md",children:["rateControl","annotation","reset"]},
    {id:"rateControl",kind:"slider",input:"rate"},
    {id:"annotation",kind:"section",title:"Reading the view",children:["explain"]},
    {id:"explain",kind:"text",text:"Equal per-worker load is a simplified calculation, not a production benchmark."},
    {id:"reset",kind:"localButton",label:"Reset",updates:[{input:"rate",formula:"240"},{input:"workers",formula:"4"}]},
    {id:"note",kind:"text",variant:"caption",text:"This is a fabricated scenario for CSS and layout validation. No production telemetry."}
  ]});
const css=await readFile(new URL("../src/components/agent-workspace/reply-document.css",import.meta.url),"utf8");
const out=resolve(process.argv[2]??"/tmp/betterme-composition-layout");await mkdir(out,{recursive:true});
const configurations=[{name:"wide-light",width:1024,dark:false},{name:"wide-dark",width:1024,dark:true},{name:"narrow-light",width:390,dark:false}];
function htmlFor(config:typeof configurations[number]){
  const html=renderToStaticMarkup(<ReplyDocumentBlock blockId="synthetic-layout" code={JSON.stringify(fixture)} closed isDark={config.dark} scopeKey="synthetic-layout" verificationState="verified"/>);
  assert.match(html,/data-composition-node="nested"/);assert.match(html,/data-block-status="ready"/);
  return `<!doctype html><html><head><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box}body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:${config.dark?"#0a0a0a":"#f7f8fa"}; color:${config.dark?"#f4f4f4":"#222"};--ui-text:${config.dark?"#f4f4f4":"#222"};--ui-text-secondary:${config.dark?"#bcbcbc":"#545454"};--ui-text-muted:${config.dark?"#aaa":"#666"};--ui-surface:${config.dark?"#0a0a0a":"#fff"};--ui-accent:${config.dark?"#62d49c":"#16764b"};--ui-info:${config.dark?"#73aee4":"#3276b1"};--ui-warning:${config.dark?"#e5b263":"#935f17"};} .fixture{max-width:960px;margin:auto} .context{font-size:12px;margin:0 0 10px;opacity:.8}${css}</style></head><body><div class="fixture"><p class="context">Synthetic CSS QA · actual ReplyDocumentBlock renderer · no model or Host</p>${html}</div></body></html>`;
}
for(const config of configurations)await writeFile(resolve(out,`${config.name}.html`),htmlFor(config));
if(!process.argv.includes("--html-only")){
const browser=await chromium.launch({headless:true,channel:"chrome",args:["--disable-background-networking","--disable-sync","--disable-component-update","--disable-extensions"]});
const ctx=await browser.newContext({viewport:{width:1024,height:1000},deviceScaleFactor:1});await ctx.route("**/*",route=>route.abort());
const page=await ctx.newPage();
const evidence=[];
try{
  for(const config of configurations){
    await page.setViewportSize({width:config.width,height:1000});
    await page.setContent(htmlFor(config),{waitUntil:"domcontentloaded"});
    const columns=await page.locator('[data-composition-node="nested"] .bm-compose-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    const mainColumns=await page.locator('[data-composition-node="main"] .bm-compose-grid').first().evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
    const rowAnnotationWidth=await page.locator('[data-composition-node="annotation"]').evaluate(el=>el.getBoundingClientRect().width);
    const rowAnnotationHeight=await page.locator('[data-composition-node="annotation"]').evaluate(el=>el.getBoundingClientRect().height);
    const sizes=await page.evaluate(()=>({page:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,body:document.querySelector('.bm-compose-body')!.getBoundingClientRect().width,minimumControls:[...document.querySelectorAll('.bm-compose-slider input,.bm-compose-local-action')].map(el=>el.getBoundingClientRect().height)}));
    const debug=await page.locator('[data-composition-node="annotation"]').evaluate(el=>({flex:getComputedStyle(el).flex,direction:getComputedStyle(el.parentElement!).flexDirection,containerWidth:el.parentElement!.getBoundingClientRect().width}));
    console.log(JSON.stringify({name:config.name,columns,mainColumns,rowAnnotationWidth,rowAnnotationHeight,sizes,debug}));
    await page.screenshot({path:resolve(out,`${config.name}.png`),fullPage:true});
    assert.equal(mainColumns,config.width===390?1:2);
    // Wide outer layout reserves 2/3 for the illustration; even when the
    // viewport is > 1000, the narrower readout must collapse to one column.
    assert.equal(columns,1);
    assert.ok(rowAnnotationWidth>120);assert.ok(rowAnnotationHeight<240);
    assert.equal(sizes.scroll,sizes.page);assert.ok(sizes.minimumControls.every(height=>height>=28));
    evidence.push({config,columns,mainColumns,rowAnnotationWidth,rowAnnotationHeight,sizes});
  }
  await writeFile(resolve(out,"layout-evidence.json"),JSON.stringify({classification:"synthetic SSR rendering; no real model outputs, no Host",evidence},null,2));
}finally{await browser.close();}

}
