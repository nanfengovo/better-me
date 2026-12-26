import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { AgentChatContextSchema, CAREER_TASK_DEFAULT_BUDGET, CareerTaskBudgetSchema, FREE_CHAT_DEFAULT_BUDGET, careerRuntimeBinding, FreeChatTaskCreateSchema, FreeChatTaskSchema, getTaskKindPlugin, VisualArtifactCardSchema, type FreeChatTask, type FreeChatTaskCreate } from "@better-me/agent-contracts";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { normalizeOverEscapedMarkdown } from "../src/kernel/free-chat.js";
import {
  A2UI_BASIC, A2UI_CAPABILITIES, compileLocalChatContext, LOCAL_CHAT_REPLY_RESERVE,
} from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { DeliveryGap, readDeliveryDraft, readDeliveryPlan, verifyDelivery } from "../src/kernel/chat-delivery.js";
import { readPrivateJson } from "../src/identity/private-json.js";

/** Telemetry stays content-free. Owner-visible digests are checked separately. */
const telemetry = (trace: unknown) => { const { digest: _d, memory: _m, compaction: _c, ...rest } = (trace ?? {}) as Record<string, unknown>; return rest; };
const digestSecrets = /apiKey|sourceFingerprint|providerObservation|providerCallOrdinal|Authorization|Bearer /u;


const access={session:"synthetic-chat-session",valid:async()=>true};
const binding=careerRuntimeBinding({kind:"native",runtimeId:"codex"});
const input=(key="synthetic-free-chat-1"):FreeChatTaskCreate=>({kind:"free_chat",workspaceKey:"synthetic-conversation",objective:"讨论职业方向，不写入简历。",runtimeBinding:binding,consent:true,idempotencyKey:key,
  conversation:{messages:[{id:"user-1",role:"user",content:"我只参与缓存测试，不负责上线。请帮我梳理如何表达。"}]}});
const command=(task:FreeChatTask)=>({expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,runtimeBinding:task.runtimeBinding,consent:true as const});
async function read(kernel:AgentTaskKernel,id:string){return FreeChatTaskSchema.parse(await kernel.readTask(id));}
async function settled(kernel:AgentTaskKernel,id:string){for(let i=0;i<300;i++){const task=await read(kernel,id);if(task.status!=="running")return task;await delay(5);}throw Error("synthetic chat did not settle");}
const reply=(content="先保留参与测试的职责，缺少结果时先补充可观察行为。")=>JSON.stringify({kind:"reply",content});

test("free_chat is a native kernel task with no invented JD/resume or implicit tool grant",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-contract-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    const data=input(),task=await kernel.createTask(data,access);
    assert.equal(task.kind,"free_chat");assert.equal(task.status,"ready");assert.equal(task.usage.modelCalls,0);
    assert.ok(!("job" in task));assert.ok(!("resume" in task));assert.ok(!("directories" in task));
    assert.equal((await kernel.createTask(data,access)).id,task.id);assert.deepEqual(await kernel.list(),[]);
    assert.equal((await kernel.listTasks())[0]!.id,task.id);
    await assert.rejects(kernel.createTask({...data,objective:"different"},access),/idempotency_conflict/);
    assert.equal(FreeChatTaskCreateSchema.safeParse({...data,directories:[{path:"/not-authorized",label:"invalid"}]}).success,false);
    const original=structuredClone(data);const withImage=structuredClone(data);withImage.conversation.messages[0]!.attachments=[{name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"}];
    assert.equal(FreeChatTaskCreateSchema.safeParse(withImage).success,true,"image transport is represented without dropping bytes");
    withImage.conversation.messages[0]!.attachments![0]!.mimeType="image/jpeg";
    assert.equal(FreeChatTaskCreateSchema.safeParse(withImage).success,false,"mismatched declared MIME is rejected");assert.deepEqual(data,original);
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

const historicalRequest = "请按这套方案，直接写出我的 4 段核心面试中英双语逐字稿（含 2 分钟自我介绍、核心架构项目、求职动机与反问清单）。";

test("delivery: a promise and a placeholder defense card cannot finish a turn", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-placeholder-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("incomplete-scripts");
  data.conversation.messages[0]!.content = historicalRequest;
  const task = await kernel.createTask(data, access);
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "synthetic-runtime", reasoner: async () => JSON.stringify({
      kind: "reply", content: "好的，我将为您准备核心面试中英双语逐字稿。",
      actions: [{ type: "interview_defense", gapItem: "prepare_interview_scripts", strategy: "Focus on platform engineering.", sampleAnswer: "（待生成）" }],
    }),
  }, access);
  const finished = await settled(kernel, task.id);
  assert.equal(finished.reply, undefined);
  assert.equal(finished.error, "decision_repair_exhausted");
  assert.equal(finished.usage.modelCalls, 3);
  assert.equal(finished.usage.toolCalls, 0);
});

const strategyCard = (value: string) => ({
  type: "strategy_briefing" as const, title: "方案", executiveSummary: "按方向准备面试",
  anchors: [{ label: "方向", value, detail: "与面试官讨论服务边界" }],
  phases: [], bilingualScripts: [], resumeRefactor: [], riskChecklist: [], pathMatrix: [],
});
const planning = { operation: "直接交付", question: "", skills: [], action: "text" };
const reviewed = (...evidence: [number, string][]) => ({
  outcome: "delivered", omissions: [], checks: evidence.map(([n, quote]) => ({ met: true, itemNos: [n], quote })),
});
const draft = (items: string[]) => ({ items: items.map(body => ({ title: "", content: { body } })) });

const intent = { ...planning, count: 0, languages: [], layout: "without_headings", topics: [], criteria: [] };

test("a confirmed A2UI answer uses the last model call for the reply without another intent request", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-a2ui-budget-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("a2ui-budget");
  data.budget = { maxModelCalls: 3, maxToolCalls: 1, maxActiveMs: 60000 };
  data.conversation.messages[0]!.content = "请给我一张 A2UI 交互卡片确认下一步。";
  const surfaceId = "form";
  const version = "1.0";
  const card = { type: "a2ui", messages: [{ version, createSurface: {
    surfaceId, catalogId: A2UI_BASIC, components: [
      { id: "root", component: "Button", child: "label", action: { event: { name: "confirm" } } },
      { id: "label", component: "Text", text: "确认" },
    ],
  } }] };
  const stages: string[] = [];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-a2ui-budget", supportsChatPlanning: true,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      const protocol = careerTaskProtocol(phase, source, contract);
      stages.push(protocol.name);
      if (protocol.name === "chat_intent") return JSON.stringify({ ...intent, operation: "对话交互", action: "a2ui" });
      if (stages.length === 2) return JSON.stringify({ kind: "reply", content: "确认下一步", actions: [card] });
      assert.match(prompt, /"sourceComponentId":"root"/);
      return reply("已确认。");
    },
  };
  const task = await kernel.createTask(data, access);
  await kernel.run(task.id, "start", command(task), runtime, access);
  const waiting = await settled(kernel, task.id);
  assert.equal(waiting.status, "awaiting_answer", waiting.error);
  assert.ok(waiting.reply?.actions?.[0]?.type === "a2ui");
  assert.deepEqual(stages, ["chat_intent", "agent_free_chat_reply"]);
  await kernel.run(task.id, "answer", { ...command(waiting), message: {
    id: "confirm-next", role: "user", content: "A2UI", a2ui: {
      replyId: waiting.reply.id, actionIndex: 0, a2uiRendererCapabilities: A2UI_CAPABILITIES,
      messages: [{ version, action: {
        surfaceId, name: "confirm", sourceComponentId: "root", context: {}, timestamp: "2026-12-12T00:00:00Z",
      } }],
    },
  } }, runtime, access);
  const finished = await settled(kernel, task.id);
  assert.deepEqual(stages, ["chat_intent", "agent_free_chat_reply", "agent_free_chat_reply"]);
  assert.equal(finished.status, "awaiting_answer", finished.error);
  assert.equal(finished.reply?.content, "已确认。");
  assert.equal(finished.usage.modelCalls, 3);
  assert.equal(finished.usage.toolCalls, 0);
});

test("a personal skills chart waits for a usable authorized resume and delivers after sharing", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-personal-chart-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("personal-chart-consent");
  const request = "你会画图吗，给我画一个个人技能图";
  data.conversation.messages[0]!.content = request;
  const mistakenPlan = { ...intent, operation: "对话交互", action: "clarification_bundle",
    question: "可以共享当前简历吗？", criteria: ["交付技能图", "按授权经历计数"] };
  const blockedWire = { kind: "reply", content: "需要简历。", actions: [{
    type: "resume_share_request", title: "共享简历", reason: "缺少经历", continuePrompt: request,
  }] };
  const chart = { kind: "bar", metric: "resume_evidence_count",
    axes: [{ label: "数据校验", evidenceIds: ["r1"] }] };
  const stages: string[] = [];
  let authorized = false;
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-personal-chart", supportsChatPlanning: true,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      const stage = careerTaskProtocol(phase, source, contract).name;
      stages.push(stage);
      if (stage === "chat_delivery_draft") {
        assert.ok(authorized);
        assert.match(prompt, /"id":"r1"/);
        return JSON.stringify({ type: "visual_artifact", title: "个人技能图", chart });
      }
      if (stage === "chat_delivery_review") {
        assert.deepEqual(JSON.parse(prompt.split("\n\n").at(-1)!).visualArtifact?.chart, chart);
        return JSON.stringify(reviewed([2, "个人技能图"], [1, "数据校验"]));
      }
      return JSON.stringify(stages.length > 1 && !authorized ? blockedWire : mistakenPlan);
    },
  };
  const task = await kernel.createTask(data, access);
  await kernel.run(task.id, "start", command(task), runtime, access);
  const waiting = await settled(kernel, task.id);
  assert.equal(waiting.status, "awaiting_answer", waiting.error);
  const consent = waiting.reply?.actions?.[0];
  assert.ok(consent?.type === "resume_share_request");
  assert.equal(consent.continuePrompt, request);
  assert.equal(waiting.usage.modelCalls, 0);
  assert.equal(waiting.conversation.context, undefined);

  const emptyResume = AgentChatContextSchema.parse({ resumeEditContext: {
    locale: "zh", profile: { headline: { targetRef: { kind: "profile_headline", locale: "zh" }, text: "测试工程师" },
      skills: ["QA"] }, experiences: [],
  } });
  await kernel.run(task.id, "answer", { ...command(waiting), contextUpdate: emptyResume,
    message: { id: "shared-empty", role: "user", content: request } }, runtime, access);
  const empty = await settled(kernel, task.id);
  assert.equal(empty.status, "awaiting_answer", empty.error);
  assert.equal(empty.reply?.actions?.[0]?.type, "clarification_bundle");
  assert.match(empty.reply?.content ?? "", /没有可引用的经历/);
  assert.equal(empty.usage.modelCalls, 0);

  const context = AgentChatContextSchema.parse({ resumeEditContext: {
    ...emptyResume.resumeEditContext!,
    experiences: [{ id: "example", type: "work", organization: "示例团队", title: "测试工程师",
      claims: [{ targetRef: { kind: "claim_text", experienceId: "example", claimId: "c1", locale: "zh" },
        kind: "action", text: "测试订单的数据校验", tags: [] }],
    }],
  } });
  authorized = true;
  await kernel.run(task.id, "answer", { ...command(empty), contextUpdate: context,
    message: { id: "shared-with-evidence", role: "user", content: request } }, runtime, access);
  const delivered = await settled(kernel, task.id);
  assert.equal(delivered.status, "awaiting_answer", delivered.error);
  const artifact = delivered.reply?.actions?.[0];
  assert.ok(artifact?.type === "visual_artifact");
  assert.deepEqual(artifact.chart, chart);
  assert.deepEqual(artifact.evidence?.map(item => item.text), ["测试订单的数据校验"]);
  assert.equal(delivered.usage.modelCalls, 3);
  assert.equal(stages.length, 3);
  assert.equal((await kernel.listTasks()).length, 1);
});

test("a verified missing source can interrupt a model-planned clarification without a retry", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-share-instead-of-retry-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("planned-clarification-needs-source");
  const request = "把我做过的项目按职责整理出来";
  data.conversation.messages[0]!.content = request;
  const responses = [
    { ...intent, operation: "对话交互", action: "clarification_bundle", question: "愿意共享简历吗？" },
    { kind: "reply", content: "需要简历。", actions: [{
      type: "resume_share_request", title: "共享简历", reason: "当前缺少原始材料", continuePrompt: "替换成另一条请求",
    }] },
  ];
  const task = await kernel.createTask(data, access);
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "synthetic-plan-missing-source", supportsChatPlanning: true,
    reasoner: async () => JSON.stringify(responses.shift() ?? {}),
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  const card = result.reply?.actions?.[0];
  assert.ok(card?.type === "resume_share_request");
  assert.equal(card.continuePrompt, request);
  assert.equal(result.usage.modelCalls, 2);
  assert.equal(result.events.some(event => event.chatActivity?.stage === "retry"), false);
});

test("a planned skills chart is reviewed as a chart with bound evidence", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-chart-review-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("planned-skills-chart");
  data.conversation.messages[0]!.content = "请用当前简历画个人技能图，每项要有经历依据。";
  data.conversation.context = { resumeEditContext: {
    locale: "zh", profile: { skills: [] }, experiences: [{
      id: "example", type: "work", organization: "示例团队", title: "开发",
      claims: ["排查接口超时", "修复数据校验"].map((text, index) => ({
        targetRef: { kind: "claim_text", experienceId: "example", claimId: `c${index}`, locale: "zh" },
        kind: "action", text, tags: [],
      })),
    }],
  } };
  const chart = { kind: "bar", metric: "resume_evidence_count", axes: [
    { label: "接口排查", evidenceIds: ["r1"] }, { label: "数据校验", evidenceIds: ["r2"] },
  ] };
  const task = await kernel.createTask(data, access);
  const stages: string[] = [];
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "synthetic-chart", supportsChatPlanning: true,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      const stage = careerTaskProtocol(phase, source, contract).name;
      stages.push(stage);
      if (stage === "chat_delivery_draft") return JSON.stringify({ type: "visual_artifact", title: "技能图", chart });
      if (stage === "chat_delivery_review") {
        const reviewInput = JSON.parse(prompt.split("\n\n").at(-1)!);
        if (JSON.stringify(reviewInput.visualArtifact?.chart) !== JSON.stringify(chart)) {
          return JSON.stringify({ outcome: "partial", checks: [
            { met: false, quote: "", gap: "只收到轴标签，无法看到图表" },
            { met: false, quote: "", gap: "缺少轴与来源的对应关系" },
          ] });
        }
        return JSON.stringify(reviewed([1, "接口排查"], [2, "数据校验"]));
      }
      return JSON.stringify({ ...intent, action: "visual_artifact", count: 1, criteria: ["个人技能图", "每项有经历依据"] });
    },
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.usage.modelCalls, 3);
  assert.equal(stages.filter(stage => stage === "chat_delivery_review").length, 1);
  const delivered = result.reply?.actions?.[0];
  assert.ok(delivered?.type === "visual_artifact");
  assert.deepEqual(delivered.chart, chart);
  assert.deepEqual(delivered.evidence?.map(item => item.text), ["排查接口超时", "修复数据校验"]);
});

test("persistent delivery gaps stop the same turn across Host restart and resume", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-replan-limit-"));
  let kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("delivery-gap-across-resume");
  data.conversation.messages[0]!.content = "写一条可直接发送的会议通知。";
  const task = await kernel.createTask(data, access);
  const plan = { ...intent, count: 1, criteria: ["有会议地点"] };
  const response = draft(["会议将于周三举行。"]);
  const gap = (reason: string) => ({ outcome: "partial", checks: [{ met: false, quote: "", gap: reason }] });
  const responses = [JSON.stringify(plan), JSON.stringify(response), JSON.stringify(gap("没写地点")),
    { text: "{", finishReason: "length" }, JSON.stringify(plan), JSON.stringify(response),
    JSON.stringify(gap("仍无法找到会议地点"))];
  let calls = 0;
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-persistent-gap", supportsChatPlanning: true,
    reasoner: async () => {
      const next = responses[calls++];
      assert.ok(next, "a third full attempt must not contact the model");
      return next;
    },
  };
  await kernel.run(task.id, "start", command(task), runtime, access);
  const paused = await settled(kernel, task.id);
  assert.equal(paused.error, "model_output_incomplete");
  await kernel.close();
  kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  await kernel.run(paused.id, "resume", command(paused), runtime, access);
  const stopped = await settled(kernel, task.id);
  assert.equal(stopped.error, "chat_delivery_retry_exhausted");
  assert.equal(stopped.status, "failed");
  assert.equal(stopped.reply, undefined);
  assert.equal(calls, 7);
  await assert.rejects(kernel.run(stopped.id, "resume", command(stopped), runtime, access), /chat_delivery_retry_exhausted/);
  assert.equal(calls, 7);
  responses.push(JSON.stringify(plan), JSON.stringify(draft(["周三在示例会议室开会。"])),
    JSON.stringify(reviewed([1, "示例会议室"])));
  await kernel.run(stopped.id, "answer", {
    ...command(stopped), message: { id: "updated-request", role: "user", content: "会议在示例会议室。请补上地点。" },
  }, runtime, access);
  const continued = await settled(kernel, stopped.id);
  assert.equal(continued.status, "awaiting_answer", continued.error);
  assert.equal(continued.reply?.content, "周三在示例会议室开会。");
  assert.equal(continued.turn, stopped.turn + 1);
  assert.equal(continued.usage.modelCalls, 10);
  assert.equal((await kernel.listTasks()).length, 1);
});

test("the active planner can select guidance before drafting, then request missing input after review", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-loop-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("loop-reconsider");
  data.conversation.messages[0]!.content = "用调查数据写一段结论。";
  const task = await kernel.createTask(data, access);
  const responses = [
    { ...intent, criteria: ["结论有来源"], skills: ["grill-me"] },
    draft(["我将分析调查数据。"]),
    { outcome: "needs_input", checks: [{ met: false, quote: "", gap: "缺少调查数据" }], omissions: [] },
    { ...intent, operation: "索取缺失原始资料", question: "请提供调查数据。" },
  ];
  const prompts: string[] = [];
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "isolated-plan", supportsChatPlanning: true,
    reasoner: async prompt => { prompts.push(prompt); return JSON.stringify(responses.shift()); },
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.usage.modelCalls, 4);
  assert.equal(result.usage.toolCalls, 0);
  assert.match(prompts[0]!, /skillCatalog.*grill-me.*ag-ui/s);
  assert.match(prompts[1]!, /Identify the choices/);
  assert.doesNotMatch(prompts[1]!, /Use actions for interaction/);
  assert.match(prompts[3]!, /缺少调查数据/);
  assert.deepEqual(result.reply?.meta?.runTrace?.activity?.flatMap(step => step.assessment ?? []), ["replan", "needs_input"]);
  const card = result.reply?.actions?.[0];
  assert.ok(card?.type === "clarification_bundle");
  assert.equal(card.questions[0]?.prompt, "请提供调查数据。");
  assert.doesNotMatch(result.reply!.content, /我将分析/);
});

test("a requested action needs shared source fields and an actual reviewed card after explicit consent", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-card-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("loop-card");
  const request = { id: "request", role: "user" as const, content: "按当前原文给我可审阅的改写方案。",
    requestedAction: "resume_refactor_plan" as const };
  data.conversation.messages = [request];
  const task = await kernel.createTask(data, access);
  const targetRef = { kind: "claim_text" as const, experienceId: "e", claimId: "c", locale: "zh" as const };
  const original = "在测试环境排查接口超时";
  const edit = "排查测试环境中的接口超时问题。";
  const context = AgentChatContextSchema.parse({ resumeEditContext: {
    locale: "zh", profile: { skills: [] }, experiences: [{
      id: "e", type: "work", organization: "合成机构", title: "合成岗位",
      claims: [{ targetRef, kind: "action", text: original, tags: [] }],
    }],
  } });
  const block = { id: "change", sectionLabel: "问题排查", proposedZh: edit, rationale: "明确环境" };
  const card = { type: "resume_refactor_plan", title: "可审阅改写", modules: [block] };
  const responses = [
    { ...intent, skills: ["phone-job-search"] },
    { ...intent, criteria: ["给出具体改写"] },
    card,
    { ...card, modules: [{ ...block, targetRef }] },
    reviewed([2, edit]),
  ];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "isolated-card", supportsChatPlanning: true,
    reasoner: async () => JSON.stringify(responses.shift()),
  };
  await kernel.run(task.id, "start", command(task), runtime, access);
  const waiting = await settled(kernel, task.id);
  assert.equal(waiting.usage.modelCalls, 1);
  assert.equal(waiting.conversation.context, undefined);
  assert.equal(waiting.reply?.meta?.runTrace?.activity?.at(-1)?.assessment, "needs_input");
  assert.equal(waiting.events.some(e => e.chatActivity?.stage === "skills"), false);
  const ask = waiting.reply?.actions?.[0];
  assert.ok(ask?.type === "resume_share_request");
  assert.equal(ask.continuePrompt, request.content);
  await kernel.run(task.id, "answer", { ...command(waiting), contextUpdate: context,
    message: { ...request, id: "granted" } }, runtime, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.usage.modelCalls, 5);
  assert.equal(result.usage.toolCalls, 0);
  assert.ok(result.events.some(e => e.detail.includes("unverified_delivery_evidence")));
  const action = result.reply?.actions?.[0];
  assert.ok(action?.type === "resume_refactor_plan");
  assert.equal(action.modules[0]?.originalText, original);
  assert.equal(action.modules[0]?.proposedZh, edit);
  assert.equal(result.reply?.meta?.runTrace?.activity?.at(-1)?.assessment, "verified");
});

test("an unplanned source-backed card cannot evade the same input gate through a conversational reply", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-unauthorized-card-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const task = await kernel.createTask(input("unplanned-card"), access);
  const responses = [
    { ...intent, operation: "对话交互" },
    { kind: "reply", content: "我已改好。", actions: [{
      type: "resume_proposal", targetSection: "标题", proposedText: "无来源内容", rationale: "测试",
    }] },
  ];
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "isolated-card", supportsChatPlanning: true,
    reasoner: async () => JSON.stringify(responses.shift()),
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.reply?.actions?.[0]?.type, "resume_share_request");
  assert.doesNotMatch(result.reply!.content, /我已改好/);
});

test("a missed requirement can change the plan using a quote from the current request", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-correction-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("loop-amend-plan");
  data.conversation.messages[0]!.content = "请给出两条会议通知，分别给研发组和测试组。";
  const created = await kernel.createTask(data, access);
  const responses = [
    { ...intent, count: 1, criteria: ["通知研发组"] },
    draft(["研发组请参会。"]),
    { ...reviewed([1, "研发组"]), outcome: "partial", omissions: [{ requirement: "分别给研发组和测试组", gap: "还缺测试组通知" }] },
    { ...intent, count: 2, correctionQuote: "两条会议通知", criteria: ["研发组", "测试组"] },
    draft(["研发组请参会。", "测试组请参会。"]),
    reviewed([1, "研发组"], [2, "测试组"]),
  ];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "isolated-correction", supportsChatPlanning: true,
    reasoner: async () => JSON.stringify(responses.shift()),
  };
  await kernel.run(created.id, "start", command(created), runtime, access);
  const pending = await settled(kernel, created.id);
  assert.equal(pending.error, "decision_repair_exhausted");
  assert.equal(pending.usage.modelCalls, 5);
  assert.equal(responses.length, 1, "final review requires explicit resume");
  assert.equal(pending.reply, undefined);
  await kernel.run(created.id, "resume", command(pending), runtime, access);
  const result = await settled(kernel, created.id);
  assert.equal(result.turn, pending.turn);
  assert.equal(result.reply?.content, "研发组请参会。\n\n测试组请参会。");
  assert.equal(result.usage.modelCalls, 6);
  assert.equal(result.reply?.meta?.runTrace?.activity?.at(-1)?.criteriaCount, 2);
});

test("a plain promise cannot bypass a count observed before loading a skill", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-count-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("loop-count");
  data.conversation.messages[0]!.content = "给我两条学习建议。";
  const task = await kernel.createTask(data, access);
  const responses = [
    { ...intent, operation: "对话交互", count: 2, criteria: ["两条建议"], skills: ["grill-me"] },
    { kind: "reply", content: "我会准备两条建议。" },
    draft(["先自测。", "再复盘。"]),
    reviewed([1, "先自测。"]),
  ];
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "isolated-count", supportsChatPlanning: true,
    reasoner: async () => JSON.stringify(responses.shift()),
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.reply?.content, "先自测。\n\n再复盘。");
  assert.equal(result.usage.modelCalls, 4);
});

test("delivery: a repair can only replace the rejected parts of a named deliverable", () => {
  const plan = readDeliveryPlan({
    kind: "plan_delivery", count: 2, layout: "with_headings", languages: ["zh", "en"],
    topics: [{ title: "会议时间", form: "text" }, { title: "确认出席", form: "question" }],
    criteria: ["周三开会", "请对方回复是否出席"],
  })!;
  const original = {
    "1. 会议时间": { zh: "周三开会。", en: "We meet on Wednesday." },
    "2. 确认出席": { zh: "我将会询问是否出席。", en: "I will ask about attendance." },
  };
  let gap: DeliveryGap | undefined;
  try { readDeliveryDraft(plan, original); }
  catch (error) { if (error instanceof DeliveryGap) gap = error; else throw error; }
  assert.deepEqual(gap?.partial?.revise, [1]);
  assert.ok(gap?.partial);
  const fixed = { "2. 确认出席": { zh: "你能来吗？", en: "Can you make it?" } };
  assert.throws(() => readDeliveryDraft(plan, { ...original, ...fixed }, gap.partial), /invalid_delivery_draft/);
  const items = readDeliveryDraft(plan, fixed, gap.partial);
  const text = verifyDelivery({ plan, items }, reviewed([1, "周三开会。"], [2, "你能来吗？"]));
  assert.match(text, /周三开会。.*Can you make it\?/s);
  assert.doesNotMatch(text, /将会询问/);
});

test("delivery: the Host preserves the original constraints even if planning omits the summary", () => {
  const plan = readDeliveryPlan({
    kind: "plan_delivery", count: 2, layout: "one_per_line", languages: ["zh"], criteria: [],
    topics: [{ title: "保存", form: "text" }, { title: "恢复", form: "text" }],
  })!;
  assert.equal(plan.criteria.length, 1);
  const items = readDeliveryDraft(plan, {
    "1. 保存": { zh: "导出副本，\n确认校验值。" },
    "2. 恢复": { zh: "把副本恢复到测试环境。" },
  });
  assert.equal(verifyDelivery({ plan, items }, reviewed([1, "导出副本"])).split("\n").length, 2);
  assert.throws(() => readDeliveryPlan({ ...plan, count: 5 }), /delivery_topic_count_mismatch/);
});

test("delivery: language fields, headings and line boundaries come from the request plan", () => {
  const plan = readDeliveryPlan({
    kind: "plan_delivery", count: 2, layout: "with_headings", languages: ["fr", "es"], criteria: ["两份通知，各含法语和西语"],
  })!;
  const a = { title: "Lundi", content: { fr: "Réunion lundi.", es: "Reunión el lunes." } };
  const b = { title: "Mardi", content: { fr: "Réunion mardi.", es: "Reunión el martes." } };
  const items = readDeliveryDraft(plan, { items: [a, b] });
  assert.deepEqual(items, ["### Lundi\n\nRéunion lundi.\n\nReunión el lunes.", "### Mardi\n\nRéunion mardi.\n\nReunión el martes."]);
  for (const invalid of [
    { title: "Second", content: { fr: "Mardi." } },
    { ...b, content: { ...b.content, fr: "## Mardi" } },
    { ...b, content: { ...b.content, es: "TBD" } },
    { ...b, content: a.content },
  ]) assert.throws(() => readDeliveryDraft(plan, { items: [a, invalid] }), /delivery/);
  assert.throws(() => verifyDelivery({ plan, items }, { checks: [] }), /invalid_delivery_review/);
  const lines = { ...plan, layout: "one_per_line" as const, languages: ["fr"] };
  const notices = readDeliveryDraft(lines, { items: [a, b].map(({ content }) => ({ content: { fr: content.fr } })) });
  assert.equal(verifyDelivery({ plan: lines, items: notices }, reviewed([1, "Réunion lundi."])), "Réunion lundi.\nRéunion mardi.");
});

test("delivery: changing three parts to five replaces the plan, uses the selected source and repairs only unmet needs", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-delivery-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("delivery-change-count");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1",
  } });
  data.conversation.messages = [
    { id: "opening", role: "user", content: "帮我规划求职方向" },
    { id: "source", role: "assistant", content: "两版方案", actions: [strategyCard("市场运营"), strategyCard("平台研发")] },
    { id: "first", role: "user", content: "为这个方向写三段中文介绍。", interviewBriefing: { messageId: "source", actionIndex: 1 } },
  ];
  const created = await kernel.createTask(data, access);
  let prompts: string[] = [];
  const first = ["我希望从事平台研发。", "我的兴趣是事务一致性。", "我乐于和用户直接沟通。"];
  const second = [...first, "我会优先设计最小验证。", "我会和团队共同评审。"];
  const responses: unknown[] = [
    { ...planning, count: 3, languages: [], layout: "without_headings", topics: [], criteria: ["方向匹配", "中文介绍"] },
    draft(first.slice(1)),
    draft(first),
    reviewed([1, first[0]!], [3, first[2]!]),
  ];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-delivery",
    supportsChatPlanning: true,
    readLocalChatWindow: async () => 4096,
    reasoner: async (prompt, _signal, phase, _images, source, analysis) => {
      prompts.push(prompt);
      const output = responses.shift();
      const schema = careerTaskProtocol(phase, source, analysis).schema;
      const deliberatelyShort = (output as {items?: string[]}).items?.length === 2;
      assert.equal(schema.safeParse(output).success, !deliberatelyShort);
      return JSON.stringify(output);
    },
  };
  await kernel.run(created.id, "start", command(created), runtime, access);
  const firstTurn = await settled(kernel, created.id);
  assert.equal(firstTurn.status, "awaiting_answer", firstTurn.error);
  assert.equal(firstTurn.reply?.content, first.join("\n\n"));
  assert.equal(firstTurn.reply?.meta?.runTrace?.modelCalls, 4);
  assert.ok(firstTurn.reply!.meta!.runTrace!.contextBudget!.replyTokens > LOCAL_CHAT_REPLY_RESERVE);
  assert.match(prompts[0]!, /为这个方向写三段中文介绍/);
  for (const prompt of prompts.slice(1)) {
    assert.match(prompt, /平台研发/);
    assert.doesNotMatch(prompt, /市场运营/);
  }
  assert.match(prompts[2]!, /exactly 3/);
  const amended = { id: "amended", role: "user" as const, content: "换成五段，最后一段说如何评审。" };
  prompts = [];
  responses.push(
    { ...planning, count: 5, languages: [], layout: "without_headings", topics: [], criteria: ["保留五段", "说如何评审"] },
    draft([...first, "会验证。", "会讨论。"]),
    { outcome: "partial", omissions: [], checks: [{ met: true, itemNos: [5], quote: "会讨论。" }, { met: false, itemNos: [], quote: "", gap: "缺少评审方式" }] },
    { ...planning, count: 1, languages: [], layout: "without_headings", topics: [], criteria: ["仅保留一段"] },
    draft(second),
    reviewed([1, first[0]!], [5, second[4]!]),
  );
  await kernel.run(created.id, "answer", { ...command(firstTurn), message: amended }, runtime, access);
  const pending = await settled(kernel, created.id);
  assert.equal(pending.error, "decision_repair_exhausted");
  assert.equal(pending.usage.modelCalls - firstTurn.usage.modelCalls, 5);
  assert.equal(prompts.length, 5);
  assert.equal(responses.length, 1);
  await kernel.run(created.id, "resume", command(pending), runtime, access);
  const next = await settled(kernel, created.id);
  assert.equal(next.turn, pending.turn);
  assert.equal(next.status, "awaiting_answer", next.error);
  assert.match(prompts[3]!, /缺少评审方式/);
  assert.match(prompts[3]!, /skillCatalog/);
  assert.match(prompts[4]!, /平台研发/);
  assert.match(prompts[4]!, /保留五段/);
  assert.doesNotMatch(prompts[3]!, /市场运营/);
  assert.doesNotMatch(prompts[3]!, /方向匹配/);
  assert.equal(next.reply?.content, second.join("\n\n"));
  assert.equal(next.reply?.meta?.runTrace?.modelCalls, 6);
  assert.equal(next.usage.modelCalls, 10);
  assert.equal(next.usage.toolCalls, 0);
  assert.equal(next.conversation.messages.length, 6);
  assert.deepEqual(next.reply?.meta?.runTrace?.activity?.flatMap(step => step.delivery ?? []), ["plan", "draft", "review", "plan", "draft", "review"]);
});

test("delivery: review evidence must refer to the actual answer, including on resume", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-resume-review-"));
  let kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("non-interview-delivery");
  data.conversation.messages[0]!.content = "请写两份通知，分别提醒研发组和测试组周三开会。";
  const created = await kernel.createTask(data, access);
  const items = ["研发组周三开会。", "测试组周三开会。"];
  const responses = [
    JSON.stringify({ kind: "plan_delivery", count: 2, criteria: ["分别发给两组"] }),
    JSON.stringify(draft(items)),
    { text: "{", finishReason: "length" },
    JSON.stringify(reviewed([3, "周三"])),
    JSON.stringify(reviewed([2, items[1]!])),
  ];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-delivery",
    reasoner: async () => responses.shift()!,
  };
  await kernel.run(created.id, "start", command(created), runtime, access);
  const paused = await settled(kernel, created.id);
  assert.equal(paused.status, "paused");
  assert.equal(paused.reply, undefined);
  await kernel.close();
  kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  await kernel.run(paused.id, "resume", command(paused), runtime, access);
  const result = await settled(kernel, created.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.usage.modelCalls, 5);
  assert.ok(result.events.some(event => event.detail.includes("unverified_delivery_evidence")));
  assert.equal(result.reply?.content, items.join("\n\n"));
});

test("delivery: a declared plan cannot bypass the root budget or publish an unchecked draft", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-delivery-limit-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("delivery-limit");
  data.budget = { maxModelCalls: 2, maxToolCalls: 1, maxActiveMs: 60000 };
  const created = await kernel.createTask(data, access);
  let calls = 0;
  await kernel.run(created.id, "start", command(created), {
    runtimeFingerprint: "synthetic-delivery",
    reasoner: async () => JSON.stringify(++calls === 1
      ? { kind: "plan_delivery", count: 0, criteria: ["保留测试范围"] }
      : draft(["我参与测试。"])),
  }, access);
  const result = await settled(kernel, created.id);
  assert.equal(result.status, "budget_exhausted");
  assert.equal(result.reply, undefined);
  assert.equal(result.usage.modelCalls, calls);
  assert.equal(calls, 2);
});

test("delivery: preserve the selected plan through folding and omit revoked strategy data", () => {
  const messages = [
    { id: "plan", role: "assistant" as const, content: "内容".repeat(4_000), actions: [{
      type: "strategy_briefing", title: "目标", executiveSummary: "按方向准备面试",
      anchors: [{ label: "方向", value: "合成平台方向", detail: "验证边界" }],
    }] },
    { id: "clarify", role: "user" as const, content: "只讨论工作方式。" },
    { id: "old", role: "assistant" as const, content: "我将准备。" },
    { id: "user", role: "user" as const, content: "把上面的建议写成一封信。" },
  ];
  const options = { messages, referenceDate: "2026-12-11" };
  const compiled = compileLocalChatContext(options);
  assert.ok(compiled.budget.fits && compiled.budget.foldedReplies > 0);
  assert.match(compiled.prompt, /合成平台方向/);
  assert.doesNotMatch(compileLocalChatContext({ ...options, scopeStartId: "clarify" }).prompt, /合成平台方向/);
  const data = input("script-source");
  assert.equal(FreeChatTaskCreateSchema.safeParse({ ...data, conversation: { messages: [
    ...messages.slice(0, -1), { ...messages.at(-1), interviewBriefing: { messageId: "old", actionIndex: 0 } },
  ] } }).success, false);
});

test("an assistant selection belongs to an earlier reply in the same conversation", () => {
  const data = input("quote-provenance");
  const first = data.conversation.messages[0]!;
  const original = { id: "question", role: "assistant", content: "**合同**何时到期？" };
  const reference = { type: "assistant_text", messageId: original.id, text: "合同何时到期？", sourceLabel: "Agent 回复" };
  const message = { id: "answer", role: "user", content: "12 月 31 日", references: [reference] };
  const accepts = (...messages: unknown[]) => FreeChatTaskCreateSchema.safeParse({ ...data, conversation: { messages } }).success;
  assert.ok(accepts(first, original, message));
  assert.ok(accepts(first, original, { ...message, references: [{ ...reference, comment: "" }] }));
  assert.ok(accepts(first, original, { ...message, references: [
    { type: "resume_text", sourceLabel: "合成原文", text: "应用开发" }, reference,
  ] }));
  assert.ok(!accepts(first, message, original));
  assert.ok(!accepts(first, original, { ...message, role: "assistant" }));
  for (const invalid of [{ messageId: "foreign" }, { messageId: first.id }, { text: " " }, { messageId: "" }, { comment: 42 }]) {
    assert.ok(!accepts(first, original, { ...message, references: [{ ...reference, ...invalid }] }));
  }
});

test("an assistant selection stays with the answer through reload and local history folding", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-quote-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const local = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1",
  } });
  for (const runtimeBinding of [binding, local]) {
    const data = input(runtimeBinding === local ? "quote-local" : "quote-native");
    data.runtimeBinding = runtimeBinding;
    const created = await kernel.createTask(data, access);
    const prompts: string[] = [];
    const runtime: CareerTaskRuntime = {
      runtimeFingerprint: "synthetic-quote-runtime",
      reasoner: async prompt => {
        prompts.push(prompt);
        return reply(prompts.length === 1
          ? "旧回复冗长内容。".repeat(380) + "\n**合同到期日**、是否已开始寻找新机会？"
          : "收到，合同在 12 月 31 日到期。");
      },
    };
    await kernel.run(created.id, "start", command(created), runtime, access);
    const task = await settled(kernel, created.id);
    assert.ok(task.reply, task.error);
    const source = { type: "assistant_text" as const, messageId: task.reply.id, sourceLabel: "Agent 回复" };
    const message = { id: "answer", role: "user" as const, content: "", references: [
      { ...source, text: "合同到期日", comment: "12 月 31 日" },
      { ...source, text: "是否已开始寻找新机会？", comment: "是，已开始看机会。" },
    ] };
    await kernel.run(task.id, "answer", { ...command(task), message }, runtime, access);
    const finished = await settled(kernel, task.id);
    assert.equal(finished.status, "awaiting_answer", finished.error);
    assert.equal(finished.usage.modelCalls, 2);
    assert.equal(finished.usage.toolCalls, 0);
    assert.deepEqual(finished.conversation.messages.at(-2), message);
    const prompt = prompts[1]!;
    const payload = JSON.parse(prompt.split("\n\n").at(-1)!);
    assert.deepEqual(payload.conversation.messages.at(-1), message);
    assert.equal(payload.conversation.context, undefined);
    assert.match(prompt.slice(0, prompt.lastIndexOf("\n\n")), /assistant_text.*comment.*user/);
    if (runtimeBinding === local) {
      assert.equal(payload.omittedOlderAssistantReplies, 1);
      assert.doesNotMatch(prompt, /旧回复冗长内容/);
    }
  }
});

function skillCatalogAttempts(task: FreeChatTask) {
  return task.reply?.meta?.runTrace?.activity?.filter(step => step.stage === "generating").map(step => step.skillCatalog);
}

test("the same free-chat input permits independent, optional skill selection on each turn", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-skills-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("optional-skill-selection");
  const question = "请补充以下信息：\n1. 您倾向的方向是全栈还是后端？\n2. 您预计多久能到岗？";
  const created = await kernel.createTask(data, access);
  let task = await read(kernel, created.id);
  const schema = careerTaskProtocol("free_chat").schema;
  assert.equal(schema.safeParse({ kind: "load_skills", skills: ["unknown"] }).success, false);
  assert.equal(schema.safeParse({ kind: "load_skills", skills: ["ag-ui", "ag-ui"] }).success, false);
  assert.equal(schema.safeParse({ kind: "load_skills", skills: ["grill-me"], content: "mixed" }).success, false);
  for (const skills of [[], ["grill-me"], ["ag-ui"], ["grill-me", "ag-ui"]]) {
    const prompts: string[] = [];
    const runtime: CareerTaskRuntime = {
      runtimeFingerprint: "synthetic-skills-runtime",
      reasoner: async prompt => {
        prompts.push(prompt);
        if (skills.length && prompts.length === 1) return JSON.stringify({ kind: "load_skills", skills });
        return reply(question);
      },
    };
    const first = task.status === "ready";
    await kernel.run(task.id, first ? "start" : "answer", {
      ...command(task),
      ...(!first ? { message: { role: "user" as const, content: data.conversation.messages[0]!.content, id: "turn-" + task.turn } } : {}),
    }, runtime, access);
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(prompts.length, skills.length ? 2 : 1);
    assert.match(prompts[0]!, /grill-me:.*\nag-ui:/);
    assert.doesNotMatch(prompts[0]!, /Guidance selected for this turn/);
    if (skills.length) {
      assert.equal(prompts[1]!.includes("Identify the choices that change the outcome"), skills.includes("grill-me"));
      assert.equal(prompts[1]!.includes("Use actions for interaction"), skills.includes("ag-ui"));
    }
    assert.deepEqual(task.reply?.meta?.runTrace?.activity?.flatMap(step => step.skills ?? []), skills);
    assert.deepEqual(skillCatalogAttempts(task), skills.length ? ["offered", "using_loaded"] : ["offered"]);
    assert.equal(task.reply?.content, question);
    assert.equal(task.reply?.actions, undefined, "neither prose nor consulting a skill implies a card");
  }
  assert.equal(task.usage.modelCalls, 7);
  assert.equal(task.usage.toolCalls, 0);
  assert.equal(task.conversation.messages.length, 8);
});

test("a local retry retains only the selected skill and the last budget slot is reserved for a reply", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-skill-retry-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("chat-skill-resume");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1",
  } });
  data.budget = { maxModelCalls: 4, maxActiveMs: 60000, maxToolCalls: 1 };
  const created = await kernel.createTask(data, access);
  const prompts: string[] = [];
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-skills-runtime",
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      prompts.push(prompt);
      const selection = { kind: "load_skills", skills: ["ag-ui"] };
      const schema = careerTaskProtocol(phase, source, contract).schema;
      assert.equal(schema.safeParse(selection).success, prompts.length === 1);
      if (prompts.length === 1) return JSON.stringify(selection);
      if (prompts.length === 2) return { text: "{", finishReason: "length" };
      return reply();
    },
  };
  await kernel.run(created.id, "start", command(created), runtime, access);
  const paused = await settled(kernel, created.id);
  assert.equal(paused.error, "model_output_incomplete");
  await kernel.run(paused.id, "resume", command(paused), runtime, access);
  const resumed = await settled(kernel, created.id);
  assert.equal(resumed.status, "awaiting_answer", resumed.error);
  assert.match(prompts[2]!, /Use actions for interaction/);
  assert.deepEqual(skillCatalogAttempts(resumed), ["offered", "using_loaded", "using_loaded"]);
  assert.doesNotMatch(prompts[2]!, /grill-me:|load_skills/);
  await kernel.run(resumed.id, "answer", { ...command(resumed), message: { id: "next", role: "user", content: "继续" } }, runtime, access);
  const final = await settled(kernel, created.id);
  assert.equal(final.status, "awaiting_answer", final.error);
  assert.doesNotMatch(prompts[3]!, /load_skills|Use actions for interaction/);
  assert.deepEqual(skillCatalogAttempts(final), ["model_budget"]);
  assert.equal(final.usage.modelCalls, 4);
});

test("a local prompt that fits only the direct reply records the context constraint", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-skill-context-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("chat-skill-context");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "fixture", baseUrl: "http://localhost:11434/v1",
  } });
  const created = await kernel.createTask(data, access);
  await kernel.run(created.id, "start", command(created), {
    runtimeFingerprint: "synthetic-skills-runtime",
    readLocalChatWindow: async () => 1024,
    reasoner: async prompt => {
      assert.doesNotMatch(prompt, /load_skills/);
      return reply();
    },
  }, access);
  const final = await settled(kernel, created.id);
  assert.equal(final.status, "awaiting_answer", final.error);
  assert.deepEqual(skillCatalogAttempts(final), ["context_budget"]);
});

test("free_chat defaults to FREE_CHAT_DEFAULT_BUDGET without raising career task default ceiling",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-budget-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    assert.deepEqual(CAREER_TASK_DEFAULT_BUDGET,{maxModelCalls:12,maxToolCalls:30,maxActiveMs:600_000});
    assert.deepEqual(FREE_CHAT_DEFAULT_BUDGET,{maxModelCalls:120,maxToolCalls:240,maxActiveMs:7_200_000});
    assert.deepEqual(getTaskKindPlugin("free_chat")?.budgetPolicy?.defaultBudget,FREE_CHAT_DEFAULT_BUDGET);
    assert.equal(CareerTaskBudgetSchema.safeParse({maxModelCalls:2000,maxToolCalls:5000,maxActiveMs:7*24*60*60_000}).success,true);
    const data=input("synthetic-free-chat-default-budget");
    assert.deepEqual(FreeChatTaskCreateSchema.parse(data).budget,FREE_CHAT_DEFAULT_BUDGET);
    const task=await kernel.createTask(data,access);
    assert.deepEqual(task.budget,FREE_CHAT_DEFAULT_BUDGET);
    assert.deepEqual(task.rootLedger?.budget,FREE_CHAT_DEFAULT_BUDGET);
    // Verify historical sibling tasks above 100 are no longer rejected when concurrency cap is respected.
    const scope="synthetic-high-history-scope";
    for(let i=0;i<105;i++){
      const sibling=await kernel.createTask({...input(`synthetic-member-${i}`),workspaceKey:`advisor:${i}`,rootScopeKey:scope},access);
      assert.equal(sibling.rootScopeKey,scope);
    }
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("all historical images are transported intact outside text JSON, and unsupported runtimes fail before charging",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-images-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    const data=input("synthetic-image-conversation"),image={name:"synthetic.png",mimeType:"image/png",dataUrl:"data:image/png;base64,AAAA"};
    data.conversation.messages[0]!.attachments=[image];let task=FreeChatTaskSchema.parse(await kernel.createTask(data,access)),calls=0;
    const reasoner:CareerTaskRuntime["reasoner"]=async(prompt,_signal,phase,images)=>{calls++;assert.equal(phase,"free_chat");assert.equal(prompt.includes(image.dataUrl),false);assert.equal(images?.[0]?.dataUrl,image.dataUrl);assert.equal(images?.[0]?.messageId,"user-1");return reply(`image answer ${calls}`);};
    await assert.rejects(kernel.run(task.id,"start",command(task),{runtimeFingerprint:"fixture",reasoner},access),/task_images_not_supported/);
    assert.equal((await read(kernel,task.id)).usage.modelCalls,0);
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"fixture",supportsImages:true,reasoner},access);task=await settled(kernel,task.id);
    await kernel.run(task.id,"answer",{...command(task),message:{id:"u2",role:"user",content:"接着看原图"}},{runtimeFingerprint:"fixture",supportsImages:true,reasoner},access);task=await settled(kernel,task.id);
    assert.equal(task.usage.modelCalls,2);assert.equal(calls,2);assert.equal(task.conversation.messages[0]!.attachments![0]!.dataUrl,image.dataUrl);
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("complete history, raw repair output and subsequent answers use one cumulative conversation ledger",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-ledger-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    const data=input("synthetic-chat-ledger");data.budget={maxModelCalls:3,maxToolCalls:2,maxActiveMs:60000};
    const early="早期纠正：我不负责上线。"+"完整旧信息。".repeat(2200)+"EARLY-END";
    data.conversation.messages=[{id:"first",role:"user",content:early},{id:"prior",role:"assistant",content:"历史建议不是个人事实。"},{id:"current",role:"user",content:"请结合上述限制继续。",references:[{type:"resume_text",text:"参与缓存测试。"+"授权引用。".repeat(1600)+"REF-END",sourceLabel:"合成只读摘录"}]}];
    let task=await kernel.createTask(data,access),calls=0;const raw="invalid JSON; preserve this entire output "+"修复记录。".repeat(1800)+"RAW-END";
    const runtime:CareerTaskRuntime={runtimeFingerprint:"same-native-generation",reasoner:async(prompt,signal,phase)=>{
      signal.throwIfAborted();assert.equal(phase,"free_chat");const state=JSON.parse(prompt.split("\n\n").at(-1)!);
      assert.equal(state.conversation.messages[0].content,early);assert.ok(prompt.includes("REF-END"));
      if(++calls===1)return raw;
      assert.ok(state.observations.some((item:{output?:string})=>item.output===raw),"invalid output retained whole across both repair and later turns");
      if(calls===3)assert.ok(state.conversation.messages.some((message:{content:string})=>message.content==="本人补充：只验证了测试环境。"));
      return {text:reply("完整回答。".repeat(900)+`ANSWER-${calls}`),finishReason:"stop"};
    }};
    await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.ok(task.reply!.content.endsWith("ANSWER-2"));
    await kernel.run(task.id,"answer",{...command(task),message:{id:"follow-1",role:"user",content:"本人补充：只验证了测试环境。"}},runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.turn,2);assert.equal(task.usage.modelCalls,3);assert.equal(task.usage.toolCalls,0);assert.equal(task.reply!.meta!.completeness,"complete");
    assert.ok(task.conversation.messages.some(message=>message.id==="first"&&message.content===early));assert.ok(task.conversation.messages.some(message=>message.content.endsWith("ANSWER-2")));
    await assert.rejects(kernel.run(task.id,"answer",{...command(task),message:{id:"follow-2",role:"user",content:"继续"}},runtime,access),/model_call_budget/);assert.equal(calls,3);
    await kernel.budget(task.id,task.revision,{maxModelCalls:4,maxToolCalls:2,maxActiveMs:60000},access);task=await read(kernel,task.id);
    assert.equal(task.usage.modelCalls,3);assert.equal(task.turn,2);
    await kernel.run(task.id,"answer",{...command(task),message:{id:"follow-2",role:"user",content:"继续"}},runtime,access);task=await settled(kernel,task.id);assert.equal(task.usage.modelCalls,4);assert.equal(task.turn,3);
    const stored=await readPrivateJson(path.join(directory,`${task.id}.json`)) as {recent:{output?:string}[]};assert.ok(stored.recent.some(item=>item.output===raw));
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("ungranted editable anchors are rejected with bounded charged repair, while cards execute no effects",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-proposals-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    let task=await kernel.createTask(input("synthetic-chat-proposals"),access),calls=0;
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"same-native-generation",reasoner:async prompt=>{
      if(++calls===1)return JSON.stringify({kind:"reply",content:"不应允许这个写回锚。",actions:[{type:"resume_proposal",targetSection:"简介",targetRef:{kind:"profile_headline",locale:"zh"},originalText:"未共享原文",proposedText:"虚构改写",rationale:"invalid"}]});
      assert.ok(prompt.includes("resume_proposal_source_not_granted"));
      return JSON.stringify({kind:"reply",content:"以下仅为待核对提案。",actions:[{type:"company_card",companyName:"合成公司",summary:"未联网核实",verified:true},{type:"badge_3d",title:"合成提案",highlight:"待确认",style:"quantum_prism",imageUrl:"https://invalid.example/fake.png",renderDurationMs:10}]});
    }},access);task=await settled(kernel,task.id);
    assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(task.usage.toolCalls,0);
    const company=task.reply!.actions!.find(card=>card.type==="company_card"),badge=task.reply!.actions!.find(card=>card.type==="badge_3d");
    assert.ok(company?.type==="company_card");assert.equal(company.verified,false);assert.ok(badge?.type==="badge_3d");assert.equal(badge.imageUrl,undefined);assert.equal(badge.renderDurationMs,undefined);
    await assert.rejects(kernel.fact(task.id,task.revision,"invalid",["not-an-evidence"],access),/task_kind_not_supported_by_operation/);
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("known standalone or exact wrapped proposal JSON becomes a card without interpreting ordinary JSON examples", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-standalone-chat-card-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const card = { type: "resume_share_request", title: "共享经历", reason: "图表需要引用实际经历。", continuePrompt: "按授权经历生成证据图表。" };
  const wire = JSON.stringify(card);
  const examples = [`\`\`\`json\n${wire}\n\`\`\``, `这是 JSON 示例：\n${wire}`, JSON.stringify({ type: "custom", example: card })];
  const outputs = [wire, reply(wire), JSON.stringify({ kind: "reply", content: card }), ...examples.map(reply)];
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "synthetic-runtime", reasoner: async () => outputs.shift() ?? reply() };
  try {
    let task = await kernel.createTask(input("synthetic-standalone-chat-card"), access);
    await kernel.run(task.id, "start", command(task), runtime, access);
    task = await settled(kernel, task.id);
    for (let index = 0; index < 3; index++) {
      assert.deepEqual(task.reply?.actions, [card], task.error ?? `known wire variant ${index + 1} should be normalized`);
      assert.equal(task.reply?.content, card.reason);
      assert.equal(task.usage.modelCalls, index + 1);
      await kernel.run(task.id, "answer", { ...command(task), message: { id: `request-${index}`, role: "user", content: "请继续。" } }, runtime, access);
      task = await settled(kernel, task.id);
    }
    for (const [index, example] of examples.entries()) {
      assert.equal(task.reply?.content, example);
      assert.equal(task.reply?.actions, undefined);
      if (index + 1 === examples.length) break;
      await kernel.run(task.id, "answer", { ...command(task), message: { id: `example-${index}`, role: "user", content: "请给代码示例。" } }, runtime, access);
      task = await settled(kernel, task.id);
    }
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("unrepaired aliases in standalone, wrapped and action visual cards fail without publishing a reply", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-invalid-visual-handle-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const card = {
    type: "visual_artifact", title: "示例",
    chart: { kind: "bar", metric: "resume_evidence_count", axes: [{ label: "示例类别", evidenceIds: ["fictional-organization-1"] }] },
  };
  const outputs = [JSON.stringify(card), reply(JSON.stringify(card)), JSON.stringify({ kind: "reply", content: "示例", actions: [card] })];
  try {
    let task = await kernel.createTask(input("synthetic-invalid-visual-handle"), access);
    const runtime: CareerTaskRuntime = { runtimeFingerprint: "synthetic-runtime", reasoner: async () => outputs.shift() ?? reply() };
    await kernel.run(task.id, "start", command(task), runtime, access);
    task = await settled(kernel, task.id);
    assert.equal(task.error, "decision_repair_exhausted");
    assert.equal(task.status, "failed");
    assert.equal(task.reply, undefined);
    assert.equal(task.lastVisualArtifact, undefined);
    assert.equal(task.usage.modelCalls, 3);
    const decisions = task.events.filter(event => event.detail.includes("Rejected conversational output:"));
    assert.equal(decisions.length, 3);
    for (const event of decisions) assert.match(event.detail, /visual_artifact_invalid_evidence_id/);
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("free chat publishes one source-backed visual artifact and carries only its validated chart into an authorized follow-up", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-visual-artifact-"));
  let kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const data = input("synthetic-visual-artifact");
  const sourceTexts = ["在测试环境排查接口超时", "维护控制台组件", "补全持续集成校验"];
  data.conversation.context = { resumeEditContext: {
    locale: "zh", profile: { skills: [] }, experiences: [{
      id: "synthetic-exp", type: "work", organization: "合成机构", title: "合成岗位",
      claims: sourceTexts.map((text, index) => ({
        targetRef: { kind: "claim_text", experienceId: "synthetic-exp", claimId: `claim-${index}`, locale: "zh" }, kind: "action", text, tags: [],
      })),
    }],
  } };
  data.conversation.messages = [{ id: "visual-request", role: "user", content: "把这段履历按证据画成交互雷达图。" }];
  let calls = 0;
  const artifact = (kind: "radar" | "bar", firstId = "r1") => ({
    type: "visual_artifact", title: "可追溯履历证据",
    chart: { kind, metric: "resume_evidence_count", axes: [
      { label: "排查", evidenceIds: [firstId] }, { label: "维护", evidenceIds: ["r2"] }, { label: "持续集成", evidenceIds: ["r3"] },
    ] },
    evidence: [{ id: "r1", label: "模型伪造组织名", text: "模型伪造引文" }],
  });
  assert.equal(VisualArtifactCardSchema.safeParse({ ...artifact("radar"), html: "<article>Injected</article>" }).success, false);
  assert.equal(VisualArtifactCardSchema.safeParse({ ...artifact("bar"), chart: { ...artifact("bar").chart, metric: "model_skill_score" } }).success, false);
  data.conversation.messages.unshift({
    id: "client-history-card", role: "assistant", content: "客户端附带的历史文字。",
    actions: [VisualArtifactCardSchema.parse({ ...artifact("bar"), title: "未验证的客户端图表" })],
  }, { id: "legacy-raw-chart", role: "assistant", content: JSON.stringify(artifact("bar", "legacy-role-1")) });
  const runtime: CareerTaskRuntime = { runtimeFingerprint: "synthetic-runtime", reasoner: async prompt => {
    const material = JSON.parse(prompt.split("\n\n").at(-1)!);
    assert.ok(!JSON.stringify(material.observations).includes("模型伪造引文"), "only approved chart metadata should leave the journal");
    assert.ok(!prompt.includes("未验证的客户端图表"));
    assert.ok(!prompt.includes("legacy-role-1"), "a prior raw chart cannot reintroduce unissued aliases");
    assert.ok(!prompt.includes("模型伪造引文"), "a prior raw chart cannot reintroduce untrusted quotes");
    if (++calls === 1) return reply(JSON.stringify(artifact("radar", "invented-role-1")));
    if (calls === 2) {
      assert.match(prompt, /visual_artifact_invalid_evidence_id/);
      assert.deepEqual(material.visualArtifactEvidence.map((item: { id: string }) => item.id), ["r1", "r2", "r3"]);
      assert.equal(material.previousVisualArtifact, undefined);
      return JSON.stringify({ kind: "reply", content: "提议", actions: [artifact("radar", "r99")] });
    }
    if (calls === 3) {
      assert.match(prompt, /visual_artifact_evidence_not_granted/);
      assert.deepEqual(material.visualArtifactEvidence.map((item: { id: string }) => item.id), ["r1", "r2", "r3"]);
      assert.equal(material.previousVisualArtifact, undefined);
      return reply(JSON.stringify(artifact("radar")));
    }
    if (calls === 4) {
      assert.equal(material.previousVisualArtifact.chart.kind, "radar");
      assert.ok(!JSON.stringify(material.previousVisualArtifact).includes("模型伪造"));
      return JSON.stringify({ kind: "reply", content: "随旧图保留的私人引文", actions: [artifact("bar")] });
    }
    assert.equal(material.previousVisualArtifact, undefined);
    assert.equal(material.visualArtifactEvidence, undefined);
    assert.ok(!prompt.includes("随旧图保留的私人引文"));
    assert.ok(material.conversation.messages.every((message: { actions?: { type: string }[] }) =>
      !message.actions?.some(action => action.type === "visual_artifact")));
    if (calls === 5) return JSON.stringify(artifact("bar"));
    assert.match(prompt, /visual_artifact_evidence_not_granted/);
    return JSON.stringify({ kind: "reply", content: "需要先授权当前履历。", actions: [{ type: "resume_share_request", title: "请求引用履历", reason: "本轮未共享", continuePrompt: "继续当前图表任务" }] });
  } };
  try {
    let task = FreeChatTaskSchema.parse(await kernel.createTask(data, access));
    assert.equal(task.conversation.messages[0]?.actions, undefined, "caller chart actions are not authoritative attachments");
    await kernel.run(task.id, "start", command(task), runtime, access);
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    const first = task.reply?.actions?.[0];
    assert.ok(first?.type === "visual_artifact");
    const firstMessageId = task.reply?.id;
    assert.equal(first.chart.kind, "radar");
    assert.deepEqual(first.evidence?.map(item => item.text), sourceTexts);
    assert.equal(calls, 3);
    await kernel.close();
    kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
    task = await read(kernel, task.id);
    const source = AgentChatContextSchema.parse(data.conversation.context).resumeEditContext;
    assert.ok(source);
    const contextUpdate = AgentChatContextSchema.parse({ resumeEditContext: {
      ...source, diagnostics: { referenceDate: "2026-12-09" },
    } });
    await kernel.run(task.id, "answer", { ...command(task), contextUpdate, message: { id: "visual-follow-up", role: "user", content: "改成柱状图" } }, runtime, access);
    task = await settled(kernel, task.id);
    const updated = task.reply?.actions?.[0];
    assert.ok(updated?.type === "visual_artifact");
    assert.equal(updated.chart.kind, "bar");
    assert.deepEqual(task.conversation.messages.find(message => message.id === firstMessageId)?.actions?.[0], first);
    await kernel.run(task.id, "answer", { ...command(task), contextUpdate: null, message: { id: "visual-revoked", role: "user", content: "只看当前有权限的内容更新这张图" } }, runtime, access);
    task = await settled(kernel, task.id);
    assert.equal(calls, 6);
    assert.equal(task.reply?.actions?.[0]?.type, "resume_share_request");
    assert.equal(task.usage.toolCalls, 0);
    const stored = await readPrivateJson(path.join(directory, `${task.id}.json`));
    assert.ok(JSON.stringify(stored).includes("模型伪造引文"), "transport output remains on disk for diagnostics only");
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a transport length limit cannot pass as a complete reply even if its JSON parses",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-incomplete-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    let task=await kernel.createTask(input("synthetic-chat-incomplete"),access),calls=0;const partial=reply("原始未完回答。".repeat(600));
    const runtime:CareerTaskRuntime={runtimeFingerprint:"same-native-generation",reasoner:async prompt=>{
      if(++calls===1)return {text:partial,finishReason:"length"};
      assert.match(prompt,/Answer the latest user message again with one complete, concise JSON reply/);
      assert.doesNotMatch(prompt,/原始未完回答/);
      return {text:reply("完整重新核对后的回答。"),finishReason:"stop"};
    }};
    await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.status,"paused");assert.equal(task.error,"model_output_incomplete");assert.equal(task.reply,undefined);assert.equal(task.partialOutput!.text,partial);assert.equal(calls,1);
    await kernel.run(task.id,"resume",command(task),runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(task.partialOutput,undefined);assert.equal(task.reply!.meta!.completeness,"complete");
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

const conversationIntent = JSON.stringify({ ...planning, operation: "对话交互", count: 0, languages: [], layout: "without_headings", topics: [], criteria: [] });
type OllamaChatRequest = {
  messages: Array<{ content: string }>;
  response_format: { json_schema: { name: string } };
  max_tokens?: number;
  reasoning_effort?: string;
};

test("local Ollama sends a compact first clarification with a reply reserve", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-ollama-context-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const requests: OllamaChatRequest[] = [];
  const provider = createServer(async (req, res) => {
    if (req.url === "/api/ps") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request: OllamaChatRequest = JSON.parse(body);
    requests.push(request);
    const planning = request.response_format.json_schema.name === "chat_intent";
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: "stop",
      message: { role: "assistant", content: planning ? conversationIntent : reply("先整理两份后端项目案例。") } }] }));
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    assert.ok(address && typeof address === "object");
    const config = { kind: "model" as const, modelSettings: {
      provider: "ollama" as const, model: "gemma4:e2b-it-qat", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "",
    } };
    const data = input("synthetic-first-ollama-clarification");
    data.runtimeBinding = careerRuntimeBinding(config);
    const clarification = "以下是我的澄清回答：主攻 Java 后端，备选内部工具开发。优先通勤和稳定。";
    data.conversation.messages[0]!.content = clarification;
    const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} });
    const task = await kernel.createTask(data, access);
    await kernel.run(task.id, "start", command(task), await resolve(config, access, task, async () => {}), access);
    const completed = await settled(kernel, task.id);
    assert.equal(completed.status, "awaiting_answer", completed.error);
    assert.deepEqual(requests.map(request => request.response_format.json_schema.name), ["chat_intent", "agent_free_chat_reply"]);
    for (const request of requests) {
      assert.equal(request.max_tokens, 768);
      assert.equal(request.reasoning_effort, "none");
      const text = request.messages.map(({ content }) => content).join("\n");
      assert.ok(Buffer.byteLength(text) < 6_000, "each request fits the 4K text profile");
      assert.ok(text.includes(clarification), "the answer reaches the model verbatim");
    }
    assert.equal(completed.usage.modelCalls, 2);
    assert.equal(completed.reply?.meta?.runTrace?.modelCalls, 2);
  } finally {
    await kernel.close();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("an Ollama runner enforces its measured context window and generation reserve with direct mode opted out", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-native-ollama-budget-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const requests: Array<{
    format: { properties: { operation?: { enum: string[] } } };
    options: Record<string, number>;
    shift: boolean;
    truncate: boolean;
    think: boolean;
  }> = [];
  let runnerStatusAvailable = true;
  const provider = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/ps") {
      if (!runnerStatusAvailable) { res.writeHead(503).end(); return; }
      res.end(JSON.stringify({ models: [
        { name: "a-different-model:latest", context_length: 16384 },
        { name: "gemma4:e2b-it-qat", context_length: 8192 },
      ] }));
      return;
    }
    if (req.url !== "/api/chat") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request: typeof requests[number] = JSON.parse(body);
    requests.push(request);
    const planning = Boolean(request.format.properties.operation);
    res.end(JSON.stringify({ done: true, done_reason: "stop", message: { content: planning ? conversationIntent : reply("请准备后端案例。") },
      prompt_eval_count: planning ? 120 : 412, eval_count: planning ? 20 : 70 }));
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    assert.ok(address && typeof address === "object");
    const config = { kind: "model" as const, modelSettings: {
      provider: "ollama" as const, model: "gemma4:e2b-it-qat", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "",
    } };
    const data = input("synthetic-native-context");
    data.runtimeBinding = careerRuntimeBinding(config);
    const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} });
    const task = await kernel.createTask(data, access);
    await kernel.run(task.id, "start", command(task), { ...await resolve(config, access, task, async () => {}), directFreeChatFastPath: false }, access);
    const completed = await settled(kernel, task.id);
    assert.equal(completed.status, "awaiting_answer", completed.error);
    assert.equal(requests.length, 2);
    assert.equal(completed.usage.modelCalls, 2);
    for (const wire of requests) {
      assert.deepEqual(wire.options, { temperature: 0, num_ctx: 8192, num_predict: 768 });
      assert.equal(wire.shift, false);
      assert.equal(wire.truncate, false);
      assert.equal(wire.think, false);
    }
    assert.equal(completed.reply?.meta?.runTrace?.inputTokens, 412);
    assert.equal(completed.reply?.meta?.runTrace?.contextBudget?.windowTokens, 8192);
    runnerStatusAvailable = false;
    await kernel.run(completed.id, "answer", {
      ...command(completed), message: { id: "user-2", role: "user", content: "请继续给出两步行动。" },
    }, { ...await resolve(config, access, completed, async () => {}), directFreeChatFastPath: false }, access);
    const continued = await settled(kernel, completed.id);
    assert.equal(continued.status, "awaiting_answer", continued.error);
    assert.equal(requests.length, 4, "a transient status failure still uses the native chat endpoint");
    assert.equal(continued.usage.modelCalls, 4);
    assert.equal(continued.reply?.meta?.runTrace?.modelCalls, 2);
    assert.deepEqual(requests.map(wire => Boolean(wire.format.properties.operation)), [true, false, true, false]);
    for (const wire of requests.slice(2)) {
      assert.deepEqual(wire.options, { temperature: 0, num_ctx: 4096, num_predict: 768 });
    }
  } finally {
    await kernel.close();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("local Ollama resumes an empty length-limited clarification with a smaller wire prompt", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-ollama-length-retry-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const requests: OllamaChatRequest[] = [];
  const provider = createServer(async (req, res) => {
    if (req.url === "/api/ps") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const request: OllamaChatRequest = JSON.parse(body);
    requests.push(request);
    const planning = request.response_format.json_schema.name === "chat_intent";
    const firstAnswer = !planning && requests.length === 2;
    const content = planning ? conversationIntent : firstAnswer ? "" : reply("先整理两份后端项目案例。");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      choices: [{ index: 0, finish_reason: firstAnswer ? "length" : "stop", message: { role: "assistant", content } }],
    }));
  });
  provider.listen(0, "127.0.0.1");
  try {
    await once(provider, "listening");
    const address = provider.address();
    assert.ok(address && typeof address === "object");
    const config = { kind: "model" as const, modelSettings: {
      provider: "ollama" as const, model: "gemma4:e2b-it-qat", baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "",
    } };
    const clarification = "以下是我的澄清回答：\n1. 主攻 Java 后端，备选内部工具开发。\n2. 看重通勤和稳定。";
    const data = input("synthetic-ollama-clarification");
    data.runtimeBinding = careerRuntimeBinding(config);
    data.conversation.messages[0]!.content = clarification;
    const resolve = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} });
    const created = await kernel.createTask(data, access);
    await kernel.run(created.id, "start", command(created), await resolve(config, access, created, async () => {}), access);
    const paused = await settled(kernel, created.id);
    assert.equal(paused.partialOutput?.text, "");
    assert.equal(paused.error, "model_output_incomplete");
    assert.equal(paused.usage.modelCalls, 2);
    await kernel.run(paused.id, "resume", command(paused), await resolve(config, access, paused, async () => {}), access);
    const resumed = await settled(kernel, paused.id);
    assert.equal(resumed.status, "awaiting_answer", resumed.error);
    assert.equal(resumed.usage.modelCalls, 3);
    assert.deepEqual(resumed.reply?.meta?.runTrace?.activity?.map(step => [step.stage, step.reason]), [
      ["accepted", undefined], ["generating", undefined], ["validating", undefined],
      ["generating", undefined], ["stopped", "incomplete"],
      ["resumed", undefined], ["generating", undefined], ["validating", undefined],
    ]);
    assert.equal(resumed.reply?.meta?.runTrace?.modelCalls, 3);
    assert.deepEqual(requests.map(request => request.response_format.json_schema.name),
      ["chat_intent", "agent_free_chat_reply", "agent_free_chat_reply"], "resume must reuse the completed intent check");
    for (const request of requests) assert.equal(request.reasoning_effort, "none");
    const retryPrompt = requests[2]!.messages.at(-1)!.content;
    assert.ok(Buffer.byteLength(retryPrompt) < 6_000);
    assert.equal(JSON.parse(retryPrompt.split("\n\n").at(-1)!).conversation.messages[0].content, clarification);
  } finally {
    await kernel.close();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("pause and revoke fence a late conversational output and release the selected runtime exactly once",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-late-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();let releases=0;
  try{
    const created=await kernel.createTask(input("synthetic-chat-late"),access);
    await kernel.run(created.id,"start",command(created),{runtimeFingerprint:"same-native-generation",reasoner:async()=>{entered.resolve();return finish.promise;},release:()=>releases++},access);
    await entered.promise;let task=await read(kernel,created.id);await kernel.stop(task.id,task.revision,false,access);task=await read(kernel,task.id);assert.equal(task.status,"paused");
    finish.resolve(reply("这个迟到回答不能采用。"));await delay(20);task=await read(kernel,task.id);assert.equal(task.reply,undefined);assert.equal(task.conversation.messages.length,1);assert.equal(releases,1);
    let changedRelease=0;await assert.rejects(kernel.run(task.id,"resume",command(task),{runtimeFingerprint:"changed-native-generation",reasoner:async()=>reply(),release:()=>changedRelease++},access),/runtime_authorization_changed_new_task_required/);assert.equal(changedRelease,1);
    await kernel.stop(task.id,task.revision,true,access);task=await read(kernel,task.id);assert.equal(task.status,"revoked");assert.equal(task.usage.modelCalls,1);
    await assert.rejects(kernel.run(task.id,"resume",command(task),{runtimeFingerprint:"same-native-generation",reasoner:async()=>reply()},access),/task_not_runnable/);
  }finally{finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("host restart preserves the root history and usage but never replays a conversational request",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-restart-"));let kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<string>();let calls=0;
  try{
    let task=await kernel.createTask(input("synthetic-chat-restart"),access);
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"same-native-generation",reasoner:async()=>{calls++;entered.resolve();return finish.promise;}},access);await entered.promise;
    await kernel.close();kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});task=await read(kernel,task.id);assert.equal(task.status,"interrupted");assert.equal(task.usage.modelCalls,1);assert.equal(calls,1);
    finish.resolve(reply("过期"));await delay(20);assert.equal((await read(kernel,task.id)).reply,undefined);
    await kernel.run(task.id,"resume",command(task),{runtimeFingerprint:"same-native-generation",reasoner:async()=>{calls++;return reply("明确恢复后的回答。");}},access);task=await settled(kernel,task.id);
    assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(calls,2);assert.equal(task.conversation.messages[0]!.id,"user-1");
  }finally{finish.resolve(reply());await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("an oversized output is preserved in full as an owner-scoped artifact, never clipped or silently retried",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"betterme-free-chat-overflow-")),kernel=new AgentTaskKernel({ownerId:"synthetic-owner",directory});
  try{
    let task=await kernel.createTask(input("synthetic-chat-overflow"),access),calls=0;const output=reply("长输出不丢尾部。".repeat(18000)+"OUTPUT-END");
    await kernel.run(task.id,"start",command(task),{runtimeFingerprint:"same-native-generation",reasoner:async()=>{calls++;return output;}},access);task=await settled(kernel,task.id);
    assert.equal(task.status,"budget_exhausted");assert.equal(task.error,"decision_output_budget");assert.equal(task.reply,undefined);assert.equal(calls,1);assert.equal(task.usage.modelCalls,1);
    const artifact=task.outputArtifacts![0]!;assert.equal(artifact.bytes,Buffer.byteLength(output));assert.equal((await kernel.readOutput(task.id,artifact.id)).text,output);
    await assert.rejects(kernel.readOutput(task.id,"out_"+"0".repeat(32)),/task_output_not_found/);
    const stored=await readPrivateJson(path.join(directory,`${task.id}.json`));assert.ok(JSON.stringify(stored).length<15000,"task state remains readable rather than overflowing its durable envelope");
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
});

test("configured provider observations bind to each returned wire and stay out of repair prompts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-provider-observation-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const requests: Array<{ objective: string; observations: Array<Record<string, unknown>> }> = [];
  const plannedRequests: string[] = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const envelope = JSON.parse(body);
    const state = JSON.parse(envelope.messages.at(-1).content.split("\n\n").at(-1));
    if (state.available && Array.isArray(state.skillCatalog) && typeof state.latestRequest?.content === "string") {
      plannedRequests.push(state.latestRequest.content);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id: "intent", object: "chat.completion", model: envelope.model,
        usage: { prompt_tokens: 17, completion_tokens: 6, total_tokens: 23 },
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: conversationIntent } }] }));
      return;
    }
    assert.ok(Array.isArray(state.observations), "reply and repair prompts carry their public observations");
    requests.push(state);
    const first = !state.observations.length;
    if (state.objective === "transport-failed") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "synthetic unavailable" } }));
      return;
    }
    const overflow = state.objective === "overflow";
    const text = overflow ? "x".repeat(126001) : first ? "invalid fixed candidate" : reply("完整修复");
    const usage = overflow ? undefined : first ? { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 } : { completion_tokens: 13 };
    // A delayed loopback response bounds the observed time from below.
    await delay(12);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ id: "synthetic", object: "chat.completion", model: envelope.model, usage,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }] }));
  });
  provider.listen(0, "127.0.0.1");
  const deps = { nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: async () => {} };
  const resolver = createCareerTaskRuntimeResolver(deps);
  const forged = createCareerTaskRuntimeResolver({ ...deps, reasoner: async () => async () => ({
    text: reply("脚本回复"), providerObservation: { wallMs: 12345, inputTokens: 9999 }, providerCallOrdinal: 975,
  }) });
  try {
    await once(provider, "listening");
    const address = provider.address();
    assert.ok(address && typeof address === "object");
    const rt = { kind: "model" as const, modelSettings: { provider: "custom" as const, baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "loopback", apiKey: "synthetic" } };
    const runtimeBinding = careerRuntimeBinding(rt);
    for (const objective of ["repair", "overflow", "transport-failed", "forged"]) {
      const data = { ...input("provider-audit-" + objective), objective, runtimeBinding };
      const task = await kernel.createTask(data, access);
      const runtime = await (objective === "forged" ? forged : resolver)(rt, access, task, async () => {});
      await kernel.run(task.id, "start", command(task), runtime, access);
      const terminal = await settled(kernel, task.id);
      assert.doesNotMatch(JSON.stringify(terminal), /providerObservation|providerCallOrdinal/);
      const record = await readPrivateJson(path.join(directory, task.id + ".json")) as { recent: Array<{
        kind: string; delivery?: string; providerCallOrdinal?: number; providerObservation?: { wallMs: number; inputTokens?: number; outputTokens?: number }
      }> };
      const outputs = record.recent.filter(row => ["free_chat_output", "free_chat_output_artifact"].includes(row.kind));
      const plans = outputs.filter(row => row.delivery === "plan");
      const attempts = outputs.filter(row => row.delivery !== "plan");
      if (objective === "forged") {
        assert.deepEqual(plans, [], "the injected reasoner keeps the original reply protocol");
      } else {
        assert.equal(plans.length, 1, "each turn is classified exactly once, including a repaired reply");
        assert.equal(plans[0]!.providerCallOrdinal, 1);
        assert.equal(plans[0]!.providerObservation?.inputTokens, 17);
        assert.equal(plans[0]!.providerObservation?.outputTokens, 6);
      }
      if (objective === "transport-failed") {
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.usage.modelCalls, 2);
        assert.deepEqual(attempts, []);
      } else if (objective === "forged") {
        assert.equal(terminal.status, "awaiting_answer");
        assert.equal(terminal.usage.modelCalls, 1);
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0]!.providerObservation, undefined);
        assert.equal(attempts[0]!.providerCallOrdinal, undefined);
      } else {
        const overflow = objective === "overflow";
        assert.equal(terminal.status, overflow ? "budget_exhausted" : "awaiting_answer", terminal.error);
        assert.equal(terminal.usage.modelCalls, overflow ? 2 : 3);
        assert.deepEqual(attempts.map(r => r.kind), overflow ? ["free_chat_output_artifact"] : ["free_chat_output", "free_chat_output"]);
        assert.deepEqual(attempts.map(r => r.providerCallOrdinal), overflow ? [2] : [2, 3]);
        const counts = attempts.map(row => {
          assert.ok(row.providerObservation);
          const { wallMs, ...tokens } = row.providerObservation;
          assert.ok(Number.isSafeInteger(wallMs) && wallMs >= 8);
          return tokens;
        });
        assert.deepEqual(counts, overflow ? [{}] : [{ inputTokens: 21, outputTokens: 7 }, { outputTokens: 13 }]);
      }
    }
    assert.deepEqual(plannedRequests, Array(3).fill(input().conversation.messages[0]!.content));
    assert.equal(requests.length, 4);
    const repair = requests.find(r => r.objective === "repair" && r.observations.length);
    assert.ok(repair);
    assert.ok(repair.observations.some(row => row.output === "invalid fixed candidate"));
    assert.ok(repair.observations.every(row => row.output !== conversationIntent && row.kind !== "chat_conversation"));
    assert.ok(repair.observations.every(row => !("providerObservation" in row) && !("providerCallOrdinal" in row)));
  } finally {
    resolver.close();
    forged.close();
    await kernel.close();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("free_chat accepts clarification_bundle and next_steps cards with zero tool execution and rejects empty bundles", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-free-chat-clarify-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    let task = await kernel.createTask(input("synthetic-chat-clarify-1"), access);
    let calls = 0;
    await kernel.run(
      task.id,
      "start",
      command(task),
      {
        runtimeFingerprint: "same-native-generation",
        reasoner: async () => {
          if (++calls === 1) {
            return JSON.stringify({
              kind: "reply",
              content: "空问题应被契约拒绝",
              actions: [{ type: "clarification_bundle", title: "无效卡片", questions: [] }],
            });
          }
          return JSON.stringify({
            kind: "reply",
            content: "先给初步判断，请确认以下关键约束。",
            actions: [
              {
                type: "clarification_bundle",
                title: "确认求职底线",
                questions: [
                  {
                    id: "q1",
                    prompt: "能否接受出差？",
                    selection: "single",
                    options: [{ id: "no", label: "不出差" }],
                  },
                ],
              },
              {
                type: "next_steps",
                title: "下一步建议",
                items: [{ id: "s1", label: "简历重构对照", prompt: "用表格输出简历重构建议" }],
              },
            ],
          });
        },
      },
      access,
    );
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(task.usage.modelCalls, 2);
    assert.equal(task.usage.toolCalls, 0);
    const clarify = task.reply!.actions!.find((card) => card.type === "clarification_bundle");
    const nextSteps = task.reply!.actions!.find((card) => card.type === "next_steps");
    assert.ok(clarify && clarify.type === "clarification_bundle");
    assert.equal(clarify.questions[0]!.allowFreeText, true);
    assert.equal(clarify.questions[0]!.canSkip, true);
    assert.ok(nextSteps && nextSteps.type === "next_steps");
    assert.equal(nextSteps.items[0]!.label, "简历重构对照");
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("free_chat repairs Markdown pipe escapes in JSON strings and accepts strategy_briefing cards with zero side effects", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-free-chat-strategy-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    let task = await kernel.createTask(input("synthetic-chat-strategy-1"), access);
    let calls = 0;
    await kernel.run(
      task.id,
      "start",
      command(task),
      {
        runtimeFingerprint: "same-native-generation",
        reasoner: async () => {
          calls++;
          // Intentionally emit single-backslash `\|` inside a JSON string (common LLM Markdown table bug)
          return `{"kind":"reply","content":"| 模块 | 原文问题 |\\n| --- | --- |\\n| 页眉 | 包含 Male \\| Age: 24 |","actions":[{"type":"strategy_briefing","title":"90 天无差旅外企方案","executiveSummary":"先封死背调口径，再分三层投递。","anchors":[{"label":"现实底线","value":"18K+","detail":"去高标价跑起面试量"}],"riskChecklist":["离职证明只写协商一致解除"],"bilingualScripts":[{"scenario":"协商解除","en":"Due to business restructuring, we reached a mutual separation.","zh":"因业务线调整，双方友好协商一致解除。"}],"pathMatrix":[{"tier":"中小欧美外企","targetProfile":"20-200 人研发","salaryRange":"18-24K","workMode":"每周 1-2 天居家","tactic":"技术官直筛"}],"resumeRefactor":[{"section":"页眉","issue":"含照片与薪资","action":"删除照片与薪资"}],"phases":[{"window":"第 1-2 周","title":"止损与重构","actions":"锁离职证明并压至 2 页","gate":"证明合规后再投递"}]}]}`;
        },
      },
      access,
    );
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(calls, 1, "JSON envelope escape repair must prevent unnecessary model retries");
    assert.equal(task.usage.modelCalls, 1);
    assert.equal(task.usage.toolCalls, 0);
    assert.ok(task.reply!.content.includes("Male \\| Age: 24"));
    const briefing = task.reply!.actions!.find((card) => card.type === "strategy_briefing");
    assert.ok(briefing && briefing.type === "strategy_briefing");
    assert.equal(briefing.anchors[0]!.value, "18K+");
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("free_chat /answer with explicit contextUpdate updates shared context in-place and accepts resume_share_request cards", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-free-chat-context-update-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    let task = await kernel.createTask(input("synthetic-chat-context-update"), access);
    const seenContexts: Array<unknown> = [];
    let calls = 0;
    const runtime: CareerTaskRuntime = {
      runtimeFingerprint: "same-native-generation",
      reasoner: async (prompt) => {
        calls++;
        const state = JSON.parse(prompt.split("\n\n").at(-1)!);
        seenContexts.push(state.conversation.context);
        if (calls === 1) {
          return JSON.stringify({
            kind: "reply",
            content: "我目前尚未读取你的脱敏简历字段。请授权共享脱敏简历，我将直接结合已确认偏好继续。",
            actions: [
              {
                type: "resume_share_request",
                title: "申请读取脱敏简历并继续",
                reason: "需要读取脱敏技能与项目经历以提炼技能雷达维度。",
                fieldsSummary: "仅简介、技能与可见经历要点",
                continuePrompt: "我已授权读取当前脱敏简历字段，请继续生成技能维度。",
              },
            ],
          });
        }
        return reply("已读取脱敏简历并完成技能维度分析。");
      },
    };
    await kernel.run(task.id, "start", command(task), runtime, access);
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(task.reply?.actions?.[0]?.type, "resume_share_request");
    assert.equal(seenContexts[0], undefined);

    const updatedContext = { resumeSummary: { headline: "全栈工程师", skills: ["TypeScript", "React"] } };
    await kernel.run(
      task.id,
      "answer",
      {
        ...command(task),
        message: { id: "user-2", role: "user", content: "我已授权读取当前脱敏简历字段，请继续生成技能维度。" },
        contextUpdate: updatedContext,
      },
      runtime,
      access,
    );
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(task.turn, 2);
    assert.equal(task.usage.modelCalls, 2);
    assert.deepEqual(seenContexts[1], updatedContext);
    assert.deepEqual(task.conversation.context, updatedContext);
    assert.equal(task.conversation.messages.length, 4);
    assert.ok(task.events.some((ev) => ev.kind === "answer" && ev.detail.includes("shared context")));

    // contextUpdate is rejected on single-turn responseContract tasks
    const contractTask = await kernel.createTask(
      {
        kind: "free_chat",
        workspaceKey: "synthetic-contract",
        responseContract: "resume_replacement_v1",
        objective: "单轮合同测试",
        runtimeBinding: binding,
        consent: true,
        idempotencyKey: "synthetic-contract-no-context-update",
        conversation: { messages: [{ id: "c-1", role: "user", content: "只返回单条建议" }] },
      },
      access,
    );
    await assert.rejects(
      kernel.run(
        contractTask.id,
        "start",
        {
          ...command(contractTask),
          contextUpdate: updatedContext,
        } as never,
        runtime,
        access,
      ),
      /task_kind_not_supported_by_operation|task_not_runnable|answer_required_or_unexpected/,
    );
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("free_chat repairs over-escaped Ollama Markdown newlines while keeping code fences intact, and normalizes loose clarification bundles", async () => {
  const codePreserved = normalizeOverEscapedMarkdown(
    '说明：\\n\\n### 第一阶段\\n\\n* 核心定位\\n\\n```js\\nconst literal = "a\\\\nb\\\\nc";\\n```',
  );
  assert.ok(codePreserved.includes("\n\n### 第一阶段\n\n* 核心定位"));
  assert.ok(codePreserved.includes('const literal = "a\\nb\\nc";'));

  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-free-chat-ollama-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    let task = await kernel.createTask(input("synthetic-chat-ollama-fix"), access);
    let calls = 0;
    await kernel.run(
      task.id,
      "start",
      command(task),
      {
        runtimeFingerprint: "same-native-generation",
        reasoner: async () => {
          calls++;
          if (calls === 1) {
            return JSON.stringify({
              kind: "reply",
              content: JSON.stringify({
                type: "clarification_bundle",
                title: "职业方向与目标收敛卡",
                description: "请聚焦以下约束：",
                questions: [
                  {
                    id: 1,
                    question: "核心职业目标：请选择一个主要方向：A) 全栈/AI 工程；B) Agent 架构；C) 团队领导力；D) 其他",
                    options: [],
                  },
                  {
                    id: 1,
                    question: "目标岗位类型？（例如：AI应用架构师）",
                    options: [],
                  },
                ],
              }),
              actions: [],
            });
          }
          return JSON.stringify({
            kind: "reply",
            content: "好的。\\n\\n### 阶段一\\n\\n| 模块 | 动作 |\\n| --- | --- |\\n| 简介 | 保留 |",
          });
        },
      },
      access,
    );
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.equal(task.reply?.content, "请聚焦以下约束：");
    const clarify = task.reply?.actions?.find((card) => card.type === "clarification_bundle");
    assert.ok(clarify && clarify.type === "clarification_bundle");
    assert.equal(clarify.questions.length, 2);
    assert.notEqual(clarify.questions[0]!.id, clarify.questions[1]!.id);
    assert.deepEqual(
      clarify.questions[0]!.options.map((opt) => opt.id),
      ["A", "B", "C", "D"],
    );
    assert.equal(clarify.questions[1]!.options.length, 0);

    await kernel.run(
      task.id,
      "answer",
      { ...command(task), message: { id: "user-2", role: "user", content: "继续输出规划" } },
      {
        runtimeFingerprint: "same-native-generation",
        reasoner: async () =>
          JSON.stringify({
            kind: "reply",
            content: "好的。\\n\\n### 阶段一\\n\\n| 模块 | 动作 |\\n| --- | --- |\\n| 简介 | 保留 |",
          }),
      },
      access,
    );
    task = await settled(kernel, task.id);
    assert.equal(task.status, "awaiting_answer", task.error);
    assert.ok(task.reply?.content.includes("\n\n### 阶段一\n\n| 模块 | 动作 |"));
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Ollama context overflow keeps required text and uses zero model calls", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-chat-overflow-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    const data = input("local-context-overflow");
    data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
      provider: "ollama", baseUrl: "http://localhost:11434/v1", model: "fixture",
    } });
    const text = "完整材料必须保留。".repeat(400);
    data.conversation.messages[0]!.content = text;
    const task = await kernel.createTask(data, access);
    let calls = 0;
    await kernel.run(task.id, "start", command(task), {
      runtimeFingerprint: "local-window",
      reasoner: async () => { calls++; return reply(); },
    }, access);
    const finished = await settled(kernel, task.id);
    assert.equal(finished.error, "local_chat_context_limit");
    assert.equal(finished.usage.modelCalls, 0);
    assert.equal(calls, 0);
    assert.equal(finished.conversation.messages[0]?.content, text);
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Ollama folds only older assistant prose and keeps earlier user constraints", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-chat-folding-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    const data = input("local-context-folding");
    data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
      provider: "ollama", baseUrl: "http://localhost:11434/v1", model: "fixture",
    } });
    const earlier = "重要约束：只参与测试，没有负责上线。";
    const latest = "按上面约束给出一条简历建议。";
    data.conversation.messages = [
      { id: "only-test", role: "user", content: earlier },
      { id: "verbose", role: "assistant", content: "旧回复冗长内容。".repeat(380) },
      { id: "clarify", role: "assistant", content: "你希望简历突出哪条经历？" },
      { id: "latest", role: "user", content: latest },
    ];
    const task = await kernel.createTask(data, access);
    let sentBytes = 0;
    await kernel.run(task.id, "start", command(task), {
      runtimeFingerprint: "local-window",
      reasoner: async prompt => {
        sentBytes = Buffer.byteLength(prompt);
        assert.ok(prompt.includes(earlier));
        assert.ok(prompt.includes(latest));
        assert.ok(prompt.includes("你希望简历突出哪条经历"));
        assert.doesNotMatch(prompt, /旧回复冗长内容/);
        return reply();
      },
    }, access);
    const finished = await settled(kernel, task.id);
    assert.equal(finished.status, "awaiting_answer", finished.error);
    assert.equal(finished.reply?.meta?.runTrace?.contextBudget?.foldedReplies, 1);
    const send = finished.events.find(item => item.kind === "model")!;
    const receipt = finished.events.find(item => item.trace?.resultOf === send.sequence)!;
    const context = send.trace!.context!;
    assert.equal(send.trace?.phase, "free_chat");
    assert.equal(send.trace?.turn, finished.turn);
    assert.equal(receipt.trace?.outcome, "ok");
    assert.ok(receipt.trace!.elapsedMs! >= 0);
    assert.equal(receipt.trace?.inputTokens, undefined);
    assert.equal(context.budget?.foldedReplies, 1);
    assert.equal(context.afterBytes, sentBytes);
    assert.ok(context.beforeBytes > context.afterBytes);
    assert.equal(context.parts.find(item => item.kind === "history")?.reason, "history_window");
    assert.equal(context.parts.reduce((n, item) => n + item.beforeBytes, 0), context.beforeBytes);
    assert.equal(context.parts.reduce((n, item) => n + item.afterBytes, 0), context.afterBytes);
    assert.doesNotMatch(JSON.stringify(finished.events.map(item => telemetry(item.trace))), /旧回复冗长|只参与测试|你希望简历|only-test/);
    assert.doesNotMatch(JSON.stringify(finished.events.map(item => item.trace)), digestSecrets);
    assert.ok(finished.conversation.messages.some(message => message.id === "verbose"));
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

for (const provider of ["ollama", "openai-compatible"] as const)
test(provider + " discards previously shared context projections after owner revokes sharing", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-chat-withdrawal-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  try {
    const data = input("local-context-revoke");
    data.rootScopeKey = "synthetic-revoked-chat-scope";
    data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
      provider, baseUrl: provider === "ollama" ? "http://localhost:11434/v1" : "https://example.invalid/v1", model: "fixture",
    } });
    data.conversation.context = { sharedMemory: "PRIVATE_SCOPE_FIXTURE" };
    data.conversation.messages[0]!.references = [{ type: "resume_text", text: "PRIVATE_QUOTE_FIXTURE", sourceLabel: "合成原文" }];
    data.conversation.messages[0]!.attachments = [{ name: "private-fixture.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    const created = await kernel.createTask(data, access);
    const runtime: CareerTaskRuntime = {
      runtimeFingerprint: "local-window",
      supportsImages: true,
      supportsChatPlanning: provider === "openai-compatible",
      reasoner: async (prompt, _signal, _phase, images, _source, contract) => {
        if (contract?.mode === "chat_intent") {
          if (prompt.includes("新的公开问题")) {
            assert.doesNotMatch(prompt, /PRIVATE_(SCOPE|QUOTE|REPLY)_FIXTURE/);
            assert.equal(images?.length, 0);
          }
          return JSON.stringify({ operation: "对话交互", action: "text", question: "", skills: [], count: 0,
            languages: [], layout: "without_headings", topics: [], criteria: [] });
        }
        if (prompt.includes("新的公开问题")) {
          assert.doesNotMatch(prompt, /PRIVATE_(SCOPE|QUOTE|REPLY)_FIXTURE/);
          assert.equal(images?.length, 0);
          return reply("按照新的公开问题回复。");
        }
        assert.match(prompt, /PRIVATE_SCOPE_FIXTURE/);
        assert.equal(images?.length, 1);
        return reply("PRIVATE_REPLY_FIXTURE");
      },
    };
    await kernel.run(created.id, "start", command(created), runtime, access);
    const shared = await settled(kernel, created.id);
    assert.equal(shared.status, "awaiting_answer", shared.error);
    await kernel.run(created.id, "answer", { ...command(shared), contextUpdate: null,
      message: { id: "no-longer-shared", role: "user", content: "新的公开问题" },
    }, runtime, access);
    const revoked = await settled(kernel, created.id);
    assert.equal(revoked.status, "awaiting_answer", revoked.error);
    assert.ok(revoked.conversation.messages.some(message => message.content === "PRIVATE_REPLY_FIXTURE"));
    const child = FreeChatTaskSchema.parse(await kernel.createTask({
      ...input("handoff-after-withdrawal"), parentTaskId: revoked.id, rootScopeKey: data.rootScopeKey,
      handoff: { sourceRevision: revoked.revision },
      conversation: { messages: [{ id: "continue", role: "user", content: "换模型继续" }] },
    }, access));
    assert.doesNotMatch(JSON.stringify(child.conversation), /PRIVATE_|private-fixture|data:image/);
    assert.ok(child.conversation.messages.some(item => item.content === "按照新的公开问题回复。"));
    assert.ok(child.conversation.messages.some(item => item.id === "user-1"));
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("authorized plain local chat cannot reopen delivery planning or accept a card", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-conversation-envelope-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("synthetic-plain-local-conversation");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "synthetic-local", baseUrl: "http://127.0.0.1:11434/v1",
  } });
  data.conversation.messages[0]!.content = "你好，打个招呼，不需要查看任何材料。";
  const task = await kernel.createTask(data, access);
  const checks: boolean[] = [];
  let calls = 0;
  const expected = "你好，今天想聊点什么？";
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "synthetic-plain-local", supportsChatPlanning: true,
    readLocalChatWindow: async () => 8192,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      calls++;
      if (calls === 1) return JSON.stringify({ ...intent, operation: "对话交互", layout: "with_headings",
        criteria: ["保持中文，不复述旧名称"], languages: ["zh", "en"] });
      const protocol = careerTaskProtocol(phase, source, contract);
      checks.push(contract?.plainReply === true, !prompt.includes("plan_delivery"), prompt.includes("保持中文，不复述旧名称"),
        protocol.schema.safeParse({ kind: "reply", content: expected }).success,
        !protocol.schema.safeParse({ kind: "plan_delivery", content: expected }).success,
        !protocol.schema.safeParse({ kind: "reply", content: expected, actions: [] }).success);
      if (calls === 2) return JSON.stringify({ kind: "plan_delivery", content: "错误标记不能成为正文。" });
      return JSON.stringify({ kind: "reply", content: expected });
    },
  }, access);
  const ready = await settled(kernel, task.id);
  assert.deepEqual(checks, Array.from({ length: 12 }, () => true));
  assert.equal(ready.status, "awaiting_answer");
  assert.equal(ready.reply?.content, expected);
  assert.equal(ready.usage.modelCalls, 3);
  assert.equal(ready.usage.toolCalls, 0);
  assert.ok(ready.events.some(e => e.detail.includes("invalid_plain_chat_reply")));
});

test("a local counted literal request drafts and verifies without asking the model to plan again", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-confirmed-delivery-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const data = input("synthetic-local-confirmed-delivery");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "synthetic-local", baseUrl: "http://127.0.0.1:11434/v1",
  } });
  data.conversation.messages[0]!.content = "给我两条独立的复习建议。";
  const task = await kernel.createTask(data, access);
  const names: string[] = [];
  const responses = [
    { ...intent, operation: "对话交互", layout: "literal", count: 2, criteria: ["两条独立建议"] },
    draft(["关书复述概念。", "隔天做同类题。"]),
    reviewed([1, "关书复述概念。"]),
  ];
  await kernel.run(task.id, "start", command(task), {
    runtimeFingerprint: "synthetic-local-delivery", supportsChatPlanning: true,
    readLocalChatWindow: async () => 8192,
    reasoner: async (_prompt, _signal, phase, _images, source, contract) => {
      names.push(careerTaskProtocol(phase, source, contract).name);
      assert.notEqual(contract?.plainReply, true);
      return JSON.stringify(responses.shift());
    },
  }, access);
  const ready = await settled(kernel, task.id);
  assert.deepEqual(names, ["chat_intent", "chat_delivery_draft", "chat_delivery_review"]);
  assert.equal(ready.reply?.content, "关书复述概念。\n\n隔天做同类题。");
  assert.equal(ready.usage.toolCalls, 0);
});

test("manually resuming a saved ordinary correction uses the strict reply contract without reopening intent", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-local-correction-resume-"));
  let kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
  const data = input("synthetic-local-correction-resume");
  data.runtimeBinding = careerRuntimeBinding({ kind: "model", modelSettings: {
    provider: "ollama", model: "synthetic-local", baseUrl: "http://127.0.0.1:11434/v1",
  } });
  const request = "更正当前代号为晚枫；不复述已作废的代号。";
  data.conversation.messages = [
    { id: "initial", role: "user", content: "虚构任务代号早松。" },
    { id: "correction", role: "user", content: request },
  ];
  let calls = 0;
  const runtime: CareerTaskRuntime = {
    runtimeFingerprint: "synthetic-local-correction-resume", supportsChatPlanning: true,
    readLocalChatWindow: async () => 8192,
    reasoner: async (prompt, _signal, phase, _images, source, contract) => {
      calls++;
      if (careerTaskProtocol(phase, source, contract).name === "chat_intent") {
        assert.equal(calls, 1, "restoring a confirmed intent does not ask the model to classify again");
        return JSON.stringify({ ...intent, operation: "对话交互", criteria: ["使用新代号，不复述旧值"], languages: ["zh", "en"] });
      }
      if (calls <= 3) return JSON.stringify({ kind: "plan_delivery", content: "不合格回包" });
      assert.equal(contract?.plainReply, true);
      assert.ok(prompt.includes(request));
      return JSON.stringify({ kind: "reply", content: "当前代号是晚枫。" });
    },
  };
  try {
    const created = await kernel.createTask(data, access);
    await kernel.run(created.id, "start", command(created), runtime, access);
    const failed = await settled(kernel, created.id);
    assert.equal(failed.error, "decision_repair_exhausted");
    assert.equal(calls, 3);
    assert.equal(failed.usage.modelCalls, calls);
    await kernel.close();
    kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory });
    const restored = await read(kernel, created.id);
    assert.equal(restored.error, "decision_repair_exhausted");
    assert.equal(calls, 3);
    await kernel.run(created.id, "resume", command(restored), runtime, access);
    const result = await settled(kernel, created.id);
    assert.equal(result.status, "awaiting_answer", result.error);
    assert.equal(result.turn, restored.turn);
    assert.equal(result.usage.modelCalls, restored.usage.modelCalls + 1);
    assert.equal(result.usage.toolCalls, 0);
    assert.equal(result.reply?.content, "当前代号是晚枫。");
    assert.equal(result.conversation.messages.filter(message => message.id === "correction").length, 1);
  } finally {
    await kernel.close();
    await rm(directory, { recursive: true, force: true });
  }
});
