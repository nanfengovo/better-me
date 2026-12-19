import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { careerRuntimeBinding, FreeChatTaskSchema, type ChatMessage, type FreeChatTask } from "@better-me/agent-contracts";
import { createAgentServer } from "../src/server.js";
import { registerTestIdentity } from "./fixtures/identity.js";

test("opt-in local multi-turn QA: correction, history folding and replay", {
  skip: process.env.BETTERME_TEST_LOCAL_MODEL !== "1", timeout: 240_000,
}, async t => {
  const model = process.env.BETTERME_TEST_LOCAL_MODEL_NAME;
  assert.ok(model && !/cloud/i.test(model), "select an installed model explicitly");
  const tags = await fetch("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(3000), redirect: "error" }).then(r => r.json()) as {
    models: Array<{ name: string; remote_host?: unknown; remote_model?: unknown }>;
  };
  assert.ok(tags.models.some(row => row.name === model && !row.remote_host && !row.remote_model));
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "betterme-multi-turn-local-")));
  const token = "synthetic-multi-turn-token";
  const host = createAgentServer({ host: "127.0.0.1", port: 0, authToken: token, allowedOrigins: [],
    identityDirectory: path.join(root, "accounts"), runsDirectory: path.join(root, "runs"), understandingDirectory: path.join(root, "understanding"),
    checkpointer: new MemorySaver() as never, runtimeDefinitions: [], pricingSyncEnabled: false });
  t.after(async () => {
    host.closeAllConnections();
    await new Promise<void>(resolve => host.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });
  await once(host, "listening");
  const addr = host.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port;
  const account = await registerTestIdentity(base, token, "live-local-multi-turn");
  const headers = { ...account.headers, Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const runtime = { kind: "model" as const, modelSettings: { provider: "ollama" as const, model, baseUrl: "http://127.0.0.1:11434/v1", apiKey: "" } };
  const runtimeBinding = careerRuntimeBinding(runtime);
  const user = (id: string, content: string): ChatMessage => ({ id, role: "user", content });
  const ask = (endpoint: string, body?: unknown, timeout = 10_000) => fetch(base + "/api/v1/agent/tasks" + endpoint, {
    redirect: "error", headers, signal: AbortSignal.timeout(timeout), method: body ? "POST" : "GET",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const command = (task: FreeChatTask) => ({ expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding, consent: true, runtime });
  const parsed = async (res: Response) => {
    assert.ok(res.ok, "task HTTP " + res.status);
    return FreeChatTaskSchema.parse((await res.json()).task);
  };
  const create = (key: string, messages: ChatMessage[]) => ask("", {
    kind: "free_chat", objective: "隔离多轮对话验收", workspaceKey: "live-multi-turn-qa", runtimeBinding, consent: true, idempotencyKey: key,
    conversation: { messages },
  }).then(parsed);
  function frames(text: string) {
    return text.split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)));
  }
  const results: { label: string; pass: boolean; outcome: string; detail: unknown }[] = [];
  async function observe(task: FreeChatTask, label: string, expected?: RegExp, obsolete?: RegExp) {
    const after = task.events.at(-1)?.sequence ?? 0;
    const res = await ask("/" + task.id + "/ag-ui?after=" + after, undefined, 74_000);
    assert.equal(res.status, 200);
    const log = frames(await res.text());
    const saved = await ask("/" + task.id).then(parsed);
    const toolEvents = log.filter(row => String(row.type).startsWith("TOOL_CALL_"));
    const modelSends = saved.events.filter(e => e.sequence > after && e.kind === "model" && e.trace?.context);
    const context = modelSends.at(-1)?.trace?.context;
    const body = saved.reply?.content ?? "";
    const output = log.filter(row => row.type === "TEXT_MESSAGE_CONTENT").map(row => row.delta).join("");
    const checks = {
      matches: expected ? expected.test(body) : true, noObsolete: obsolete ? !obsolete.test(body) : true,
      correctStream: !output || output.trim() === body.trim(), noTool: toolEvents.length === 0 && saved.usage.toolCalls === task.usage.toolCalls,
      didFold: label !== "long" || Boolean(context?.budget?.foldedTurns && context.budget.historySelection
        && context.budget.historySelection.candidateTextBytes > context.budget.historySelection.selectedTextBytes),
    };
    const outcome = saved.error ?? log.at(-1)?.type ?? "no-terminal-event";
    const zeros = label === "overflow" && outcome === "local_chat_context_limit" && modelSends.length === 0
      && saved.usage.modelCalls === task.usage.modelCalls && saved.conversation.messages[0]?.content === task.conversation.messages[0]?.content;
    const success = outcome === "RUN_FINISHED" && saved.status === "awaiting_answer" && Object.values(checks).every(Boolean);
    const rejected = saved.events.filter(e => e.sequence > after).flatMap(e => {
      const code = /^Rejected conversational output: ([a-z0-9_]+);/.exec(e.detail)?.[1];
      return code ? [code] : [];
    });
    const detail = { turn: saved.turn, calls: saved.usage.modelCalls - task.usage.modelCalls, checks, rejected,
      ...(context ? { bytes: [context.beforeBytes, context.afterBytes], budget: context.budget } : {}),
      ...(label === "overflow" ? { preservedAndNoDispatch: zeros } : {}) };
    const row = { label, pass: label === "overflow" ? Boolean(zeros) : success, outcome, detail };
    results.push(row);
    t.diagnostic(JSON.stringify(row));
    return saved;
  }
  let short = await create("local-multi-turn-short", [user("request-1", "这是虚构调度项目，代号青鹭站。今后的回答请保留当前代号，先跟我打个招呼并提到这个代号。")]);
  assert.equal((await ask("/" + short.id + "/start", command(short))).status, 202);
  short = await observe(short, "short-1", /青鹭站/);
  if (short.status === "awaiting_answer") {
    const answer = { ...command(short), message: user("request-2", "更正：代号改为白桦站，以白桦站为准。直接确认现在的代号，不要复述旧名。") };
    const incoming = await Promise.all([ask("/" + short.id + "/answer", answer), ask("/" + short.id + "/answer", answer)]);
    assert.deepEqual(incoming.map(x => x.status).sort(), [202, 409]);
    short = await observe(short, "short-2", /白桦站/, /青鹭站/);
  }
  if (short.status === "awaiting_answer" && short.turn === 2) {
    assert.equal((await ask("/" + short.id + "/answer", { ...command(short), message: user("request-3", "接着刚才的对话，现在这个虚构项目叫什么？") })).status, 202);
    short = await observe(short, "short-3", /白桦站/, /青鹭站/);
    const replay = await ask("/" + short.id + "/ag-ui?after=" + (short.events.at(-1)?.sequence ?? 0));
    assert.equal(replay.status, 200);
    assert.ok(!frames(await replay.text()).some(row => row.name === "betterme.task.progress" || String(row.type).startsWith("TOOL_CALL_")));
    assert.equal((await ask("/" + short.id).then(parsed)).usage.modelCalls, short.usage.modelCalls);
  }
  if (short.turn !== 3) {
    const recovery = await create("local-multi-turn-corrected-fixture", [
      user("seed-1", "这是虚构的码头，代号青鹭站。"), { id: "seed-a1", role: "assistant", content: "明白。" },
      user("seed-2", "更正：代号改为白桦站，以白桦站为准。"), { id: "seed-a2", role: "assistant", content: "收到，更正已记录。" },
      user("seed-3", "接着前面的对话，这个虚构码头现在的代号是什么？"),
    ]);
    assert.equal((await ask("/" + recovery.id + "/start", command(recovery))).status, 202);
    await observe(recovery, "seeded-correction", /白桦站/, /青鹭站/);
  }
  if (short.error === "decision_repair_exhausted") {
    const retry = await ask("/" + short.id + "/resume", command(short));
    t.diagnostic(JSON.stringify({ label: "retry-accepted", status: retry.status }));
    if (retry.status === 202) await observe(short, "retry-short-2", /白桦站/, /青鹭站/);
  }
  let controls = await create("local-multi-turn-social", [user("hello-1", "你好，打个招呼，不需要查看任何材料。")]);
  assert.equal((await ask("/" + controls.id + "/start", command(controls))).status, 202);
  controls = await observe(controls, "social-1");
  if (controls.status === "awaiting_answer") {
    assert.equal((await ask("/" + controls.id + "/answer", { ...command(controls),
      message: user("hello-2", "谢谢，就聊聊天，不需要查看任何材料。") })).status, 202);
    await observe(controls, "social-2");
  }
  const history = [
    user("base", "虚构任务里，我只负责验收测试，不负责部署上线。必须保留职责边界。"),
    { id: "old-base", role: "assistant", content: "好的，我已记录。".repeat(100) } satisfies ChatMessage,
    ...Array.from({ length: 31 }, (_, i): ChatMessage[] => [
      user("background-" + i, "背景条目 " + i + "：便签记录了天气颜色和桌椅位置。".repeat(30)),
      { id: "old-" + i, role: "assistant", content: "确认已记录该背景。".repeat(60) },
    ]).flat(),
    user("latest", "回到开头的虚构调度任务。我具体负责哪部分？直接回答。"),
  ];
  const long = await create("local-multi-turn-long", history);
  assert.equal((await ask("/" + long.id + "/start", command(long))).status, 202);
  const compressed = await observe(long, "long", /验收|测试/);
  assert.deepEqual(compressed.conversation.messages.slice(0, history.length).map(m => m.content), history.map(m => m.content), "folding never mutates the transcript");
  const oversized = await create("local-multi-turn-overflow", [
    user("required", "必须逐字保留当前材料。".repeat(3500)), user("request", "按既定要求处理材料。"),
  ]);
  assert.equal((await ask("/" + oversized.id + "/start", command(oversized))).status, 202);
  await observe(oversized, "overflow");
  assert.deepEqual(results.filter(r => r.pass && !["seeded-correction", "retry-short-2"].includes(r.label)).map(r => r.label), ["short-1", "short-2", "short-3", "social-1", "social-2", "long", "overflow"]);
});
