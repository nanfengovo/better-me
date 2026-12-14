import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { careerRuntimeBinding, FreeChatTaskSchema, ProjectUnderstandingTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";

type WindowInput = { materials: { id: string; text: string }[]; omittedPages: number; feedback?: string };

async function inspectPages(t: TestContext, window: number, selectedText: string, requests: (string | { action: "search" | "survey"; target: string; input: string })[]) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-material-"));
  const kernel = new AgentTaskKernel({ ownerId: "synthetic-owner", directory: path.join(dir, "journal") });
  t.after(async () => { await kernel.close(); await rm(dir, { recursive: true, force: true }); });
  const access = { session: "material-test", valid: async () => true };
  const scope = { workspaceKey: "test-room", rootScopeKey: "material-test", consent: true as const };
  const local = careerRuntimeBinding({
    kind: "model", modelSettings: { provider: "ollama", model: "fixture", baseUrl: "http://127.0.0.1:11434" },
  });
  const folder = path.join(dir, "empty");
  await mkdir(folder);
  const project = await kernel.createTask({
    ...scope, kind: "project_understanding", objective: "登记空目录", idempotencyKey: "project-empty",
    project: { projectKey: "empty", label: "empty", sourceText: "synthetic" },
  }, access);
  const saved = ProjectUnderstandingTaskSchema.parse(await kernel.grantProject(project.id, project.revision, folder, access));
  const projects = [{ sessionId: saved.id, revision: saved.revision, grantIds: [saved.project.grants[0]!.id] }];
  const content = "请查阅指定的材料页。".repeat(30);
  const task = await kernel.createTask({
    ...scope, kind: "free_chat", objective: content, runtimeBinding: local, idempotencyKey: "request-material",
    conversation: { messages: [{ role: "user", id: "u1", content }],
      context: { selectedText, investigation: { projects, messageId: "u1" } } },
  }, access);
  const inputs: WindowInput[] = [];
  await kernel.run(task.id, "start", {
    expectedRevision: task.revision, sourceFingerprint: task.sourceFingerprint, runtimeBinding: local, consent: true,
  }, {
    runtimeFingerprint: "synthetic-material", readLocalChatWindow: async () => window, checkEgress: async () => {},
    reasoner: async prompt => {
      const target = requests[inputs.length];
      inputs.push(JSON.parse(prompt));
      if (typeof target === "object") return JSON.stringify(target);
      return JSON.stringify(target ? { action: "material", target, input: "" } : { action: "ask", target: "", input: "请核对材料。" });
    },
  }, access);
  for (let i = 0; i < 500; i++) {
    const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    if (result.status === "running") { await delay(10); continue; }
    assert.equal(result.status, "awaiting_answer", result.error);
    assert.equal(result.usage.toolCalls, 0);
    assert.equal(result.usage.modelCalls, requests.length + 1);
    return inputs;
  }
  throw Error("Material investigation did not settle");
}

test("an explicitly requested page that cannot fit never counts as read", async t => {
  const inputs = await inspectPages(t, 4096, "测".repeat(960), ["M1", "M1"]);
  for (const input of inputs.slice(1)) {
    assert.deepEqual(input.materials, []);
    assert.equal(input.omittedPages, 1);
    assert.match(input.feedback ?? "", /M1.*上下文/);
    assert.doesNotMatch(input.feedback ?? "", /已读/);
  }
});

test("a displaced page can be requested again while a visible duplicate is flagged", async t => {
  const first = "甲".repeat(960), second = "乙".repeat(960);
  const inputs = await inspectPages(t, 6144, first + second, ["M2", "M1", "M2", "M2"]);
  assert.deepEqual(inputs.slice(1).map(i => i.materials.map(page => page.id)), [["M2"], ["M1"], ["M2"], ["M2"]]);
  for (const input of inputs.slice(1)) {
    const page = input.materials[0]!;
    assert.equal(page.text, page.id === "M1" ? first : second);
    assert.equal(input.omittedPages, 1);
  }
  assert.equal(inputs[3]!.feedback, undefined);
  assert.match(inputs[4]!.feedback ?? "", /已读/);
});

test("a rejected oversized query leaves room for feedback and never consumes a tool call", async t => {
  const rejected = "关键词".repeat(300);
  const inputs = await inspectPages(t, 4096, "指定材料", [{ action: "search", target: "R1", input: rejected }]);
  assert.match(inputs[1]!.feedback ?? "", /参数过长/);
  assert.ok(!JSON.stringify(inputs[1]).includes(rejected));
});
