/** @jsxRuntime automatic */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { getQuickJS } from "quickjs-emscripten";
import { evaluateInteractiveUiInQuickJs } from "@better-me/agent-contracts/interactive-ui-worker";
registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const win=new Window({url:"http://metric-motion-fixture.invalid/"});
const frames=new Map<number,FrameRequestCallback>();let frameId=0;
for(const [key,value] of Object.entries({window:win,document:win.document,navigator:win.navigator,HTMLElement:win.HTMLElement,SVGElement:win.SVGElement,Element:win.Element,Node:win.Node,Event:win.Event,CustomEvent:win.CustomEvent,localStorage:win.localStorage,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
Object.defineProperty(win,"matchMedia",{value:()=>({matches:false,addEventListener(){},removeEventListener(){}}),configurable:true});
Object.defineProperty(win,"requestAnimationFrame",{value:(callback:FrameRequestCallback)=>{const id=++frameId;frames.set(id,callback);return id;},configurable:true});
Object.defineProperty(win,"cancelAnimationFrame",{value:(id:number)=>frames.delete(id),configurable:true});
Object.defineProperty(globalThis,"matchMedia",{value:win.matchMedia,configurable:true,writable:true});
const React=await import("react");const {act}=React;
Object.defineProperty(globalThis,"React",{value:React,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {UiPreferencesProvider}=await import("../src/lib/ui-preferences");
const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
const {setInteractiveUiEvaluatorFactoryForTest}=await import("../src/services/interactive-ui-session");
const metric='<Metric label="Balance" value={balance} unit="EUR" numericDisplay="intl-v1" motion="auto" fractionDigits={2} reserveIntegerDigits={4} />';
const body=(...lines:string[])=>["```bm-ui",...lines,"```"].join("\n");
async function waitFor(check:()=>boolean){for(let i=0;i<150;i++){if(check())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,15));});}assert.fail("Expected accepted UI not observed");}
async function tick(time:number){await act(async()=>{const batch=Array.from(frames.values());frames.clear();batch.forEach(frame=>frame(time));});}
async function fixture(markdown:string,replyId:string,reduced=false,verificationState?:"provisional"|"verified"|"failed"){
  const engine=await getQuickJS();let calls=0,actions=0;const observed:number[]=[];const unexpectedNetwork:unknown[]=[];const previousFetch=globalThis.fetch;
  globalThis.fetch=async(input)=>{unexpectedNetwork.push(input);throw new Error("Local visual fixture must not access network");};
  setInteractiveUiEvaluatorFactoryForTest(()=>({evaluate:async(req)=>{calls++;if(req.action)actions++;const res=await evaluateInteractiveUiInQuickJs(engine,req);if(res.ok&&typeof res.state.shared.balance==="number")observed.push(res.state.shared.balance);return res;},dispose(){}}));
  const host=win.document.createElement("div");win.document.body.append(host);const root=createRoot(host);
  const renderVerification=async(state:typeof verificationState)=>act(async()=>root.render(<UiPreferencesProvider initialPreferences={{locale:"en",theme:"dark",reduceMotion:reduced}}><AgentMarkdownRenderer content={markdown} replyId={replyId} verificationState={state} isDark/></UiPreferencesProvider>));
  await renderVerification(verificationState);
  const getText=(selector:string)=>host.querySelector(selector)?.textContent;
  return {host,getText,renderVerification,visual:()=>getText(".bm-ui-metric-visual"),accepted:()=>getText(".bm-ui-metric-accepted"),calls:()=>calls,actions:()=>actions,observed,unexpectedNetwork,async click(label:string){await act(async()=>{const button=Array.from(host.querySelectorAll("button")).find(el=>el.textContent===label);assert.ok(button);button.click();});},async close(){await act(async()=>root.unmount());host.remove();frames.clear();setInteractiveUiEvaluatorFactoryForTest(null);globalThis.fetch=previousFetch;}};
}

test("accepted numeric Metric opt-in uses package visual-only local tween, exact immediate accepted value, and legacy fallback",async()=>{
  const f=await fixture(body('const [balance,setBalance]=useValue("balance",-12.5);',`return <Stack>${metric}<Metric label="Legacy" value="-$12.50" unit="approx." /><Metric label="Too precise" value={12.345} numericDisplay="intl-v1" motion="auto" fractionDigits={2} /><Metric label="Unversioned" value={1234} motion="auto" /><Metric label="Derived" value={String(balance*2)} /><Button label="Commit" onClick={()=>setBalance(1245.75)} /></Stack>;`),"metric-motion-exact");
  try{
    await waitFor(()=>f.accepted()==="-12.50 EUR");assert.equal(f.visual(),"-12.50");assert.equal(frames.size,0);
    assert.match(f.host.textContent??"",/-\$12\.50/);assert.match(f.host.textContent??"",/12\.345/);assert.equal(f.host.querySelectorAll(".bm-ui-animated-metric").length,1);
    await f.click("Commit");await waitFor(()=>f.accepted()==="1,245.75 EUR");
    assert.equal(f.visual(),"-12.50");assert.match(f.host.textContent??"",/2491\.5/);assert.equal(f.actions(),1);assert.ok(frames.size>0);
    const calls=f.calls();await tick(0);await tick(120);assert.notEqual(f.visual(),"-12.50");assert.notEqual(f.visual(),"1,245.75");assert.equal(f.accepted(),"1,245.75 EUR");await tick(240);
    assert.equal(f.visual(),"1,245.75");assert.equal(frames.size,0);assert.equal(f.calls(),calls);assert.deepEqual(f.observed,[-12.5,1245.75]);assert.deepEqual(f.unexpectedNetwork,[]);
    assert.equal(f.host.querySelector(".bm-ui-metric-numerals")?.getAttribute("aria-hidden"),"true");assert.equal(f.host.querySelector(".bm-ui-animated-metric")?.getAttribute("aria-live"),null);
    assert.equal(f.host.querySelector(".bm-ui-metric-accepted bdi")?.getAttribute("lang"),"en-US");
    const style=win.document.createElement("style");style.textContent=readFileSync(new URL(import.meta.resolve("@better-me/ui/animated-metric.css")),"utf8")+"\n"+readFileSync(new URL("../src/components/agent-workspace/interactive-ui-catalog.css",import.meta.url),"utf8");win.document.head.append(style);
    try {
      const initialFont=win.document.documentElement.style.getPropertyValue("--ui-text-muted");
      const surface=f.host.querySelector<HTMLElement>(".bm-iui-surface");assert.ok(surface);surface.style.setProperty("--ui-text-muted","#75cebb");
      const label=f.host.querySelector(".bm-ui-metric-label");assert.ok(label instanceof win.Element);
      assert.equal(win.getComputedStyle(label as unknown as Parameters<typeof win.getComputedStyle>[0]).color,"#75cebb");
      assert.equal(win.document.documentElement.style.getPropertyValue("--ui-text-muted"),initialFont);
    }finally{style.remove();}
  }finally{await f.close();}
});

test("a continuous control in another closed block forces exact non-animated value even after that control disappears",async()=>{
  const f=await fixture([body('const [balance,setBalance]=useValue("balance",10);',`return <Stack>${metric}<Button label="Commit" onClick={()=>setBalance(20)} /></Stack>;`),body('const [balance,setBalance]=useValue("balance",10);','return balance===10 ? <Slider label="Continuous" value={balance} min={0} max={100} step={1} onChange={setBalance}/> : <Text text="Done"/>;')].join("\n\n"),"metric-motion-continuous");
  try{await waitFor(()=>f.accepted()==="10.00 EUR"&&!!f.host.querySelector(".bm-iui-slider"));await f.click("Commit");await waitFor(()=>f.accepted()==="20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);assert.equal(f.actions(),1);assert.deepEqual(f.unexpectedNetwork,[]);}finally{await f.close();}
});

test("account reduced-motion forces selected numeric Metric to update instantly without model or frame calls",async()=>{
  const f=await fixture(body('const [balance,setBalance]=useValue("balance",10);',`return <Stack>${metric}<Button label="Commit" onClick={()=>setBalance(20)} /></Stack>;`),"metric-motion-reduced",true);
  try{await waitFor(()=>f.accepted()==="10.00 EUR");await f.click("Commit");await waitFor(()=>f.accepted()==="20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);assert.equal(f.actions(),1);assert.deepEqual(f.unexpectedNetwork,[]);}finally{await f.close();}
});

test("failed sibling projection cannot animate a new or stale accepted metric",async()=>{
  const f=await fixture([body('const [balance,setBalance]=useValue("balance",10);',`return <Stack>${metric}<Button label="Commit" onClick={()=>setBalance(20)} /></Stack>;`),body('const [balance]=useValue("balance",10);','if (balance===20) { throw new Error("Rejected sibling"); } return <Text text="Last valid sibling"/>;')].join("\n\n"),"metric-motion-rejected");
  try{await waitFor(()=>f.accepted()==="10.00 EUR"&&f.host.textContent?.includes("Last valid sibling")===true);await f.click("Commit");await waitFor(()=>f.actions()===1&&f.calls()>=2);await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});assert.equal(frames.size,0);assert.equal(f.visual(),f.accepted()?.replace(/ EUR$/,""));assert.ok(f.host.textContent?.includes("Last valid sibling"));assert.deepEqual(f.unexpectedNetwork,[]);}finally{await f.close();}
});

test("an unclosed sibling block keeps the reply static even when another accepted block has explicit motion",async()=>{
  const f=await fixture(body('const [balance,setBalance]=useValue("balance",10);',`return <Stack>${metric}<Button label="Commit" onClick={()=>setBalance(20)} /></Stack>;`)+"\n\n```bm-ui\nreturn <Text text=", "metric-motion-streaming");
  try{await waitFor(()=>f.accepted()==="10.00 EUR");await f.click("Commit");await waitFor(()=>f.accepted()==="20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);assert.deepEqual(f.unexpectedNetwork,[]);}finally{await f.close();}
});

test("a closed but provisional host reply remains immediate, without promoting local interactions to verified motion",async()=>{
  const f=await fixture(body('const [balance,setBalance]=useValue("balance",10);',`return <Stack>${metric}<Button label="Commit" onClick={()=>setBalance(20)} /></Stack>;`),"metric-motion-provisional",false,"provisional");
  try{await waitFor(()=>f.accepted()==="10.00 EUR");await f.click("Commit");await waitFor(()=>f.accepted()==="20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);assert.equal(f.actions(),1);assert.deepEqual(f.unexpectedNetwork,[]);}finally{await f.close();}
});

test("verified handoff preserves accepted cross-block useValue and animates only a later discrete update",async()=>{
  const f=await fixture([body('const [balance,setBalance]=useValue("balance",10);','return <Button label="Commit" onClick={()=>setBalance(balance+10)} />;'),body('const [balance]=useValue("balance",10);',`return ${metric};`)].join("\n\n"),"metric-motion-handoff",false,"provisional");
  try{
    await waitFor(()=>f.accepted()==="10.00 EUR");await f.click("Commit");await waitFor(()=>f.accepted()==="20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);
    await f.renderVerification("verified");assert.equal(f.accepted(),"20.00 EUR");assert.equal(f.visual(),"20.00");assert.equal(frames.size,0);
    await f.click("Commit");await waitFor(()=>f.accepted()==="30.00 EUR");assert.equal(f.visual(),"20.00");assert.ok(frames.size>0);assert.equal(f.actions(),2);await tick(0);await tick(240);assert.equal(f.visual(),"30.00");assert.deepEqual(f.unexpectedNetwork,[]);
  }finally{await f.close();}
});
