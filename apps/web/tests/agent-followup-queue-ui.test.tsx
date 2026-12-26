/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import {registerHooks} from "node:module";
import {Window} from "happy-dom";
registerHooks({load(url,context,nextLoad){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:nextLoad(url,context);}});
const dom=new Window({url:"http://queue-ui-fixture.invalid"});
for(const key of ["window","document","HTMLElement","HTMLTextAreaElement","HTMLButtonElement","Event","Node","navigator"] as const)Object.defineProperty(globalThis,key,{value:(dom as unknown as Record<string,unknown>)[key],configurable:true,writable:true});
const React=await import("react");Object.defineProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT",{value:true,configurable:true,writable:true});
const {createRoot}=await import("react-dom/client");
const {AgentFollowupQueueCard,SaveFollowupButton}=await import("../src/components/agent-workspace/AgentFollowupQueueCard");
const {observedRunLabel,observedExecutionSignals}=await import("../src/components/agent-workspace/AgentRunDraftNotice");
import type {FollowupQueueView} from "../src/components/agent-workspace/AgentFollowupQueueCard";
const t=(zh:string)=>zh;
const entry={id:"q",text:"Independent guidance",state:"queued" as const,taskId:"task",parentMessageId:"msg",runtimeId:"runtime"};
test("queue controls stay explicit; queued editable, unconfirmed locked, send only enabled on terminal gate",async()=>{
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 const calls:string[]=[];
 const queue:FollowupQueueView={entry,canQueue:true,canSend:false,busy:false,queueCurrentDraft:async()=>{calls.push("save");return true;},edit:async text=>{calls.push("edit:"+text);return true;},cancel:async()=>{calls.push("cancel");return true;},send:async()=>{calls.push("send");return true;}};
 const render=(q:FollowupQueueView)=>React.act(()=>root.render(<AgentFollowupQueueCard queue={q} t={t}/>));
 const btn=(label:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent?.trim()===label)!;
 try{
  await render(queue);assert.match(host.textContent!,/待发送/);assert.equal(btn("发送引导").disabled,true);assert.equal(btn("编辑").disabled,false);
  await React.act(()=>btn("编辑").click());assert.equal(host.querySelector("textarea")?.value,entry.text);await React.act(()=>btn("取消编辑").click());assert.deepEqual(calls,[]);
  await render({...queue,canSend:true});assert.equal(btn("发送引导").disabled,false);assert.deepEqual(calls,[]);await React.act(async()=>{btn("发送引导").click();await Promise.resolve();});assert.deepEqual(calls,["send"]);
  await render({...queue,canSend:true,entry:{...entry,state:"unconfirmed"}});assert.match(host.textContent!,/不会自动重发/);assert.equal(host.querySelectorAll("button").length,0);assert.deepEqual(calls,["send"]);
  await React.act(()=>root.render(<SaveFollowupButton queue={{...queue,entry:undefined,canQueue:false}} t={t}/>));assert.equal(btn("保存下一轮引导").disabled,true);
  await React.act(()=>root.render(<SaveFollowupButton queue={{...queue,entry:undefined}} t={t}/>));await React.act(async()=>{btn("保存下一轮引导").click();await Promise.resolve();});assert.deepEqual(calls,["send","save"]);
 }finally{await React.act(()=>root.unmount());host.remove();}
});
test("status only reflects known phase; absent receipt not presented as accepted",()=>{
 assert.equal(observedRunLabel(undefined,undefined,false,t),"等待后台接收");
 assert.equal(observedRunLabel(undefined,undefined,true,t),"正在核对原任务");
 assert.equal(observedRunLabel("validating","thinking",false,t),"正在核验回复");
});

test("pre-dispatch optimistic state is ignored until a stream event is observed",()=>{
 const seeded={lastSeq:0,phase:"thinking" as const,startedAtMs:42};
 assert.deepEqual(observedExecutionSignals(seeded),{});
 assert.equal(observedRunLabel(undefined,observedExecutionSignals(seeded).phase,false,t),"等待后台接收");
 assert.deepEqual(observedExecutionSignals({...seeded,lastSeq:3,phase:"drafting"}),{phase:"drafting",startedAtMs:42});
 assert.deepEqual(observedExecutionSignals({...seeded,lastSeq:NaN}),{});
 assert.equal(observedRunLabel("accepted",observedExecutionSignals(seeded).phase,false,t),"任务已接收");
});
