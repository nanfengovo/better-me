import assert from "node:assert/strict";
import test from "node:test";
import { BetterMeAgent } from "../src/lib/betterme-agent/kernel";
import { createMemoryAgentRepository, emptyAgentState } from "../src/lib/betterme-agent/storage";
import { AgentTaskClientError } from "../src/services/agent-task-transport";
import { fixtureSession, fixtureUnderstanding } from "./fixtures/project-understanding";

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
const descriptor = { origin: "companion" as const, label: "隔离对话", input: "讨论合成项目", destination: "隔离模型" };
const confirmed = () => fixtureSession({ phase: "confirmed", revision: 2, summaryHash: "synthetic-hash", understanding: fixtureUnderstanding,
  confirmation: { revision: 2, summaryHash: "synthetic-hash", confirmedAt: "2026-11-01T02:00:00.000Z" } });
async function setup() {
  const repository = createMemoryAgentRepository(); let session = confirmed(); let reads = 0;
  const agent = new BetterMeAgent("isolated-document", repository, async () => { reads++; return structuredClone(session); }); await agent.ready;
  agent.reconcileSources([{ key: "synthetic-field", text: session.sourceText }]); agent.observeUnderstanding(session, "synthetic-field"); await agent.flush();
  return { agent, repository, setSession(value: typeof session) { session = value; }, reads: () => reads, memoryId: `project:${session.id}` };
}

test("authorized companion history and user goal are not shortened for model reuse", async () => {
  const { agent, repository } = await setup();
  const goal = "GOAL_START_" + "完整目标".repeat(2000) + "_GOAL_END";
  agent.setGoal(goal);
  for (let i = 0; i < 40; i++) agent.record({ id: `full-${i}`, origin: "companion", role: "user", text: `FULL_MESSAGE_${i}` });
  assert.equal(agent.getSnapshot().data.goal, goal);
  assert.equal(agent.reusableCompanionHistory().length, 40);
  await agent.flush();
  const restored = new BetterMeAgent("isolated-document", repository, async () => confirmed());
  await restored.ready;
  assert.equal(restored.getSnapshot().data.goal, goal);
  assert.equal(restored.reusableCompanionHistory()[0]!.text, "FULL_MESSAGE_0");
});

test("task lifetime and complete history survive view unsubscribe and remount", async () => {
  const { agent, repository } = await setup(); const response = deferred<string>(), started = deferred<void>();
  const unsubscribe = agent.subscribe(() => {});
  const request = agent.run(descriptor, async () => { started.resolve(); return response.promise; }, value => value);
  await started.promise; unsubscribe(); agent.setCenterOpen(false);
  assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status, "running");
  response.resolve("合成回复"); assert.equal(await request, "合成回复");
  const restored = new BetterMeAgent("isolated-document", repository, async () => confirmed()); await restored.ready;
  assert.equal(restored.getSnapshot().data.tasks.at(-1)?.status, "completed");
  assert.deepEqual(restored.getSnapshot().data.messages.filter(message => message.origin === "companion").map(message => message.text), ["讨论合成项目", "合成回复"]);
});
test("local practice shares unified task lifetime without claiming to wait for a model", async () => {
  const { agent, reads } = await setup(), started = deferred<void>(), result = deferred<string>();
  const pending = agent.run({ ...descriptor, origin: "growth", execution: "local", shareMemories: false, destination: "浏览器隔离沙盒" }, async (_signal, context) => {
    assert.equal(context.text, ""); started.resolve(); return result.promise;
  }, value => value);
  await started.promise;
  assert.match(agent.getSnapshot().data.tasks.at(-1)?.detail ?? "", /隔离练习.*不调用模型/);
  assert.equal(reads(), 0); agent.setCenterOpen(false);
  result.resolve("11/11 实际测试通过；不是能力认证。"); await pending;
  assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status, "completed");
});
test("confirmed project background requires both sharing and per-request permission; does not become personal claims", async () => {
  const { agent, memoryId, reads } = await setup();
  assert.equal(agent.getSnapshot().data.memories[0]?.shared, false);
  let context = "";
  await agent.run({ ...descriptor, shareMemories: true }, async (_signal, provided) => { context = provided.text; return "未共享"; }, value => value);
  assert.equal(context, ""); assert.equal(reads(), 0);
  agent.shareMemory(memoryId, true);
  await agent.run(descriptor, async (_signal, provided) => { context = provided.text; return "未逐次授权"; }, value => value); assert.equal(context, "");
  await agent.run({ ...descriptor, shareMemories: true }, async (_signal, provided) => { context = provided.text; return "使用项目背景"; }, value => value);
  assert.match(context, /仅术语与系统背景，不是个人贡献/); assert.match(context, /不负责车辆控制/);
  assert.doesNotMatch(context, /"claims"|"grants"|"excerpt"/); assert.equal(reads(), 2);
});
test("revoking memory stops an uncooperative in-flight provider and rejects its late answer", async () => {
  const { agent, memoryId } = await setup(); agent.shareMemory(memoryId, true);
  const response = deferred<string>(), started = deferred<void>();
  const request = agent.run({ ...descriptor, shareMemories: true }, async () => { started.resolve(); return response.promise; }, value => value);
  await started.promise; agent.shareMemory(memoryId, false);
  await assert.rejects(request, /授权已变化/); response.resolve("不应采用的迟到答复");
  await agent.flush(); assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status, "cancelled");
  assert.equal(agent.getSnapshot().data.messages.some(message => message.text.includes("不应采用")), false);
  assert.equal(agent.reusableCompanionHistory(true).some(message => message.text === descriptor.input), false);
});
test("remote grant/consensus invalidation is checked before sending and again before adopting", async () => {
  const first = await setup(); first.agent.shareMemory(first.memoryId, true);
  first.setSession(fixtureSession({ revision: 3, phase: "idle" })); let calls = 0;
  await assert.rejects(first.agent.run({ ...descriptor, shareMemories: true }, async () => { calls++; return "not-called"; }, value => value), /共识或资料授权已变化/);
  assert.equal(calls, 0);
  const second = await setup(); second.agent.shareMemory(second.memoryId, true);
  const response = deferred<string>(), started = deferred<void>();
  const task = second.agent.run({ ...descriptor, shareMemories: true }, async () => { started.resolve(); return response.promise; }, value => value);
  await started.promise; second.setSession(fixtureSession({ revision: 3, phase: "idle" })); response.resolve("远端撤销后的答复");
  await assert.rejects(task, /共识或资料授权已变化/);
  assert.equal(second.agent.getSnapshot().data.messages.some(message => message.text === "远端撤销后的答复"), false);
});
test("source changes invalidate consent and polling old confirmed sessions cannot resurrect it", async () => {
  const { agent, memoryId } = await setup(); agent.shareMemory(memoryId, true);
  agent.reconcileSources([{ key: "synthetic-field", text: "已修改原文" }]);
  agent.observeUnderstanding(confirmed(), "synthetic-field");
  assert.equal(agent.getSnapshot().data.memories[0]?.valid, false);
  assert.equal(agent.getSnapshot().data.memories[0]?.shared, false);
});
test("persistence conflicts block model calls and never overwrite the winning history", async () => {
  const repository = createMemoryAgentRepository();
  const first = new BetterMeAgent("same-key", repository, async () => confirmed()), second = new BetterMeAgent("same-key", repository, async () => confirmed());
  await Promise.all([first.ready, second.ready]);
  first.record({ id: "first", origin: "companion", role: "user", text: "对方窗口内容" }); await first.flush(); let calls = 0;
  await assert.rejects(second.run(descriptor, async () => { calls++; return "no"; }, value => value), /另一窗口/);
  assert.equal(calls, 0); assert.equal((await repository.load("same-key"))?.messages[0]?.text, "对方窗口内容");
  await second.reload(); assert.equal(second.getSnapshot().data.messages[0]?.text, "对方窗口内容");
});
test("reload never silently retries billing; local tasks become interrupted", async () => {
  const repository = createMemoryAgentRepository(), state = emptyAgentState("reload-fixture"); state.revision = 1;
  state.tasks.push({ id: "pending", origin: "growth", label: "待恢复规划", destination: "选择的模型", status: "running", at: "2026-11-01T01:00:00Z", updatedAt: "2026-11-01T01:00:00Z", memoryIds: [] });
  await repository.save(state, 0); let reads = 0;
  const agent = new BetterMeAgent("reload-fixture", repository, async () => { reads++; return confirmed(); }); await agent.flush();
  assert.equal(agent.getSnapshot().data.tasks[0]?.status, "interrupted"); assert.equal(reads, 0);
});
test("durable authorized history is sent intact; tracking is prospective and opt-in", async () => {
  const { agent, repository } = await setup();
  for (let index = 0; index < 65; index++) agent.record({ id: `history-${index}`, origin: "companion", role: index % 2 ? "assistant" : "user", text: `合成历史${index}` });
  agent.track({ id: "before", kind: "evidence", label: "未授权追踪", origin: "growth" }); assert.equal(agent.getSnapshot().data.events.length, 0);
  agent.setTracking(true);
  agent.track({ id: "after", kind: "evidence", label: "本人提交证据，不代表掌握", origin: "growth" });
  agent.track({ id: "after", kind: "evidence", label: "重复事件", origin: "growth" });
  agent.setTracking(false); agent.track({ id: "disabled", kind: "evidence", label: "停止之后", origin: "growth" });
  await agent.flush(); assert.equal(agent.getSnapshot().data.events.length, 1);
  assert.equal(agent.reusableCompanionHistory().length, 65);
  assert.equal((await repository.load(agent.workspaceKey))?.messages.filter(message => message.origin === "companion").length, 65);
});
test("namespace isolation, explicit model changes, cancellation and duplicate-run guards", async () => {
  const { agent, repository } = await setup(); const response = deferred<string>(), started = deferred<void>();
  const task = agent.run({ ...descriptor, id: "selected-task" }, async () => { started.resolve(); return response.promise; }, value => value);
  await started.promise; agent.setSelection({ kind: "chatgpt", profileId: "isolated-account", model: "synthetic-gpt" });
  response.resolve("不回退其他提供方"); assert.equal(await task,"不回退其他提供方");
  await assert.rejects(agent.run({ ...descriptor, id: "selected-task" }, async () => "duplicate", value => value), /同一任务/);
  const other = new BetterMeAgent("different-document", repository, async () => confirmed()); await other.ready;
  assert.equal(other.getSnapshot().data.messages.length, 0); assert.equal(other.getSnapshot().data.memories.length, 0);
});
test("quoted project sources bind the whole field; deletion cannot be resurrected by stale polling", async () => {
  const repository = createMemoryAgentRepository(), session = confirmed();
  const agent = new BetterMeAgent("quote-fixture", repository, async () => session); await agent.ready;
  agent.reconcileSources([{ key: "quoted-field", text: `前文。${session.sourceText}后文。` }], true);
  agent.observeUnderstanding(session, "quoted-field"); agent.shareMemory(`project:${session.id}`, true);
  await agent.run({ ...descriptor, shareMemories: true }, async (_signal, context) => { assert.match(context.text, /任务回执/); return "quote works"; }, text => text);
  agent.reconcileSources([], true); agent.observeUnderstanding({ ...session, updatedAt: "2026-11-01T05:00:00Z" }, "quoted-field");
  assert.equal(agent.getSnapshot().data.memories[0]?.valid, false);
  assert.equal(agent.getSnapshot().data.memories[0]?.shared, false);
});
test("changing the shared goal rejects late results and excludes derived dialogue from later requests", async () => {
  const { agent } = await setup(); agent.setGoal("旧目标");
  await agent.run({ ...descriptor, shareMemories: true }, async (_signal, context) => { assert.match(context.text, /旧目标/); return "基于旧目标"; }, text => text);
  const response = deferred<string>(), started = deferred<void>();
  const pending = agent.run({ ...descriptor, shareMemories: true }, async () => { started.resolve(); return response.promise; }, text => text);
  await started.promise; agent.setGoal("新目标"); response.resolve("旧目标迟到结果");
  await assert.rejects(pending, /共享目标或授权已变化/);
  assert.equal(agent.reusableCompanionHistory(true).length, 0);
  assert.equal(agent.getSnapshot().data.messages.some(message => message.text === "基于旧目标"), true, "archived history remains visible");
});
test("an unavailable Agent store fails before any model call without deleting data", async () => {
  const agent = new BetterMeAgent("quota-fixture", { load: async () => undefined, save: async () => { throw new Error("隔离磁盘写入失败"); } }, async () => confirmed());
  await agent.ready; let calls = 0;
  await assert.rejects(agent.run(descriptor, async () => { calls++; return "no"; }, text => text), /写入失败/);
  assert.equal(calls, 0); assert.equal(agent.getSnapshot().data.messages[0]?.text, descriptor.input);
  assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status, "failed");
});
test("a three-minute response timeout preserves input and requires an explicit retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { agent } = await setup(), started = deferred<void>(); let calls = 0;
  const pending = agent.run(descriptor, async () => { calls++; started.resolve(); return new Promise<string>(() => {}); }, text => text);
  await started.promise;
  const rejection = assert.rejects(pending, /等待超时.*未自动补发/);
  t.mock.timers.tick(180001); await rejection; await agent.flush();
  assert.equal(calls, 1); assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status, "failed");
  assert.equal(agent.getSnapshot().data.messages.at(-1)?.text, descriptor.input);
});
test("resume-derived conversation remains archived but cannot be resent after resume sharing is off", async () => {
  const { agent } = await setup();
  await agent.run({ ...descriptor, resumeShared: true }, async () => "基于本轮授权摘要的回复", text => text);
  assert.equal(agent.reusableCompanionHistory().length, 0);
  assert.equal(agent.reusableCompanionHistory(false, true).length, 2);
  const selected = new Set(agent.getSnapshot().data.messages.map(message => message.id));
  agent.archiveCompanionHistory();
  assert.equal(agent.reusableCompanionHistory(false, false, selected).length, 0);
  assert.equal(agent.reusableCompanionHistory(false, true, selected).length, 2);
  assert.equal(agent.getSnapshot().data.messages.filter(message => message.origin === "companion").length, 2);
});
test("failed companion turns never poison reusableCompanionHistory, and archiveCompanionHistory starts clean without erasing history", async () => {
  const { agent } = await setup();
  await agent.run(descriptor, async () => "第一轮正常回复", text => text);
  assert.equal(agent.reusableCompanionHistory().length, 2);
  await assert.rejects(
    agent.run({ ...descriptor, input: "失败的一轮提问" }, async () => { throw new Error("synthetic network failure"); }, text => text),
    /synthetic network failure/,
  );
  // Failed turn stays in raw audit log, but is excluded from reusableCompanionHistory so it cannot desync server tasks.
  assert.equal(agent.getSnapshot().data.messages.filter(m => m.origin === "companion").length, 3);
  assert.equal(agent.reusableCompanionHistory().length, 2);
  assert.equal(agent.reusableCompanionHistory().some(m => m.text === "失败的一轮提问"), false);
  // Explicit archive starts a fresh conversation without deleting prior messages.
  agent.archiveCompanionHistory();
  await agent.flush();
  assert.equal(agent.reusableCompanionHistory().length, 0);
  assert.equal(agent.getSnapshot().data.messages.filter(m => m.origin === "companion").length, 3);
  const selected = new Set(agent.getSnapshot().data.messages.map(message => message.id));
  await agent.run(descriptor, async () => "另外的会话", text => text);
  const reopened = agent.reusableCompanionHistory(false, false, selected);
  assert.deepEqual(reopened.map(message => message.text), [descriptor.input, "第一轮正常回复"]);
});

test("failed writing stores the exact Host receipt and source across remount without a second submission", async () => {
  const { agent, repository } = await setup();
  let dispatched = 0;
  await assert.rejects(agent.run({ ...descriptor, origin: "writing", targetKey: "synthetic-field" }, async () => {
    dispatched++;
    throw new AgentTaskClientError("Model limited", "model_provider_429", "ct_synthetic");
  }, value => String(value)), AgentTaskClientError);
  await agent.flush();
  const restored = new BetterMeAgent("isolated-document", repository, async () => confirmed());
  await restored.ready;
  const failure = restored.getSnapshot().data.tasks.at(-1);
  assert.equal(failure?.status, "failed");
  assert.equal(failure?.targetKey, "synthetic-field");
  assert.deepEqual(failure?.failure, { code: "model_provider_429", hostTaskId: "ct_synthetic" });
  assert.equal(dispatched, 1);
});

test("Host-accepted companion observation survives the legacy 180-second local deadline",async t=>{
  const {agent}=await setup();
  const started=deferred<void>(),response=deferred<string>();
  t.mock.timers.enable({apis:["setTimeout"]});
  let signal:AbortSignal|undefined;
  const pending=agent.run(descriptor,async(current,_context,acceptHostTask)=>{
    signal=current;
    acceptHostTask();
    started.resolve();
    return response.promise;
  },value=>value);
  // Old implementation rejects before the acknowledgement callback exists.
  await Promise.race([started.promise,pending.then(()=>undefined)]);
  t.mock.timers.tick(181000);
  assert.equal(signal?.aborted,false);
  assert.equal(agent.getSnapshot().data.tasks.at(-1)?.status,"running");
  response.resolve("Host最终回执");
  assert.equal(await pending,"Host最终回执");
});

test("local lease stays ephemeral; explicit cloud selection alone clears a stopped lease",async()=>{
 const {agent,repository}=await setup();
 const baseline=agent.getSnapshot().data.selection;
 const lease={executorId:"os-agent" as const,leaseId:"11111111-1111-4111-8111-111111111111",model:"fixture:local",expiresAt:Date.now()+60000};
 agent.setNativeLocalSelection(lease);
 assert.deepEqual(agent.getSnapshot().nativeLocalSelection,lease);
 assert.deepEqual(agent.getSnapshot().data.selection,baseline);
 await agent.flush();
 const restored=new BetterMeAgent("isolated-document",repository,async()=>confirmed());await restored.ready;
 assert.notEqual(restored.getSnapshot().nativeLocalSelection?.leaseId,lease.leaseId);
 assert.deepEqual(restored.getSnapshot().data.selection,baseline);
 agent.closeNativeLocalSelection("different-id");
 assert.equal(agent.getSnapshot().nativeLocalSelection?.closed,undefined);
 agent.closeNativeLocalSelection(lease.leaseId);
 assert.equal(agent.getSnapshot().nativeLocalSelection?.closed,true);
 agent.setSelection(baseline);
 assert.equal(agent.getSnapshot().nativeLocalSelection,undefined);
});

test("tab reload restores only closed local intent, never the active lease or a cloud fallback",async()=>{
 const before=Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
 const entries=new Map<string,string>();
 Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:{getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>entries.set(key,value),removeItem:(key:string)=>entries.delete(key)}});
 try{
   const repo=createMemoryAgentRepository();
   const first=new BetterMeAgent("reload-local",repo,async()=>confirmed());await first.ready;
   const active={executorId:"os-agent" as const,leaseId:"11111111-1111-4111-8111-111111111111",model:"fixture:local",expiresAt:Date.now()+60_000};
   first.setNativeLocalSelection(active);await first.flush();
   assert.deepEqual([...entries.values()].map(value=>JSON.parse(value)),[{executorId:active.executorId,model:active.model}]);
   const reloaded=new BetterMeAgent("reload-local",repo,async()=>confirmed());await reloaded.ready;
   assert.equal(reloaded.getSnapshot().nativeLocalSelection?.closed,true);
   assert.equal(reloaded.getSnapshot().nativeLocalSelection?.model,active.model);
   assert.notEqual(reloaded.getSnapshot().nativeLocalSelection?.leaseId,active.leaseId);
   const other=new BetterMeAgent("different-workspace",repo,async()=>confirmed());await other.ready;
   assert.equal(other.getSnapshot().nativeLocalSelection,undefined);
   reloaded.setSelection(reloaded.getSnapshot().data.selection);
   assert.equal(reloaded.getSnapshot().nativeLocalSelection,undefined);
   const restored=new BetterMeAgent("reload-local",repo,async()=>confirmed());await restored.ready;
   assert.equal(restored.getSnapshot().nativeLocalSelection,undefined);
 }finally{if(before)Object.defineProperty(globalThis,"sessionStorage",before);else Reflect.deleteProperty(globalThis,"sessionStorage");}
});

test("local intent marker is isolated by actual identity generation and owner",async t=>{
 const {activatePrincipal}=await import("../src/lib/identity");
 const before=Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
 const entries=new Map<string,string>();
 Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:{
   getItem:(key:string)=>entries.get(key)??null,
   setItem:(key:string,value:string)=>entries.set(key,value),
   removeItem:(key:string)=>entries.delete(key),
 }});
 t.after(()=>{if(before)Object.defineProperty(globalThis,"sessionStorage",before);else Reflect.deleteProperty(globalThis,"sessionStorage");});
 const ownerA={id:"11111111-1111-4111-8111-111111111111",username:"fixtureA",displayName:"Fixture A"};
 const ownerB={id:"22222222-2222-4222-8222-222222222222",username:"fixtureB",displayName:"Fixture B"};
 try{
   activatePrincipal(ownerA);
   const first=new BetterMeAgent("owner-scope-local",createMemoryAgentRepository(),async()=>confirmed(),ownerA.id);await first.ready;
   const selection={executorId:"os-agent" as const,leaseId:"33333333-3333-4333-8333-333333333333",model:"fixture:local",expiresAt:Date.now()+60000};
   first.setNativeLocalSelection(selection);
   assert.deepEqual([...entries.values()].map(value=>JSON.parse(value)),[{executorId:selection.executorId,model:selection.model}]);
   activatePrincipal(ownerB);
   const second=new BetterMeAgent("owner-scope-local",createMemoryAgentRepository(),async()=>confirmed(),ownerB.id);await second.ready;
   assert.equal(second.getSnapshot().nativeLocalSelection,undefined);
   assert.throws(()=>first.setNativeLocalSelection(selection),/身份已失效/);
   activatePrincipal(ownerA);
   const again=new BetterMeAgent("owner-scope-local",createMemoryAgentRepository(),async()=>confirmed(),ownerA.id);await again.ready;
   assert.equal(again.getSnapshot().nativeLocalSelection?.closed,true);
   assert.notEqual(again.getSnapshot().nativeLocalSelection?.leaseId,selection.leaseId);
   again.clearNativeLocalSelection();
   assert.equal(entries.size,0);
 }finally{activatePrincipal(undefined);}
});

test("same-document provider remount preserves explicit local selection; different document cannot reuse authority",async()=>{
 const docBefore=Object.getOwnPropertyDescriptor(globalThis,"document");
 const storageBefore=Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
 const currentDocument={},entries=new Map<string,string>();
 Object.defineProperty(globalThis,"document",{configurable:true,value:currentDocument});
 Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:{getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>entries.set(key,value),removeItem:(key:string)=>entries.delete(key)}});
 try{
   const first=new BetterMeAgent("document-remount-local",createMemoryAgentRepository(),async()=>confirmed());await first.ready;
   const selected={executorId:"os-agent" as const,leaseId:"11111111-1111-4111-8111-111111111111",model:"fixture:local",expiresAt:Date.now()+60_000};
   first.setNativeLocalSelection(selected);
   // Owned repository constructor returns a fresh instance after provider remount.
   const remounted=new BetterMeAgent("document-remount-local",createMemoryAgentRepository(),async()=>confirmed());await remounted.ready;
   assert.deepEqual(remounted.getSnapshot().nativeLocalSelection,selected);
   let notifications=0;const unsub=remounted.subscribe(()=>notifications++);
   first.closeNativeLocalSelection(selected.leaseId);
   assert.equal(remounted.getSnapshot().nativeLocalSelection?.closed,true);assert.equal(notifications,1);
   first.setNativeLocalSelection(selected);
   assert.deepEqual(remounted.getSnapshot().nativeLocalSelection,selected);
   // Different document (hard reload / isolated tab) only reads non-authorizing marker.
   Object.defineProperty(globalThis,"document",{configurable:true,value:{}});
   const refreshed=new BetterMeAgent("document-remount-local",createMemoryAgentRepository(),async()=>confirmed());await refreshed.ready;
   assert.equal(refreshed.getSnapshot().nativeLocalSelection?.closed,true);
   assert.notEqual(refreshed.getSnapshot().nativeLocalSelection?.leaseId,selected.leaseId);
   // Returning to the old document uses that document's live authority only.
   Object.defineProperty(globalThis,"document",{configurable:true,value:currentDocument});
   remounted.setSelection(remounted.getSnapshot().data.selection);
   assert.equal(first.getSnapshot().nativeLocalSelection,undefined);
   assert.equal(remounted.getSnapshot().nativeLocalSelection,undefined);
   unsub();
 }finally{
  if(docBefore)Object.defineProperty(globalThis,"document",docBefore);else Reflect.deleteProperty(globalThis,"document");
  if(storageBefore)Object.defineProperty(globalThis,"sessionStorage",storageBefore);else Reflect.deleteProperty(globalThis,"sessionStorage");
 }
});
