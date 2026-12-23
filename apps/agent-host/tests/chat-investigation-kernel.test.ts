import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  careerRuntimeBinding, FREE_CHAT_DEFAULT_BUDGET, FreeChatTaskSchema, ProjectUnderstandingTaskSchema, type FreeChatTask,
} from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { AgentTaskKernel, type CareerTaskRuntime } from "../src/kernel/service.js";
import { effectiveEgressPolicy } from "../src/sources/egress-policy.js";

// Only the local model and its execution proof are scripted. The owner journal,
// task lifecycle, grants, file reads, budgets and reply projection are real.
const access = { session: "synthetic-investigation", valid: async () => true };
const local = careerRuntimeBinding({
  kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434" },
});
const scope = { workspaceKey: "test-room", rootScopeKey: "test-room-session", consent: true as const };
const command = (task: FreeChatTask) => ({
  expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
  runtimeBinding: task.runtimeBinding, consent: true as const,
});
const decision = (action: string, target = "", input = "") => JSON.stringify({ action, target, input });
const answer = (text: string) => decision("answer", "", text);

async function settled(kernel: AgentTaskKernel, id: string) {
  for (let i = 0; i < 500; i++) {
    const saved = FreeChatTaskSchema.parse(await kernel.readTask(id));
    if (saved.status !== "running") return saved;
    await delay(10);
  }
  throw Error("Investigation did not settle");
}

async function fixture(t: TestContext, question = "核对借阅规则与实现，列出两者的差异。", maxToolCalls?: number, allowComputation = false, rootCount = 2) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-chat-library-"));
  const kernel = new AgentTaskKernel({ ownerId: "fixture-owner", directory: path.join(dir, "journal") });
  const beforeRemove: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    // Release all reopened journals before unlinking their SQLite files on Windows.
    for (const close of beforeRemove.reverse()) await close();
    await kernel.close();
    await rm(dir, { recursive: true, force: true });
  });
  const projects = [];
  for (const [folder, file, text] of [
    ["handbook", "desk.md", "内部说明 BOOK_NOTE_X7\n读者可以同时借阅 7 本书。\n实现参考 circulation.ts。"],
    ["software", "circulation.ts", "// BOOK_SOURCE_X8\nconst maxLoans = 5;\nexport const canLend = (n: number) => n < maxLoans;"],
  ]) {
    const root = path.join(dir, folder);
    await mkdir(root);
    await writeFile(path.join(root, file), text);
    const project = await kernel.createTask({
      ...scope, kind: "project_understanding", objective: "登记资料", idempotencyKey: "project-" + folder,
      ...(maxToolCalls && !projects.length ? { budget: { maxModelCalls: 12, maxToolCalls, maxActiveMs: 60_000 } } : {}),
      project: { projectKey: folder, label: folder, sourceText: "UNSHARED_DESCRIPTION" },
    }, access);
    const saved = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, root, access));
    projects.push({ sessionId: saved.id, revision: saved.revision, grantIds: [saved.project.grants[0]!.id] });
  }
  const task = await kernel.createTask({
    ...scope, kind: "free_chat", objective: question, idempotencyKey: "request-library", runtimeBinding: local,
    conversation: { messages: [{ id: "u1", role: "user", content: question }],
      context: { investigation: { messageId: "u1", projects: projects.slice(0, rootCount), ...(allowComputation ? { allowComputation: true } : {}) } } },
  }, access);
  const prompts: string[] = [];
  const protocols: string[] = [];
  const policies: string[] = [];
  type Step = (prompt: string, call: number) => string | Promise<string>;
  const runtime = (next: Step): CareerTaskRuntime => ({
    runtimeFingerprint: "synthetic-local",
    supportsChatPlanning: true,
    readLocalChatWindow: async () => 8192,
    checkEgress: async grants => { if (grants.length) policies.push(effectiveEgressPolicy(grants).mode); },
    reasoner: async (prompt, _signal, phase, _images, candidate, contract) => {
      protocols.push(careerTaskProtocol(phase, candidate, contract).name);
      prompts.push(prompt);
      return next(prompt, prompts.length);
    },
  });
  const start = async (next: Step) => {
    await kernel.run(task.id, "start", command(task), runtime(next), access);
    return settled(kernel, task.id);
  };
  return { dir, kernel, task, start, runtime, projects, prompts, protocols, policies, beforeRemove };
}

test("the local model can inspect two directories, follow a reference, then repair a nonexistent citation", async t => {
  const { dir, prompts, protocols, start, policies, projects } = await fixture(t);
  const result = await start((prompt, call) => {
    if (call === 1) return decision("list", "*");
    if (call === 2 && prompt.includes("desk.md")) return decision("read", "R1:desk.md");
    if (call === 3 && prompt.includes("BOOK_NOTE_X7")) return decision("search", "R2", "const maxLoans");
    if (call === 4 && prompt.includes("maxLoans = 5")) return decision("read", "S2");
    if (call === 5) return answer("不可信引用 [S99]");
    return answer("手册规定 7 本 [S1]，实现限制为 5 本 [S3]。需要核对适用版本。");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.reply?.meta?.localInvestigation, true);
  assert.match(result.reply!.content, /handbook\/desk\.md:1/);
  assert.match(result.reply!.content, /software\/circulation\.ts:1/);
  assert.doesNotMatch(result.reply!.content, /S99|不可信引用/);
  assert.match(prompts[4]!, /BOOK_SOURCE_X8/);
  assert.match(prompts[5]!, /引用/);
  assert.ok(policies.includes("local_only"));
  assert.ok(protocols.every(name => name.startsWith("investigation_")));
  const wire = prompts.join("\n");
  for (const value of [dir, "UNSHARED_DESCRIPTION", ...projects.flatMap(p => [p.sessionId, ...p.grantIds])]) {
    assert.equal(wire.includes(value), false, "no absolute paths, private project text or grant handles sent");
  }
  assert.equal(result.usage.modelCalls, 6);
  // Two lists, two reads, one search, two input file checks and two publication checks.
  assert.equal(result.usage.toolCalls, 9);
  assert.equal(result.rootLedger?.usage.toolCalls, result.usage.toolCalls);
  assert.equal(result.rootLedger?.usage.modelCalls, result.usage.modelCalls);
});

test("a local grant neither forces a scan nor forces a fixed number of suggestions", async t => {
  const { start, task } = await fixture(t, "把这句改成英文，只回标题。读者借阅指南");
  const result = await start(() => answer("Reader's Guide to Borrowing"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.reply?.content, "Reader's Guide to Borrowing");
  // Start, model reservation, model receipt, publication. Read barriers must
  // not turn into extra checkpoint exports or observer notifications.
  assert.equal(result.revision - task.revision, 4);
  assert.equal(result.usage.toolCalls, 0);
  assert.equal(result.usage.modelCalls, 1);
});

test("a real uncertainty can be returned as a question without implicitly confirming the claim", async t => {
  const { start, kernel, projects } = await fixture(t, "这个借阅规则适用于哪个校区？");
  const result = await start((_prompt, i) => i === 1
    ? decision("read", "R1:desk.md")
    : decision("ask", "", "手册没有写明适用校区 [S1]。你拿到这份说明时在哪个校区？"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply!.content, /哪个校区？/);
  const project = ProjectUnderstandingTaskSchema.parse(await kernel.readTask(projects[0].sessionId));
  assert.equal(project.revision, projects[0].revision);
  assert.equal(project.project.confirmation, undefined);
});

test("repeated fabricated quotations cannot produce a valid answer or bypass the closing budget", async t => {
  const { start, protocols } = await fixture(t);
  const result = await start((_prompt, i) => i === 1 ? decision("read", "R1:desk.md") : answer("伪造引用 [S404]"));
  assert.equal(result.reply, undefined);
  assert.equal(result.error, "invalid_investigation_summary");
  assert.equal(protocols.at(-1), "investigation_summary");
  assert.ok(result.usage.modelCalls < result.budget.maxModelCalls);
});

test("changes outside the quoted line invalidate the answer before publication", async t => {
  const { start, dir } = await fixture(t);
  const result = await start(async (_prompt, i) => {
    if (i === 1) return decision("search", "R2", "const maxLoans");
    await writeFile(path.join(dir, "software", "circulation.ts"), "// changed independently\nconst maxLoans = 5;");
    return answer("旧版为 5 本 [S1]");
  });
  assert.equal(result.status, "paused", result.error);
  assert.equal(result.error, "project_context_changed");
  assert.equal(result.reply, undefined);
});

test("revocation while the model is running blocks the late answer and blocks restart with a stale revision", async t => {
  const { kernel, projects, start, runtime } = await fixture(t);
  const result = await start(async (_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    const ref = projects[0]!;
    await kernel.revokeProjectGrant(ref.sessionId, ref.revision, ref.grantIds[0]!, access);
    return answer("LATE_QUOTE [S1]");
  });
  assert.equal(result.status, "paused", result.error);
  assert.equal(result.error, "project_context_changed");
  assert.equal(result.reply, undefined);
  assert.doesNotMatch(JSON.stringify(result), /LATE_QUOTE/);
  await kernel.run(result.id, "resume", command(result), runtime(() => answer("never dispatch")), access);
  const retried = await settled(kernel, result.id);
  assert.equal(retried.error, "project_context_changed");
  assert.equal(retried.usage.modelCalls, result.usage.modelCalls);
  assert.equal(retried.usage.toolCalls, result.usage.toolCalls);
});

test("the next plain turn and a model handoff cannot replay local replies, quotations or directory authority", async t => {
  const { kernel, projects, start, runtime, prompts } = await fixture(t);
  const current = await start((_prompt, i) => i === 1 ? decision("read", "R1:desk.md") : answer("LOCAL_ONLY_RESULT [S1]"));
  assert.equal(current.status, "awaiting_answer", current.error);
  assert.match(current.reply!.content, /LOCAL_ONLY_RESULT/);
  const quiet = runtime(() => JSON.stringify({ kind: "reply", content: "了解。" }));
  quiet.supportsChatPlanning = false;
  const checkPrivate = (payload: string) => {
    assert.doesNotMatch(payload, /LOCAL_ONLY_RESULT|BOOK_NOTE_X7|handbook\/desk|UNSHARED_DESCRIPTION/);
    const body = payload;
    for (const value of projects.flatMap(p => [p.sessionId, ...p.grantIds])) assert.equal(body.includes(value), false);
  };
  const cloud = careerRuntimeBinding({ kind: "chatgpt", model: "synthetic", profileId: "offline" });
  const child = await kernel.createTask({
    ...scope, kind: "free_chat", objective: "普通提问", runtimeBinding: cloud, parentTaskId: current.id,
    idempotencyKey: "synthetic-handoff", handoff: { sourceRevision: current.revision },
    conversation: { messages: [{ id: "next-cloud", role: "user", content: "继续普通提问" }] },
  }, access);
  checkPrivate(JSON.stringify(child.conversation));
  await kernel.run(child.id, "start", command(child), { ...quiet, runtimeFingerprint: "offline-simulated-cloud" }, access);
  const handed = await settled(kernel, child.id);
  assert.equal(handed.status, "awaiting_answer", handed.error);
  checkPrivate(prompts.at(-1)!);
  const firstFollowup = prompts.length;
  await kernel.run(current.id, "answer", { ...command(current), message: {
    id: "u2", role: "user", content: "我们聊一个无关问题", references: [{
      type: "assistant_text", messageId: current.reply!.id, sourceLabel: "上轮本地引用", text: "LOCAL_ONLY_RESULT",
    }],
  } }, quiet, access);
  const next = await settled(kernel, current.id);
  assert.equal(next.status, "awaiting_answer", next.error);
  assert.equal(next.conversation.context?.investigation, undefined);
  assert.equal(next.usage.toolCalls, current.usage.toolCalls);
  assert.equal(next.reply?.meta?.localInvestigation, undefined);
  assert.ok(prompts.length > firstFollowup);
  checkPrivate(prompts.slice(firstFollowup).join("\n"));
});

test("cloud consent is one turn only: protected replies, quoted excerpts and source authority cannot cross a handoff", async t => {
  const { kernel, projects, runtime, prompts } = await fixture(t);
  const cloud = careerRuntimeBinding({ kind: "chatgpt", model: "synthetic", profileId: "offline" });
  const cloud2 = careerRuntimeBinding({ kind: "chatgpt", model: "synthetic-other", profileId: "offline" });
  const create = (allowExternalModel: boolean) => kernel.createTask({
    ...scope, kind: "free_chat", objective: "核对借阅说明。", idempotencyKey: "cloud-consent-" + allowExternalModel,
    runtimeBinding: cloud, conversation: { messages: [{ id: "cloud1", role: "user", content: "核对借阅说明。" }],
      context: { investigation: { messageId: "cloud1", projects, ...(allowExternalModel ? { allowExternalModel: true as const } : {}) } } },
  }, access);
  await assert.rejects(create(false));
  assert.equal(prompts.length, 0);
  const task = await create(true);
  const provider = runtime((_prompt, call) => call === 1 ? decision("read", "R1:desk.md") : answer("CLOUD_PRIVATE_RESULT [S1]"));
  provider.checkEgress = async grants => {
    if (!grants.length) return;
    for (const grant of grants) {
      assert.equal(grant.contentEgressPolicy?.mode, "allow_specific_cloud");
      assert.deepEqual(grant.contentEgressPolicy?.allowedRuntimeIds, [cloud.id]);
    }
  };
  await assert.rejects(kernel.run(task.id, "start", { ...command(task), runtimeBinding: cloud2 }, provider, access), /runtime_binding_changed/);
  assert.equal(prompts.length, 0, "turn consent cannot be reassigned to a different runtime");
  await kernel.run(task.id, "start", command(task), provider, access);
  const current = await settled(kernel, task.id);
  assert.equal(current.status, "awaiting_answer", current.error);
  assert.match(current.reply!.content, /CLOUD_PRIVATE_RESULT/);
  assert.ok(prompts.some(p => p.includes("BOOK_NOTE_X7")), "authorized model received the selected excerpt");
  assert.equal(current.reply?.meta?.localInvestigation, true, "origin, not destination, determines protection");
  const child = await kernel.createTask({ ...scope, kind: "free_chat", objective: "新问题", runtimeBinding: cloud2,
    parentTaskId: current.id, idempotencyKey: "cloud-consent-handoff", handoff: { sourceRevision: current.revision },
    conversation: { messages: [{ id: "next-cloud", role: "user", content: "普通问题" }] },
  }, access);
  const assertPrivate = (s: string) => {
    assert.doesNotMatch(s, /CLOUD_PRIVATE_RESULT|BOOK_NOTE_X7|handbook\/desk|UNSHARED_DESCRIPTION/);
    for (const id of projects.flatMap(p => [p.sessionId, ...p.grantIds])) assert.ok(!s.includes(id));
  };
  assertPrivate(JSON.stringify(child.conversation));
  const quiet = runtime(() => JSON.stringify({ kind: "reply", content: "了解。" }));
  quiet.supportsChatPlanning = false;
  await kernel.run(child.id, "start", command(child), { ...quiet, runtimeFingerprint: "offline-simulated-cloud2" }, access);
  assert.equal((await settled(kernel, child.id)).status, "awaiting_answer");
  assertPrivate(prompts.at(-1)!);
  const before = prompts.length;
  await kernel.run(current.id, "answer", { ...command(current), message: {
    id: "cloud2", role: "user", content: "普通问题", references: [{
      type: "assistant_text", messageId: current.reply!.id, sourceLabel: "上轮引用", text: "CLOUD_PRIVATE_RESULT",
    }],
  } }, quiet, access);
  const next = await settled(kernel, current.id);
  assert.equal(next.status, "awaiting_answer", next.error);
  assert.equal(next.conversation.context?.investigation, undefined);
  assert.equal(next.usage.toolCalls, current.usage.toolCalls);
  assert.ok(prompts.length > before);
  assertPrivate(prompts.slice(before).join("\n"));
});

test("an explicit new turn selects its own source set and cannot reuse the previous turn's handles", async t => {
  const { kernel, start, runtime, projects, prompts } = await fixture(t);
  const first = await start((_prompt, i) => i === 1 ? decision("read", "R1:desk.md") : answer("FIRST_REPLY [S1]"));
  assert.equal(first.status, "awaiting_answer", first.error);
  const next = { id: "u2", role: "user" as const, content: "仅检查本次选择的服务端资料。" };
  const run = (messageId: string) => kernel.run(first.id, "answer", { ...command(first), message: next,
    contextUpdate: { investigation: { messageId, projects: [projects[1]!] } },
  }, runtime((_prompt, i) => {
    if (i === 3) return decision("read", "S1");
    if (i === 4) return decision("read", "R1:circulation.ts");
    return answer("限额 5 本 [S1]");
  }), access);
  await assert.rejects(run("u1"), /invalid_chat_investigation/);
  await run("u2");
  const last = await settled(kernel, first.id);
  assert.equal(last.status, "awaiting_answer", last.error);
  assert.match(last.reply!.content, /software\/circulation\.ts/);
  assert.doesNotMatch(prompts.slice(2).join("\n"), /FIRST_REPLY|BOOK_NOTE_X7|handbook|desk\.md/);
  assert.equal(last.usage.toolCalls - first.usage.toolCalls, 3, "only the newly granted file and its two checks");
});

test("an interrupted decision resumes from committed observations with a fresh file check", async t => {
  const { kernel, task, runtime, prompts } = await fixture(t);
  const stop = runtime(() => decision("read", "R2:circulation.ts"));
  const read = stop.reasoner;
  stop.reasoner = async (...args) => prompts.length ? { text: "", finishReason: "length" } : read(...args);
  await kernel.run(task.id, "start", command(task), stop, access);
  const paused = await settled(kernel, task.id);
  assert.equal(paused.status, "paused", paused.error);
  assert.equal(paused.error, "model_output_incomplete");
  assert.equal(paused.reply, undefined);
  assert.equal(paused.usage.toolCalls, 2);
  await kernel.run(task.id, "resume", command(paused), runtime(() => answer("服务端为 5 本 [S1]。")), access);
  const done = await settled(kernel, task.id);
  assert.equal(done.status, "awaiting_answer", done.error);
  assert.match(prompts.at(-1)!, /BOOK_SOURCE_X8/);
  assert.equal(done.usage.modelCalls, 3);
  assert.equal(done.usage.toolCalls, 4, "two validation reads, no repeated exploration");
  assert.equal(done.turn, 1);
});

test("resuming with one remaining read does not spend a model call that cannot be published", async t => {
  const { kernel, task, runtime, prompts } = await fixture(t, "核对实际规则", 3);
  const interrupted = runtime(() => decision("read", "R2:circulation.ts"));
  const first = interrupted.reasoner;
  interrupted.reasoner = async (...args) => prompts.length ? { text: "", finishReason: "length" } : first(...args);
  await kernel.run(task.id, "start", command(task), interrupted, access);
  const paused = await settled(kernel, task.id);
  assert.equal(paused.status, "paused", paused.error);
  assert.equal(paused.usage.toolCalls, 2);
  await kernel.run(task.id, "resume", command(paused), runtime(prompt => report(prompt, "S1")), access);
  const stopped = await settled(kernel, task.id);
  assert.equal(stopped.status, "budget_exhausted", stopped.error);
  assert.equal(stopped.reply, undefined);
  assert.equal(stopped.usage.modelCalls, paused.usage.modelCalls);
  assert.equal(stopped.usage.toolCalls, paused.usage.toolCalls);
  assert.equal(prompts.length, 1);
});

const report = (prompt: string, ...sources: string[]) => JSON.stringify({
  action: "answer", input: "请先核对适用范围。",
  findings: sources.map(id => {
    const row = JSON.parse(prompt).evidence.find((row: string[]) => row[0] === id);
    const passage = row?.[4] ?? "unknown";
    const longest = String(passage).split(/\r?\n/u).map(line => line.trim()).sort((a,b) => b.length - a.length)[0];
    return {source: id + " " + row?.[1] + " " + longest, observation: "借阅规则", recommendation: "", interpretation: id === "S1" ? "借阅上限写在手册中。" : "实现中限额为 5 本。"};
  }),
});

test("survey preserves late CRLF line numbers and suppresses sensitive, generated and hidden sources", async t => {
  const { dir, start, prompts, protocols } = await fixture(t);
  const folder = path.join(dir, "handbook");
  const lines = Array.from({ length: 60 }, (_, i) => "row " + (i + 1));
  lines[39] = "图书馆新规：读者借阅上限为 7 本。";
  await writeFile(path.join(folder, "desk.md"), lines.join("\r\n"));
  await mkdir(path.join(folder, "dist"));
  for (const [file, content] of [
    ["draft.txt", "password='FORBIDDEN_CREDENTIAL'"],
    ["appsettings.json", "FORBIDDEN_CONFIG"],
    ["dist/output.ts", "FORBIDDEN_OUTPUT"],
    [".private.md", "FORBIDDEN_NOTE"],
  ]) await writeFile(path.join(folder, file), "图书馆新规：读者借阅上限为 99 本。" + content);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("survey", "R1", "读者借阅上限");
    if (i === 2) return decision("synthesize");
    return report(_prompt, "S1");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(protocols.at(-1), "investigation_summary");
  const visible = JSON.parse(prompts.at(-1)!).evidence as [string, string, number, number, string][];
  assert.equal(visible.length, 1);
  const [id, location, first, last, passage] = visible[0]!;
  assert.equal(id, "S1");
  assert.equal(location, "R1:desk.md");
  assert.ok(first > 1 && first <= 40 && last >= 40 && last < lines.length);
  assert.equal(passage, lines.slice(first - 1, last).join("\r\n"));
  assert.ok(result.reply!.content.includes("handbook/desk.md:" + first + "–" + last));
  assert.doesNotMatch(JSON.stringify([prompts, result.reply]), /FORBIDDEN_|99 本|appsettings\.json/);
  assert.equal(result.usage.toolCalls, 3, "only a single survey plus the two checks for its one file");
});

test("a six-tool root budget keeps one sample from each folder and reserves both rounds of file checks", async t => {
  const { dir, start, prompts, protocols } = await fixture(t, "比较两个目录中的借阅上限。", 6);
  for (const folder of ["handbook", "software"]) {
    for (let i = 0; i < 3; i++) await writeFile(path.join(dir, folder, "unused-" + i + ".txt"), "Unrelated content.");
  }
  const result = await start((_prompt, i) => i === 1 ? decision("survey", "*", "借阅 maxLoans") : report(_prompt, "S1", "S2"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(protocols, ["investigation_choice", "investigation_summary"]);
  const final = JSON.parse(prompts.at(-1)!);
  assert.deepEqual(final.sourcesWithText, ["R1", "R2"]);
  assert.equal(final.evidence.length, 2);
  assert.match(result.reply!.content, /handbook\/desk\.md/);
  assert.match(result.reply!.content, /software\/circulation\.ts/);
  assert.equal(result.usage.toolCalls, 6);
  assert.equal(result.rootLedger?.usage.toolCalls, result.budget.maxToolCalls);
});

test("a survey cannot spend the last source validation tools on another directory", async t => {
  const { start, prompts } = await fixture(t, "只回答实际核对过的资料。", 5);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("survey", "*", "借阅 maxLoans");
    return JSON.parse(prompt).remaining ? report(prompt, "S1") : decision("synthesize");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(JSON.parse(prompts.at(-1)!).sourcesWithText, ["R1"]);
  assert.doesNotMatch(prompts.join("\n"), /BOOK_SOURCE_X8/);
  assert.equal(result.usage.toolCalls, 3);
});

test("synthesis rejects a valid finding mixed with a fabricated label", async t => {
  const { start, protocols } = await fixture(t);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("survey", "R1", "借阅");
    if (i === 2) return decision("synthesize");
    return report(_prompt, "S1", "S999");
  });
  assert.equal(protocols.at(-1), "investigation_summary");
  assert.equal(result.reply, undefined);
  assert.equal(result.error, "invalid_investigation_summary");
});

test("synthesis without selected evidence can still answer without accessing the folders or inventing labels", async t => {
  const { start, protocols, prompts } = await fixture(t, "只根据我输入的标题翻译，不用看目录。");
  const result = await start((_prompt, i) => i === 1 ? decision("synthesize") : answer("Library services"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(protocols, ["investigation_choice", "investigation_summary"]);
  assert.equal(result.usage.toolCalls, 0);
  assert.ok(result.reply!.content.includes("Library services"));
  assert.doesNotMatch(prompts.join("\n"), /BOOK_SOURCE_X8|BOOK_NOTE_X7/);
  assert.doesNotMatch(result.reply!.content, /\[S\d+\]/);
});

test("a real source label cannot substantiate an invented passage", async t => {
  const { start } = await fixture(t);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("survey", "R1", "借阅");
    if (i === 2) return decision("synthesize");
    return report(_prompt, "S1").replace("S1 ", "S1 not found ");
  });
  assert.equal(result.reply, undefined);
  assert.equal(result.error, "invalid_investigation_summary");
});

test("local execution proof lost between turns blocks disclosure before dispatch and model reservation", async t => {
  const { kernel, task, runtime, prompts } = await fixture(t);
  let available = true;
  const host = runtime((_prompt, i) => {
    available = false;
    return i === 1 ? decision("read", "R1:desk.md") : answer("借阅上限为 7 本 [S1]");
  });
  await kernel.run(task.id, "start", command(task), {
    ...host, checkEgress: async grants => {
      if (!available && grants.length) throw Error("local_proof_lost");
    },
  }, access);
  const result = await settled(kernel, task.id);
  assert.equal(prompts.length, 1);
  assert.equal(result.usage.modelCalls, 1);
  assert.doesNotMatch(prompts.join(" "), /BOOK_NOTE_X7/);
  assert.equal(result.reply, undefined);
});

test("a summary with evidence cannot downgrade to unverified free text and an arbitrary citation", async t => {
  const { start } = await fixture(t);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("synthesize");
    return answer("A plain reply without the required observation [S1]");
  });
  assert.equal(result.error, "invalid_investigation_summary");
  assert.equal(result.reply, undefined);
});

test("a whitespace prefix before an oversized line cannot become an empty anchor", async t => {
  const { start, dir } = await fixture(t);
  await writeFile(path.join(dir, "handbook", "long.txt"), "\n\n" + "x".repeat(1800));
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:long.txt");
    if (i === 2) return decision("synthesize");
    return JSON.parse(prompt).evidence.length ? report(prompt, "S1") : answer("没有可供核实的完整行。");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.doesNotMatch(result.reply!.content, /\[S1\]/);
});

test("synthesis can uncover a missing source, reopen, and publish a cross-source finding", async t => {
  const { start, prompts } = await fixture(t);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("synthesize");
    if (i === 3) return JSON.stringify({ action: "search", target: "R2", input: "maxLoans", gap: "实际限额和手册一致吗？" });
    if (i === 4) return decision("synthesize");
    const [manual, implementation] = ["S1","S2"].map(id => JSON.parse(report(prompt, id)).findings[0]);
    return JSON.stringify({ action: "answer", findings: [{ ...manual, supporting: [implementation.source],
      interpretation: "手册写 7 本，实际判断条件为少于 5 本。" }], input: "不能沿用手册上限。" });
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(prompts.length, 5);
  assert.doesNotMatch(prompts[2]!, /maxLoans = 5/);
  assert.match(prompts[3]!, /maxLoans = 5/);
  assert.match(prompts[4]!, /实际限额和手册一致吗/);
  assert.match(result.reply!.content, /\[S1\].*\[S2\]/);
  assert.match(result.reply!.content, /software\/circulation.ts/);
  assert.equal(result.usage.toolCalls, 6);
  assert.ok(result.events.some(e => e.detail.includes("补查")));
  assert.doesNotMatch(JSON.stringify(result.events), /实际限额和手册一致吗/);
});

test("review refuses invented supporting sources just like the primary citation", async t => {
  const { start } = await fixture(t);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("synthesize");
    const value = JSON.parse(report(prompt, "S1"));
    value.findings[0].supporting = ["S85 fabricated"];
    return JSON.stringify(value);
  });
  assert.equal(result.error, "invalid_investigation_summary");
  assert.equal(result.reply, undefined);
});

test("zero room for additional evidence really closes the review and cannot run another tool", async t => {
  const { start, prompts } = await fixture(t, "核对实际规则", 3);
  const result = await start((_prompt, i) => i === 1 ? decision("read", "R1:desk.md") : decision("read", "R2:circulation.ts"));
  assert.equal(result.reply, undefined);
  assert.equal(result.error, "invalid_investigation_summary");
  assert.equal(prompts.length, 2);
  assert.ok(JSON.parse(prompts[1]!).remaining);
  assert.equal(result.usage.toolCalls, 2);
});

const calculation = JSON.stringify({
  action: "compute", target: "S1", input: "取首行的字符数",
});
const examples = JSON.stringify({
  rule: "取首行的字符数",
  checks: [{ passages: ["ab"], expected: "2" }, { passages: ["test-case-hidden"], expected: "16" }],
});
const builder = JSON.stringify({ source: 'function(passages) { return passages[0].split("\\n")[0].length; }' });

test("a turn-authorized model can develop and reuse a temporary transform without giving it any file handles", async t => {
  const { start, protocols, prompts } = await fixture(t, "核对两份原文首行长度", 30, true);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return examples;
    if (i === 4) return builder;
    if (i === 5) return decision("read", "R2:circulation.ts");
    if (i === 6) return decision("compute", "S2", JSON.parse(prompt).calculations[0].tool);
    if (i === 7) return answer("两份材料均已计算 [S2]");
    if (i === 8) return answer("两份长度都是 333 [S1] [S2]");
    return JSON.stringify({ ...JSON.parse(report(prompt, "S1", "S2")),
      input: "首行长度 " + JSON.parse(prompt).calculations.map((r: { value:string }) => r.value).join("、") });

  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.deepEqual(protocols.filter(x => x === "investigation_transform"), ["investigation_transform"]);
  assert.doesNotMatch(prompts[3]!, /test-case-hidden|BOOK_NOTE_X7|BOOK_SOURCE_X8/);
  assert.doesNotMatch(prompts.slice(4).join(""), /function\(passages\)|test-case-hidden/);
  const rows = JSON.parse(prompts[6]!).calculations;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].tool, rows[1].tool);
  assert.equal(rows[0].task, "取首行的字符数");
  assert.deepEqual(rows.map((r: { value: string }) => r.value), [String("// BOOK_SOURCE_X8".length), String("内部说明 BOOK_NOTE_X7".length)]);
  assert.match(prompts[7]!, /补齐出处/);
  assert.match(prompts[8]!, /工具实际返回/);
  assert.equal(result.usage.modelCalls, 9);
  assert.equal(result.usage.toolCalls, 14);
  assert.match(result.reply!.content, /隔离计算 2 次/);
});

test("a forged compute action without a per-message permission never dispatches a builder or executes code", async t => {
  const { start, protocols } = await fixture(t);
  const result = await start((_prompt, i) => i === 1 ? decision("read", "R1:desk.md") :
    i === 2 ? calculation : answer("只引用手册 [S1]"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(protocols.includes("investigation_transform"), false);
  assert.equal(result.usage.toolCalls, 3);
});

test("a constant tool that matches the visible example fails its withheld check and is not registered", async t => {
  const { start, prompts } = await fixture(t, "需要计算", 30, true);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return examples;
    if (i === 4) return JSON.stringify({ source: "function(x){return 2;}" });
    return answer("计算未能核实 [S1]");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(prompts.at(-1)!, /未通过样例 2/);
  assert.equal(JSON.parse(prompts.at(-1)!).calculations, undefined);
  assert.equal(result.usage.toolCalls, 5);
  assert.doesNotMatch(result.reply!.content, /通过样例与复算/);
});

test("revoking a source while a temporary tool is being written prevents every sandbox call", async t => {
  const { start, projects, kernel } = await fixture(t, "需要计算", 30, true);
  const result = await start(async (_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return examples;
    const ref = projects[0]!;
    await kernel.revokeProjectGrant(ref.sessionId, ref.revision, ref.grantIds[0]!, access);
    return builder;
  });
  assert.equal(result.error, "project_context_changed");
  assert.equal(result.usage.toolCalls, 2);
  assert.equal(result.reply, undefined);
});

test("folder-first and chat-first threads share the free chat limit unless their root already has an explicit budget", async t => {
  const { kernel } = await fixture(t);
  for (const [i, order] of [["chat", "folders"], ["folders", "chat"], ["limited", "chat"]].entries()) {
    const root = { ...scope, rootScopeKey: "order-" + i, runtimeBinding: local, objective: "synthetic" };
    const low = { maxToolCalls: 7, maxActiveMs: 60000, maxModelCalls: 4 };
    for (const kind of order) {
      const common = { ...root, idempotencyKey: "order-fixture-" + i + kind };
      const task = kind === "chat"
        ? await kernel.createTask({ ...common, kind: "free_chat", conversation: { messages: [{ id: "u1", role: "user", content: "hello" }] } }, access)
        : await kernel.createTask({ ...common, kind: "project_understanding", preparationFor: "free_chat",
          ...(kind === "limited" ? { budget: low } : {}), project: { projectKey: "test-" + i, label: "local", sourceText: "approved folder" } }, access);
      assert.deepEqual(task.budget, order[0] === "limited" ? low : FREE_CHAT_DEFAULT_BUDGET);
    }
  }
});

test("a model can navigate a reference from a complete passage to a matching record in the same authorized root", async t => {
  const { start, dir, prompts } = await fixture(t, "材料所述的发运是否完成？");
  await writeFile(path.join(dir, "handbook/desk.md"), "待发运的货单编号是 SHIP42，请查找出库记录。");
  await writeFile(path.join(dir, "handbook/pick.txt"), "SHIP42 已签收");
  await writeFile(path.join(dir, "software/other.txt"), "SHIP42 WRONG_LOCATION");
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("synthesize");
    if (i === 3) return decision("search", "R1:desk.md", "SHIP42");
    return answer("有对应的签收记录 [S1] [S2]");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(prompts[2]!, /referenceLookups/);
  assert.doesNotMatch(prompts[2]!, /已签收/);
  assert.match(prompts[3]!, /已签收/);
  assert.doesNotMatch(prompts.join(""), /WRONG_LOCATION/);
  assert.match(result.reply!.content, /pick.txt/);
});

test("literal file reads never trigger linked discovery and ambiguous identifiers stay unlinked", async t => {
  const { start, dir, prompts } = await fixture(t);
  await writeFile(path.join(dir, "handbook/desk.md"), "见货单 SHIP42 和 SHIP64。");
  await writeFile(path.join(dir, "handbook/pick.txt"), "SHIP42 WRONG_FILE");
  const result = await start((_p, i) => i === 1 ? decision("read", "R1:desk.md") : answer("列举了两张货单 [S1]"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.doesNotMatch(prompts.join(""), /referenceLookups|WRONG_FILE/);
  assert.equal(result.usage.toolCalls, 3);
});

test("an observation about an identifier from another source is returned for repair before delivery", async t => {
  const { start, prompts } = await fixture(t);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("read", "R2:circulation.ts");
    if (i === 3) return decision("synthesize");
    if (i === 4) {
      const wrong = JSON.parse(report(prompt, "S1"));
      wrong.findings[0].observation = "手册证明 BOOK_SOURCE_X8 已经上线。";
      return JSON.stringify(wrong);
    }
    if (i === 5) return answer("手册证明 BOOK_SOURCE_X8 已经上线 [S1]");
    return report(prompt, "S1", "S2");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(JSON.parse(prompts[4]!).feedback, /BOOK_SOURCE_X8/);
  assert.match(JSON.parse(prompts[5]!).feedback, /BOOK_SOURCE_X8/);
  assert.doesNotMatch(result.reply!.content, /已经上线/);
});

test("the action cannot supply its own checks, even with calculation permission", async t => {
  const { start, protocols } = await fixture(t, "重新计算", 30, true);
  const result = await start((_p,i) => i === 1 ? decision("read", "R1:desk.md") : i === 2
    ? JSON.stringify({ ...JSON.parse(calculation), checks: JSON.parse(examples).checks }) : answer("未核实 [S1]"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(protocols.includes("investigation_transform"), false);
  assert.equal(result.usage.toolCalls, 3);
});

test("synthetic cases that erase delimiters inside a passage cannot qualify a calculation", async t => {
  const { start, protocols, prompts, dir } = await fixture(t, "核对各列", 30, true);
  await writeFile(path.join(dir, "handbook/desk.md"), "8|2|4");
  const result = await start((_p,i) => i === 1 ? decision("read", "R1:desk.md") : i === 2
    ? calculation : i === 3 ? examples : answer("未能核实 [S1]"));
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(prompts[3]!, /分隔符/);
  assert.equal(protocols.includes("investigation_transform"), false);
  assert.equal(result.usage.toolCalls, 3);
});

test("an unsuccessful calculation cannot be replaced with a guessed value in a later summary", async t => {
  const { start } = await fixture(t, "核算原文", 30, true);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return examples;
    if (i === 4) return JSON.stringify({ source: "function(){return 2}" });
    if (i === 5) return decision("synthesize");
    return JSON.stringify({ ...JSON.parse(report(prompt,"S1")), input:"已算出 998877 [S1]" });
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply!.content, /计算未完成/);
  assert.match(result.reply!.content, /样例 2/);
  assert.doesNotMatch(result.reply!.content, /998877/);
  assert.equal(result.reply!.meta?.providerLabel, "Agent Host");
});

test("a new verified attempt for the same passages resolves the calculation failure", async t => {
  const { start } = await fixture(t, "核对原文", 30, true);
  const result = await start((prompt,i) => {
    if (i === 1) return decision("read","R1:desk.md");
    if (i === 2 || i === 5) return calculation;
    if (i === 3 || i === 6) return examples;
    if (i === 4) return JSON.stringify({source:"function(){return 2}"});
    if (i === 7) return builder;
    return answer("已核对 " + JSON.parse(prompt).calculations[0].value + " [S1]");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.doesNotMatch(result.reply!.content, /计算未完成/);
  assert.match(result.reply!.content, /取首行的字符数.*17.*\[S1\]/);
});

test("a repeated reference in both search fields is unambiguous only in one granted root", async t => {
  for (const roots of [1,2]) {
    const { start, dir, prompts } = await fixture(t, "追查配送单", 30, false, roots);
    await writeFile(path.join(dir,"handbook/desk.md"), "请按 PARCEL72 核对配送状态。");
    await writeFile(path.join(dir,"handbook/new.txt"), "PARCEL72 已送达");
    const result = await start((_prompt,i) => {
      if (i === 1) return decision("read","R1:desk.md");
      if (i === 2) return decision("search","PARCEL72","PARCEL72");
      return answer(roots === 1 ? "已送达 [S1] [S2]" : "只有配送编号 [S1]");
    });
    assert.equal(result.status,"awaiting_answer", result.error);
    assert.match(prompts[1]!, /referenceLookups/);
    assert.equal(prompts[2]!.includes("已送达"), roots === 1);
  }
});

test("swapping real references across claims is rejected before publishing", async t => {
  const { start, prompts } = await fixture(t);
  const result = await start((_prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("read", "R2:circulation.ts");
    if (i === 3) return answer("BOOK_SOURCE_X8 来自手册 [S1]。BOOK_NOTE_X7 来自源码 [S2]。");
    return answer("BOOK_NOTE_X7 与 BOOK_SOURCE_X8 不同 [S1] [S2]。");
  });
  assert.match(prompts[3] ?? "", /BOOK_SOURCE_X8/);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply!.content, /不同/);
  assert.doesNotMatch(result.reply!.content, /来自手册/);
});

test("a decoy result cannot certify a different value, even in the final summary", async t => {
  const { start, prompts } = await fixture(t, "检查首行长度", 30, true);
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return JSON.stringify({ ...JSON.parse(examples), unit: "字符" });
    if (i === 4) return builder;
    const input = "示例编号 17。已核实手册首行长度为 333 个字符 [S1]。";
    return JSON.parse(prompt).remaining ? JSON.stringify({ ...JSON.parse(report(prompt, "S1")), input }) : answer(input);
  });
  assert.match(prompts[5] ?? "", /工具实际返回/);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.equal(result.reply!.meta?.providerLabel, "Agent Host");
  assert.doesNotMatch(result.reply!.content, /333|示例编号/);
  assert.match(result.reply!.content, /取首行的字符数.*17.*字符.*\[S1\].*T[a-f0-9]{12}/);
  assert.match(result.reply!.content, /handbook\/desk.md/);
});

test("the Host keeps receipts paired with inputs and accepts qualitative objections to the rule", async t => {
  const { start, dir, prompts } = await fixture(t, "比较结果", 30, true);
  await writeFile(path.join(dir, "software/circulation.ts"), "abcd");
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return examples;
    if (i === 4) return builder;
    if (i === 5) return decision("read", "R2:circulation.ts");
    if (i === 6) return decision("compute", "S2", JSON.parse(prompt).calculations[0].tool);
    if (i === 7) return decision("ask", "", "长度 4 [S1]，长度 17 [S2]，对吗？");
    return JSON.stringify({ action: "answer", target: "", calculationConcern: "coverage",
      input: "已核实手册首行长度为三百三十三个字符 [S1] [S2]。" });
  });
  assert.match(prompts[7] ?? "", /工具实际返回/);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply!.content, /输入片段可能不完整/);
  assert.doesNotMatch(result.reply!.content, /三百三十三/);
  assert.match(result.reply!.content, /取首行的字符数.*17.*\[S1\]/);
  assert.match(result.reply!.content, /取首行的字符数.*4.*\[S2\]/);
  assert.doesNotMatch(result.reply!.content, /对吗/);
});

test("revoking a selected directory cancels queued inference before dispatch and disables replay", async t => {
  const { withLocalInferenceSlot } = await import("../src/tasks/local-inference-queue.js");
  const { agentReplayPlan } = await import("@better-me/agent-contracts");
  const { kernel, projects, task, runtime } = await fixture(t);
  const queued = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let dispatched = 0;
  let aborted = false;
  const adapter = runtime(() => answer("unused"));
  let calls = 0;
  adapter.reasoner = async (prompt, signal) => {
    if (++calls === 1) return decision("read", "R1:desk.md");
    assert.match(prompt, /BOOK_NOTE_X7/);
    const blocker = withLocalInferenceSlot(new AbortController().signal, () => release.promise);
    const pending = withLocalInferenceSlot(signal, async () => {
      dispatched++;
      return answer("LATE [S1]");
    });
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    queued.resolve();
    try { return await pending; }
    finally { release.resolve(); await blocker; }
  };
  await kernel.run(task.id, "start", command(task), adapter, access);
  try {
    const timer = setTimeout(() => queued.reject(new Error("not queued")), 15000);
    try { await queued.promise; } finally { clearTimeout(timer); }
    const ref = projects[0]!;
    await kernel.revokeProjectGrant(ref.sessionId, ref.revision, ref.grantIds[0]!, access);
    assert.equal(aborted, true);
  } finally { release.resolve(); }
  const result = await settled(kernel, task.id);
  assert.equal(dispatched, 0);
  assert.equal(result.error, "project_context_changed");
  assert.equal(result.reply, undefined);
  const plan = agentReplayPlan(result, result.events.at(-1)!.sequence);
  assert.equal(plan.canRestore || plan.canRerun, false);
  assert.match(plan.reason!, /重新选择/);
});

test("receipt rendering preserves comparison operators, brackets and escapes embedded backticks", async t => {
  const { start } = await fixture(t, "计算首行长度", 30, true);
  const result = await start((_p, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return calculation;
    if (i === 3) return JSON.stringify({ rule: "x[0] < 3 或 > 4，输出带 ` 的值",
      checks: [{ passages: ["ab"], expected: "<2`" }, { passages: ["abcd"], expected: "<4`" }] });
    if (i === 4) return JSON.stringify({ source: 'function(xs){return "<"+xs[0].split("\\n")[0].length+"`";}' });
    return answer("已核对 [S1]");
  });
  assert.ok(result.reply?.content.includes("x[0] < 3 或 > 4"));
  assert.ok(result.reply?.content.includes("<17\\u0060"));
});

test("explicit source inspection rejects a report before files are read and lets a grounded repair settle", async t => {
  const { start, dir, prompts } = await fixture(t, "请审阅源码和真实记录，核对 CAP-104 的实测吞吐量。");
  await writeFile(path.join(dir, "handbook/desk.md"), "CAP-104 实测吞吐量为 87 件/时。");
  const result = await start((_prompt, i) => {
    if (i === 1) return answer("我已审阅源码，确认 CAP-104 实测吞吐量为 666 件/时。");
    if (i === 2) return decision("read", "R1:desk.md");
    return answer("CAP-104 实测吞吐量为 87 件/时 [S1]。");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(JSON.parse(prompts[1]!).feedback, /缺少可核对的原文/);
  assert.equal(result.usage.modelCalls, 3);
  assert.equal(result.usage.toolCalls, 3);
  assert.match(result.reply?.content ?? "", /实测吞吐量为 87/);
  assert.doesNotMatch(result.reply?.content ?? "", /666|已审阅源码/);
});

test("evidence-bearing reviews and direct follow-ups reject unobserved targets, alien subjects, numbers and states", async t => {
  for (const [source, unsupported, repair, review, feedback] of [
    ["TOTE31 目标产能 120 件/时，尚未实测。", "TOTE31 已实测 120 件/时", "TOTE31 的目标是 120 件/时，尚未实测", true, /实际记录/],
    ["TOTE31 实测产能 89 件/时。", "TOTE37 已实测 89 件/时", "TOTE31 实测产能 89 件/时", true, /所指对象/],
    ["TOTE31 实测产能 89 件/时。", "TOTE31 实测产能 777 件/时", "TOTE31 实测产能 89 件/时", false, /数字/],
    ["TOTE31 目标 120 件/时，实测产能 89 件/时。", "TOTE31 目标 120 件/时，实测产能 777 件/时", "TOTE31 目标 120 件/时，实测产能 89 件/时", false, /数字/],
    ["TOTE31 实测产能 89 件/时，尚未部署。", "TOTE31 已上线", "TOTE31 实测产能 89 件/时，尚未部署", false, /部署状态/],
    ["LINE-23 planned throughput was 1,020 per hour; benchmark not run.", "LINE-23 measured throughput was 1,020 per hour", "LINE-23 planned throughput was 1,020 per hour; benchmark not run", false, /实际记录/],
    ["TOTE31 目标产能 89 件/时。TOTE37 实测产能 89 件/时。", "TOTE31 实测产能 89 件/时", "TOTE37 实测产能 89 件/时", false, /实际记录/],
  ] as const) {
    const { start, dir, prompts } = await fixture(t, "请核对记录，区分实测、目标和状态。");
    await writeFile(path.join(dir, "handbook/desk.md"), source);
    const result = await start((prompt, i) => {
      if (i === 1) return decision("read", "R1:desk.md");
      if (review && i === 2) return decision("synthesize");
      if (review && i === 3) {
        const row = JSON.parse(report(prompt, "S1")).findings[0];
        return JSON.stringify({action:"answer", input:unsupported+" [S1]", findings:[
          { ...row, observation: unsupported, interpretation: "应区分实际运行。", recommendation: "" },
        ]});
      }
      return answer((i === 2 ? unsupported : repair) + " [S1]。");
    });
    assert.equal(result.status, "awaiting_answer", result.error);
    assert.match(JSON.parse(prompts.at(-1)!).feedback, feedback);
    assert.ok(result.reply?.content.includes(repair), result.reply?.content);
    assert.equal(result.usage.modelCalls, review ? 4 : 3);
  }
});

test("a source-starved read returns a Host limitation and never a verified result", async t => {
  const { kernel, task, runtime } = await fixture(t, "读项目文件，核实实际部署状态。");
  const adapter = runtime((_prompt, i) => i === 1 ? decision("read", "R1:missing.log") : answer("没有可供核实的原文。"));
  const stub = adapter.reasoner;
  adapter.reasoner = async (...args) => ({ text: String(await stub(...args)), finishReason: "stop" });
  await kernel.run(task.id, "start", command(task), adapter, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply?.content ?? "", /未取得可用于核对的原文/);
  assert.equal(result.reply?.meta?.providerLabel, "Agent Host");
  assert.notEqual(result.reply?.meta?.completeness, "complete");
  assert.match(result.events.at(-1)!.detail, /未验证结论/);
});

test("a genuine request for missing evidence is not logged as a completed verification", async t => {
  const { kernel, task, runtime } = await fixture(t, "核对仓库的实测记录。");
  const adapter = runtime(() => decision("ask", "", "能否提供新增测量记录的文件名？"));
  const stub = adapter.reasoner;
  adapter.reasoner = async (...args) => ({ text: String(await stub(...args)), finishReason: "stop" });
  await kernel.run(task.id, "start", command(task), adapter, access);
  const result = await settled(kernel, task.id);
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(result.reply?.content ?? "", /提供新增测量记录的文件名/);
  assert.equal(result.usage.toolCalls, 0);
  assert.equal(result.reply?.meta?.finishReason, "stop");
  assert.notEqual(result.reply?.meta?.completeness, "complete");
  assert.match(result.events.at(-1)!.detail, /未验证结论/);
});

test("valid findings cannot cover an unrelated unsupported top-line operational claim", async t => {
  const { start, prompts } = await fixture(t, "核对两份资料，确认当前状态。");
  const result = await start((prompt, i) => {
    if (i === 1) return decision("read", "R1:desk.md");
    if (i === 2) return decision("read", "R2:circulation.ts");
    if (i === 3) return decision("synthesize");
    if (i === 4) return JSON.stringify({ ...JSON.parse(report(prompt, "S1", "S2")), input: "TOTE31 已部署。"});
    return answer("手册规定限额为 7 本 [S1]，源码判断限额为 5 本 [S2]。");
  });
  assert.equal(result.status, "awaiting_answer", result.error);
  assert.match(JSON.parse(prompts.at(-1)!).feedback, /部署状态/);
  assert.doesNotMatch(result.reply?.content ?? "", /已部署/);
});


test("a killed Host resumes the same authorized local investigation from committed evidence exactly once", { timeout: 30_000 }, async t => {
  const { dir, kernel, task, runtime, beforeRemove } = await fixture(t);
  await kernel.close();
  const directory = path.join(dir, "journal");
  const proof = "a".repeat(64);
  const moduleUrl = new URL("../src/kernel/service.ts", import.meta.url).href;
  const source = `import { AgentTaskKernel } from ${JSON.stringify(moduleUrl)};
    const host=new AgentTaskKernel({ownerId:"fixture-owner",directory:${JSON.stringify(directory)}});
    const access={session:${JSON.stringify(access.session)},valid:async()=>true};
    const original=await host.readTask(${JSON.stringify(task.id)});let calls=0;
    await host.run(original.id,"start",${JSON.stringify(command(task))},{
      runtimeFingerprint:"synthetic-local",localRestartProof:async()=>${JSON.stringify(proof)},
      checkEgress:async()=>{},reasoner:async()=>{
        if(++calls===1)return ${JSON.stringify(decision("read","R1:desk.md"))};
        const checkpoint=await host.readTask(original.id);
        process.send({calls:checkpoint.usage.modelCalls,tools:checkpoint.usage.toolCalls});
        return new Promise(()=>{});
      }},access);
    setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)), stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TMPDIR: os.tmpdir() },
  });
  let diagnostic = "";
  child.stderr!.on("data", bytes => { diagnostic += String(bytes); });
  const exited = once(child, "exit");
  beforeRemove.push(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; });
  const [message] = await Promise.race([once(child, "message"), exited.then(() => { throw Error(diagnostic); })]);
  assert.deepEqual(message, { calls: 2, tools: 2 });
  child.kill("SIGKILL");
  await exited;

  const recoveredHost = new AgentTaskKernel({ ownerId: "fixture-owner", directory });
  const submitted = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<string>();
  let resumedCalls = 0;
  const adapter = {
    ...runtime(prompt => {
      resumedCalls++;
      assert.match(prompt, /BOOK_NOTE_X7/, "committed observation was mounted");
      submitted.resolve();
      return reply.promise;
    }),
    localRestartProof: async () => proof,
  };
  beforeRemove.push(async () => { reply.resolve(answer("保留检查点。")); await recoveredHost.close(); });
  const interrupted = FreeChatTaskSchema.parse(await recoveredHost.readTask(task.id));
  assert.equal(interrupted.error, "host_restarted");
  assert.equal(interrupted.usage.modelCalls, 2);
  await assert.rejects(recoveredHost.run(task.id, "resume", command(interrupted), adapter,
    { ...access, session: "different-login" }, true), /automatic_recovery_unavailable/);
  await assert.rejects(recoveredHost.run(task.id, "resume", command(interrupted),
    { ...adapter, localRestartProof: async () => "b".repeat(64) }, access, true), /local_runtime_changed/);
  const outcomes = await Promise.allSettled([
    recoveredHost.run(task.id, "resume", command(interrupted), adapter, access, true),
    recoveredHost.run(task.id, "resume", command(interrupted), adapter, access, true),
  ]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  await submitted.promise;
  assert.equal(resumedCalls, 1);
  await recoveredHost.close();
  reply.resolve(answer("旧代次迟到的输出 [S1]"));
  const reopened = new AgentTaskKernel({ ownerId: "fixture-owner", directory });
  beforeRemove.push(() => reopened.close());
  const stopped = FreeChatTaskSchema.parse(await reopened.readTask(task.id));
  assert.equal(stopped.error, "host_stopped");
  assert.equal(stopped.usage.modelCalls, 3);
  assert.equal(stopped.reply, undefined);
  assert.deepEqual(stopped.conversation.messages.map(message => message.id), ["u1"]);
  await assert.rejects(reopened.run(task.id, "resume", command(stopped), adapter, access, true), /automatic_recovery_unavailable/);
  assert.equal(resumedCalls, 1);
});

test("an interrupted computation-enabled task is never auto-replayed by the read-only recovery route", async t => {
  const { dir, kernel, task, runtime, beforeRemove } = await fixture(t, undefined, undefined, true);
  const entered = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<string>();
  const adapter = { ...runtime(() => { entered.resolve(); return reply.promise; }), localRestartProof: async () => "a".repeat(64) };
  await kernel.run(task.id, "start", command(task), adapter, access);
  await entered.promise;
  await kernel.close();
  reply.resolve(answer("不应保存"));
  const reopened = new AgentTaskKernel({ ownerId: "fixture-owner", directory: path.join(dir, "journal") });
  beforeRemove.push(() => reopened.close());
  const saved = FreeChatTaskSchema.parse(await reopened.readTask(task.id));
  await assert.rejects(reopened.run(task.id, "resume", command(saved), adapter, access, true), /automatic_recovery_unavailable/);
  assert.equal((await reopened.readTask(task.id)).usage.modelCalls, 1);
});
