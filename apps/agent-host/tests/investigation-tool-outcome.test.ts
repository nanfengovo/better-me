import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, FreeChatTaskSchema, ProjectUnderstandingTaskSchema, projectTaskProgress, type FreeChatTask } from "@better-me/agent-contracts";
import { recordAgentTrace } from "../src/kernel/agent-execution-trace.js";
import { event, recordToolResult, type Store } from "../src/kernel/kernel-helpers.js";
import { AgentTaskKernel } from "../src/kernel/service.js";

const decision = (action: string, target = "", input = "") => JSON.stringify({ action, target, input });

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-tool-outcome-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory: path.join(directory, "journal") });
  t.after(async () => { await kernel.close(); await rm(directory, { recursive: true, force: true }); });
  const access = { session: "synthetic-session", valid: async () => true };
  const scope = { workspaceKey: "synthetic-room", rootScopeKey: "synthetic-root", consent: true as const };
  const project = await kernel.createTask({
    ...scope, kind: "project_understanding", objective: "fixture", idempotencyKey: "project-fixture",
    budget: { maxModelCalls: 12, maxToolCalls: 30, maxActiveMs: 60_000 },
    project: { projectKey: "fixtures", label: "fixtures", sourceText: "fixture" },
  }, access);
  const files = path.join(directory, "fixtures");
  await mkdir(files);
  await writeFile(path.join(files, "note.txt"), "sample passage");
  const granted = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, files, access));
  const task = await kernel.createTask({
    ...scope, kind: "free_chat", objective: "check the file", idempotencyKey: "chat-fixture",
    runtimeBinding: careerRuntimeBinding({
      kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434" },
    }),
    conversation: {
      messages: [{ role: "user", id: "fixture-message", content: "Inspect the passage." }],
      context: { investigation: {
        messageId: "fixture-message", allowComputation: true,
        projects: [{ sessionId: granted.id, revision: granted.revision, grantIds: [granted.project.grants[0]!.id] }],
      } },
    },
  }, access);
  async function run(steps: string[]) {
    let i = 0;
    await kernel.run(task.id, "start", {
      expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint,
      runtimeBinding: task.runtimeBinding, consent: true,
    }, {
      runtimeFingerprint: "synthetic-model", supportsChatPlanning: true,
      readLocalChatWindow: async () => 8192, checkEgress: async () => {},
      reasoner: async () => steps[i++] ?? decision("ask", "", "May I check another source?"),
    }, access);
    for (let i = 0; i < 500; i++) {
      const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      if (result.status !== "running") return result;
      await delay(10);
    }
    throw new Error("Synthetic task did not settle");
  }
  return { run, task };
}

function receipts(task: FreeChatTask, detail: RegExp) {
  return task.events.filter(e => e.kind === "tool_result" && detail.test(e.detail)).map(receipt => {
    const issued = task.events.find(e => e.sequence === receipt.trace?.resultOf);
    assert.equal(issued?.kind, "tool_call", "receipt must link to its admitted action");
    assert.equal(receipt.trace?.parentSequence, issued?.sequence);
    assert.equal(projectTaskProgress(task.id, receipt).trace?.outcome, receipt.trace?.outcome);
    return receipt.trace?.outcome;
  });
}

test("a rejected source read is a failed receipt; the next successful read stays successful", async t => {
  const { run } = await fixture(t);
  const task = await run([decision("read", "R1:missing.txt"), decision("read", "R1:note.txt")]);
  assert.equal(task.status, "awaiting_answer", task.error);
  assert.deepEqual(receipts(task, /^Local project operation rejected/u), ["failed"]);
  const returned = receipts(task, /^Local project read/u);
  assert.ok(returned.length > 0);
  assert.ok(returned.every(outcome => outcome === "ok"), "verification rereads must also remain successful");
});

for (const [source, expected] of [
  ["function(passages) { return null; }", ["failed"]],
  ["function(passages) { return 2; }", ["ok", "failed"]],
] as const) test("invalid isolated calculation has a failed receipt: " + source, async t => {
  const { run } = await fixture(t);
  const task = await run([
    decision("read", "R1:note.txt"),
    decision("compute", "S1", "Count passage characters"),
    JSON.stringify({
      rule: "Count passage characters",
      checks: [{ passages: ["ab"], expected: "2" }, { passages: ["abc"], expected: "3" }],
    }),
    JSON.stringify({ source }),
  ]);
  assert.equal(task.status, "awaiting_answer", task.error);
  assert.deepEqual(receipts(task, /计算值/u), expected);
});

test("a paired legacy tool result without structured evidence does not acquire a fabricated outcome", async t => {
  const { task } = await fixture(t);
  const s: Store<FreeChatTask> = { schema: 1, task, grants: [], inputHash: "test", recent: [], runGeneration: 1 };
  task.usage.toolCalls++;
  event(task, "tool_call", "legacy tool");
  recordAgentTrace(s);
  event(task, "tool_result", "legacy receipt without a status");
  recordAgentTrace(s);
  const receipt = task.events.at(-1)!;
  assert.equal(receipt.trace?.resultOf, task.events.at(-2)?.sequence);
  assert.equal(receipt.trace?.outcome, undefined);
});


test("explicit outcomes remain paired when two admissions return out of order", async t => {
  const { task } = await fixture(t);
  const s: Store<FreeChatTask> = { schema: 1, task, grants: [], inputHash: "test", recent: [], runGeneration: 1 };
  const issue = (detail: string) => {
    task.usage.toolCalls++;
    event(task, "tool_call", detail);
    recordAgentTrace(s);
    return task.events.at(-1)!.sequence;
  };
  const first = issue("first");
  const second = issue("second");
  recordToolResult(s, first, "failed", "First action rejected.");
  recordAgentTrace(s);
  recordToolResult(s, second, "ok", "Second action returned.");
  recordAgentTrace(s);
  assert.deepEqual(task.events.slice(-2).map(e => [e.trace?.resultOf, e.trace?.outcome]), [
    [first, "failed"], [second, "ok"],
  ]);
});
