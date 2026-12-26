import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import { selectAgentTaskRuntime, useAgentTaskRuntime } from "../src/lib/agent-task-runtime";

const config={provider:"ollama" as const,model:"configured-only",baseUrl:"http://127.0.0.1:1/v1",apiKey:"",temperature:0};
const account={kind:"chatgpt" as const,profileId:"fixture-profile",model:"fixture-gpt",ready:true};
// Complete async DOM setup before registering even the pure tests, so Node
// cannot run the file's teardown while react-dom is still importing.
const dom=new Window({url:"http://task-runtime-fixture.invalid"});
const globals={window:dom,document:dom.document,navigator:dom.navigator,IS_REACT_ACT_ENVIRONMENT:true};
const descriptors=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
for(const [key,value]of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
const {createElement,act}=await import("react"),{createRoot}=await import("react-dom/client");
after(()=>{dom.happyDOM.abort();for(const [key,value]of descriptors)if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);});
test("explicit account selection never becomes a configured model, including unavailable accounts",()=>{
  assert.deepEqual(selectAgentTaskRuntime(config,undefined,account),{runtime:{kind:"chatgpt",profileId:account.profileId,model:account.model},preferredRuntimeId:undefined,label:"ChatGPT · fixture-gpt",error:undefined});
  for(const choice of [{...account,ready:false},{...account,profileId:""},{...account,model:""}]){
    const selected=selectAgentTaskRuntime(config,undefined,choice);assert.equal(selected.runtime.kind,"chatgpt");assert.match(selected.error!,/模型菜单/);
  }
});
test("explicit unified routing has priority; unresolved routing fails closed",()=>{
  const selected=selectAgentTaskRuntime(config,{enabled:true,blocked:false,policy:{revision:7,preferred:"codex"}},account);
  assert.deepEqual(selected,{runtime:{kind:"unified",expectedRevision:7},preferredRuntimeId:"codex",label:"Agent 底座 · codex",error:undefined});
  assert.match(selectAgentTaskRuntime(config,{enabled:false,blocked:true},account).error!,/未使用旧 API/);
  assert.equal(selectAgentTaskRuntime(config,{enabled:true,blocked:true},account).runtime.kind,"unified");
  assert.equal(selectAgentTaskRuntime(config,undefined,{...account,kind:"current"}).runtime.kind,"model");
});

test("a late frontend result cannot cross a changed explicit account/model/readiness selection",async()=>{
  const host=document.createElement("div"),root=createRoot(host);let current:ReturnType<typeof useAgentTaskRuntime>|undefined;
  function Capture({choice}:{choice:typeof account}){current=useAgentTaskRuntime(config,choice);return null;}
  const render=async(choice:typeof account)=>act(async()=>root.render(createElement(Capture,{choice})));
  try{
    await render(account);const initial=current!;initial.assertSelected();
    await render({...account});assert.strictEqual(current,initial,"unrelated render does not invalidate the same task selection");
    await render({...account,model:"another-explicit-model"});assert.throws(initial.assertSelected,/选择已变化/);current!.assertSelected();
    const beforeDisconnect=current!;await render({...account,model:"another-explicit-model",ready:false});assert.throws(beforeDisconnect.assertSelected,/选择已变化/);assert.throws(current!.assertSelected,/尚未确认可用/);
  }finally{await act(async()=>root.unmount());}
});

test("local exact lease overrides cloud account and unified routing, including the OSAgent baseline",()=>{
  const leaseId="11111111-1111-4111-8111-111111111111";
  const local={executorId:"os-agent" as const,leaseId,model:"fixture:local",expiresAt:Date.now()+60_000};
  const routing={enabled:true,blocked:true,policy:{revision:7,preferred:"codex"}};
  const value=selectAgentTaskRuntime(config,routing,account,local);
  assert.deepEqual(value,{runtime:{kind:"native-local",executorId:"os-agent",leaseId,model:local.model},preferredRuntimeId:undefined,label:"OSAgent · fixture:local（本地）",error:undefined});
  for(const invalid of [{...local,closed:true},{...local,expiresAt:Date.now()-1}]){
    const blocked=selectAgentTaskRuntime(config,routing,account,invalid);
    assert.deepEqual(blocked.runtime,value.runtime);
    assert.match(blocked.error!,/未切换云端/);
  }
});

test("local picker stages installed model and Agent without starting; explicit click starts the exact model",async()=>{
  const {NativeLocalLane}=await import("../src/components/composer/NativeLocalLane");
  const lease={id:"11111111-1111-4111-8111-111111111111",model:"fixture:local",expiresAt:Date.now()+60000};
  const starts:unknown[]=[],selected:unknown[]=[];
  const client={
    state:async()=>({available:true,models:[{model:lease.model,digest:"a".repeat(64)}]}),
    start:async(value:unknown)=>{starts.push(value);return lease;},
    stop:async()=>({closed:true as const}),
  };
  const host=document.createElement("div"),root=createRoot(host);
  const lane=createElement(NativeLocalLane,{t:(_zh,en)=>en,busy:false,onSelect:value=>selected.push(value),onStop:()=>{},client});
  try{
    await act(async()=>root.render(lane));
    const startButton=Array.from(host.querySelectorAll("button")).find(btn=>btn.textContent==="Start local session")!;
    assert.equal(startButton.disabled,true);assert.equal(starts.length,0);
    const [executor,model]=host.querySelectorAll("select");
    await act(async()=>{executor!.value="os-agent";executor!.dispatchEvent(new dom.Event("change",{bubbles:true}) as unknown as Event);});
    await act(async()=>{model!.value=lease.model;model!.dispatchEvent(new dom.Event("change",{bubbles:true}) as unknown as Event);});
    assert.equal(starts.length,0);assert.equal(startButton.disabled,false);
    await act(async()=>startButton.click());
    assert.deepEqual(starts,[{model:lease.model,expectedDigest:"a".repeat(64),consent:true}]);
    assert.deepEqual(selected,[{executorId:"os-agent",leaseId:lease.id,model:lease.model,expiresAt:lease.expiresAt}]);
  }finally{await act(async()=>root.unmount());}
});

test("reload sees an owner lease but must explicitly stop before starting; no adoption or automatic cancellation",async()=>{
  const {NativeLocalLane}=await import("../src/components/composer/NativeLocalLane");
  const previous={id:"11111111-1111-4111-8111-111111111111",model:"fixture:local",expiresAt:Date.now()+60000};
  const selection={executorId:"os-agent" as const,leaseId:"00000000-0000-4000-8000-000000000000",model:previous.model,expiresAt:0,closed:true};
  const newLease={...previous,id:"22222222-2222-4222-8222-222222222222"};
  const selected:unknown[]=[],stops:string[]=[],starts:unknown[]=[];
  let stopCalls=0;
  const client={
    state:async()=>({available:true,models:[{model:previous.model,digest:"a".repeat(64)}],lease:previous}),
    start:async(value:unknown)=>{starts.push(value);return newLease;},
    stop:async()=>{stopCalls++;return {closed:true as const};},
  };
  const host=document.createElement("div"),root=createRoot(host);
  try{
   await act(async()=>root.render(createElement(NativeLocalLane,{t:(_zh,en)=>en,busy:false,selected:selection,onSelect:value=>selected.push(value),onStop:id=>stops.push(id),client})));
   assert.match(host.textContent??"",/Existing session for this account/);
   assert.equal(stopCalls,0);assert.equal(starts.length,0);assert.equal(selected.length,0);
   const buttons=Array.from(host.querySelectorAll("button"));
   const start=buttons.find(btn=>btn.textContent==="Start local session")!, stop=buttons.find(btn=>btn.textContent==="Stop local session")!;
   assert.equal(stop.disabled,false);
   const [executor,model]=host.querySelectorAll("select");
   await act(async()=>{executor!.value="os-agent";executor!.dispatchEvent(new dom.Event("change",{bubbles:true}) as unknown as Event);});
   await act(async()=>{model!.value=previous.model;model!.dispatchEvent(new dom.Event("change",{bubbles:true}) as unknown as Event);});
   assert.equal(start.disabled,true);
   await act(async()=>stop.click());
   assert.equal(stopCalls,1);assert.deepEqual(stops,[selection.leaseId]);assert.equal(starts.length,0);
   assert.equal(start.disabled,false);
   await act(async()=>start.click());
   assert.equal(starts.length,1);
   assert.deepEqual(selected,[{executorId:"os-agent",leaseId:newLease.id,model:newLease.model,expiresAt:newLease.expiresAt}]);
  } finally {await act(async()=>root.unmount());}
});
