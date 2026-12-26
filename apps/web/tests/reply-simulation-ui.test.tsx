/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import { SimulationBlockSchema } from "@better-me/agent-contracts";
import { renderToStaticMarkup } from "react-dom/server";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context)}});
const dom=new Window({url:"https://simulation-fixture.invalid/"});
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,CustomEvent:dom.CustomEvent,IS_REACT_ACT_ENVIRONMENT:true}))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {act}=await import("react");
const {createRoot}=await import("react-dom/client");
const {ReplyDocumentBlock}=await import("../src/components/agent-workspace/ReplyDocumentBlock");
const {clearReplyBlockStateMemoryForTests}=await import("../src/lib/reply-block-state");
const {activatePrincipal}=await import("../src/lib/identity");
const ownerA={id:"11111111-1111-4111-8111-111111111111",username:"a",displayName:"A"};
const ownerB={id:"22222222-2222-4222-8222-222222222222",username:"b",displayName:"B"};
const block={kind:"simulation",title:"Queue",steps:6,assumptions:"Fictional input",inputs:[{id:"rate",label:"Mode",min:1,max:2,defaultValue:1,options:[{label:"Slow",value:1},{label:"Fast",value:2}]}],state:[{id:"q",initial:"0",next:"q+rate"}],metrics:[{id:"amount",label:"Amount",formula:"q"}],scene:[{id:"bar",kind:"rect",x:10,y:20,width:"q*4",height:10}],charts:[{title:"Queue",metrics:["amount"]}]};
const component=(principalId=ownerA.id)=><ReplyDocumentBlock blockId="simulation-test" code={JSON.stringify(block)} closed isDark scopeKey="topic" principalId={principalId}/>;
test("provisional simulation has no interactive controls",()=>{
  const html=renderToStaticMarkup(<ReplyDocumentBlock blockId="simulation-test" code={JSON.stringify(block)} closed isDark verificationState="provisional"/>);
  assert.match(html,/data-block-status="provisional"/);assert.doesNotMatch(html,/<button|<input/);
});
test("simulation steps, playback, strategy changes, shared chart/scene, persistence and owner isolation",async()=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);
  let root=createRoot(element as unknown as HTMLElement);
  const text=(selector:string)=>element.querySelector(selector)?.textContent;
  const step=()=>element.querySelector("[data-simulation-step]")?.getAttribute("data-simulation-step");
  const button=(label:string)=>Array.from(element.querySelectorAll("button")).find(b=>b.getAttribute("aria-label")===label||b.textContent?.trim()===label)!;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(component());});assert.equal(step(),"0");
    await act(()=>button("下一步").click());assert.equal(step(),"1");
    assert.equal(text("[data-simulation-metric=amount]"),"1");assert.equal(text("[data-simulation-chart-value=amount]"),"1");
    assert.equal(element.querySelector("[data-shape-id=bar]")?.getAttribute("width"),"4");
    await act(()=>button("Fast").click());assert.equal(step(),"0");
    await act(()=>button("下一步").click());assert.equal(text("[data-simulation-metric=amount]"),"2");
    await act(()=>button("播放").click());
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,780));});
    assert.equal(step(),"2");await act(()=>button("暂停").click());
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,780));});assert.equal(step(),"2");
    await act(()=>root.unmount());clearReplyBlockStateMemoryForTests();
    root=createRoot(element as unknown as HTMLElement);await act(()=>root.render(component()));
    assert.equal(step(),"2");assert.equal(text("[data-simulation-metric=amount]"),"4");
    assert.equal(element.querySelector("[data-simulation-playing]")?.getAttribute("data-simulation-playing"),"false");
    await act(()=>{activatePrincipal(ownerB);root.render(component(ownerB.id));});assert.equal(step(),"0");
    await act(()=>{activatePrincipal(ownerA);root.render(component());});assert.equal(step(),"2");
    await act(()=>button("重置模拟").click());assert.equal(step(),"0");assert.equal(button("Slow").getAttribute("aria-pressed"),"true");
  }finally{await act(()=>root.unmount());element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});

test("implicit owner change during playback cannot write a cursor into the new owner's store",async()=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);
  const root=createRoot(element as unknown as HTMLElement);
  const {loadReplyBlockStates}=await import("../src/lib/reply-block-state");
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<ReplyDocumentBlock blockId="implicit-sim" code={JSON.stringify(block)} closed isDark scopeKey="same"/>);});
    const play=Array.from(element.querySelectorAll("button")).find(button=>button.textContent?.trim()==="播放")!;
    await act(()=>play.click());
    await act(()=>activatePrincipal(ownerB));
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,800));});
    assert.equal(element.querySelector("[data-simulation-step]"),null);
    assert.equal(loadReplyBlockStates("same",ownerB.id).blocks["implicit-sim"],undefined);
  }finally{await act(()=>root.unmount());element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});
test("whole ordered reply is not rebound to a different owner before its parent unmounts",async()=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);const root=createRoot(element as unknown as HTMLElement);
  const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<AgentMarkdownRenderer content="Synthetic private reply" replyId="owner-fixture" scopeKey="same" replyBlocks={[SimulationBlockSchema.parse(block)]} documentOrder={[{kind:"text",text:"Synthetic private reply"},{kind:"block",index:0}]} />);});
    assert.match(element.textContent??"",/Synthetic private reply/);
    await act(()=>activatePrincipal(ownerB));
    assert.equal(element.textContent,"");assert.equal(element.querySelector("[data-simulation-step]"),null);
  }finally{await act(()=>root.unmount());element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});
test("competing same-sequence storage event converges on latest disk snapshot",async()=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);const root=createRoot(element as unknown as HTMLElement);
  const storageKey="betterme.replyBlocks.v2:"+JSON.stringify([ownerA.id,"topic"]);
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(component());});
    const next=Array.from(element.querySelectorAll("button")).find(button=>button.getAttribute("aria-label")==="下一步")!;
    await act(()=>next.click());
    const snapshot=JSON.parse(dom.localStorage.getItem(storageKey)!);
    const updated={...snapshot,entries:{...snapshot.entries,"simulation-test":{...snapshot.entries["simulation-test"],state:{simulationCursor:3}}}};
    // Disk is already the winner of a competing equal-sequence write. A delayed
    // storage event carries the old value but must not roll back the UI.
    await act(()=>{dom.localStorage.setItem(storageKey,JSON.stringify(updated));dom.dispatchEvent(new dom.StorageEvent("storage",{key:storageKey,newValue:JSON.stringify(snapshot)}));});
    assert.equal(element.querySelector("[data-simulation-step]")?.getAttribute("data-simulation-step"),"3");
  }finally{await act(()=>root.unmount());element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});

test("trigonometric animation uses the same physical frame at any playback speed",async()=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);const root=createRoot(element as unknown as HTMLElement);
  const motion=SimulationBlockSchema.parse({kind:"simulation",title:"Rotating point",steps:8,
    assumptions:"Fictional point moving in a circle at a fixed logical timestep of 0.5 seconds.",inputs:[],
    state:[{id:"phase",initial:"0",next:"t*0.5"}],metrics:[{id:"time",label:"Time",formula:"t*0.5",unit:"s"}],
    scene:[{kind:"circle",id:"point",x:"50+10*cos(phase)",y:"50+10*sin(phase)",radius:2}],charts:[{title:"Time",metrics:["time"]}]});
  const step=()=>element.querySelector("[data-simulation-step]")?.getAttribute("data-simulation-step");
  const circle=()=>element.querySelector("[data-shape-id=point]")!;
  const position=()=>[Number(circle().getAttribute("cx")),Number(circle().getAttribute("cy"))];
  const button=(label:string)=>Array.from(element.querySelectorAll("button")).find(b=>b.getAttribute("aria-label")===label||b.textContent?.trim()===label)!;
  const speed=()=>element.querySelector("select[aria-label='播放速度']")! as HTMLSelectElement;
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<ReplyDocumentBlock code={JSON.stringify(motion)} blockId="math-motion" closed isDark scopeKey="math-topic" principalId={ownerA.id}/>);});
    await act(()=>button("下一步").click());assert.equal(step(),"1");
    const atOne=position();assert.ok(Math.abs(atOne[0]!- (50+10*Math.cos(0.5)))<1e-9);
    await act(()=>{speed().value="4";speed().dispatchEvent(new dom.Event("change",{bubbles:true}));});
    assert.equal(speed().value,"4");assert.equal(step(),"1");assert.deepEqual(position(),atOne);
    await act(()=>button("播放").click());
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,210));});
    await act(()=>button("暂停").click());assert.equal(step(),"2");
    assert.ok(Math.abs(position()[0]!-(50+10*Math.cos(1)))<1e-9);
    assert.ok(Math.abs(position()[1]!-(50+10*Math.sin(1)))<1e-9);
    assert.match(element.querySelector("[data-simulation-metric=time]")!.textContent??"",/^1s?$/);
    const atTwo=position();
    await act(()=>{speed().value="0.5";speed().dispatchEvent(new dom.Event("change",{bubbles:true}));});
    assert.equal(step(),"2");assert.deepEqual(position(),atTwo);
    await act(()=>button("上一步").click());assert.equal(step(),"1");assert.deepEqual(position(),atOne);
  }finally{await act(()=>root.unmount());element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});

test("sampled playback uses a monotonic clock at 1x, 2x and 0.5x without changing logical time",async t=>{
  const element=dom.document.createElement("div");dom.document.body.appendChild(element);const root=createRoot(element as unknown as HTMLElement);
  const timed=SimulationBlockSchema.parse({kind:"simulation",steps:80,samplePeriodMs:50,title:"Timebase",
    assumptions:"Fixed sample period of 0.05 seconds.",inputs:[{id:"radius",label:"Radius",min:5,max:10,defaultValue:10,options:[{label:"Small",value:5},{label:"Large",value:10}]}],state:[{id:"phase",initial:"0",next:"t*0.05"}],
    metrics:[{id:"time",label:"Time",formula:"t*0.05",unit:"s"}],scene:[{kind:"circle",id:"point",x:"50+radius*cos(phase)",y:"50+radius*sin(phase)",radius:2}]});
  let now=1000,seq=0;const timers=new Map<number,{due:number,callback:()=>void}>();
  t.mock.method(performance,"now",()=>now);
  t.mock.method(dom,"setTimeout",(callback:()=>void,ms:number)=>{timers.set(++seq,{due:now+ms,callback});return seq;});
  t.mock.method(dom,"clearTimeout",(id:number)=>{timers.delete(id);});
  // A single delayed timer callback is enough to reach the correct elapsed
  // sample. No wall-clock sleeps or assumptions about the real test machine.
  const advance=async(ms:number)=>{now+=ms;await act(()=>{for(const [id,item] of [...timers])if(item.due<=now){timers.delete(id);item.callback();}});};
  const step=()=>Number(element.querySelector("[data-simulation-step]")?.getAttribute("data-simulation-step"));
  const button=(label:string)=>Array.from(element.querySelectorAll("button")).find(b=>b.getAttribute("aria-label")===label||b.textContent?.trim()===label)!;
  const setSpeed=async(value:string)=>await act(()=>{const el=element.querySelector("select[aria-label='播放速度']")!;el.value=value;el.dispatchEvent(new dom.Event("change",{bubbles:true}));});
  let hidden=false;Object.defineProperty(dom.document,"hidden",{configurable:true,get:()=>hidden});
  try{
    await act(()=>{activatePrincipal(ownerA);root.render(<ReplyDocumentBlock code={JSON.stringify(timed)} blockId="sample-clock" closed isDark scopeKey="clock" principalId={ownerA.id}/>);});
    assert.match(element.textContent??"",/50 ms\/采样/);assert.equal(step(),0);
    await act(()=>button("Small").click());assert.equal(step(),0);
    await act(()=>button("播放").click());await advance(49);assert.equal(step(),0);await advance(1);assert.equal(step(),1);
    // Simulated dropped render frames: one delayed timer advances to the
    // mathematically current sample, not just +1 or a queue of catch-ups.
    await advance(150);assert.equal(step(),4);
    await setSpeed("2");await advance(25);assert.equal(step(),5);
    await setSpeed("0.5");await advance(99);assert.equal(step(),5);await advance(1);assert.equal(step(),6);
    // Changing playback speed mid-sample preserves elapsed fractional phase.
    await advance(40);await setSpeed("2");await advance(15);assert.equal(step(),6);await advance(1);assert.equal(step(),7);
    assert.match(element.querySelector("[data-simulation-metric=time]")!.textContent??"",/0\.35s/);
    await act(()=>button("暂停").click());await advance(1000);assert.equal(step(),7);
    await act(()=>button("播放").click());await advance(25);assert.equal(step(),8);
    await act(()=>{hidden=true;dom.document.dispatchEvent(new dom.Event("visibilitychange"));});await advance(500);assert.equal(step(),8);
    hidden=false;await advance(500);assert.equal(step(),8);
    await act(()=>button("下一步").click());assert.equal(step(),9);
    await act(()=>button("重置模拟").click());assert.equal(step(),0);
    assert.match(element.querySelector(".bm-simulation-progress-label")!.textContent??"",/0s \/ 4s/);
  }finally{await act(()=>root.unmount());Reflect.deleteProperty(dom.document,"hidden");element.remove();activatePrincipal(undefined);dom.localStorage.clear();clearReplyBlockStateMemoryForTests();}
});
