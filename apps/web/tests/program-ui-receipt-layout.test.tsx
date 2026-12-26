/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Window } from "happy-dom";
import type { ProgramUiBlock, ProgramUiSnapshot } from "@better-me/agent-contracts";

registerHooks({load(url,context,nextLoad){
  return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);
}});
const dom=new Window({url:"https://synthetic-program-receipt.invalid"});
for(const [key,value] of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,localStorage:dom.localStorage,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,IS_REACT_ACT_ENVIRONMENT:true})) {
  Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
}
const React=await import("react");Object.defineProperty(globalThis,"React",{configurable:true,writable:true,value:React});
const {createRoot}=await import("react-dom/client");
const {activatePrincipal}=await import("../src/lib/identity");
const {ProgramUiRenderer}=await import("../src/components/agent-workspace/ProgramUiRenderer");
const owner={id:"44444444-4444-4444-8444-444444444440",username:"fixture",displayName:"Fixture"};
const identity={artifactId:"receipt_slot_fixture",revision:1,codeHash:"a".repeat(64)};
const receipt:ProgramUiBlock["receipt"]={...identity,runtime:"quickjs-ui-v1",status:"init_checked"};
function snapshot(value:number,sequence:number):ProgramUiSnapshot{
  return {...identity,sequence,output:{
    state:{value},
    view:{root:"root",nodes:[
      {id:"root",kind:"stack",direction:"column",children:["slider","metric"]},
      {id:"slider",kind:"slider",label:"Synthetic amount",min:0,max:20,step:1,value},
      {id:"metric",kind:"metric",label:"Accepted",value:String(value)},
    ]},draw:[],
  }};
}
test("program receipt stays in the same footer slot while busy, accepted, disabled, or partially verified",async()=>{
  const mount=dom.document.createElement("main");
  dom.document.body.append(mount);
  const root=createRoot(mount as unknown as HTMLElement);
  const requests:unknown[]=[];
  const onEvent=(event:unknown)=>requests.push(event);
  const render=(state:ProgramUiSnapshot,options:{pending?:boolean;interactiveDisabled?:boolean;proof?:ProgramUiBlock["receipt"]}={})=>
    React.act(async()=>root.render(<ProgramUiRenderer executionMode="local" receipt={options.proof??receipt} snapshot={state}
      pending={options.pending} interactiveDisabled={options.interactiveDisabled} onEvent={onEvent}/>));
  try{
    await React.act(async()=>activatePrincipal(owner));
    await render(snapshot(3,0));
    const section=mount.querySelector(".bm-program-ui")!;
    const controls=section.querySelector("[data-program-node='root']")!;
    const footer=section.querySelector(".bm-program-receipt")!;
    const input=controls.querySelector("input")!;
    function stableSlot(){
      assert.equal(section.firstElementChild===controls,true,"native control content always occupies its original first layout slot");
      assert.equal(section.lastElementChild===footer,true,"receipt always occupies its original footer slot");
      assert.equal(footer.getAttribute("data-placement"),"footer");
      assert.equal(controls.querySelector("input")===input,true,"the native control is not remounted by receipt state");
      assert.equal(section.querySelectorAll(".bm-program-receipt").length,1);
    }
    stableSlot();
    assert.match(footer.textContent??"",/本地交互|Local interaction/);
    await render(snapshot(3,0),{pending:true});
    stableSlot();
    assert.equal(section.getAttribute("data-program-connection"),"pending");
    assert.match(footer.querySelector('[role=status]')?.textContent??"",/本地计算中|Calculating locally/);
    await render(snapshot(9,1));
    stableSlot();
    assert.equal(input.value,"9");
    assert.equal(section.getAttribute("data-program-connection"),"connected");
    await render(snapshot(9,1),{interactiveDisabled:true});
    stableSlot();
    assert.ok(input.disabled);
    assert.match(footer.textContent??"",/交互暂不可用|Interaction unavailable/);
    await render(snapshot(9,1),{proof:{...receipt,testedEvents:1,changedEvents:0,failedEvents:1}});
    stableSlot();
    assert.match(footer.querySelector("summary")?.textContent??"",/部分交互未通过|Some interactions failed/);
    assert.equal(requests.length,0,"a layout/status update cannot emit an interaction");
  }finally{
    await React.act(async()=>{root.unmount();activatePrincipal(undefined);});
    mount.remove();await dom.happyDOM.close();
  }
});
