import assert from "node:assert/strict";
import test,{afterEach,mock} from "node:test";
import {setImmediate as flush, setTimeout as delay} from "node:timers/promises";
import { careerRuntimeBinding, FREE_CHAT_DEFAULT_BUDGET, freeChatAgUiProjection, type FreeChatTask } from "@better-me/agent-contracts";
import {sendAgentChat} from "../src/services/agent-client";
import {createFreeChatTaskClient,FreeChatTaskError,matchesSharedResume} from "../src/services/free-chat-task-client";
import {activatePrincipal,IdentityBoundaryError} from "../src/lib/identity";
import {chatHost,chatOwner} from "./fixtures/free-chat-host";
import { recordProviderObservation } from "../../agent-host/src/tasks/provider-observation.js";
const config={provider:"ollama" as const,model:"synthetic",baseUrl:"http://127.0.0.1:1/v1",apiKey:"SYNTHETIC-NEVER-A-REAL-KEY",temperature:0};
const user={id:"u1",role:"user" as const,content:"只参与测试，不负责上线。"};
const answer=(content="请保留实际职责，缺少结果时先问。")=>JSON.stringify({kind:"reply",content});
afterEach(()=>{mock.restoreAll();activatePrincipal(undefined);});
test("real shared send interface uses only tasks, retains full prose and continues one conversation ledger",async t=>{
  let calls=0;const full="完整回答 "+ "正文。".repeat(3000)+"END\n\n```json\n{\"example\":\"this is prose, not a card\"}\n```";
  const host=await chatHost(t,async prompt=>{
    calls++;
    if(calls===2){
      assert.ok(prompt.includes("继续，仍不补造上线成果。"));
      assert.ok(!prompt.includes("完整回答 "));
      assert.match(prompt,/"omittedOlderAssistantReplies":1/);
    }
    return {text:answer(full),finishReason:"stop"};
  });
  const first=await sendAgentChat({messages:[user],llmConfig:config,workspaceKey:"advisor:synthetic"});
  assert.equal(first.content,full);assert.equal(first.meta?.source,"agent-host");assert.equal(first.meta?.completeness,"complete");assert.equal(first.meta?.taskId,(await host.task()).id);
  const second={id:"u2",role:"user" as const,content:"继续，仍不补造上线成果。"};
  await sendAgentChat({messages:[user,first,second],llmConfig:config,workspaceKey:"advisor:synthetic"});
  assert.equal((await host.task()).usage.modelCalls,2);assert.equal((await host.task()).turn,2);assert.equal(calls,2);
  assert.equal((await host.task()).conversation.messages[1]?.content,full);
  assert.equal(host.requests.filter(r=>r.path==="/api/v1/agent/tasks"&&r.body).length,1);
  assert.ok(host.requests.every(r=>r.path.startsWith("/api/v1/agent/tasks")));
  assert.ok(!JSON.stringify(await host.task()).includes(config.apiKey));
});
test("reply metadata uses the Host-observed effort and does not echo an unsupported picker choice", async t => {
  let observed = false;
  const host = await chatHost(t, async () => {
    const output = { text: answer() };
    if (observed) recordProviderObservation(output, { wallMs: 20, effort: "high" });
    return output;
  });
  const runtime = { kind: "native" as const, runtimeId: "codex", model: "o3", effort: "xhigh" as const };
  const first = await sendAgentChat({ messages: [user], llmConfig: config, runtime });
  assert.equal(first.meta?.effort, undefined);
  assert.equal((await host.task()).reply?.meta?.effort, undefined);
  observed = true;
  const second = await sendAgentChat({
    messages: [user, first, { ...user, id: "u2", content: "继续。" }], llmConfig: config, runtime,
  });
  assert.equal(second.meta?.effort, "high");
  assert.equal((await host.task()).reply?.meta?.effort, "high");
});
test("reconnecting the same input reads its existing result; budget exhaustion never opens a new task",async t=>{
  let calls=0;const host=await chatHost(t,async()=>{calls++;return answer();});
  const first=await sendAgentChat({messages:[user],llmConfig:config,workspaceKey:"resume:synthetic"});
  const saved=await host.task();await host.kernel.budget(saved.id,saved.revision,{...saved.budget,maxModelCalls:1});
  assert.equal((await sendAgentChat({messages:[user],llmConfig:config,workspaceKey:"resume:synthetic"})).id,first.id);assert.equal(calls,1);
  await assert.rejects(sendAgentChat({messages:[user,first,{...user,id:"u2",content:"继续"}],llmConfig:config,workspaceKey:"resume:synthetic"}),e=>e instanceof FreeChatTaskError&&e.code==="model_call_budget");
  assert.equal(calls,1);assert.equal((await host.kernel.listTasks()).length,1);
});
test("old images and long references are exact image parts on both turns, never discarded from history",async t=>{
  const image={name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"},reference="完整引用。".repeat(9000)+"REF-END";let calls=0;
  const host=await chatHost(t,async(prompt,_signal,phase,images)=>{calls++;assert.equal(phase,"free_chat");assert.ok(prompt.includes("REF-END"));assert.equal(images?.[0]?.dataUrl,image.dataUrl);assert.equal(images?.[0]?.messageId,user.id);assert.equal(prompt.includes(image.dataUrl),false);return answer();});
  const withImage={...user,attachments:[image],references:[{type:"resume_text" as const,text:reference,sourceLabel:"合成引用"}]};
  const first=await sendAgentChat({messages:[withImage],llmConfig:config});await sendAgentChat({messages:[withImage,first,{...user,id:"u2"}],llmConfig:config});
  assert.equal(calls,2);assert.equal((await host.task()).conversation.messages[0]?.references?.[0]?.text,reference);
});
test("a provider length limit remains paused with complete raw output and no automatic continuation",async t=>{
  let calls=0;const raw=answer("原始部分。".repeat(2000)+"PARTIAL-END"),host=await chatHost(t,async()=>{calls++;return {text:raw,finishReason:"length"};});
  await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}),e=>e instanceof FreeChatTaskError&&e.code==="model_output_incomplete");
  assert.equal((await host.task()).partialOutput?.text,raw);assert.equal(calls,1);
  await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}));assert.equal(calls,1);
});
test("scope, endpoint and history changes are explicit conflicts, not budget-resetting conversations",async t=>{
  let calls=0;const host=await chatHost(t,async()=>{calls++;return answer();}),context={resumeSummary:{headline:"参与测试"}};
  const first=await sendAgentChat({messages:[user],llmConfig:config,context}),messages=[user,first,{...user,id:"u2"}];
  await assert.rejects(sendAgentChat({messages,llmConfig:config}),e=>e instanceof FreeChatTaskError&&e.code==="conversation_scope_changed");
  await assert.rejects(sendAgentChat({messages,llmConfig:{...config,baseUrl:"http://127.0.0.1:2/v1"},context}),e=>e instanceof FreeChatTaskError&&e.code==="runtime_binding_changed");
  await assert.rejects(sendAgentChat({messages:[{...user,content:"偷偷改早期原文"},first,{...user,id:"u2"}],llmConfig:config,context}),e=>e instanceof FreeChatTaskError&&e.code==="conversation_history_changed");
  assert.equal(calls,1);assert.equal((await host.kernel.listTasks()).length,1);
});
test("allowContextUpdate=true updates shared context in-place on the same conversation task",async t=>{
  let calls=0;const seenContexts:unknown[]=[];
  const host=await chatHost(t,async prompt=>{
    calls++;
    const state=JSON.parse(prompt.split("\n\n").at(-1)!);
    seenContexts.push(state.conversation.context);
    return answer(`turn-${calls}`);
  });
  const first=await sendAgentChat({messages:[user],llmConfig:config});
  assert.equal(seenContexts[0],undefined);
  const upgradedContext={resumeSummary:{headline:"全栈工程师",skills:["React","Node.js"]}};
  const second=await sendAgentChat({
    messages:[user,first,{...user,id:"u2",content:"我已授权共享简历，请继续"}],
    llmConfig:config,
    context:upgradedContext,
    allowContextUpdate:true,
  });
  assert.equal(second.content,"turn-2");
  assert.equal(calls,2);
  assert.equal((await host.kernel.listTasks()).length,1);
  assert.deepEqual(seenContexts[1],upgradedContext);
  assert.equal((await host.task()).conversation.messages.length,4);
});
for (const channel of ["stream", "ag-ui"] as const) {
  test(`an early ${channel} terminal frame wakes one poll and keeps the normal interval until Host commit`, async t => {
    activatePrincipal(chatOwner);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const runtime = { kind: "model" as const, modelSettings: config };
    const now = new Date().toISOString();
    const task: FreeChatTask = {
      kind: "free_chat", id: "ct_" + "a".repeat(32), ownerId: chatOwner.id, workspaceKey: "test",
      rootScopeKey: "test", objective: "Synthetic chat", status: "paused", revision: 1, events: [],
      createdAt: now, updatedAt: now, sourceFingerprint: "synthetic-source", turn: 1,
      conversation: { messages: [user] }, runtimeBinding: careerRuntimeBinding(runtime),
      budget: FREE_CHAT_DEFAULT_BUDGET, usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 },
    };
    const running = { ...task, revision: 2, status: "running" as const };
    const done = { ...task, revision: 3, status: "awaiting_answer" as const };
    let reads = 0;
    const client = createFreeChatTaskClient({ fetch: async url => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/resume")) return Response.json({ task: running });
      if (path.endsWith("/" + channel)) {
        const frame = channel === "ag-ui" ? { type: "STATE_SNAPSHOT", snapshot: freeChatAgUiProjection(done) }
          : { type: "error", seq: 1, timestamp: now, taskId: task.id, code: "early", message: "Synthetic stop" };
        return new Response("data: " + JSON.stringify(frame) + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      assert.ok(path.endsWith("/" + task.id));
      return Response.json({ task: ++reads === 1 ? running : done });
    } });
    const result = client.resume({ task, runtime, rootScopeKey: "test",
      ...(channel === "ag-ui" ? { onAgUiState: () => {} } : { onExecutionEvent: () => {} }) });
    await flush();
    assert.equal(reads, 1, "the terminal frame triggers exactly one immediate read");
    t.mock.timers.tick(399);
    await flush();
    assert.equal(reads, 1, "a still-running snapshot must not rearm the same wakeup");
    t.mock.timers.tick(1);
    assert.equal((await result).status, "awaiting_answer");
    assert.equal(reads, 2);
  });
}

test("saved turns require the same resume facts, while a new month does not revoke a current job", () => {
  const saved = {
    resumeSummary: { recentExperience: "参与测试" },
    resumeEditContext: {
      locale: "zh" as const, profile: { skills: ["SQL"] },
      experiences: [{ id: "proj", type: "work" as const, title: "测试", organization: "合成项目", start: "2026-07", end: null,
        tenureMonths: 6, ownership: "team-slice" as const, claims: [{
          targetRef: { kind: "claim_text" as const, locale: "zh" as const, experienceId: "proj", claimId: "test" },
          text: "参与测试", kind: "action", tags: [], metricConfirmed: false,
        }] }],
      diagnostics: { referenceDate: "2026-12-11", hasPhotoVisible: false, headerAntiPatterns: [], timelineSignals: ["短期"],
        onsiteStigmaSignals: [], educationSignals: [], portfolioAssets: [], candidateConstraints: ["远程"] },
    },
  };
  const current = structuredClone(saved);
  current.resumeEditContext.diagnostics.referenceDate = "2027-01-03";
  current.resumeEditContext.experiences[0].tenureMonths = 7;
  current.resumeEditContext.diagnostics.timelineSignals = [];
  assert.equal(matchesSharedResume(saved, current), true);
  assert.equal(matchesSharedResume({ resumeSummary: saved.resumeSummary }, current), true);
  assert.equal(matchesSharedResume(saved, undefined), false);
  assert.equal(matchesSharedResume(saved, { resumeSummary: saved.resumeSummary }), false);
  current.resumeEditContext.experiences[0].claims[0].metricConfirmed = true;
  assert.equal(matchesSharedResume(saved, current), false);
  current.resumeEditContext.experiences[0].claims[0].metricConfirmed = false;
  current.resumeEditContext.diagnostics.candidateConstraints = ["上海"];
  assert.equal(matchesSharedResume(saved, current), false);
  current.resumeEditContext.diagnostics.candidateConstraints = ["远程"];
  current.resumeEditContext.experiences[0].claims[0].text = "负责部署";
  assert.equal(matchesSharedResume(saved, current), false);
});

test("a legacy context overflow suggests the same saved task only for matching input and authorized history", async () => {
  activatePrincipal(chatOwner);
  const runtime = { kind: "model" as const, modelSettings: config };
  const taskId = "ct_" + "b".repeat(32);
  const now = new Date().toISOString();
  const context = { resumeEditContext: { locale: "zh" as const, profile: { skills: ["SQL"] }, experiences: [] } };
  const task: FreeChatTask = {
    kind: "free_chat", id: taskId, ownerId: chatOwner.id, workspaceKey: "test",
    rootScopeKey: "test", objective: "Synthetic chat", status: "failed", error: "local_chat_context_limit", revision: 3, events: [],
    createdAt: now, updatedAt: now, sourceFingerprint: "synthetic-source", turn: 1,
    conversation: { messages: [user], context }, runtimeBinding: careerRuntimeBinding(runtime),
    budget: FREE_CHAT_DEFAULT_BUDGET, usage: { modelCalls: 1, toolCalls: 0, activeMs: 1 },
  };
  const writes: string[] = [];
  const client = createFreeChatTaskClient({ fetch: async (url, init) => {
    if (init?.body) writes.push(String(url));
    return Response.json({ tasks: [task] });
  } });
  const input = { runtime, workspaceKey: "test", rootScopeKey: "test", context };
  const restored = { ...user, id: "restored" };
  const isOriginal = (err: unknown) => err instanceof FreeChatTaskError && err.code === "local_chat_context_limit" && err.taskId === taskId;
  await assert.rejects(client.send({ ...input, messages: [restored] }), isOriginal);
  const first = { ...user, id: "first" };
  const reply = { id: "reply", role: "assistant" as const, content: "继续", meta: {
    taskId, model: "synthetic", provider: "ollama" as const, providerLabel: "Ollama", source: "agent-host" as const,
    status: "ready" as const, observedAt: now,
  } };
  task.turn = 2;
  task.conversation.messages = [first, reply, user];
  const messages = [first, reply, restored];
  await assert.rejects(client.send({ ...input, messages }), isOriginal);
  await assert.rejects(client.send({ ...input, messages: [first, reply, { ...restored, content: "换个问题" }] }),
    error => error instanceof FreeChatTaskError && error.code === "conversation_history_changed");
  await assert.rejects(client.send({ ...input, messages, context: undefined }),
    error => error instanceof FreeChatTaskError && error.code === "conversation_scope_changed");
  assert.deepEqual(writes, [], "a restored draft does not replay or create a task until explicit resume");
});

test("observer cancellation does not cancel execution; explicit pause fences late output",async t=>{
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>(),controller=new AbortController();
  const host=await chatHost(t,async()=>{entered.resolve();return finish.promise;}),client=createFreeChatTaskClient({fetch:host.fetch,pollMs:1});
  const pending=client.send({messages:[user],workspaceKey:"synthetic",runtime:{kind:"model",modelSettings:config},signal:controller.signal});
  await entered.promise;controller.abort();await assert.rejects(pending);assert.equal((await host.task()).status,"running");
  await client.pause((await host.task()).id);finish.resolve(answer("迟到答案"));await delay(10);
  assert.equal((await host.task()).status,"paused");assert.equal((await host.task()).reply,undefined);assert.equal((await host.task()).usage.modelCalls,1);
});
test("unavailable, malformed or foreign task responses never trigger a browser provider",async t=>{
  activatePrincipal(chatOwner);let calls=0;
  t.mock.method(globalThis,"fetch",async (url:Parameters<typeof fetch>[0])=>{calls++;assert.match(String(url),/\/api\/v1\/agent\/tasks$/);throw new TypeError("Failed to fetch");});
  await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}),e=>e instanceof FreeChatTaskError&&e.code==="outcome_unknown");assert.equal(calls,1);
  t.mock.method(globalThis,"fetch",async()=>Response.json({reply:null}));
  await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}),e=>e instanceof FreeChatTaskError&&e.code==="invalid_response");
  t.mock.method(globalThis,"fetch",async()=>Response.json({tasks:[{kind:"resume_tailor",ownerId:"22222222-2222-4222-8222-222222222222"}]}));
  await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}),IdentityBoundaryError);
  activatePrincipal(undefined);const before=calls;await assert.rejects(sendAgentChat({messages:[user],llmConfig:config}),e=>e instanceof FreeChatTaskError&&e.code==="identity_required");assert.equal(calls,before);
});
test("a late response cannot be adopted after switching the account",async t=>{
  activatePrincipal(chatOwner);const started=Promise.withResolvers<void>(),response=Promise.withResolvers<Response>();
  t.mock.method(globalThis,"fetch",async()=>{started.resolve();return response.promise;});
  const pending=sendAgentChat({messages:[user],llmConfig:config});await started.promise;activatePrincipal({...chatOwner,id:"22222222-2222-4222-8222-222222222222"});response.resolve(Response.json({tasks:[]}));
  await assert.rejects(pending,IdentityBoundaryError);
});

test("replaying a custom request cannot switch strategy cards under the same message ID", async t => {
  const plan = (value: string) => ({
    type: "strategy_briefing", title: "职业方案", executiveSummary: "按目标准备。",
    anchors: [{ label: "方向", value, detail: "按优先级执行" }],
  });
  let calls = 0;
  const opening = { ...user, content: "请对比前端与平台两个方向。" };
  const host = await chatHost(t, async prompt => {
    calls++;
    if (calls === 1) return JSON.stringify({ kind: "reply", content: "两套方案。", actions: [plan("前端研发"), plan("平台研发")] });
    assert.match(prompt, /平台研发/);
    assert.doesNotMatch(prompt, /前端研发/);
    assert.match(prompt, /Summarize this plan in English/);
    return answer("Platform engineering is the primary focus.");
  });
  const first = await sendAgentChat({ messages: [opening], llmConfig: config });
  const request = {
    id: "custom-request", role: "user" as const, content: "Summarize this plan in English.",
    interviewBriefing: { messageId: first.id, actionIndex: 1 },
  };
  const messages = [opening, first, request];
  const delivered = await sendAgentChat({ messages, llmConfig: config });
  assert.deepEqual((await host.task()).conversation.messages.at(-2)?.interviewBriefing, request.interviewBriefing);
  assert.equal((await sendAgentChat({ messages, llmConfig: config })).id, delivered.id);
  const changed = { ...request, interviewBriefing: { messageId: first.id, actionIndex: 0 } };
  await assert.rejects(sendAgentChat({ messages: [opening, first, changed], llmConfig: config }),
    error => error instanceof FreeChatTaskError && error.code === "conversation_history_changed");
  assert.equal(calls, 2);
});
