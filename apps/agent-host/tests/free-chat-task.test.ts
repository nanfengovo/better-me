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
import { readPrivateJson } from "../src/identity/private-json.js";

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
    const runtime:CareerTaskRuntime={runtimeFingerprint:"same-native-generation",reasoner:async prompt=>++calls===1?{text:partial,finishReason:"length"}:(assert.ok(prompt.includes(partial.replace(/"/g,'\\"'))),{text:reply("完整重新核对后的回答。"),finishReason:"stop"})};
    await kernel.run(task.id,"start",command(task),runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.status,"paused");assert.equal(task.error,"model_output_incomplete");assert.equal(task.reply,undefined);assert.equal(task.partialOutput!.text,partial);assert.equal(calls,1);
    await kernel.run(task.id,"resume",command(task),runtime,access);task=await settled(kernel,task.id);
    assert.equal(task.status,"awaiting_answer",task.error);assert.equal(task.usage.modelCalls,2);assert.equal(task.partialOutput,undefined);assert.equal(task.reply!.meta!.completeness,"complete");
  }finally{await kernel.close();await rm(directory,{recursive:true,force:true});}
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
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const envelope = JSON.parse(body);
    const state = JSON.parse(envelope.messages.at(-1).content.split("\n\n").at(-1));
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
        kind: string; providerCallOrdinal?: number; providerObservation?: { wallMs: number; inputTokens?: number; outputTokens?: number }
      }> };
      const attempts = record.recent.filter(row => ["free_chat_output", "free_chat_output_artifact"].includes(row.kind));
      if (objective === "transport-failed") {
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.usage.modelCalls, 1);
        assert.deepEqual(attempts, []);
      } else if (objective === "forged") {
        assert.equal(terminal.status, "awaiting_answer");
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0]!.providerObservation, undefined);
        assert.equal(attempts[0]!.providerCallOrdinal, undefined);
      } else {
        const overflow = objective === "overflow";
        assert.equal(terminal.status, overflow ? "budget_exhausted" : "awaiting_answer");
        assert.equal(terminal.usage.modelCalls, overflow ? 1 : 2);
        assert.deepEqual(attempts.map(r => r.kind), overflow ? ["free_chat_output_artifact"] : ["free_chat_output", "free_chat_output"]);
        assert.deepEqual(attempts.map(r => r.providerCallOrdinal), overflow ? [1] : [1, 2]);
        const counts = attempts.map(row => {
          assert.ok(row.providerObservation);
          const { wallMs, ...tokens } = row.providerObservation;
          assert.ok(Number.isSafeInteger(wallMs) && wallMs >= 8);
          return tokens;
        });
        assert.deepEqual(counts, overflow ? [{}] : [{ inputTokens: 21, outputTokens: 7 }, { outputTokens: 13 }]);
      }
    }
    assert.equal(requests.length, 4);
    const repair = requests.find(r => r.objective === "repair" && r.observations.length);
    assert.ok(repair);
    assert.ok(repair.observations.some(row => row.output === "invalid fixed candidate"));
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
