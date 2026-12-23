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
