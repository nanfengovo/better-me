/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { chromium, type Locator } from "playwright-core";
import { getQuickJS } from "quickjs-emscripten";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";
import { WORKSPACE_THEMES, workspaceThemeVariables } from "../src/themes/workspace-theme";

registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const win=new Window({url:"http://contrast-fixture.invalid/"});
for(const [key,value] of Object.entries({window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,SVGElement:win.SVGElement,Element:win.Element,Node:win.Node,Event:win.Event,CustomEvent:win.CustomEvent,localStorage:win.localStorage,matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})}))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
const React=await import("react");const {act}=React;
Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
const {setInteractiveUiEvaluatorFactoryForTest}=await import("../src/services/interactive-ui-session");
const source=[
  "```bm-ui",'const [pick,setPick]=useState("A"); const [count,setCount]=useState(0);',
  'return <Stack><Radio label="Options" value={pick} options={["A","B"]} onChange={setPick}/><Radio label="Locked options" value={pick} options={["A","B"]} disabled onChange={setPick}/><Button label="Submit" variant="primary" onClick={()=>setCount(count+1)}/><Button label="Disabled primary" variant="primary" disabled onClick={()=>setCount(count+1)}/><Button label="Secondary" variant="secondary" onClick={()=>setCount(count+1)}/><Button label="Stage only" variant="primary" stageDraft="Synthetic draft"/></Stack>;',
  "```",
].join("\n");

function colorTuple(color:string):[number,number,number,number]{
  if(color.startsWith("#"))return [Number.parseInt(color.slice(1,3),16),Number.parseInt(color.slice(3,5),16),Number.parseInt(color.slice(5,7),16),1];
  const rgb=color.match(/[\d.]+/g)?.map(Number);
  assert.ok(rgb&&rgb.length>=3,color);
  return [rgb[0]!,rgb[1]!,rgb[2]!,rgb[3]??1];
}
function contrast(fg:string,bg:string,surface:string){
  const base=colorTuple(surface);
  const toLum=(color:string)=>{
    const t=colorTuple(color),rgb=[0,1,2].map(i=>(t[i]!*t[3]+base[i]!*(1-t[3]))/255);
    const [r,g,b]=rgb.map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return r!*.2126+g!*.7152+b!*.0722;
  };
  const [hi,lo]=[toLum(fg),toLum(bg)].sort((a,b)=>b-a);
  return (hi!+.05)/(lo!+.05);
}
const rgb=(hex:string)=>"rgb("+colorTuple(hex).slice(0,3).join(", ")+")";
async function style(locator:Locator){
  return locator.evaluate(element=>{
    const c=getComputedStyle(element);
    return {fg:c.color,bg:c.backgroundColor,border:c.borderTopColor,opacity:c.opacity,cursor:c.cursor,outline:c.outlineStyle,outlineColor:c.outlineColor,outlineWidth:c.outlineWidth,focused:element.matches(":focus-visible")};
  });
}
async function settled(){
  // Happy DOM owns the actual trusted renderer; real Chromium below owns CSS/hover.
  for(let i=0;i<100;i++){
    if(win.document.querySelectorAll(".bm-iui-btn").length===4)return;
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,20));});
  }
  assert.fail("Native reply fixture never reached ready");
}

test("native L1.5 action states stay readable inside the complete sidebar/Agent reply cascade", {timeout:90000}, async()=>{
  const engine=await getQuickJS();
  setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>evaluateInteractiveUiInQuickJs(engine,req),dispose(){}}));
  const host=win.document.createElement("main");win.document.body.append(host);const root=createRoot(host as unknown as HTMLElement);
  const fetch=globalThis.fetch;globalThis.fetch=async()=>{throw new Error("CSS fixture must not send a network request");};
  let markup:string;
  try{
    await act(async()=>root.render(<UiPreferencesProvider initialPreferences={{locale:"en",theme:"light"}}><div className="agent-layout is-agent-open"><aside className="agent-sidebar" role="dialog" data-state="open">
      <button type="button" data-fixture="ordinary">Ordinary shell control</button><button type="button" data-fixture="pressed" aria-pressed="true">Pressed shell control</button>
      <div className="agent-sidebar-work"><section role="tabpanel" className="agent-sidebar-conversation"><div className="agent-sidebar-conversation-body">
        <div className="agent-companion"><div className="agent-companion-chat"><div className="agent-companion-chat-thread"><article className="agent-companion-chat-message is-assistant">
          <AgentMarkdownRenderer content={source} replyId="sidebar-palette-fixture" isDark={false} onStageDraft={()=>true}/>
        </article></div></div></div>
      </div></section></div>
    </aside></div></UiPreferencesProvider>));
    await settled();
    const staged=[...host.querySelectorAll(".bm-iui-btn")].find(el=>el.textContent==="Stage only");assert.ok(staged);
    await act(async()=>(staged as unknown as HTMLElement).click());
    assert.equal(staged.getAttribute("data-staged"),"true","captured actual confirmation style");
    markup=host.innerHTML;
  }finally{await act(async()=>root.unmount());host.remove();setInteractiveUiEvaluatorFactoryForTest(null);globalThis.fetch=fetch;}

  // Read actual main.tsx eager CSS in import order plus the active sidebar/reply
  // component styles. Use the genuine React/QuickJS-generated markup above,
  // not a stand-alone button or hand-written competing CSS.
  const main=await readFile(new URL("../src/main.tsx",import.meta.url),"utf8");
  const mainImports=[...main.matchAll(/^import "\.\/([^"]+\.css)";$/gm)].map(match=>match[1]!);
  const componentStyles=[
    "components/agent-workspace/interactive-ui-catalog.css",
    "components/agent-workspace/program-ui.css",
    "components/agent-companion.css",
    "components/agent-sidebar.css",
    "components/agent-runs/agent-workspace-polish.css",
  ];
  const sheets=await Promise.all([...mainImports,...componentStyles].map(path=>readFile(new URL("../src/"+path,import.meta.url),"utf8")));
  const browser=await chromium.launch({channel:process.platform==="win32"?"msedge":"chrome",headless:true,args:["--no-proxy-server"]});
  const failures:string[]=[];
  try{
    const page=await browser.newPage({viewport:{width:1480,height:1150},reducedMotion:"reduce",hasTouch:false});
    await page.route("**/*",route=>route.abort());
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+sheets.join("\n")+'</style>'+markup);
    assert.equal(await page.evaluate(()=>matchMedia("(hover: hover) and (pointer: fine)").matches),true);
    const submit=page.getByRole("button",{name:"Submit",exact:true}),disabled=page.getByRole("button",{name:"Disabled primary",exact:true});
    const selected=page.locator('[role="radio"][aria-checked="true"]:not(:disabled)').first(),locked=page.locator('[role="radio"]:disabled').first();
    const staged=page.locator('.bm-iui-btn[data-staged="true"]');
    const ordinary=page.locator('[data-fixture="ordinary"]'),pressed=page.locator('[data-fixture="pressed"]');
    // Use Chromium's own pseudo-state mechanism, not class approximations or
    // simulated CSS. It removes dependence on sidebar scroll/hover hit-testing.
    const cdp=await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");await cdp.send("CSS.enable");
    const document=await cdp.send("DOM.getDocument");
    const targetIds=new Map<Locator,number>();
    for(const [i,target] of [submit,disabled,selected,locked,staged,ordinary,pressed].entries()){
      await target.evaluate((el,index)=>el.setAttribute("data-contrast-target",String(index)),i);
      const {nodeId}=await cdp.send("DOM.querySelector",{nodeId:document.root.nodeId,selector:'[data-contrast-target="'+i+'"]'});
      assert.ok(nodeId);targetIds.set(target,nodeId);
    }
    let previous:number|undefined;
    const state=async(target?:Locator,classes:string[]=[])=>{
      if(previous!==undefined)await cdp.send("CSS.forcePseudoState",{nodeId:previous,forcedPseudoClasses:[]});
      previous=target?targetIds.get(target):undefined;
      if(previous!==undefined)await cdp.send("CSS.forcePseudoState",{nodeId:previous,forcedPseudoClasses:classes});
    };
    for(const theme of WORKSPACE_THEMES)for(const mode of ["light","dark"] as const){
      const label=theme.id+"/"+mode,palette=theme[mode];
      const verify=(ok:boolean,desc:string,detail:unknown)=>{if(!ok)failures.push(label+" "+desc+" "+JSON.stringify(detail));};
      await page.evaluate(({id,mode,variables})=>{
        const root=document.documentElement;root.dataset.workspaceTheme=id;root.dataset.theme=mode;
        for(const [key,value] of Object.entries(variables))root.style.setProperty(key,value);
        document.querySelector(".bm-iui-surface")?.classList.toggle("is-dark",mode==="dark");
      },{id:theme.id,mode,variables:workspaceThemeVariables(theme.id,mode)});
      await state();
      let s=await style(submit);
      verify(s.fg===rgb(palette.onAction)&&s.bg===rgb(palette.action)&&contrast(s.fg,s.bg,palette.surface)>=4.5,"normal primary pair",s);
      await state(submit,["hover"]);
      s=await style(submit);
      verify(s.fg===rgb(palette.onAction)&&s.bg===rgb(palette.actionHover)&&contrast(s.fg,s.bg,palette.surface)>=4.5,"hover primary pair",{...s,contrast:contrast(s.fg,s.bg,palette.surface)});
      await state(submit,["hover","active"]);
      s=await style(submit);
      verify(s.fg===rgb(palette.onAction)&&contrast(s.fg,s.bg,palette.surface)>=4.5,"active primary pair",s);
      await state();
      await state();
      await state(submit,["focus","focus-visible"]);
      s=await style(submit);
      verify(s.outline==="solid"&&s.outlineWidth==="2px"&&contrast(s.outlineColor,palette.surface,palette.surface)>=3,"keyboard focus indicator",s);
      await state(disabled,["hover"]);s=await style(disabled);
      verify(s.fg===rgb(palette.onAction)&&s.bg===rgb(palette.action)&&s.cursor==="not-allowed"&&Number(s.opacity)<1,"disabled primary stable pair",s);
      await state(selected,["hover"]);s=await style(selected);
      verify(s.fg===rgb(palette.text)&&s.bg===rgb(palette.accentSoft)&&s.border===rgb(palette.accent)&&contrast(s.fg,s.bg,palette.surface)>=4.5,"selected Radio paired hover",s);
      await state(locked,["hover"]);s=await style(locked);
      verify(s.cursor==="not-allowed"&&Number(s.opacity)<1,"disabled Radio visual",s);
      await state();
      const acknowledged=await style(staged);
      await state(staged,["hover"]);s=await style(staged);
      verify(s.fg===acknowledged.fg&&s.bg===acknowledged.bg&&contrast(s.fg,s.bg,palette.surface)>=4.5,"staged confirmation pair stable",s);
      await state(ordinary,["hover"]);s=await style(ordinary);
      verify(s.fg===rgb(palette.text)&&s.bg===rgb(palette.hover),"ordinary shell hover still works",s);
      await state();s=await style(pressed);
      verify(s.fg===rgb(palette.onAction)&&s.bg===rgb(palette.action),"pressed shell pair still works",s);
      await state(pressed,["hover"]);s=await style(pressed);
      // Preserve the shell's existing ordinary-hover pair and keep it readable.
      verify(s.fg===rgb(palette.text)&&s.bg===rgb(palette.hover)&&contrast(s.fg,s.bg,palette.surface)>=4.5,"pressed shell hover remains readable",s);
    }
  }finally{await browser.close();}
  assert.deepEqual(failures,[]);
});
