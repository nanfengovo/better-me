/** @jsxRuntime automatic */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { getQuickJS } from "quickjs-emscripten";
import { evaluateInteractiveUiInQuickJs, type InteractiveUiEvalRequest } from "@better-me/agent-contracts/interactive-ui-worker";
registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const win=new Window({url:"http://127.0.0.1:5173/"});
for(const [key,value] of Object.entries({window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,SVGElement:win.SVGElement,Element:win.Element,Node:win.Node,Event:win.Event,CustomEvent:win.CustomEvent,localStorage:win.localStorage,matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})})){Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});}
const React=await import("react");const {act}=React;Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {InteractiveUiReplyProvider,InteractiveUiFenceBlock}=await import("../src/components/agent-workspace/InteractiveUiCatalogRenderer");
const {setInteractiveUiEvaluatorFactoryForTest,clearPersistedInteractiveUiStateForTest}=await import("../src/services/interactive-ui-session");
const engine=await getQuickJS();
const base='const [n,setN]=useValue("numeric",20);const [peak,setPeak]=useValue("peak",20);return <Stack><Slider label="Amount" min={0} max={100} step={1} value={n} onChange={(v)=>{setN(v);setPeak(Math.max(peak,v))}}/><Metric label="Accepted peak" value={String(peak)}/><Button label="Observe" onClick={()=>setPeak(n)}/></Stack>;';
async function setup(){
 clearPersistedInteractiveUiStateForTest();
 const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
 const inflight:Array<{req:InteractiveUiEvalRequest;done(fail?:boolean):void}>=[];const sent:unknown[]=[];
 setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate(req){
  if(!req.action)return Promise.resolve(evaluateInteractiveUiInQuickJs(engine,req));
  sent.push(req.action.payload);
  return new Promise(resolve=>inflight.push({req,done(fail){const r=evaluateInteractiveUiInQuickJs(engine,req);resolve(fail?{...r,ok:false,error:"synthetic_failure"}:r);}}));
 },dispose(){}}));
 const render=async(code=base,disabled=false)=>{await act(async()=>root.render(<UiPreferencesProvider><InteractiveUiReplyProvider replyKey="slider-proof" blocks={[{blockIndex:0,code,closed:true}]} isDark={false}><InteractiveUiFenceBlock blockIndex={0} isDark={false} closed interactiveDisabled={disabled}/></InteractiveUiReplyProvider></UiPreferencesProvider>));};
 await render();
 const range=()=>host.querySelector<HTMLInputElement>('input[type="range"]')!;
 const input=async(value:number)=>act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,"value")!.set!.call(range(),String(value));range().dispatchEvent(new win.Event("input",{bubbles:true}));});
 const flush=async(fail=false)=>{assert.ok(inflight.length);await act(async()=>inflight.shift()!.done(fail));};
 const cleanup=async()=>{await act(async()=>root.unmount());host.remove();setInteractiveUiEvaluatorFactoryForTest(null);};
 return {host,root,range,input,flush,cleanup,sent,inflight,render};
}
test("range latest draft stays immediate while peak-sensitive FIFO preserves all samples and later discrete action",async()=>{
 const s=await setup();try{
  await s.input(80);assert.equal(s.range().value,"80");assert.equal(s.range().getAttribute("aria-busy"),"true");
  await s.input(30);assert.equal(s.range().value,"30");assert.match(s.host.textContent??"",/20/);
  await s.flush();assert.equal(s.range().value,"30","earlier receipt must not overwrite later draft");
  assert.match(s.host.textContent??"",/80/,"accepted peak is not predicted");
  await s.flush();assert.deepEqual(s.sent,[80,30]);assert.equal(s.range().value,"30");assert.notEqual(s.range().getAttribute("aria-busy"),"true");
  const observe=s.host.querySelector<HTMLButtonElement>("button.bm-iui-btn")??[...s.host.querySelectorAll("button")].find(b=>b.textContent==="Observe");assert.ok(observe);
  await act(async()=>observe.click());await s.flush();assert.match(s.host.textContent??"",/30/);
 }finally{await s.cleanup();}
});
test("last rejected range update relinquishes optimistic thumb and shows accepted state; source change/stale actions stay uncommitted",async()=>{
 const s=await setup();try{
  await s.input(80);await s.flush(true);assert.equal(s.range().value,"20");assert.notEqual(s.range().getAttribute("aria-busy"),"true");assert.match(s.host.textContent??"",/更新未接受|Update not accepted/);
  await s.input(70);await s.input(60);
  await s.render(base.replace('label="Amount"','label="New amount"'));
  assert.equal(s.range().value,"20");assert.equal(s.range().disabled,true);await s.input(50);
  await s.flush();assert.deepEqual(s.sent,[80,70]);
  assert.equal(s.range().value,"20");assert.equal(s.range().disabled,false);assert.equal(s.inflight.length,0);
 }finally{await s.cleanup();}
});
