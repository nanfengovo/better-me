/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { chromium } from "playwright-core";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"http://design-responsive-fixture.invalid/"});
for (const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Node:dom.Node,Element:dom.Element,Event:dom.Event,CustomEvent:dom.CustomEvent,IS_REACT_ACT_ENVIRONMENT:true})) Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
const React=await import("react");
const {act}=React; Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {DesignStudio}=await import("../src/components/design-studio/DesignStudio");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
test("Design Studio responsive source layout retains entire editor, license and save across viewport and pane widths",{timeout:60000},async()=>{
  const host=dom.document.createElement("main");dom.document.body.append(host);
  const root=createRoot(host as unknown as HTMLElement);
  let markup:string;
  try{
    await act(async()=>root.render(<UiPreferencesProvider initialPreferences={{locale:"zh",theme:"dark"}}><DesignStudio onClose={()=>{}} active={false}/></UiPreferencesProvider>));
    await act(async()=>{(host.querySelector('[data-testid="design-library-tab"]') as unknown as HTMLElement).click();});
    const sourceToggle=host.querySelector("[data-testid='design-source-list-toggle']");
    const fileToggle=host.querySelector("[data-testid='design-file-list-toggle']");
    // Save the actual compact state HTML for real CSS layout checks.
    markup=host.innerHTML;
    assert.ok(sourceToggle&&fileToggle,"real source/file disclosure controls exist");
    assert.equal(sourceToggle.getAttribute("aria-expanded"),"false");
    await act(async()=>(sourceToggle as unknown as HTMLElement).click());
    assert.equal(sourceToggle.getAttribute("aria-expanded"),"true");
    await act(async()=>(fileToggle as unknown as HTMLElement).click());
    assert.equal(fileToggle.getAttribute("aria-expanded"),"true");
  }finally{await act(async()=>root.unmount());host.remove();}
  const css=await readFile(new URL("../src/components/design-studio/design-studio.css",import.meta.url),"utf8");
  const browser=await chromium.launch({channel:process.platform==="win32"?"msedge":"chrome",headless:true,args:["--no-proxy-server"]});
  try{
    const page=await browser.newPage({hasTouch:true});
    await page.route("**/*",route=>route.abort());
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}.fixture{height:720px;display:flex;overflow:hidden}'+css+'</style><main class="fixture">'+markup+'</main>');
    for(const [viewport,pane] of [[804,804],[390,390],[320,320],[1480,804],[804,1100],[1480,1480]]){
      await page.setViewportSize({width:viewport!,height:860});
      await page.evaluate(pane=>{document.querySelector<HTMLElement>(".fixture")!.style.width=pane+"px";},pane);
      const dimensions=await page.evaluate(()=>{
        const studio=document.querySelector<HTMLElement>(".ds-workspace")!,rect=studio.getBoundingClientRect();
        const selectors=[".ds-lib-editor",".ds-lib-meta","[data-testid='design-source-editor']","[data-testid='design-source-save']"];
        return {width:studio.clientWidth,scroll:studio.scrollWidth,edges:selectors.map(selector=>{const el=document.querySelector<HTMLElement>(selector)!,r=el.getBoundingClientRect();return{selector,left:r.left-rect.left,right:r.right-rect.right,width:r.width};}),
          compact:getComputedStyle(document.querySelector("[data-testid='design-source-list-toggle']")!).display!=="none"};
      });
      assert.ok(dimensions.width<=Math.min(viewport!,pane!)+2,JSON.stringify({viewport,pane,dimensions}));
      assert.ok(dimensions.scroll<=dimensions.width+2,JSON.stringify({viewport,pane,dimensions}));
      for(const edge of dimensions.edges)assert.ok(edge.width>0&&edge.left>=-1&&edge.right<=1,JSON.stringify({viewport,pane,edge}));
      assert.equal(dimensions.compact,pane<=1150||viewport!<=1150,JSON.stringify({viewport,pane,dimensions}));
      const save=page.locator("[data-testid='design-source-save']");
      await save.scrollIntoViewIfNeeded();
      assert.ok(await save.isVisible(),`save must be visible at ${viewport}/${pane}`);
    }
  }finally{await browser.close();}
});

test("trusted metric candidate layout keeps controls focusable at narrow real-browser pane widths",{timeout:60000},async()=>{
  const host=dom.document.createElement("main");dom.document.body.append(host);
  const root=createRoot(host as unknown as HTMLElement);
  let markup:string;
  const render=(active:boolean)=>root.render(<UiPreferencesProvider initialPreferences={{locale:"en",theme:"light"}}><DesignStudio onClose={()=>{}} active={active}/></UiPreferencesProvider>);
  try{
    await act(async()=>render(false));
    const candidate=host.querySelector('[data-testid="design-animated-metric-candidate"]');
    assert.ok(candidate,"independent candidate button");
    await act(async()=>(candidate as unknown as HTMLElement).click());
    await act(async()=>render(true));
    markup=host.innerHTML;
    assert.equal(host.querySelectorAll(".bm-ui-animated-metric").length,2);
  }finally{await act(async()=>root.unmount());host.remove();}
  const css=await readFile(new URL("../src/components/design-studio/design-studio.css",import.meta.url),"utf8");
  const metricCss=await readFile(new URL(import.meta.resolve("@better-me/ui/animated-metric.css")),"utf8");
  const browser=await chromium.launch({channel:process.platform==="win32"?"msedge":"chrome",headless:true,args:["--no-proxy-server"]});
  try{
    const page=await browser.newPage({hasTouch:true});
    await page.route("**/*",route=>route.abort());
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}.fixture{height:820px;display:flex;overflow:hidden}'+css+metricCss+'</style><main class="fixture">'+markup+'</main>');
    for(const [viewport,pane] of [[320,320],[390,390],[804,804],[1480,804],[1480,1480]]){
      await page.setViewportSize({width:viewport!,height:860});
      await page.evaluate(pane=>{document.querySelector<HTMLElement>(".fixture")!.style.width=pane+"px";},pane);
      const dimensions=await page.evaluate(()=>{
        const studio=document.querySelector<HTMLElement>(".ds-workspace")!,frame=document.querySelector<HTMLElement>(".ds-metric-candidate-frame")!;
        const rect=studio.getBoundingClientRect(),f=frame.getBoundingClientRect();
        const selectors=["[data-testid='design-metric-value']","[data-testid='design-metric-apply']","[data-testid='design-metric-locale']","[data-testid='design-metric-reduced']","[data-design-metric='animated']","[data-design-metric='instant']"];
        return {width:studio.clientWidth,scroll:studio.scrollWidth,frameWidth:f.width,frameScroll:frame.scrollWidth,frameClient:frame.clientWidth,edges:selectors.map(selector=>{
          const el=document.querySelector<HTMLElement>(selector)!,r=el.getBoundingClientRect();return{selector,left:r.left-rect.left,right:r.right-rect.right,frameLeft:r.left-f.left,frameRight:r.right-f.right,width:r.width};
        })};
      });
      assert.ok(dimensions.width<=Math.min(viewport!,pane!)+2,JSON.stringify({viewport,pane,dimensions}));
      assert.ok(dimensions.scroll<=dimensions.width+2,JSON.stringify({viewport,pane,dimensions}));
      assert.ok(dimensions.frameScroll<=dimensions.frameClient+2,JSON.stringify({viewport,pane,dimensions}));
      for(const edge of dimensions.edges)assert.ok(edge.width>0&&edge.left>=-1&&edge.right<=1&&edge.frameLeft>=-1&&edge.frameRight<=1,JSON.stringify({viewport,pane,edge}));
      const value=page.locator("[data-testid='design-metric-value']");
      await value.scrollIntoViewIfNeeded();await value.focus();
      for(const next of ["design-metric-apply","design-metric-locale","design-metric-reduced"]){
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute("data-testid")),next,`focus ${next} at ${viewport}/${pane}`);
      }
    }
  }finally{await browser.close();}
});
