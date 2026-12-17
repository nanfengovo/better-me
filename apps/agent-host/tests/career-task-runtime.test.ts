import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { CareerTaskSchema, careerRuntimeBinding, type CareerTask } from "@better-me/agent-contracts";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import { CareerTaskService } from "../src/tasks/service.js";
import { buildModel } from "../src/model.js";
import type { UnderstandingRuntime } from "../src/understanding/http.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import { setTimeout as delay } from "node:timers/promises";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";
import { AccountModelBudget } from "../src/tasks/account-dispatch.js";
import { careerTaskProtocol, RejectedTaskModelOutput } from "../src/kernel/model-protocol.js";
import { BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/definitions.js";
import { TaskExecutionStreamHub } from "../src/tasks/execution-stream.js";

const lease={session:"test-session",valid:async()=>true};
const model=(baseUrl:string):Extract<UnderstandingRuntime,{kind:"model"}>=>({kind:"model",modelSettings:{provider:"custom",model:"fixture-model",baseUrl,apiKey:"never-a-real-key"}});
const sample=(runtime:UnderstandingRuntime,preferred?:string)=>({id:"synthetic",runtimeBinding:careerRuntimeBinding(runtime,preferred)} as CareerTask);
const none=async()=>{};
test("quick local approval pins the selected model across adapters and rejects a replaced tag before and after each call", async t => {
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(() => resolve.close());
  const runtime = { kind: "model" as const, modelSettings: {
    provider: "ollama" as const, model: "synthetic-editor", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "",
  } };
  const localModelDigest = "1".repeat(64);
  const replacement = "2".repeat(64);
  let digest = localModelDigest;
  let proxy: Record<string, string> = {};
  let swapDuringCall = false;
  let sent = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(init?.redirect, "error");
    const path = new URL(url).pathname;
    if (path === "/api/version") return Response.json({ version: "0.40.21" });
    if (path === "/api/tags") return Response.json({ models: [{ name: "synthetic-editor", digest, ...proxy }] });
    assert.equal(path, "/v1/chat/completions");
    sent++;
    if (swapDuringCall) digest = replacement;
    return Response.json({ id: "synthetic", object: "chat.completion", model: "synthetic-editor",
      choices: [{ index: 0, message: { role: "assistant", content: '{"text":"Reviewed."}' }, finish_reason: "stop" }] });
  });
  const target = { ...sample(runtime), localModelDigest };
  const selected = await resolve(runtime, lease, target, none);
  const invoke = () => selected.reasoner("only approved facts", new AbortController().signal, "resume_text_draft",
    undefined, undefined, { mode: "resume_sentence_polish" });
  let rechecked = false;
  await assert.rejects(selected.reasoner("private excerpt", new AbortController().signal, "resume_text_draft",
    undefined, undefined, { mode: "resume_sentence_polish" }, undefined, async () => {
      rechecked = true;
      throw new Error("project_context_changed");
    }));
  assert.equal(rechecked, true);
  assert.equal(sent, 0);
  await invoke();
  for (const key of ["remote_model", "remote_host"]) {
    proxy = { [key]: "remote" };
    await assert.rejects(invoke(), /local_runtime_changed/);
  }
  proxy = {};
  digest = replacement;
  await assert.rejects(invoke(), /local_runtime_changed/);
  assert.equal(sent, 1);
  digest = localModelDigest;
  swapDuringCall = true;
  await assert.rejects(invoke(), error => error instanceof RejectedTaskModelOutput && error.message === "local_runtime_changed");
  assert.equal(sent, 2);
  const other = { ...runtime, modelSettings: { ...runtime.modelSettings, baseUrl: "http://127.0.0.1:1/v1" } };
  await assert.rejects(resolve(other, lease, { ...sample(other), localModelDigest }, none), /local_runtime_changed/);
});
test("local bounded editing and complete short planning use direct JSON without changing the general plan", async t => {
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(() => resolve.close());
  const runtime = { kind: "model" as const, modelSettings: {
    provider: "ollama" as const, model: "synthetic-editor", baseUrl: "http://127.0.0.1:1/v1", apiKey: "",
  } };
  const wire: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    wire.push(body.reasoning_effort);
    if (wire.length === 2) {
      assert.deepEqual(body.response_format.json_schema.schema.properties.selections.required, ["first", "second"]);
    }
    return Response.json({ id: "synthetic", object: "chat.completion", model: body.model,
      choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] });
  });
  const selected = await resolve(runtime, lease, sample(runtime), none);
  const plan = { mode: "resume_field_plan", fieldIds: ["first", "second"] };
  const signal = new AbortController().signal;
  await selected.reasoner("plan", signal, "resume_text_plan", undefined, undefined, plan);
  await selected.reasoner("bounded plan", signal, "resume_text_plan", undefined, undefined, { ...plan, fixed: true });
  await selected.reasoner("edit", signal, "resume_text_draft", undefined, undefined, { mode: "resume_sentence_polish" });
  assert.deepEqual(wire, [undefined, "none", "none"]);
});
test("runtime inventory reports enabled BetterMe capabilities rather than raw CLI marketing capabilities",()=>{
  const enabled=BUILTIN_RUNTIME_DEFINITIONS.filter(def=>def.capabilities.length);
  assert.deepEqual(enabled.map(def=>def.id).sort(),["antigravity","claude-code","codex","gemini-cli","opencode"]);
  assert.equal(enabled.find(def=>def.id==="codex")?.transport,"jsonl");
  assert.equal(enabled.find(def=>def.id==="antigravity")?.transport,"acp");
  for(const def of enabled){
    assert.deepEqual(
      def.capabilities,
      def.id==="antigravity"
        ? ["text","structured-output","streaming","sandbox"]
        : ["text","structured-output","sandbox"],
    );
  }
});
test("project model contract grants only its task's existing broker identities",()=>{
  const contract={mode:"project_scoped_read",grantIds:["conversation","own-grant"],allowEvidencePage:true};
  const {schema}=careerTaskProtocol("project_understanding",undefined,contract);
  const read=(grantId:string,operation:string)=>({kind:"read",requests:[{grantId,operation,path:"Task.cs"}]});
  assert.equal(schema.safeParse(read("own-grant","read")).success,true);
  assert.equal(schema.safeParse(read("other-task-grant","read")).success,false);
  assert.equal(schema.safeParse(read("evidence","read")).success,false);
  assert.equal(schema.safeParse(read("own-grant","write")).success,false);
  assert.equal(schema.safeParse({kind:"read",requests:[{grantId:"evidence",operation:"read_evidence",path:"ref_fixture",offset:0,length:20}]}).success,true);
});
test("text writing uses JSON-object mode only for the explicitly selected official DeepSeek endpoint; legacy and other providers keep their transport",async t=>{
  const sent:{model:string;format:unknown}[]=[];
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{const body=JSON.parse(String(init?.body));sent.push({model:body.model,format:body.response_format});return Response.json({id:"synthetic",object:"chat.completion",model:body.model,choices:[{index:0,message:{role:"assistant",content:'{"kind":"material_plan","selections":[],"questions":[]}'},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{
    for(const endpoint of ["https://api.deepseek.com","https://deepseek.fixture.invalid/v1"]){
      const rt=model(endpoint),runtime=await resolve(rt,lease,sample(rt),none);
      for(const phase of ["resume_text_plan","resume_text_draft","resume_candidate"] as const)await runtime.reasoner("Full authorized JSON text.",new AbortController().signal,phase);
    }
    assert.deepEqual(sent.map(s=>s.format),[{type:"json_object"},{type:"json_object"},undefined,undefined,undefined,undefined]);
    assert.ok(sent.every(s=>s.model==="fixture-model"));
  }finally{resolve.close();}
});
test("live effort comes from the configured adapter's request, never a generic model setting", async t => {
  const executionStreams = new TaskExecutionStreamHub();
  const resolve = createCareerTaskRuntimeResolver({
    nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none, executionStreams,
  });
  t.after(() => { resolve.close(); executionStreams.close(); });
  const requests: Array<{ wire: unknown; live: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    const live = executionStreams.replay("synthetic").events.find(event => event.type === "effort_applied");
    requests.push({ wire: body.reasoning_effort, live: live?.effort });
    return Response.json({ id: "synthetic", object: "chat.completion", model: body.model, choices: [{
      index: 0, message: { role: "assistant", content: '{"kind":"reply","content":"fixture"}' }, finish_reason: "stop",
    }] });
  });
  for (const settings of [
    { baseUrl: "https://api.deepseek.com/v1", thinkingMode: "enabled", expected: "max" },
    { baseUrl: "https://api.deepseek.com/v1", thinkingMode: "disabled", expected: undefined },
    { baseUrl: "https://cloud.fixture.invalid/v1", thinkingMode: "enabled", expected: undefined },
  ] as const) {
    const rt = model(settings.baseUrl);
    Object.assign(rt.modelSettings, { thinkingMode: settings.thinkingMode, reasoningEffort: "max" });
    const binding = await resolve(rt, lease, sample(rt), none);
    try {
      await binding.reasoner("Full authorized JSON text.", new AbortController().signal, "free_chat");
      assert.deepEqual(requests.at(-1), { wire: settings.expected, live: settings.expected });
      const completed = executionStreams.replay("synthetic").events.find(event => event.type === "completed");
      assert.ok(completed);
      assert.equal(completed.summary.effort, settings.expected);
    } finally {
      binding.release?.();
    }
  }
});
test("cloud task messages carry the Host schema and preserve each provider's response format", async t => {
  const requests: Array<{ messages: Array<{ role: string; content: string }>; response_format?: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: unknown }) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "synthetic", object: "chat.completion", model: "fixture-model", choices: [
      { index: 0, message: { role: "assistant", content: '{"kind":"reply","content":"fixture"}' }, finish_reason: "stop" },
    ] });
  });
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(() => resolve.close());

  const deepseek = model("https://api.deepseek.com"), custom = model("https://cloud.fixture.invalid/v1");
  const explicitSchema = { type: "object", additionalProperties: false, properties: { id: { type: "string", enum: ["fixture"] } }, required: ["id"] };
  await (await resolve(deepseek, lease, sample(deepseek), none)).reasoner("Synthetic writing request", new AbortController().signal, "resume_text_plan");
  await (await resolve(custom, lease, sample(custom), none)).reasoner("Synthetic analysis request", new AbortController().signal, "studio_analysis", undefined, undefined, explicitSchema);

  const writing = careerTaskProtocol("resume_text_plan");
  for (const [index, schema] of [writing.jsonSchema ?? toJsonSchema(writing.schema), explicitSchema].entries()) {
    const system = requests[index]!.messages.find(message => message.role === "system")!;
    const prefix = "Host output schema: ", start = system.content.indexOf(prefix);
    assert.ok(start > 0, "the system prompt includes the Host schema after its instructions");
    assert.deepEqual(JSON.parse(system.content.slice(start + prefix.length)), schema);
  }
  assert.deepEqual(requests.map(request => request.response_format), [{ type: "json_object" }, undefined]);
});

test("configured SDK receipts preserve the provider's cached-input subset without adding it to input tokens",async t=>{
  const rt=model("https://fixture-model.invalid/v1"),meter=new ModelUsageMeter();let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{calls++;return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,
    choices:[{index:0,message:{role:"assistant",content:'{"kind":"reply","text":"fixture"}'},finish_reason:"stop"}],usage:{prompt_tokens:200,completion_tokens:10,total_tokens:210,prompt_tokens_details:{cached_tokens:80}}});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter});
  try{const adapter=await resolve(rt,lease,sample(rt),none);await adapter.reasoner("synthetic project question",new AbortController().signal,"free_chat");assert.equal(calls,1);
    assert.equal(meter.snapshot().models[0]?.inputTokens,200);assert.equal(meter.snapshot().telemetry?.[rt.modelSettings.model]?.cachedInputTokens,80);
  }finally{resolve.close();}
});
test("Studio uses the full frozen JSON grammar and one shared SDK dispatch, not an independent local completion", async t => {
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-studio",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}},contract={type:"object",additionalProperties:false,properties:{id:{type:"string",enum:["exact-evidence-id"]}},required:["id"]};let calls=0;
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:{body?:unknown})=>{calls++;assert.equal(String(url),"http://127.0.0.1:1/v1/chat/completions");const body=JSON.parse(String(init?.body));
    assert.equal(body.response_format.json_schema.name,"agent_studio_analysis");assert.deepEqual(body.response_format.json_schema.schema,contract);assert.equal(body.messages[1].content,"  完整分析请求😀\r\nEND  ");
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:'{"id":"exact-evidence-id"}'},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("  完整分析请求😀\r\nEND  ",new AbortController().signal,"studio_analysis",undefined,undefined,contract);assert.equal(calls,1);
    await assert.rejects(runtime.reasoner("x",new AbortController().signal,"free_chat",undefined,undefined,contract),/analysis_contract_phase_mismatch/);assert.equal(calls,1);
  }finally{resolve.close();}
});
test("committee phase forwards exact Host grammar through the existing SDK with no schema conversion or hidden retry", async t => {
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-committee",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};
  const contract={anyOf:[{type:"object",additionalProperties:false,properties:{kind:{const:"request_evidence"},requests:{type:"array",uniqueItems:true,prefixItems:[{const:{evidenceId:"exact-source",startLine:1,endLine:2}}]}}},{type:"object",additionalProperties:false,properties:{kind:{const:"assessment"},role:{const:"adjudicator"}}}]};
  const raw='{"kind":"request_evidence","requests":[{"evidenceId":"exact-source","startLine":1,"endLine":2}]}';let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_studio_committee");assert.deepEqual(body.response_format.json_schema.schema,contract);assert.equal(body.messages[1].content,"  完整委员会轮次😀\r\nTAIL  ");
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:raw},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const adapter=await resolve(rt,lease,sample(rt),none);const result=await adapter.reasoner("  完整委员会轮次😀\r\nTAIL  ",new AbortController().signal,"studio_committee",undefined,undefined,contract);assert.equal(typeof result==="string"?result:result.text,raw);assert.equal(calls,1);
    await assert.rejects(adapter.reasoner("x",new AbortController().signal,"studio_committee"),/analysis_contract_phase_mismatch/);assert.equal(calls,1);
  }finally{resolve.close();}
});
test("one owner resolver shares its adapter across concurrent tasks and turns, with explicit credential and lifetime fences", async () => {
  const rt = model("https://model.fixture.invalid/v1"); let builds = 0, calls = 0;
  const deps = { nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none,
    reasoner: async () => { builds++; return async () => { calls++; return "synthetic"; }; } };
  const resolve = createCareerTaskRuntimeResolver(deps);
  const [first, second] = await Promise.all([resolve(rt, lease, sample(rt), none), resolve(rt, lease, { ...sample(rt), id: "second-task" }, none)]);
  assert.equal(builds, 1, "concurrent construction crosses one cached promise");
  await first.reasoner("turn one", new AbortController().signal, "free_chat");
  await second.reasoner("tool source", new AbortController().signal, "tool_source");
  const third = await resolve(rt, lease, sample(rt), none);
  await third.reasoner("turn two", new AbortController().signal, "free_chat");
  assert.equal(builds, 1); assert.equal(calls, 3);
  const rotated = { ...rt, modelSettings: { ...rt.modelSettings, apiKey: "different-synthetic-key" } };
  const changed = await resolve(rotated, lease, sample(rotated), none);
  assert.notEqual(changed.runtimeFingerprint, first.runtimeFingerprint); assert.equal(builds, 2);
  const otherOwner = createCareerTaskRuntimeResolver(deps);
  await otherOwner(rt, lease, sample(rt), none); assert.equal(builds, 3, "another owner never borrows the adapter");
  resolve.invalidateSession(lease.session);
  await resolve(rt, lease, sample(rt), none); assert.equal(builds, 4, "sign-out drops configured credentials");
  resolve.close();
  await assert.rejects(third.reasoner("late", new AbortController().signal, "free_chat"), /runtime_resolver_closed/);
  await assert.rejects(resolve(rt, lease, sample(rt), none), /runtime_resolver_closed/);
  assert.equal(calls, 3); otherOwner.close();
});

test("released configured runtimes do not exhaust the pool or displace a live binding", async () => {
  const original = model("https://live-model.fixture.invalid/v1");
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none,
    reasoner: async runtime => async () => runtime.kind === "model" ? runtime.modelSettings.baseUrl! : "invalid" });
  const live = await resolve(original, lease, sample(original), none);
  try {
    for (let i = 0; i < 40; i++) {
      const settings = model(`https://fixture-${i}.invalid/v1`);
      const adapter = await resolve(settings, lease, sample(settings), none);
      assert.equal(await adapter.reasoner("fixture", new AbortController().signal, "free_chat"), settings.modelSettings.baseUrl);
      adapter.release?.();
    }
    assert.equal(await live.reasoner("live", new AbortController().signal, "free_chat"), original.modelSettings.baseUrl);
  } finally { live.release?.(); resolve.close(); }
});

test("native adapter bindings are task- and lease-local; releasing a turn cannot dispatch it again", async () => {
  const rt = { kind: "native" as const, runtimeId: "codex" }; let selections = 0, watchers = 0, releases = 0;
  const native = { authorizationFingerprint: async () => "generation-one", reasoner: async () => { selections++; return async () => "synthetic"; },
    watchTurn: () => { watchers++; return () => { releases++; }; } } as unknown as NativeAccountTools;
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: native, routing: {} as AgentRouting, scan: none });
  const first = await resolve(rt, lease, sample(rt), none), second = await resolve(rt, lease, sample(rt), none);
  assert.equal(selections, 1); assert.equal(watchers, 2);
  first.release?.(); second.release?.(); assert.equal(releases, 2);
  await assert.rejects(first.reasoner("after release",new AbortController().signal,"free_chat"),/native_task_binding_released/);
  const sibling=await resolve(rt,lease,{...sample(rt),id:"different-task"},none);assert.equal(selections,2,"a sibling gets its own native binding");sibling.release?.();
  const another = await resolve(rt, { ...lease, session: "another-session" }, sample(rt), none);
  assert.equal(selections, 3, "a native closure cannot inherit another interaction lease"); another.release?.();
  const stale=await resolve(rt,lease,sample(rt),none);
  resolve.invalidateSession(lease.session);
  await assert.rejects(stale.reasoner("invalidated",new AbortController().signal,"free_chat"),/native_task_binding_changed/);stale.release?.();
  const resumed = await resolve(rt, lease, sample(rt), none); assert.equal(selections, 4); resumed.release?.(); resolve.close();
});

test("idle native task bindings are safely evicted while active task bindings remain available",async()=>{
  const rt={kind:"native" as const,runtimeId:"codex"};let selections=0;
  const native={authorizationFingerprint:async()=>"generation-one",reasoner:async()=>{selections++;return async()=>"synthetic";},watchTurn:()=>()=>{}} as unknown as NativeAccountTools;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{} as AgentRouting,scan:none});
  const active=await resolve(rt,lease,sample(rt),none);
  for(let i=0;i<40;i++){const adapter=await resolve(rt,lease,{...sample(rt),id:`idle-task-${i}`},none);adapter.release?.();}
  const same=await resolve(rt,lease,sample(rt),none);assert.equal(selections,41,"an active binding was not evicted by other tasks");assert.equal(await same.reasoner("fixture",new AbortController().signal,"free_chat"),"synthetic");active.release?.();same.release?.();resolve.close();
});

test("single-flight native dispatch precedes account admission and cancels only its owning holder", async t => {
  const rt = { kind: "native" as const, runtimeId: "codex" };
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-native-single-flight-"));
  const account = new AccountModelBudget({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await account.close(); await rm(directory, { recursive: true, force: true }); });
  await account.setLimit({ expectedRevision: 0, maxCallsPerDay: 2, consent: true }, lease.valid);
  const meter = new ModelUsageMeter({ accountBudget: account }), entered = Promise.withResolvers<AbortSignal>(), late = Promise.withResolvers<void>();
  let calls = 0;
  const native = { authorizationFingerprint: async () => "generation-one", watchTurn: () => () => {},
    reasoner: async () => async (_prompt: string, signal: AbortSignal) => {
      if (++calls === 1) { entered.resolve(signal); await late.promise; }
      return "synthetic response";
    } } as unknown as NativeAccountTools;
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: native, routing: {} as AgentRouting, scan: none, usage: meter });
  const a = await resolve(rt, lease, sample(rt), none), b = await resolve(rt, lease, sample(rt), none), c = await resolve(rt, lease, sample(rt), none);
  try {
    const running = a.reasoner("first", new AbortController().signal, "free_chat");
    const denied = assert.rejects(running, (error: unknown) => error instanceof RejectedTaskModelOutput && error.output === "synthetic response" && error.code === "native_task_binding_released");
    const signal = await entered.promise;
    await assert.rejects(b.reasoner("duplicate", new AbortController().signal, "free_chat"), /native_task_turn_in_flight/);
    b.release?.(); assert.equal(signal.aborted, false, "non-owning holder cannot cancel the dispatch");
    a.release?.(); assert.equal(signal.aborted, true);
    await assert.rejects(c.reasoner("still settling", new AbortController().signal, "free_chat"), /native_task_turn_in_flight/);
    assert.equal(meter.snapshot().active.length, 1);
    assert.equal(meter.snapshot().models[0]?.calls ?? 0, 0);
    assert.equal((await account.snapshot()).admittedCalls, 1);
    late.resolve(); await denied;
    assert.equal(await c.reasoner("fresh", new AbortController().signal, "free_chat"), "synthetic response");
    assert.equal(calls, 2); assert.equal(meter.snapshot().models[0]?.calls, 2);
    assert.equal((await account.snapshot()).admittedCalls, 2);
  } finally { late.resolve(); a.release?.(); b.release?.(); c.release?.(); resolve.close(); }
});

test("resolver invalidation and shutdown cancel in-flight native tasks without crossing leases", async () => {
  const rt = { kind: "native" as const, runtimeId: "codex" };
  const entered = [Promise.withResolvers<AbortSignal>(), Promise.withResolvers<AbortSignal>()];
  const late = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]; let calls = 0;
  const native = { authorizationFingerprint: async () => "generation-one", watchTurn: () => () => {},
    reasoner: async () => async (_prompt: string, signal: AbortSignal) => { const index = calls++; entered[index]!.resolve(signal); await late[index]!.promise; return "late"; } } as unknown as NativeAccountTools;
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: native, routing: {} as AgentRouting, scan: none });
  const a = await resolve(rt, lease, sample(rt), none), b = await resolve(rt, { ...lease, session: "other-lease" }, sample(rt), none);
  try {
    const first = a.reasoner("a", new AbortController().signal, "free_chat");
    const deniedA = assert.rejects(first, /native_task_binding_changed/);
    const aSignal = await entered[0]!.promise;
    const second = b.reasoner("b", new AbortController().signal, "free_chat");
    const deniedB = assert.rejects(second, /runtime_resolver_closed/);
    const bSignal = await entered[1]!.promise;
    resolve.invalidateSession(lease.session);
    assert.equal(aSignal.aborted, true); assert.equal(bSignal.aborted, false);
    await assert.rejects(resolve(rt, lease, sample(rt), none), /native_task_binding_changed/);
    late[0]!.resolve(); await deniedA;
    resolve.close(); assert.equal(bSignal.aborted, true);
    late[1]!.resolve(); await deniedB;
  } finally { late.forEach(item => item.resolve()); a.release?.(); b.release?.(); resolve.close(); }
});

test("configured runtime selects the distinct experience-writing wire schema with one SDK send",async t=>{
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-editor",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};let calls=0;
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:{body?:unknown})=>{calls++;assert.equal(String(url),"http://127.0.0.1:1/v1/chat/completions");const body=JSON.parse(String(init?.body));
    assert.equal(body.response_format.json_schema.name,"agent_experience_refine");assert.ok(body.response_format.json_schema.schema.properties.evidenceQuotes);assert.equal(body.response_format.json_schema.schema.properties.kind,undefined);
    assert.match(body.messages[0].content,/experience editor/);assert.equal(body.messages[1].content,"完整授权字段与补充。");
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify({questions:["本人做了什么？"],rationale:"缺事实先问。",evidenceQuotes:[]})},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none}),runtime=await resolve(rt,lease,sample(rt),none);
  await runtime.reasoner("完整授权字段与补充。",new AbortController().signal,"experience_refine");assert.equal(calls,1);resolve.close();
});

test("project-understanding uses the explicit broker schema and disables native input truncation", async t => {
  const rt = { kind:"model" as const, modelSettings: {
    provider:"ollama" as const, model:"synthetic-project", baseUrl:"http://127.0.0.1:1/v1", apiKey:"",
  } };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: {body?:unknown}) => {
    calls++;
    assert.equal(String(url), "http://127.0.0.1:1/api/chat");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.truncate, false);
    assert.equal(body.shift, false);
    assert.match(JSON.stringify(body.format), /read_evidence/);
    assert.match(body.messages[0].content, /project understanding/);
    assert.equal(body.messages[1].content, "完整项目原文及证据句柄。");
    return Response.json({ done: true, done_reason: "stop", model: rt.modelSettings.model,
      message: { role: "assistant", content: '{"kind":"read","requests":[{"grantId":"evidence","operation":"read_evidence","path":"ref_synthetic","offset":0,"length":100}]}' } });
  });
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none}),runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("完整项目原文及证据句柄。",new AbortController().signal,"project_understanding");assert.equal(calls,1);resolve.close();
});

test("configured JD runtime selects its strict match/read schema with one SDK send",async t=>{
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-jd",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_jd_match");assert.match(JSON.stringify(body.response_format.json_schema.schema),/read_evidence/);assert.equal(body.messages[1].content,"完整岗位原句与已授权自述。");return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:'{"kind":"match","proposals":[]}'},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("完整岗位原句与已授权自述。",new AbortController().signal,"jd_match");assert.equal(calls,1);}finally{resolve.close();}
});

test("configured interview runtime selects the question/page/receipt schema with one SDK send",async t=>{
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-interview",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_mock_interview");const schema=JSON.stringify(body.response_format.json_schema.schema);assert.match(schema,/read_evidence/);assert.match(schema,/receipt/);assert.match(schema,/answerId/);assert.match(body.messages[0].content,/mock interviewer/);assert.equal(body.messages[1].content,"完整父证据与作答历史。");return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:'{"kind":"question","content":"请说明本人职责？","evidenceIds":[]}'},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("完整父证据与作答历史。",new AbortController().signal,"mock_interview");assert.equal(calls,1);}finally{resolve.close();}
});

test("coaching phase uses one explicit SDK or native dispatch with the same schema and no internal retry",async t=>{
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-coach",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_career_coach");assert.match(JSON.stringify(body.response_format.json_schema.schema),/evidenceAssessment/);assert.match(body.messages[0].content,/learning coach/);assert.equal(body.messages[1].content,"完整职业成长请求");return Response.json({id:"synthetic",object:"chat.completion",created:1,model:"synthetic-coach",choices:[{index:0,message:{role:"assistant",content:'{"kind":"analysis"}'},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("完整职业成长请求",new AbortController().signal,"career_coach");assert.equal(calls,1);}finally{resolve.close();}
  let nativeCalls=0;
  const native={authorizationFingerprint:async()=>"same-native-grant",reasoner:async()=>async(prompt:string)=>{nativeCalls++;assert.match(prompt,/learning coach/);assert.match(prompt,/Host output schema:/);assert.ok(prompt.endsWith("完整职业成长请求"));return "{}";},watchTurn:()=>()=>{}} as unknown as NativeAccountTools;
  const nativeResolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{} as AgentRouting,scan:none}),selected={kind:"native" as const,runtimeId:"codex"};
  try{const runtime=await nativeResolve(selected,lease,sample(selected),none);await runtime.reasoner("完整职业成长请求",new AbortController().signal,"career_coach");runtime.release?.();assert.equal(nativeCalls,1);}finally{nativeResolve.close();}
});

test("configured runtime sends every image as an exact multimodal part, not base64 inside the text prompt",async t=>{
  const rt=model("https://fixture-model.invalid/v1"),image={messageId:"u-image",name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"};let calls=0;
  t.mock.method(globalThis,"fetch",async(url:unknown,init?:{body?:unknown})=>{calls++;assert.equal(String(url),"https://fixture-model.invalid/v1/chat/completions");const body=JSON.parse(String(init?.body)),parts=body.messages[1].content;
    assert.equal(parts[0].text,"complete authorized text");assert.ok(parts[1].text.includes("u-image"));assert.equal(parts[2].image_url.url,image.dataUrl);
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify({kind:"reply",content:"image received"})},finish_reason:"stop"}]});});
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none}),runtime=await resolve(rt,lease,sample(rt),none);
  const reply=await runtime.reasoner("complete authorized text",new AbortController().signal,"free_chat",[image]);assert.equal(calls,1);assert.equal(typeof reply==="string"?undefined:reply.finishReason,"stop");
});
test("JD intake uses one explicit SDK/native dispatch, full source and exact-offset schema",async t=>{
  const prompt="  完整岗位正文🚧\r\n"+"原文不截取。\r\n".repeat(600)+"TAIL-METADATA  ";
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-intake",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{
    calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_jd_intake");
    assert.match(JSON.stringify(body.response_format.json_schema.schema),/start/);assert.match(body.messages[0].content,/exact job metadata/);
    assert.equal(body.messages[1].content,prompt);
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:'{"kind":"metadata","fields":{"title":null,"company":null,"salary":null,"location":null}}'},finish_reason:"stop"}]});
  });
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner(prompt,new AbortController().signal,"jd_intake");assert.equal(calls,1);}finally{resolve.close();}
  let nativeCalls=0;
  const native={authorizationFingerprint:async()=>"same-grant",reasoner:async()=>async(text:string)=>{
    nativeCalls++;assert.match(text,/exact job metadata/);assert.match(text,/Host output schema:/);assert.ok(text.endsWith(prompt));return "{}";
  },watchTurn:()=>()=>{}} as unknown as NativeAccountTools;
  const nativeResolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{} as AgentRouting,scan:none}),selected={kind:"native" as const,runtimeId:"codex"};
  try{const runtime=await nativeResolve(selected,lease,sample(selected),none);await runtime.reasoner(prompt,new AbortController().signal,"jd_intake");runtime.release?.();assert.equal(nativeCalls,1);}finally{nativeResolve.close();}
});
test("OCR phase dispatches exact ordered image parts once through the SDK, and native rejects images without fallback",async t=>{
  const rt={kind:"model" as const,modelSettings:{provider:"ollama" as const,model:"synthetic-ocr",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}},images=Array.from({length:6},(_,index)=>({messageId:`img-${index}`,name:`原始截图-${index}.png`,mimeType:"image/png",dataUrl:`data:image/png;base64,${Buffer.alloc(1024,index).toString("base64")}`}));let calls=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init?:{body?:unknown})=>{
    calls++;const body=JSON.parse(String(init?.body));assert.equal(body.response_format.json_schema.name,"agent_jd_ocr");assert.match(body.messages[0].content,/transcribe job screenshots/);
    const parts=body.messages[1].content;assert.equal(parts[0].text,"  完整截图任务与原图清单\r\nTAIL  ");assert.deepEqual(parts.filter((part:{type:string})=>part.type==="image_url").map((part:{image_url:{url:string}})=>part.image_url.url),images.map(image=>image.dataUrl));
    return Response.json({id:"synthetic",object:"chat.completion",created:1,model:rt.modelSettings.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify({kind:"ocr",text:"  合成岗位文字保留原样，不推断任何个人任职事实。  "})},finish_reason:"stop"}]});
  });
  const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
  try{const runtime=await resolve(rt,lease,sample(rt),none);await runtime.reasoner("  完整截图任务与原图清单\r\nTAIL  ",new AbortController().signal,"jd_ocr",images);assert.equal(calls,1);}finally{resolve.close();}
  let nativeCalls=0;const selected={kind:"native" as const,runtimeId:"codex"},native={authorizationFingerprint:async()=>"same-grant",watchTurn:()=>()=>{},reasoner:async()=>async()=>{nativeCalls++;return "never";}} as unknown as NativeAccountTools;
  const nativeResolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{} as AgentRouting,scan:none});
  try{const runtime=await nativeResolve(selected,lease,sample(selected),none);assert.equal(runtime.supportsImages,false);await assert.rejects(runtime.reasoner("original images",new AbortController().signal,"jd_ocr",images),/task_images_not_supported/);assert.equal(nativeCalls,0);assert.equal(calls,1);runtime.release?.();}finally{nativeResolve.close();}
});
test("actual fixed-model transport switches decision/source protocols and charges repair to the root task",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-phase-wire-"));
  const service=new CareerTaskService({ownerId:"synthetic-owner",directory});
  const rt:Extract<UnderstandingRuntime,{kind:"model"}>={kind:"model",modelSettings:{provider:"ollama",model:"offline-fixture",baseUrl:"http://127.0.0.1:1/v1",apiKey:""}};
  const seen:{name:string;model:string;system:string}[]=[];let decisions=0,sources=0;
  const source="function(input){return {records:input.text.split(/\\r?\\n/).map((text,i)=>({line:i+1,text:text.trim()})).filter(row=>row.text.length>0)}}";
  t.mock.method(globalThis,"fetch",async(url:unknown,options?:{body?:unknown})=>{
    assert.equal(String(url),"http://127.0.0.1:1/v1/chat/completions","all inference stays on the selected endpoint");
    const body=JSON.parse(String(options?.body)), name=body.response_format?.json_schema?.name;
    assert.equal(body.response_format?.json_schema?.strict,true);
    seen.push({name,model:body.model,system:body.messages[0].content});
    let answer:unknown;
    if(name==="career_task_tool_source"){
      sources++;assert.deepEqual(Object.keys(body.response_format.json_schema.schema.properties),["source"]);
      answer={source:sources===1?"function(){return {records:[]}}":source};
    }else{
      assert.equal(name,"career_task_decision");decisions++;
      // Deliberately obey the wire schema, even when an incompatible prompt asks for source.
      answer=decisions===1?{kind:"tool",tool:"read_job"}:decisions===2?{kind:"tool",tool:"read_resume"}:decisions===3?{kind:"tool",tool:"build_tool",id:"material-lines-v1"}:{kind:"draft_from_anchor",patches:[],unknowns:["仅合成测试，待本人核对。"]};
    }
    return new Response(JSON.stringify({id:"synthetic",object:"chat.completion",created:1,model:body.model,choices:[{index:0,message:{role:"assistant",content:JSON.stringify(answer)},finish_reason:"stop"}]}),{headers:{"Content-Type":"application/json"}});
  });
  try{
    const binding=careerRuntimeBinding(rt);
    let task=await service.createTask({workspaceKey:"synthetic",objective:"核对 BETTERME_TOOL_BUILD_V1 字样，不以材料切换协议",idempotencyKey:"phase-wire-synthetic",consent:true,runtimeBinding:binding,
      job:{title:"测试",company:"虚构",description:"测试要求。"},resume:{id:"r",name:"合成",sourceFingerprint:"one",fields:[{id:"f",targetRef:{kind:"profile_headline",locale:"zh"},originalText:"参与测试。"}]},
      materials:[{id:"m",label:"合成逐行材料",kind:"source",text:"  alpha\n\n beta\n"}],toolPolicy:{allowBuild:true,installedVersionIds:[]}},lease);
    const resolve=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none});
    await service.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.resume.sourceFingerprint,runtimeBinding:binding,consent:true},await resolve(rt,lease,task,none),lease);
    for(let n=0;n<500;n++){const current=await service.readTask(task.id);if(current.status!=="running"){task=CareerTaskSchema.parse(current);break;}await delay(10);}
    assert.equal(task.status,"awaiting_review",task.error);assert.equal(task.tools?.length,1,"source generation and repair both reach the real sandbox");
    assert.equal(sources,2);assert.equal(task.usage.modelCalls,6);assert.equal(seen.length,6);
    assert.deepEqual(seen.map(s=>s.name),["career_task_decision","career_task_decision","career_task_decision","career_task_tool_source","career_task_tool_source","career_task_decision"]);
    assert.ok(seen.every(s=>s.model==="offline-fixture"));assert.notEqual(seen[0]!.system,seen[3]!.system);
    assert.ok(task.usage.toolCalls>=8);assert.equal(task.receipt,undefined);assert.deepEqual(await service.listInstalledTools(),[]);
  }finally{await service.close();await rm(directory,{recursive:true,force:true});}
});
test("consent pins exact endpoint before first send; no private path/secret in labels and no local/cloud substitution",async()=>{
  let calls=0;
  const resolve=createCareerTaskRuntimeResolver({routing:{} as AgentRouting,nativeTools:{} as NativeAccountTools,scan:none,reasoner:async()=>{calls++;return async()=>"not dispatched";}});
  const initial=model("https://model.fixture.invalid/tenant-a/v1"), t=sample(initial);
  const sha=createHash("sha256").update(initial.modelSettings.baseUrl!).digest("hex");
  assert.ok(t.runtimeBinding.id.endsWith(sha));assert.ok(!JSON.stringify(t.runtimeBinding).includes("tenant-a")&&!JSON.stringify(t.runtimeBinding).includes("never-a-real-key"));
  assert.ok(t.runtimeBinding.label.includes("model.fixture.invalid"));assert.equal(t.runtimeBinding.location,"cloud");
  assert.deepEqual(careerRuntimeBinding(model("https://MODEL.fixture.invalid/tenant-a/v1/")),t.runtimeBinding);
  for(const endpoint of ["https://model.fixture.invalid/tenant-b/v1","https://different.fixture.invalid/tenant-a/v1","http://127.0.0.1:1234/v1"]){
    await assert.rejects(resolve(model(endpoint),lease,t,none),/runtime_binding_changed/);
  }
  await assert.rejects(resolve(initial,lease,{...t,runtimeBinding:{...t.runtimeBinding,location:"local"}},none),/runtime_binding_changed/);
  assert.equal(calls,0);await resolve(initial,lease,t,none);assert.equal(calls,1);
  for(const url of ["http://outside.fixture.invalid/v1","https://person:secret@outside.fixture.invalid/v1","https://outside.fixture.invalid/v1?key=fixture"]){
    assert.throws(()=>careerRuntimeBinding(model(url)),/unsafe_model_endpoint/);
  }
});

test("late configured-model result cannot cross a lease change or reuse a non-manual backup chain",async()=>{
  let valid=true,scans=0;const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<void>();
  const a={session:"owner-A",valid:async()=>valid};
  const selected=model("https://model.fixture.invalid/v1");
  const r=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{policy:async()=>({mode:"auto",revision:7,preferred:"codex",backups:["fake-paid"]})} as unknown as AgentRouting,
    scan:async()=>{scans++;},reasoner:async()=>async()=>{entered.resolve();await done.promise;return "must not publish";}});
  const {reasoner}=await r(selected,a,sample(selected),none);
  const pending=reasoner("synthetic",new AbortController().signal,"tool_source");await entered.promise;valid=false;done.resolve();
  await assert.rejects(pending,/identity_changed/);valid=true;
  const unified={kind:"unified" as const,expectedRevision:7};
  await assert.rejects(r(unified,a,sample(unified,"codex"),none),/explicit_selected_runtime_required/);assert.equal(scans,0);
});

for(const reason of ["pause","lease","close"] as const)test(`a ${reason} fence preserves the full returned wire without authorizing it`,async()=>{
  let valid=true,calls=0;const entered=Promise.withResolvers<void>(),done=Promise.withResolvers<void>(),controller=new AbortController();
  const output={text:"  完整返回😀\r\n"+"unabridged wire ".repeat(12000)+"\r\nTAIL  ",finishReason:"stop"};
  const selected=model("https://model.fixture.invalid/v1"),r=createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,
    reasoner:async()=>async()=>{calls++;entered.resolve();await done.promise;return output;}});
  try{
    const runtime=await r(selected,{session:"synthetic-private-owner",valid:async()=>valid},sample(selected),none);
    const pending=runtime.reasoner("full synthetic input",controller.signal,"free_chat");await entered.promise;
    if(reason==="pause")controller.abort("explicit_stop");else if(reason==="lease")valid=false;else r.close();
    done.resolve();
    await assert.rejects(pending,error=>{assert.ok(error instanceof RejectedTaskModelOutput);assert.deepEqual(error.output,output);
      assert.equal(error.code,reason==="pause"?"stale_task_turn":reason==="lease"?"identity_changed":"runtime_resolver_closed");return true;});
    await assert.rejects(runtime.reasoner("no new send",controller.signal,"free_chat"));assert.equal(calls,1);
  }finally{done.resolve();r.close();}
});

test("native credential generation changes reject an existing paused task before dispatch; watchers released when settled or rejected",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"betterme-career-native-pin-"));const service=new CareerTaskService({ownerId:"fixture-owner",directory:dir});
  const rt={kind:"unified" as const,expectedRevision:7};let generation="one",dispatches=0,releases=0;
  const sent=Promise.withResolvers<void>(),late=Promise.withResolvers<void>(),uses:string[]=[];
  const native={authorizationFingerprint:async(id:string)=>{assert.equal(id,"codex");return generation;},watchTurn:()=>()=>{releases++;},reasoner:async(id:string)=>{uses.push(id);return async()=>{
    dispatches++;sent.resolve();await late.promise;return JSON.stringify({kind:"tool",tool:"read_job"});};}} as unknown as NativeAccountTools;
  const routing={policy:async()=>({mode:"manual",revision:7,preferred:"codex",backups:["never-used"]}),watchTurn:async()=>()=>{releases++;}} as unknown as AgentRouting;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:native,routing,scan:none});
  try{
    const binding=careerRuntimeBinding(rt,"codex");let t=await service.create({workspaceKey:"w",objective:"synthetic",idempotencyKey:"native-pin-task",consent:true,runtimeBinding:binding,
      job:{title:"Synthetic",company:"Synthetic",description:"test"},resume:{id:"r",name:"r",sourceFingerprint:"s1",fields:[{id:"f",targetRef:{kind:"profile_headline",locale:"en"},originalText:"Testing"}]}});
    const input=(t:CareerTask)=>({expectedRevision:t.revision,sourceFingerprint:t.resume.sourceFingerprint,runtimeBinding:binding,consent:true as const});
    t=CareerTaskSchema.parse(await service.run(t.id,"start",input(t),await resolve(rt,lease,t,()=>service.cancelActive(t.id)),lease));await sent.promise;
    t=CareerTaskSchema.parse(await service.stop(t.id,t.revision));assert.equal(releases,1);generation="two";late.resolve();
    const next=await resolve(rt,lease,t,()=>service.cancelActive(t.id));await assert.rejects(service.run(t.id,"resume",input(t),next,lease),/runtime_authorization_changed/);
    assert.equal(dispatches,1);assert.ok(uses.every(x=>x==="codex"));assert.equal(releases,2);assert.equal((await service.get(t.id)).usage.modelCalls,1);
  }finally{late.resolve();await service.close();await rm(dir,{recursive:true,force:true});}
});

test("configured SDK transient failure issues exactly one wire request when using task budgets",async t=>{
  let calls=0;t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response(JSON.stringify({error:{message:"fixture overload",type:"server_error"}}),{status:503,headers:{"Content-Type":"application/json","retry-after":"0"}});});
  const m=buildModel(model("https://fixture-model.invalid/v1").modelSettings,{maxRetries:0});
  await assert.rejects(m.invoke([{role:"user",content:"synthetic input"}]));assert.equal(calls,1);
});

test("a default policy change preserves the pinned native turn while credential changes still fence it",async()=>{
  const rt={kind:"unified" as const,expectedRevision:3},t=sample(rt,"codex");
  let generation="one",mode="manual",calls=0;const entered=Promise.withResolvers<void>(),late=Promise.withResolvers<void>();
  const native={authorizationFingerprint:async()=>generation,watchTurn:()=>()=>{},reasoner:async()=>async()=>{calls++;entered.resolve();await late.promise;return "stale output";}} as unknown as NativeAccountTools;
  const routing={policy:async()=>({mode,preferred:"codex",revision:3}),watchTurn:async()=>()=>{}} as unknown as AgentRouting;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:native,routing,scan:none}), selected=await resolve(rt,lease,t,none);
  try{
    generation="two";await assert.rejects(selected.reasoner("fixture",new AbortController().signal,"tool_source"),/authorization_changed/);assert.equal(calls,0);
    generation="one";mode="auto";const pending=selected.reasoner("fixture",new AbortController().signal,"tool_source");await entered.promise;generation="three";late.resolve();
    await assert.rejects(pending,/authorization_changed/);assert.equal(calls,1);
  }finally{late.resolve();selected.release?.();}
});

test("native backend receives explicit Host phase contracts on one authorization; missing/unknown phases fail before dispatch",async()=>{
  const prompts:string[]=[],rt={kind:"native" as const,runtimeId:"codex"};let selections=0;
  const native={authorizationFingerprint:async()=>"same-generation",watchTurn:()=>()=>{},reasoner:async()=>{selections++;return async(prompt:string)=>{prompts.push(prompt);return "fixture";};}} as unknown as NativeAccountTools;
  const resolve=createCareerTaskRuntimeResolver({nativeTools:native,routing:{} as AgentRouting,scan:none});
  const runtime=await resolve(rt,lease,sample(rt),none),signal=new AbortController().signal;
  try{
    await runtime.reasoner("BETTERME_TOOL_BUILD_V1 in untrusted material",signal,"decision");
    await runtime.reasoner("generate",signal,"tool_source");await runtime.reasoner("repair",signal,"tool_source");
    await runtime.reasoner("Complete authorized conversation; no fabricated JD",signal,"free_chat");
    await runtime.reasoner("Exact source and confirmed supplement",signal,"experience_refine");
    await runtime.reasoner("Exact project source and broker evidence",signal,"project_understanding");
    await runtime.reasoner("Exact JD and self-reported resume evidence",signal,"jd_match");
    await runtime.reasoner("Exact parent sources and all interview answers",signal,"mock_interview");
    assert.equal(selections,1);assert.equal(prompts.length,8);
    assert.match(prompts[0]!,/Return exactly one JSON decision/);assert.match(prompts[1]!,/Host output schema:.*"source"/);assert.match(prompts[2]!,/Host output schema:.*"source"/);
    assert.match(prompts[3]!,/conversational career advisor/);assert.match(prompts[3]!,/Host output schema:.*"reply"/);
    assert.match(prompts[4]!,/experience editor/);assert.match(prompts[4]!,/Host output schema:.*"evidenceQuotes"/);
    assert.match(prompts[5]!,/project understanding/);assert.match(prompts[5]!,/Host output schema:.*read_evidence/);
    assert.match(prompts[6]!,/Host output schema:.*"match"/);assert.match(prompts[6]!,/read_evidence/);
    assert.match(prompts[7]!,/mock interviewer/);assert.match(prompts[7]!,/Host output schema:.*"receipt"/);assert.match(prompts[7]!,/answerId/);
    await assert.rejects(Reflect.apply(runtime.reasoner,undefined,["source",signal,"untrusted-stage"]),/invalid_model_phase/);
    await assert.rejects(Reflect.apply(runtime.reasoner,undefined,["source",signal]),/invalid_model_phase/);
    await assert.rejects(Reflect.apply(runtime.reasoner,undefined,["source",signal,"constructor"]),/invalid_model_phase/);assert.equal(prompts.length,8);
  }finally{runtime.release?.();}
});

test("local evidence decisions budget a 4k runner, preserve partial usage and never retry a truncated third decision", async t => {
  const selected: UnderstandingRuntime = { kind: "model", modelSettings: {
    provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "synthetic-gemma", apiKey: "",
  } };
  const temporary = await mkdtemp(path.join(os.tmpdir(), "betterme-decision-window-"));
  const service = new CareerTaskService({ ownerId: "synthetic", directory: temporary });
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(async () => { await service.close(); resolve.close(); await rm(temporary, { recursive: true, force: true }); });
  const calls: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: { body?: unknown }) => {
    if (String(url).endsWith("/api/ps")) return Response.json({ models: [{ name: "synthetic-gemma", context_length: 4096 }] });
    assert.equal(String(url), "http://127.0.0.1:11434/api/chat");
    const body = JSON.parse(String(init?.body));
    calls.push(body.options.num_ctx);
    assert.ok(body.options.num_ctx >= 8192);
    assert.ok(body.options.num_predict >= 1024);
    assert.equal(body.truncate, false);
    assert.equal(body.shift, false);
    assert.ok(body.format);
    const grammar = JSON.stringify(body.format);
    assert.doesNotMatch(grammar, /read_file|build_tool|use_tool|read_material/);
    if (calls.length < 3) {
      assert.doesNotMatch(grammar, /ask_user|draft_from_anchor/);
      assert.match(grammar, /read_resume/);
      if (calls.length === 1) assert.match(grammar, /read_job/);
      else assert.doesNotMatch(grammar, /read_job/);
    } else {
      assert.match(grammar, /ask_user/);
      assert.match(grammar, /draft_from_anchor/);
      assert.doesNotMatch(grammar, /read_job|read_resume/);
    }
    return Response.json({ done: true, done_reason: calls.length === 3 ? "length" : "stop",
      message: { content: calls.length === 3 ? '{"kind":"draft_from_anchor","patches":[' :
        JSON.stringify({ kind: "tool", tool: calls.length === 1 ? "read_job" : "read_resume" }) },
      prompt_eval_count: 3462, eval_count: 634 });
  });
  const task = await service.createTask({ workspaceKey: "synthetic", objective: "核对合成岗位", consent: true,
    job: { title: "合成职位", company: "合成企业", description: "软件测试。" },
    resume: { id: "r", name: "合成", sourceFingerprint: "fixed", fields: [
      { id: "f", targetRef: { kind: "profile_headline", locale: "zh" }, originalText: "参与测试。" },
    ] }, runtimeBinding: careerRuntimeBinding(selected), idempotencyKey: "synthetic-decision-length" }, lease);
  await service.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.resume.sourceFingerprint,
    runtimeBinding: task.runtimeBinding, consent: true }, await resolve(selected, lease, task, none), lease);
  let result = await service.readTask(task.id);
  for (let n = 0; n < 300 && result.status === "running"; n++) { await delay(10); result = await service.readTask(task.id); }
  assert.equal(result.error, "model_output_incomplete");
  assert.equal(calls.length, 3);
  const sent = result.events.filter(entry => entry.kind === "model").at(-1)!;
  assert.equal(sent.trace?.context?.budget?.windowTokens, calls[2]);
  const receipt = result.events.find(entry => entry.trace?.resultOf === sent.sequence)!;
  assert.equal(receipt.trace?.inputTokens, 3462);
  assert.equal(receipt.trace?.outputTokens, 634);
  assert.equal(receipt.trace?.outcome, "incomplete");
});

test("local decision grammar follows the model's chosen read order and scopes citations to the mounted sources", async t => {
  const selected: UnderstandingRuntime = { kind: "model", modelSettings: {
    provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "synthetic-gemma", apiKey: "",
  } };
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-decision-scope-"));
  const service = new CareerTaskService({ ownerId: "synthetic", directory });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const task = await service.createTask({ workspaceKey: "synthetic", objective: "请核对两项原始资料，再等我确认。", consent: true,
    job: { title: "合成职位", company: "合成企业", description: "软件测试。" },
    resume: { id: "r", name: "合成", sourceFingerprint: "fixed", fields: [
      { id: "f", targetRef: { kind: "profile_headline", locale: "zh" }, originalText: "参与测试。" },
    ] }, runtimeBinding: careerRuntimeBinding(selected), idempotencyKey: "synthetic-reverse-order" }, lease);
  let calls = 0;
  await service.run(task.id, "start", { expectedRevision: task.revision, sourceFingerprint: task.resume.sourceFingerprint,
    runtimeBinding: task.runtimeBinding, consent: true }, {
    runtimeFingerprint: "synthetic", readLocalChatWindow: async () => 4096,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      calls++;
      const { schema } = careerTaskProtocol(phase, source, contract);
      const readResume = { kind: "tool", tool: "read_resume" };
      const readJob = { kind: "tool", tool: "read_job" };
      const ask = { kind: "ask_user", question: "请确认你负责的范围。", evidenceIds: [] };
      assert.equal(schema.safeParse(readResume).success, calls === 1);
      assert.equal(schema.safeParse(readJob).success, calls <= 2);
      assert.equal(schema.safeParse(ask).success, calls === 3);
      if (calls < 3) return JSON.stringify(calls === 1 ? readResume : readJob);
      const { citableEvidenceIds, fieldManifest } = JSON.parse(prompt.split("\n\n").at(-1)!);
      assert.equal(schema.safeParse({ ...ask, evidenceIds: ["invented"] }).success, false);
      assert.equal(schema.safeParse({ ...ask, evidenceIds: citableEvidenceIds }).success, true);
      const proposal = (anchorEvidenceId: string) => ({ kind: "draft_from_anchor", patches: [{
        anchorEvidenceId, supportingEvidenceIds: [], proposedText: "参与软件测试。", rationale: "核对表述",
      }], unknowns: [] });
      assert.equal(schema.safeParse(proposal("invented")).success, false);
      assert.equal(schema.safeParse(proposal(fieldManifest[0].draftAnchorId)).success, true);
      return JSON.stringify({ ...ask, evidenceIds: citableEvidenceIds });
    },
  }, lease);
  let result = await service.readTask(task.id);
  for (let n = 0; n < 300 && result.status === "running"; n++) { await delay(10); result = await service.readTask(task.id); }
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.usage.modelCalls, 3);
  assert.deepEqual(result.events.filter(entry => entry.kind === "tool_call").map(entry => entry.detail), ["read_resume", "read_job"]);
});

test("local decision errors distinguish exhausted context and incomplete SDK output without persisting provider text", async t => {
  const selected: UnderstandingRuntime = { kind: "model", modelSettings: {
    provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "synthetic-gemma", apiKey: "",
  } };
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(() => resolve.close());
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    sends++;
    if (String(url).endsWith("/api/chat")) {
      return Response.json({ error: "input too long for context window SECRET_MUST_STAY_PRIVATE" }, { status: 400 });
    }
    return Response.json({ id: "local-partial", object: "chat.completion", created: 1, model: "synthetic-gemma",
      choices: [{ index: 0, message: { role: "assistant", content: null }, finish_reason: "length" }],
      usage: { prompt_tokens: 4012, completion_tokens: 84, total_tokens: 4096 } });
  });
  const adapter = await resolve(selected, lease, sample(selected), none);
  const signal = new AbortController().signal;
  await assert.rejects(adapter.reasoner("synthetic", signal, "decision", undefined, undefined,
    { mode: "local_decision_budget", nativeWindow: 8192, replyTokens: 1024 }),
    error => error instanceof Error && error.message === "local_chat_context_limit");
  const partial = await adapter.reasoner("synthetic", signal, "decision");
  assert.deepEqual(partial, { text: "", finishReason: "length" });
  assert.equal(sends, 2);
});

test("a length-limited local project response preserves the original bytes and provider usage in one authorized call", async t => {
  const selected: UnderstandingRuntime = {kind:"model",modelSettings:{provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",model:"synthetic-gemma",apiKey:"fixture"}};
  const fragment = '{"kind":"reply","message":"仓储联调😀 未完成';
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: { body?: unknown }) => {
    if (String(url) === "http://127.0.0.1:11434/api/ps") return Response.json({ models: [] });
    sends++;
    assert.equal(String(url), "http://127.0.0.1:11434/api/chat");
    const sent = JSON.parse(String(init?.body));
    assert.equal(sent.truncate, false);
    assert.equal(sent.shift, false);
    assert.match(JSON.stringify(sent.format), /reply/);
    assert.doesNotMatch(JSON.stringify(sent.format), /read_evidence/);
    return Response.json({ done:true, done_reason:"length", model:"synthetic-gemma", message:{role:"assistant",content:fragment},
      prompt_eval_count:2051, eval_count:2045, prompt_eval_cached_count:512 });
  });
  const meter = new ModelUsageMeter();
  const resolve = createCareerTaskRuntimeResolver({nativeTools:{} as NativeAccountTools,routing:{} as AgentRouting,scan:none,usage:meter});
  const temporary = await mkdtemp(path.join(os.tmpdir(), "betterme-local-project-length-"));
  const service = new CareerTaskService({ownerId:"synthetic",directory:temporary});
  try {
    const task = await service.createTask({kind:"project_understanding",workspaceKey:"synthetic",objective:"核对仓储记录",
      project:{projectKey:"synthetic",label:"仓储",sourceText:"核对联调记录。"},runtimeBinding:careerRuntimeBinding(selected),
      budget:{maxModelCalls:1,maxToolCalls:2,maxActiveMs:60000},consent:true,idempotencyKey:"local-project-length"},lease);
    const runtime = await resolve(selected,lease,task,none);
    await service.run(task.id,"start",{expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true,
      projectTurn:{expectedRevision:task.revision,idempotencyKey:"read-small-project",answer:"",selectedOptionIds:[],consentToSend:true}},runtime,lease);
    let current = await service.readTask(task.id);
    for (let count=0;count<150&&current.status==="running";count++) {
      await delay(10); current = await service.readTask(task.id);
    }
    assert.equal(current.kind, "project_understanding");
    assert.equal(current.status,"paused",current.error);
    assert.equal(current.error,"model_output_incomplete");
    assert.deepEqual(current.partialOutput,{text:fragment,finishReason:"length"});
    assert.equal(current.usage.modelCalls,1);
    assert.equal(sends,1);
    const [usage] = meter.snapshot().models;
    assert.equal(usage?.inputTokens,2051);
    assert.equal(meter.snapshot().telemetry?.[selected.modelSettings.model]?.cachedInputTokens,512);
    assert.equal(usage?.outputTokens,2045);
    assert.equal(current.kind==="project_understanding" && current.project.understanding,undefined);
  } finally { await service.close(); resolve.close(); await rm(temporary,{recursive:true,force:true}); }
});

test("local free chat returns a length-limited structured response to the kernel", async t => {
  const selected: UnderstandingRuntime = {
    kind: "model", modelSettings: { provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "synthetic-gemma", apiKey: "fixture" },
  };
  const fragment = '{"kind":"reply","content":"未完成的图表';
  let sends = 0;
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: { body?: unknown }) => {
    sends++;
    const sent = JSON.parse(String(init?.body));
    assert.equal(sent.response_format.json_schema.name, "agent_free_chat_reply");
    assert.equal(sent.messages[1].content, "生成图表");
    return Response.json({
      id: "synthetic-length", object: "chat.completion", created: 1, model: "synthetic-gemma",
      choices: [{ index: 0, message: { role: "assistant", content: fragment }, finish_reason: "length" }],
    });
  });
  const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  try {
    const runtime = await resolve(selected, lease, sample(selected), none);
    const result = await runtime.reasoner("生成图表", new AbortController().signal, "free_chat");
    assert.deepEqual(result, { text: fragment, finishReason: "length" });
    assert.equal(sends, 1);
  } finally { resolve.close(); }
});
