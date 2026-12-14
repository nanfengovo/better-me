import assert from "node:assert/strict";
import test,{after,afterEach} from "node:test";
import {registerHooks} from "node:module";
import {Window} from "happy-dom";
import {createHash} from "node:crypto";
import type {FreeChatTask} from "@better-me/agent-contracts";
import {activatePrincipal} from "../src/lib/identity";
import type {defaultTaskLedgerClient} from "../src/services/agent-task-scope";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const dom=new Window({url:"http://synthetic-ledger.invalid"}),React=await import("react"),originals=new Map<string,PropertyDescriptor|undefined>();
for(const [key,value]of Object.entries({window:dom,document:dom.document,navigator:dom.navigator,HTMLElement:dom.HTMLElement,Element:dom.Element,Node:dom.Node,Event:dom.Event,React,IS_REACT_ACT_ENVIRONMENT:true})){originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});}
const {createRoot}=await import("react-dom/client"),{AgentTaskLedger}=await import("../src/components/AgentTaskLedger"),{WorkspaceBudgetQuickExpandBar}=await import("../src/components/composer/WorkspaceBudgetQuickExpandBar"),{archiveAndStartNewThread,selectArchivedThread,resolveSessionRootScopeKey}=await import("../src/lib/advisor-recovery"),{announceActiveSessionScope}=await import("../src/services/agent-task-scope"),{act}=React;
let mounted:ReturnType<typeof createRoot>|undefined;
const ownerId="11111111-1111-4111-8111-111111111111",budget={maxModelCalls:3,maxToolCalls:5,maxActiveMs:60000};
const noAssociation={legacy:async()=>assert.fail("legacy preview requires explicit click"),associate:async()=>assert.fail("association requires explicit confirmation")};
function fixture():FreeChatTask{return {id:"ct_synthetic_root",ownerId,kind:"free_chat",workspaceKey:"advisor",rootScopeKey:"synthetic-ledger",rootTaskId:"ct_synthetic_root",objective:"合成",revision:1,status:"awaiting_answer",createdAt:"now",updatedAt:"now",runtimeBinding:{id:"native:codex",label:"合成本机工具",location:"local"},budget:{...budget},usage:{modelCalls:1,toolCalls:0,activeMs:20},rootLedger:{rootTaskId:"ct_synthetic_root",budget:{...budget},usage:{modelCalls:3,toolCalls:2,activeMs:50},memberCount:3},events:[],sourceFingerprint:"synthetic",turn:1,conversation:{messages:[{id:"u1",role:"user",content:"合成"}]}};}
async function render(client:typeof defaultTaskLedgerClient){activatePrincipal({id:ownerId,username:"synthetic",displayName:"Synthetic"});const host=dom.document.createElement("div");dom.document.body.append(host);mounted=createRoot(host as unknown as Element);await act(async()=>mounted!.render(<AgentTaskLedger rootScopeKey="synthetic-ledger" client={client}/>));}
const button=(text:string)=>{const found=[...dom.document.querySelectorAll("button")].find(item=>item.textContent===text);assert.ok(found,text);return found;};
afterEach(async()=>{await act(async()=>mounted?.unmount());mounted=undefined;activatePrincipal(undefined);dom.document.body.replaceChildren();});
after(()=>{dom.happyDOM.abort();for(const [key,value]of originals){if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);}});

test("shared ledger displays aggregate usage; only an exact explicit limit confirmation mutates metadata",async()=>{
  let root=fixture(),reads=0,changes=0;const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>{reads++;return {root,members:[root]};},budget:async(before,next)=>{changes++;assert.equal(before.revision,1);root={...root,budget:next,revision:2,rootLedger:{...root.rootLedger!,budget:next}};return root;},pause:async()=>assert.fail("no implicit pause")};
  await render(client);assert.equal(reads,1);assert.equal(changes,0);assert.equal(dom.document.querySelector("details")!.open,false);assert.match(dom.document.querySelector("summary")!.textContent!,/模型 3\/3/);
  await act(async()=>dom.document.querySelector("summary")!.click());assert.match(dom.document.body.textContent!,/3 项任务/);assert.equal(button("确认调整根额度").disabled,true);
  const input=dom.document.querySelector('input[type="number"]')!;
  await act(async()=>{Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype,"value")!.set!.call(input,"4");input.dispatchEvent(new dom.Event("input",{bubbles:true}));});
  assert.equal(changes,0);assert.equal(button("确认调整根额度").disabled,true);
  await act(async()=>dom.document.querySelector('input[type="checkbox"]')!.dispatchEvent(new dom.MouseEvent("click",{bubbles:true})));
  assert.equal(button("确认调整根额度").disabled,false);await act(async()=>button("确认调整根额度").click());
  assert.equal(changes,1);assert.equal(reads,2);assert.equal(root.rootLedger!.usage.modelCalls,3);assert.equal(root.budget.maxModelCalls,4);assert.equal((dom.document.querySelector('input[type="checkbox"]') as unknown as HTMLInputElement).checked,false);
  await act(async()=>button("刷新根账（不推理）").click());assert.equal(reads,3);assert.equal(changes,1);
});

test("running members require a manual group stop; failures keep the current ledger and never retry",async()=>{
  const root=fixture(),child={...root,id:"ct_child",status:"running" as const,parentTaskId:root.id};let pauses=0,reads=0;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>{reads++;return {root,members:[root,child]};},budget:async()=>assert.fail("running budget cannot change"),pause:async()=>{pauses++;throw new Error("合成修订冲突，请刷新核对");}};
  await render(client);await act(async()=>dom.document.querySelector("summary")!.click());assert.equal(button("确认调整根额度").disabled,true);assert.equal(pauses,0);
  await act(async()=>button("停止整组运行").click());assert.equal(pauses,1);assert.equal(reads,1);assert.match(dom.document.querySelector('[role="alert"]')!.textContent!,/修订冲突/);assert.match(dom.document.querySelector("summary")!.textContent!,/模型 3\/3/);
});

test("root ledger exposes all member output handles without automatic body reads or budget mutation",async(t)=>{
  const text="\ufeff  根账中的完整原文😀\r\nEND  ",root={...fixture(),id:"ct_"+"a".repeat(32)},child={...fixture(),id:"ct_"+"b".repeat(32),parentTaskId:root.id,rootTaskId:root.id,outputArtifacts:[{id:"out_"+"c".repeat(32),bytes:Buffer.byteLength(text),hash:createHash("sha256").update(text).digest("hex"),createdAt:"now"}]};
  let reads=0;t.mock.method(globalThis,"fetch",async(url:Parameters<typeof fetch>[0],init?:Parameters<typeof fetch>[1])=>{reads++;assert.equal(init?.method,"GET");assert.ok(String(url).endsWith(`/tasks/${child.id}/outputs/${child.outputArtifacts[0]!.id}`));return new Response(text,{headers:{"Content-Type":"text/plain"}});});
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>({root,members:[root,child]}),budget:async()=>assert.fail("read does not adjust budget"),pause:async()=>assert.fail("read does not stop task")};
  await render(client);assert.match(dom.document.querySelector("summary")!.textContent!,/原始输出 1 项任务/);assert.equal(reads,0);
  await act(async()=>dom.document.querySelector("summary")!.click());assert.equal(reads,0);
  await act(async()=>button("读取完整原文").click());
  for(let i=0;i<50&&!dom.document.querySelector('[aria-label="完整原始输出正文"]');i++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});
  assert.equal(reads,1);assert.equal(dom.document.querySelector('[aria-label="完整原始输出正文"]')!.textContent,text);
});

test("legacy preview is explicit, exact confirmation associates only metadata and refreshes the original root",async()=>{
  const root={...fixture(),id:`ct_${"a".repeat(32)}`,rootTaskId:`ct_${"a".repeat(32)}`},candidate={rootTaskId:root.id,objective:"  完整旧任务😀\r\nEND  ",workspaceKey:"old-view",status:"awaiting_answer",updatedAt:"now",runtimeBinding:root.runtimeBinding,ledger:{...root.rootLedger!,rootTaskId:root.id},previewToken:"b".repeat(64)};
  let reads=0,previews=0,associations=0,linked=false;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>{reads++;return linked?{root,members:[root]}:undefined;},budget:async()=>assert.fail("no budget adjustment"),pause:async()=>assert.fail("no task execution"),legacy:async scope=>{previews++;return {ownerId,rootScopeKey:scope,candidates:[candidate]};},associate:async(scope,selected)=>{associations++;assert.equal(selected.previewToken,candidate.previewToken);linked=true;return {task:root,association:{ownerId,rootTaskId:root.id,rootScopeKey:scope,previewToken:selected.previewToken!,associatedAt:"2026-11-12T00:00:00.000Z",memberIds:[root.id],effect:"records_and_usage_only"}};}};
  await render(client);assert.equal(reads,1);assert.equal(previews,0);
  await act(async()=>button("读取可关联旧根账（不推理）").click());assert.equal(previews,1);assert.equal(associations,0);assert.equal(dom.document.querySelector("strong")!.textContent,candidate.objective);
  assert.equal(button("确认关联原根账").disabled,true);
  await act(async()=>dom.document.querySelector('input[type="radio"]')!.dispatchEvent(new dom.MouseEvent("click",{bubbles:true})));
  assert.equal(button("确认关联原根账").disabled,true);
  await act(async()=>dom.document.querySelector('input[type="checkbox"]')!.dispatchEvent(new dom.MouseEvent("click",{bubbles:true})));
  await act(async()=>button("确认关联原根账").click());assert.equal(associations,1);assert.equal(reads,2);assert.match(dom.document.body.textContent!,/已关联原根/);assert.equal(root.rootLedger!.usage.modelCalls,3);
});

test("owner generation change clears old preview and aggregate totals without sending or adopting a late result",async()=>{
  const root={...fixture(),id:`ct_${"a".repeat(32)}`},pending=Promise.withResolvers<Awaited<ReturnType<typeof defaultTaskLedgerClient.legacy>>>();let legacyReads=0;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>({root,members:[root]}),budget:async()=>assert.fail("no budget"),pause:async()=>assert.fail("no pause"),legacy:async()=>{legacyReads++;return pending.promise;}};
  await render(client);await act(async()=>button("读取可关联旧根账（不推理）").click());assert.equal(legacyReads,1);
  await act(async()=>activatePrincipal({id:"22222222-2222-4222-8222-222222222222",username:"other",displayName:"Other"}));
  pending.resolve({ownerId,rootScopeKey:"synthetic-ledger",candidates:[]});await act(async()=>{await pending.promise;});
  assert.equal(button("读取可关联旧根账（不推理）").disabled,true);assert.equal(button("刷新根账（不推理）").disabled,true);assert.doesNotMatch(dom.document.querySelector("summary")!.textContent!,/模型 3\/3/);assert.match(dom.document.body.textContent!,/旧账预览已清除/);assert.match(dom.document.querySelector('[role="alert"]')!.textContent!,/账号状态已变化/);
});

test("a late ledger refresh cannot publish the former workspace after a scope change",async()=>{
  const old=fixture(),next={...fixture(),rootScopeKey:"new-scope",rootLedger:{...fixture().rootLedger!,usage:{modelCalls:0,toolCalls:0,activeMs:0}}},pending=Promise.withResolvers<{root:FreeChatTask;members:FreeChatTask[]}>();let reads=0;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async scope=>{reads++;return scope==="new-scope"?{root:next,members:[next]}:reads===1?{root:old,members:[old]}:pending.promise;},budget:async()=>assert.fail("no budget"),pause:async()=>assert.fail("no pause")};
  await render(client);await act(async()=>button("刷新根账（不推理）").click());
  await act(async()=>mounted!.render(<AgentTaskLedger rootScopeKey="new-scope" client={client}/>));assert.match(dom.document.querySelector("summary")!.textContent!,/模型 0\/3/);
  pending.resolve({root:old,members:[old]});await act(async()=>{await pending.promise;});assert.match(dom.document.querySelector("summary")!.textContent!,/模型 0\/3/);assert.equal(reads,3);
});

test("summary surfaces active runtime ratio and open-task-ledger event expands details",async()=>{
  const root=fixture();
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>({root,members:[root]}),budget:async()=>assert.fail("no budget"),pause:async()=>assert.fail("no pause")};
  await render(client);
  const details=dom.document.querySelector("details")! as unknown as HTMLDetailsElement;
  assert.equal(details.open,false);
  assert.match(dom.document.querySelector("summary")!.textContent!,/主动 1\/60 秒/);
  await act(async()=>{window.dispatchEvent(new dom.Event("betterme:open-task-ledger"));});
  assert.equal(details.open,true);
});

test("exhausted fields are marked and quick preset button expands root budget cleanly",async()=>{
  let root=fixture(),changes=0;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>({root,members:[root]}),budget:async(before,next)=>{changes++;assert.equal(before.revision,1);root={...root,budget:next,revision:2,rootLedger:{...root.rootLedger!,budget:next}};return root;},pause:async()=>assert.fail("no pause")};
  await render(client);
  await act(async()=>dom.document.querySelector("summary")!.click());
  const exhausted=[...dom.document.querySelectorAll('label[data-exhausted="true"]')];
  assert.equal(exhausted.length,1);
  assert.match(exhausted[0]!.textContent!,/模型调用（已满）/);
  const quick30=dom.document.querySelector('[data-testid="agent-task-ledger-quick-30m"]') as unknown as HTMLButtonElement;
  assert.ok(quick30);
  await act(async()=>{quick30.click();});
  assert.equal(changes,1);
  assert.equal(root.budget.maxModelCalls,33);
  assert.equal(root.budget.maxToolCalls,65);
  assert.equal(root.budget.maxActiveMs,31*60_000);
  assert.equal(root.rootLedger!.usage.modelCalls,3);
});

test("WorkspaceBudgetQuickExpandBar expands above active overtime usage, syncs ledger, and never auto-resends",async()=>{
  let root:FreeChatTask={...fixture(),budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600_000},rootLedger:{rootTaskId:"ct_synthetic_root",budget:{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600_000},usage:{modelCalls:9,toolCalls:0,activeMs:601_000},memberCount:8}};
  let changes=0,retries=0;
  const client:typeof defaultTaskLedgerClient={...noAssociation,read:async()=>({root,members:[root]}),budget:async(before,next)=>{changes++;assert.equal(before.revision,1);root={...root,budget:next,revision:2,rootLedger:{...root.rootLedger!,budget:next}};return root;},pause:async()=>assert.fail("no pause")};
  activatePrincipal({id:ownerId,username:"synthetic",displayName:"Synthetic"});
  const host=dom.document.createElement("div");dom.document.body.append(host);mounted=createRoot(host as unknown as Element);
  await act(async()=>mounted!.render(<>
    <WorkspaceBudgetQuickExpandBar rootScopeKey="synthetic-ledger" client={client} onRetrySend={()=>{retries++;}}/>
    <AgentTaskLedger rootScopeKey="synthetic-ledger" client={client}/>
  </>));
  const expand30=dom.document.querySelector('[data-testid="workspace-budget-expand-30m"]') as unknown as HTMLButtonElement;
  assert.ok(expand30);
  await act(async()=>{expand30.click();});
  assert.equal(changes,1);
  assert.equal(retries,0);
  assert.equal(root.budget.maxModelCalls,42);
  assert.equal(root.budget.maxActiveMs,41*60_000);
  await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
  assert.match(dom.document.querySelector(".agent-task-ledger summary")!.textContent!,/模型 9\/42 · 主动 601\/2460 秒/);
  const retryBtn=dom.document.querySelector('[data-testid="workspace-budget-retry-send"]') as unknown as HTMLButtonElement;
  assert.ok(retryBtn);
  await act(async()=>{retryBtn.click();});
  assert.equal(retries,1);
});

test("WorkspaceBudgetQuickExpandBar triggers new thread and AgentTaskLedger tracks session switch + resume overview",async()=>{
  const sessionRoot:FreeChatTask={...fixture(),rootScopeKey:"resume-base:session:th_next",budget:{maxModelCalls:120,maxToolCalls:240,maxActiveMs:7_200_000},rootLedger:{rootTaskId:"ct_session",budget:{maxModelCalls:120,maxToolCalls:240,maxActiveMs:7_200_000},usage:{modelCalls:2,toolCalls:1,activeMs:5000},memberCount:1}};
  let newThreads=0;
  const client:typeof defaultTaskLedgerClient={
    ...noAssociation,
    read:async(scope)=>scope==="resume-base:session:th_next"?{root:sessionRoot,members:[sessionRoot]}:undefined,
    overview:async(base)=>({baseScopeKey:base,sessionCount:3,taskCount:9,usage:{modelCalls:18,toolCalls:7,activeMs:140_000}}),
    budget:async()=>assert.fail("no budget"),
    pause:async()=>assert.fail("no pause"),
  };
  activatePrincipal({id:ownerId,username:"synthetic",displayName:"Synthetic"});
  const host=dom.document.createElement("div");dom.document.body.append(host);mounted=createRoot(host as unknown as Element);
  await act(async()=>mounted!.render(<>
    <WorkspaceBudgetQuickExpandBar rootScopeKey="resume-base:session:th_next" client={client} onStartNewThread={()=>{newThreads++;}}/>
    <AgentTaskLedger rootScopeKey="resume-base" client={client}/>
  </>));
  await act(async()=>{announceActiveSessionScope("resume-base","resume-base:session:th_next");});
  await act(async()=>dom.document.querySelector(".agent-task-ledger summary")!.click());
  assert.match(dom.document.querySelector('[data-testid="workspace-cumulative-usage"]')!.textContent!,/共 3 个会话 \/ 9 项任务 · 累计模型 18 次/);
  assert.match(dom.document.querySelector(".agent-task-ledger summary")!.textContent!,/模型 2\/120/);
  const newBtn=dom.document.querySelector('[data-testid="workspace-budget-new-thread-btn"]') as unknown as HTMLButtonElement;
  assert.ok(newBtn);
  await act(async()=>{newBtn.click();});
  assert.equal(newThreads,1);

  // Verify thread archive/restore helpers isolate session scope keys and preserve draft.
  const firstMessages=[{id:"m1",role:"user" as const,content:"诊断我的后端经历"}];
  const archived=archiveAndStartNewThread({currentThreadId:undefined,scopeTag:"unassigned",messages:firstMessages,inputMessage:"未发送的新问题草稿",pendingReferences:[],pendingAttachments:[],threads:[],preserveDraft:true,nextThreadId:"th_clean"});
  assert.equal(archived.activeThreadId,"th_clean");
  assert.equal(archived.messages.length,0);
  assert.equal(archived.inputMessage,"未发送的新问题草稿");
  assert.equal(resolveSessionRootScopeKey("doc-1",archived.activeThreadId),"doc-1:session:th_clean");
  const switchedBack=selectArchivedThread({targetThreadId:"legacy",currentThreadId:archived.activeThreadId,scopeTag:"unassigned",messages:[],inputMessage:archived.inputMessage,pendingReferences:[],pendingAttachments:[],threads:archived.threads});
  assert.ok(switchedBack);
  assert.equal(switchedBack!.activeThreadId,undefined);
  assert.equal(switchedBack!.messages[0]!.content,"诊断我的后端经历");
  assert.equal(switchedBack!.inputMessage,"未发送的新问题草稿");
});

test("a quoted draft stays with the original conversation, including when returning to it", () => {
  const answer = "12 月 31 日，是。";
  const question = { id: "q", role: "assistant" as const, content: "合同到期日？" };
  const pendingReferences = [{ type: "assistant_text" as const, messageId: question.id, text: question.content, sourceLabel: "Agent 回复" }];
  const current = {
    scopeTag: "companion", messages: [question], inputMessage: answer, pendingReferences,
    pendingAttachments: [], threads: [], nextThreadId: "new",
  };
  const next = archiveAndStartNewThread(current);
  assert.equal(next.inputMessage, "");
  assert.deepEqual(next.pendingReferences, []);
  const restored = selectArchivedThread({ ...next, scopeTag: "companion", targetThreadId: "legacy", currentThreadId: "new",
    messages: [{ id: "m2", role: "user", content: "另一个话题" }] });
  assert.equal(restored?.inputMessage, answer);
  assert.deepEqual(restored?.pendingReferences, pendingReferences);
  const switched = selectArchivedThread({ ...current, threads: restored!.threads, targetThreadId: "new" });
  assert.equal(switched?.inputMessage, "");
  assert.deepEqual(switched?.pendingReferences, []);
});
