import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  AgentChatContextSchema, careerRuntimeBinding, conversationActivities, FreeChatTaskSchema,
  type FreeChatTask, type FreeChatTaskCreate,
} from "@better-me/agent-contracts";
import { bindResumeScope, readResumeSections, resumeDirectory } from "../src/kernel/resume-map.js";
import { prepareResumeReading, finishResumePage, selectedResume } from "../src/kernel/resume-reading.js";
import { freeChatPrompt } from "../src/kernel/free-chat.js";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { recordProviderObservation } from "../src/tasks/provider-observation.js";

/** Telemetry stays content-free. Owner-visible digests are checked separately. */
const telemetry = (trace: unknown) => { const { digest: _d, memory: _m, compaction: _c, ...rest } = (trace ?? {}) as Record<string, unknown>; return rest; };
const digestSecrets = /apiKey|sourceFingerprint|providerObservation|providerCallOrdinal|Authorization|Bearer /u;


const access = { session: "synthetic-reading-session", valid: async () => true };
const binding = careerRuntimeBinding({
  kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434/v1" },
});
const objective = "根据当前的简历有什么建议";
const intent = {
  operation: "简历诊断", action: "text", question: "", skills: [], count: 0,
  languages: ["zh"], criteria: [], topics: [], layout: "without_headings",
};
const advice = "建议补充测试环境和所验证的异常分支，写清自己参与的部分。";
const finding = (source: string) => ({ source, advice });

function fixture() {
  const claimTexts = new Map<string, string>();
  const experiences = ["库存", "对账", "盘点", "发票", "结算", "退款"].map((project, i) => {
    const id = "synthetic-experience-" + i;
    const claims = Array.from({ length: i < 2 ? 7 : 6 }, (_, j) => {
      const text = `内部样例${project}之${j}。参与测试环境下的${project}异常验证，核对失败重试后的数据，协助编写复现步骤和回归记录。`;
      claimTexts.set(`E${i + 1}.${j + 1}`, text);
      return {
        targetRef: { kind: "claim_text" as const, locale: "zh" as const, experienceId: id, claimId: "row-" + j },
        text, tags: [], kind: "action",
      };
    });
    return { id, organization: "合成企业" + i, title: project + "开发", type: "work" as const, claims };
  });
  const input: FreeChatTaskCreate = {
    kind: "free_chat", workspaceKey: "reading", runtimeBinding: binding, objective,
    consent: true, idempotencyKey: "local-resume-reading",
    conversation: {
      messages: [{ id: "request", role: "user", content: objective }],
      context: {
        resumeSummary: { recentExperience: [...claimTexts.values()].join("\n") },
        resumeEditContext: { locale: "zh", profile: { skills: [] }, experiences },
      },
    },
  };
  return { input, claimTexts };
}

async function setup(t: TestContext, customize?: (input: FreeChatTaskCreate) => void) {
  const options = { ownerId: "synthetic-owner", directory: await mkdtemp(join(tmpdir(), "resume-kernel-")) };
  let kernel = new AgentTaskKernel(options);
  t.after(async () => {
    await kernel.close();
    await rm(options.directory, { recursive: true, force: true });
  });
  const { input, claimTexts } = fixture();
  customize?.(input);
  const task = await kernel.createTask(input, access);
  async function settled() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      if (result.status !== "running") return result;
      await delay(10);
    }
    throw Error("Résumé task did not settle");
  }
  return {
    task, settled, claimTexts,
    get kernel() { return kernel; },
    async reopen() {
      await kernel.close();
      kernel = new AgentTaskKernel(options);
      return settled();
    },
  };
}
function command(task: FreeChatTask) {
  return { expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
    runtimeBinding: task.runtimeBinding, consent: true as const };
}
function localRunner(reasoner: CareerTaskRuntime["reasoner"]): CareerTaskRuntime {
  return {
    runtimeFingerprint: "isolated-local-reader", supportsChatPlanning: true,
    readLocalChatWindow: async () => 4096, reasoner,
  };
}

test("4K diagnosis reopens at the unfinished page, meters attempts and binds each published quote to its own page", async t => {
  const run = await setup(t);
  const { claimTexts } = run;
  const pages: string[][] = [];
  let plans = 0;
  const runtime = localRunner(async (prompt, _signal, phase, _images, source, contract) => {
    const protocol = careerTaskProtocol(phase, source, contract);
    if (contract?.assess) {
      plans++;
      assert.equal(contract.allowResumeRead, true);
      assert.doesNotMatch(prompt, /内部样例/);
      return JSON.stringify(protocol.schema.parse(intent));
    }
    assert.equal(protocol.name, "resume_reading");
    assert.equal(contract?.nativeWindow, 4096);
    const ids = contract?.readingIds;
    assert.ok(Array.isArray(ids) && ids.length > 0);
    pages.push(ids);
    for (const id of ids) {
      const text = claimTexts.get(id);
      assert.ok(text);
      assert.equal(prompt.split(text).length, 2, "each granted claim appears exactly once");
    }
    if (pages.length === 2) {
      const reading = FreeChatTaskSchema.parse(await run.kernel.readTask(run.task.id));
      assert.equal(reading.readingPreview?.turn, reading.turn);
      assert.equal(reading.readingPreview?.sourceFingerprint, reading.sourceFingerprint);
      assert.ok(reading.readingPreview?.content.includes(advice));
      assert.ok(!JSON.stringify(reading.events).includes(advice));
      return { text: "", finishReason: "length" };
    }
    const output = {
      text: JSON.stringify(protocol.schema.parse({ findings: [finding(ids[0])] })), finishReason: "stop",
    };
    recordProviderObservation(output, { wallMs: 1, inputTokens: 1100, outputTokens: 38 });
    return output;
  });
  await run.kernel.run(run.task.id, "start", command(run.task), runtime, access);
  const paused = await run.settled();
  assert.equal(paused.status, "paused", paused.error);
  assert.equal(paused.error, "model_output_incomplete");
  assert.equal(paused.reply, undefined);
  assert.equal(paused.readingPreview, undefined);
  const saved = conversationActivities(paused.events).filter(step => step.stage === "validating" && step.reading);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]!.reading!.covered, pages[0]!.length);

  const reopened = await run.reopen();
  assert.equal(pages.length, 2, "opening a task never sends a request");
  await run.kernel.run(reopened.id, "resume", command(reopened), runtime, access);
  const finished = await run.settled();
  assert.equal(finished.status, "awaiting_answer", finished.error);
  assert.equal(finished.readingPreview, undefined);
  assert.equal(plans, 1);
  assert.deepEqual(pages[1], pages[2], "only the unfinished page is retried");
  const completed = pages.filter((_, index) => index !== 1);
  assert.deepEqual(completed.flat(), [...claimTexts.keys()]);
  const trace = finished.reply!.meta!.runTrace!;
  assert.equal(trace.inputTokens, 1100);
  assert.equal(trace.outputTokens, 38);
  assert.equal(finished.usage.modelCalls, 1 + pages.length);
  assert.equal(finished.usage.toolCalls, 1, "resume uses the same scoped read grant");
  const resumeReads = finished.events.filter(e => e.kind === "tool_call" && e.detail.includes("read_resume"));
  assert.equal(resumeReads.length, 1);
  assert.deepEqual(resumeReads[0]!.trace?.publicTool, { name: "read_resume", args: { scope: "granted" } });
  assert.equal(finished.events.find(e => e.kind === "tool_result" && e.trace?.resultOf === resumeReads[0]!.sequence)?.trace?.outcome, "ok");
  const budget = trace.contextBudget!;
  assert.equal(budget.counting, "estimate");
  assert.deepEqual(budget.reading, { page: completed.length, pages: completed.length, covered: 38, total: 38 });
  const validated = conversationActivities(finished.events).flatMap(step =>
    step.stage === "validating" && step.reading ? [step.reading.covered] : []);
  assert.deepEqual(validated, completed.map((_, i) => completed.slice(0, i + 1).flat().length));
  const requests = finished.events.filter(e => e.kind === "model" && e.chatActivity?.reading);
  assert.equal(requests.length, pages.length);
  for (const req of requests) {
    const sent = req.trace?.context?.budget;
    assert.ok(sent?.fits && sent.estimatedInputTokens !== undefined && sent.inputLimit !== undefined);
    assert.ok(sent.estimatedInputTokens <= sent.inputLimit);
    assert.ok(sent.replyTokens !== undefined && sent.replyTokens > 0);
    assert.ok(sent.inputLimit + sent.replyTokens <= 4096);
  }
  assert.doesNotMatch(JSON.stringify(finished.events.map(event => telemetry(event.trace))), /内部样例|合成企业/);
  assert.doesNotMatch(JSON.stringify(finished.events.map(event => event.trace)), digestSecrets);
  for (const [id] of completed.slice(0, 3)) {
    assert.ok(finished.reply!.content.includes(claimTexts.get(id!)!));
  }
});

test("clearing shared résumé access keeps local chat history but removes prior excerpts and reading grants from the next dispatch", async t => {
  const run = await setup(t);
  let privateTurn = true;
  const delivered: string[] = [];
  const runtime = localRunner(async (prompt, _signal, _phase, _images, _source, contract) => {
    if (!privateTurn) {
      delivered.push(prompt);
      assert.ok(!contract?.allowResumeRead && !contract?.readingIds);
      return JSON.stringify(contract?.assess ? { ...intent, operation: "对话交互" } : { kind: "reply", content: "可以练习自我介绍。" });
    }
    if (contract?.assess) return JSON.stringify(intent);
    const ids = contract?.readingIds;
    assert.ok(Array.isArray(ids));
    return JSON.stringify({ findings: [finding(ids[0])] });
  });
  runtime.resolveLocalTokenCounter = async () => text => Math.ceil(text.length / 2);
  await run.kernel.run(run.task.id, "start", command(run.task), runtime, access);
  const shared = await run.settled();
  assert.equal(shared.status, "awaiting_answer", shared.error);
  assert.equal(shared.reply?.meta?.runTrace?.contextBudget?.counting, "tokenizer");
  assert.match(shared.reply!.content, /内部样例/);
  privateTurn = false;
  await run.kernel.run(shared.id, "answer", {
    ...command(shared), contextUpdate: null, message: { id: "next", role: "user", content: "想练习自我介绍。" },
  }, runtime, access);
  const cleared = await run.settled();
  assert.equal(cleared.status, "awaiting_answer", cleared.error);
  assert.ok(cleared.conversation.messages.some(message => message.content.includes("内部样例")));
  assert.equal(delivered.length, 2);
  assert.doesNotMatch(delivered.join("\n"), /内部样例|合成企业|建议补充测试环境/);
});

test("off-page sources, invented excerpts and unsupported quantities cannot advance reading progress", async t => {
  const run = await setup(t);
  const attempts: string[][] = [];
  const runtime = localRunner(async (_prompt, _signal, _phase, _images, _source, contract) => {
    if (contract?.assess) return JSON.stringify(intent);
    const ids = contract?.readingIds;
    assert.ok(Array.isArray(ids) && !ids.includes("E6.1"));
    attempts.push(ids);
    if (attempts.length === 1) return JSON.stringify({ findings: [finding("E6.1")] });
    if (attempts.length === 2) return JSON.stringify({ findings: [{ ...finding(ids[0]), quote: "伪造的引文" }] });
    return JSON.stringify({ findings: [{ source: ids[0], advice: "将测试结果改成吞吐量提升了 9876%。" }] });
  });
  await run.kernel.run(run.task.id, "start", command(run.task), runtime, access);
  const result = await run.settled();
  assert.equal(result.error, "decision_repair_exhausted");
  assert.equal(result.reply, undefined);
  assert.equal(attempts.length, 3);
  assert.ok(attempts.every(ids => ids.join() === attempts[0]!.join()));
  assert.ok(!conversationActivities(result.events).some(step => step.stage === "validating" && step.reading));
  assert.equal(result.usage.modelCalls, 4);
});

test("revoking a paused partial reading also invalidates its saved page grant", async t => {
  const run = await setup(t);
  let pageCalls = 0;
  const runtime = localRunner(async (_prompt, _signal, _phase, _images, _source, contract) => {
    if (contract?.assess) return JSON.stringify(intent);
    const ids = contract?.readingIds;
    assert.ok(Array.isArray(ids));
    if (++pageCalls === 1) return JSON.stringify({ findings: [finding(ids[0])] });
    return { text: "", finishReason: "length" };
  });
  await run.kernel.run(run.task.id, "start", command(run.task), runtime, access);
  const paused = await run.settled();
  assert.equal(paused.status, "paused", paused.error);
  await run.kernel.stop(paused.id, paused.revision, true, access);
  const revoked = await run.reopen();
  assert.equal(revoked.status, "revoked");
  await assert.rejects(run.kernel.run(revoked.id, "resume", command(revoked), runtime, access), /task_not_runnable/);
  assert.equal(pageCalls, 2);
  assert.equal(revoked.reply, undefined);
});

const noSkills = { loaded: [], canLoad: false };
test("an overlong claim is split at Unicode boundaries and counted once on its last fragment", async t => {
  const { task } = await setup(t);
  const local = FreeChatTaskSchema.parse(task);
  const exp = local.conversation.context!.resumeEditContext!.experiences.splice(0, 1)[0]!;
  exp.claims = exp.claims.slice(0, 1);
  const text = "甲🔍测试".repeat(900);
  exp.claims[0]!.text = text;
  local.conversation.context!.resumeEditContext!.experiences = [exp];
  const journal: unknown[] = [];
  let combined = "";
  for (;;) {
    const read = prepareResumeReading(local, journal, noSkills, 4096);
    assert.ok(read.pages.length > 1);
    assert.ok(read.material.budget.fits);
    const page = read.pages[read.reading.page - 1]!;
    combined += page.sections.flatMap(section => section.claims.map(c => c.text)).join("");
    assert.doesNotMatch(page.prompt, /\\ud[89a-f][0-9a-f]{2}/i);
    const result = finishResumePage(read, { findings: [finding(read.ids[0]!)] });
    if (!result.checkpoint) {
      assert.equal(result.progress.covered, 1);
      break;
    }
    assert.equal(result.progress.covered, 0);
    journal.push(result.checkpoint);
  }
  assert.equal(combined, text);
});

test("regrant strips previous quotes and page observations including on the image path", async t => {
  const { task } = await setup(t);
  const local = FreeChatTaskSchema.parse(task);
  const current = local.conversation.messages[0]!;
  local.contextStartId = current.id;
  local.conversation.messages.unshift({
    id: "prior", role: "user", content: "保留测试范围",
    references: [{ type: "resume_text", text: "PRIVATE_QUOTE_FIXTURE", sourceLabel: "history" }],
  });
  const read = prepareResumeReading(local, [], noSkills);
  assert.ok(read.pages.every(page => page.prompt.includes("保留测试范围") && !page.prompt.includes("PRIVATE_QUOTE_FIXTURE")));
  delete local.conversation.context;
  current.attachments = [{ name: "test.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
  const prompt = freeChatPrompt(local, [
    { kind: "resume_page", findings: ["PRIVATE_CHECKPOINT"] },
    { kind: "free_chat_output", output: "PRIVATE_ANSWER", turn: 0 },
  ]);
  assert.doesNotMatch(prompt, /PRIVATE_/);
});

test("page selection projects original fields for the current turn only", async t => {
  const { task } = await setup(t);
  const local = FreeChatTaskSchema.parse(task);
  const journal: unknown[] = [];
  const original = JSON.stringify(local.conversation.context);
  while (!selectedResume(local, journal)) {
    const read = prepareResumeReading(local, journal, noSkills, 4096, undefined, true);
    assert.throws(() => finishResumePage(read, { sources: ["E99.5"] }));
    journal.push(finishResumePage(read, { sources: [read.ids[0]] }).checkpoint);
    assert.ok(journal.length <= read.pages.length);
  }
  const projection = selectedResume(local, journal)!;
  assert.equal(projection.resumeSummary, undefined);
  assert.deepEqual(projection.resumeEditContext!.experiences[0]!.claims[0],
    local.conversation.context!.resumeEditContext!.experiences[0]!.claims[0]);
  assert.equal(JSON.stringify(local.conversation.context), original);
  local.turn++;
  assert.equal(selectedResume(local, journal), undefined);
});


test("the résumé directory uses a token budget, short references are grant-local and invalidated on revision", async t => {
  const local = FreeChatTaskSchema.parse((await setup(t)).task);
  local.conversation.messages[0]!.content = "只看合成企业5的退款工作";
  const map = resumeDirectory(local, 40, () => 35);
  assert.equal(map.entries.length, 1);
  assert.equal(map.entries[0]![0], "E6");
  assert.doesNotMatch(JSON.stringify(map), /内部样例/);
  const scope = bindResumeScope(local, []);
  assert.deepEqual(readResumeSections(local, scope).map(group => group.id), ["E6"]);
  local.conversation.messages[0]!.content = "Please review E2.3";
  const single = bindResumeScope(local, []);
  const rows = readResumeSections(local, single);
  assert.deepEqual(rows.flatMap(group => group.claims.map(claim => claim.id)), ["E2.3"]);
  local.conversation.messages[0]!.content = "Please check this scope";
  assert.throws(() => bindResumeScope(local, ["E7.1"]), /resume_reference_not_granted/);
  local.conversation.context!.resumeEditContext!.experiences[1]!.claims[2]!.text = "Revised after selection";
  assert.throws(() => readResumeSections(local, single), /resume_reading_changed/);
  delete local.conversation.context;
  assert.throws(() => readResumeSections(local, single), /resume_not_shared/);
});

test("explicit single-statement focus and a revised scope take precedence over a stale model selection", async t => {
  const run = await setup(t);
  const local = FreeChatTaskSchema.parse(run.task);
  local.conversation.messages.at(-1)!.content = "请给 E4.2 一条建议";
  const scope = bindResumeScope(local, ["E5"]);
  const read = prepareResumeReading(local, [{ kind: "chat_conversation", turn: local.turn, scope,
    resumeAdvice: true, constraints: { count: 1 } }], noSkills);
  assert.deepEqual(read.ids, ["E4.2"]);
  assert.ok(read.material.prompt.includes(run.claimTexts.get("E4.2")!));
  assert.ok(!read.material.prompt.includes(run.claimTexts.get("E4.1")!));
  assert.throws(() => finishResumePage(read, { findings: [finding("E5.1")] }));
});


test("4K skill state and accounting survive the 48-activity display window", async t => {
  const run = await setup(t, input => {
    const context = AgentChatContextSchema.parse(input.conversation.context);
    input.conversation.context = context;
    const { resumeEditContext } = context;
    const sample = resumeEditContext!.experiences[0]!;
    resumeEditContext!.experiences = Array.from({ length: 18 }, (_, i) => ({
      ...sample, id: "exp" + i, claims: [{
        ...sample.claims[0]!, targetRef: { kind: "claim_text", locale: "zh", experienceId: "exp" + i, claimId: "c" + i },
        text: "内部样例测试。参与测试环境下的异常验证，核对失败重试后的数据，协助编写复现步骤和回归记录。".repeat(30),
      }],
    }));
    delete input.conversation.context!.resumeSummary;
  });
  const starts: string[] = [];
  await run.kernel.run(run.task.id, "start", command(run.task), localRunner(async (_, _signal, phase, _images, source, contract) => {
    const protocol = careerTaskProtocol(phase, source, contract);
    if (contract?.assess) return JSON.stringify(protocol.schema.parse({ ...intent, skills: ["grill-me"], count: 3 }));
    assert.ok(Array.isArray(contract?.readingIds));
    const first = contract.readingIds[0];
    starts.push(first);
    return JSON.stringify(protocol.schema.parse({ findings: [finding(first)] }));
  }), access);
  const result = await run.settled();
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(starts, Array.from({ length: 18 }, (_, i) => "E" + (i + 1) + ".1"));
  assert.equal(result.usage.modelCalls, 19);
  assert.equal(result.reply?.meta?.runTrace?.modelCalls, 19);
  assert.equal(result.reply?.meta?.runTrace?.activity?.length, 48);
});

for (const scenario of ["supplement", "duplicate", "insufficient", "budget", "ungrounded", "empty", "malformed"] as const) {
  test("diagnosis checks explicit quantity with bounded retry: " + scenario, async t => {
    const run = await setup(t, input => {
      const context = AgentChatContextSchema.parse(input.conversation.context);
      input.conversation.context = context;
      const resume = context.resumeEditContext!;
      resume.experiences = resume.experiences.slice(0, 1);
      resume.experiences[0]!.claims = resume.experiences[0]!.claims.slice(0, scenario === "insufficient" ? 1 : 4);
      input.conversation.messages[0]!.content = "请给出三条建议";
      if (scenario === "budget") input.budget = { maxModelCalls: 2, maxToolCalls: 2, maxActiveMs: 60000 };
    });
    let passes = 0;
    await run.kernel.run(run.task.id, "start", command(run.task), localRunner(async (prompt, _signal, phase, _images, source, contract) => {
      const protocol = careerTaskProtocol(phase, source, contract);
      if (contract?.assess) return JSON.stringify(protocol.schema.parse({ ...intent, count: 3 }));
      if (++passes === 2) assert.match(prompt, /仍缺 2 条建议/);
      if (passes >= 2) {
        if (scenario === "malformed") return '{"findings":';
        if (scenario === "empty") return JSON.stringify({ findings: [] });
        if (scenario === "ungrounded") return JSON.stringify(protocol.schema.parse({
          findings: [{ source: "E1.2", advice: "吞吐量提高了百分之9999，负责该系统。" }],
        }));
      }
      const ids = scenario === "supplement" && passes === 2 ? ["E1.2", "E1.3"] : ["E1.1"];
      return JSON.stringify(protocol.schema.parse({ findings: ids.map(finding) }));
    }), access);
    const result = await run.settled();
    assert.equal(result.status, "awaiting_answer", result.error);
    assert.equal(passes, scenario === "insufficient" || scenario === "budget" ? 1 : 2);
    const text = result.reply!.content;
    assert.ok(text.includes(advice));
    assert.doesNotMatch(text, /9999|findings/);
    assert.equal(result.reply!.meta?.runTrace?.modelCalls, 1 + passes);
    if (["ungrounded", "empty", "malformed"].includes(scenario)) {
      assert.ok(result.events.some(event => event.detail.includes("Rejected résumé supplement")));
    }
    assert.equal(text.match(/\*\*E/g)?.length, scenario === "supplement" ? 3 : 1);
    if (scenario !== "supplement") assert.match(text, /部分完成（1\/3）/);
    else assert.doesNotMatch(text, /部分完成/);
  });
}
