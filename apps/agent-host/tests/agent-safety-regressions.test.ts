/** Synthetic regression coverage for the 2026-10-29 execution audit; no external services or private résumé data. */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { z } from "zod";
import { AgentRunManager } from "../src/runs/run-manager.js";
import { RuntimeRegistry } from "../src/runtime/registry.js";
import { WorkerAdapterRegistry } from "../src/runtime/worker-adapter.js";
import { buildCareerOrchestrator } from "../src/graphs/career/graph.js";
import { buildJdMatchGraph } from "../src/graphs/jd-match/graph.js";
import { adaptTool } from "../src/tool-adapter.js";
import { createToolRegistry, type ToolHandlerContext } from "@better-me/opportunities";

const hostRequire = createRequire(new URL("../package.json", import.meta.url));
const { MemorySaver } = hostRequire("@langchain/langgraph");

// Synthetic protocol replay: no real Claude, model, browser or user data access.
const refusal = "The command needs user approval to run. You can check the Claude Code CLI version yourself by running this in your terminal: claude --version";
const denied = { type: "result", subtype: "success", is_error: false, result: refusal, permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_fixture", tool_input: { command: "claude --version" } }] };
const runtime = {
  id: "claude-code", name: "Synthetic Claude replay", command: process.execPath,
  fallbackCommands: [], versionArgs: ["--version"], transport: "stream-json" as const,
  capabilities: ["text", "streaming"] as const, promptArgs: [] as string[], status: "available" as const,
  requiredFlags: [] as string[], authEnvVars: [] as string[], authFiles: [] as string[],
  resolvedCommand: process.execPath, checkedAt: "2026-10-29T00:00:00.000Z",
} as any;

async function replay(message: Record<string, unknown>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-agent-protocol-replay-"));
  const frame = JSON.stringify(message) + "\n";
  const chunks = Array.from({ length: Math.ceil(frame.length / 180) }, (_, i) => frame.slice(i * 180, (i + 1) * 180));
  const definition = { ...runtime, promptArgs: ["-e", "process.stdout.write(process.argv.slice(1,-1).join(''))", ...chunks] };
  const registry = new RuntimeRegistry({ definitions: [definition] });
  const manager = new AgentRunManager({ registry, rootDirectory: root, sandboxMode: "disabled" });
  const started = await manager.start({ runtime: definition, workflow: "permission-protocol-audit", prompt: "check CLI version", timeoutMs: 2_000 });
  for (let n = 0; n < 100 && manager.get(started.id)?.status === "running"; n++) await delay(10);
  const record = manager.get(started.id)!;
  const events = manager.events.get(started.id);
  await manager.flush(started.id);
  const output = await manager.getOutput(started.id);
  await fs.rm(root, { recursive: true, force: true });
  return { status: record.status, eventTypes: events.map(e => e.type), output };
}

test("a denied version command must not be reported as completed merely because the CLI exits 0", async () => {
  const result = await replay(denied);
  assert.notEqual(result.status, "completed", "user task was blocked by tool approval, not completed");
});

test("nested Claude tool use must be observable instead of silently disappearing", () => {
  const adapter = new WorkerAdapterRegistry().get(runtime);
  const events = adapter.parseLine(JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_fixture", name: "Bash", input: { command: "claude --version" } }] } }), "stdout");
  assert.ok(events.some(e => e.type === "tool.called"), "nested tool invocation should produce a real tool event");
});

test("CLI result is_error must not be reported as completed on exit 0", async () => {
  const result = await replay({ type: "result", subtype: "error_during_execution", is_error: true, result: "Tool execution failed" });
  assert.equal(result.status, "failed", "structured runtime error must affect task outcome");
});

test("nested Claude denied tool result must be observable", () => {
  const adapter = new WorkerAdapterRegistry().get(runtime);
  const events = adapter.parseLine(JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture", is_error: true, content: "Tool permission denied" }] } }), "stdout");
  assert.ok(events.some(e => e.type === "tool.result"), "nested denied tool result should reach outcome interpretation");
});

test("control: real text completion with no denied tools remains completed", async () => {
  const result = await replay({ type: "result", subtype: "success", is_error: false, result: "Synthetic CLI 1.0", permission_denials: [] });
  assert.equal(result.status, "completed");
  assert.equal(result.output.output, "Synthetic CLI 1.0");
});

test("retired LangGraph career and jd-match executors fail closed with 410 tombstones", async () => {
  const saver = new MemorySaver();
  await assert.rejects(
    () => buildCareerOrchestrator(saver).invoke({ task: "Synthetic readonly fixture", workspaceId: "fixture" }),
    (err: { code?: string; status?: number }) => err.code === "career_workflow_moved_to_tasks" && err.status === 410,
  );
  await assert.rejects(
    () => buildJdMatchGraph({} as never, saver).invoke({ rawJd: "SYNTHETIC_JD_MARKER" }),
    (err: { code?: string; status?: number }) => err.code === "jd_match_workflow_moved_to_tasks" && err.status === 410,
  );
});

test("tool adapter must enforce a zero-request budget instead of a no-op consumeRequests", async () => {
  const tool = {
    name: "fixture.consume", version: 1, description: "Synthetic budget counter", effect: "read-index" as const,
    inputSchema: z.object({}), outputSchema: z.object({ reached: z.boolean() }),
    execute: (_input: unknown, context: ToolHandlerContext) => { context.consumeRequests(1); return { reached: true }; },
  };
  const adapted = adaptTool(tool, { threadId: "fixture-budget", stepIndex: 1, budget: { requests: 0, timeoutMs: 1_000, bytes: 1_024 } });
  let blocked = false;
  try { await adapted.invoke({}); } catch { blocked = true; }
  assert.equal(blocked, true, "adapter bypasses the trusted registry accounting path");
});

test("control: existing trusted tool registry enforces the same zero-request budget", async () => {
  const tool = {
    name: "fixture.consume", version: 1, description: "Synthetic budget counter", effect: "read-index" as const,
    inputSchema: z.object({}), outputSchema: z.object({ reached: z.boolean() }),
    execute: (_input: unknown, context: ToolHandlerContext) => { context.consumeRequests(1); return { reached: true }; },
  };
  const registry = createToolRegistry([tool]);
  const result = await registry.execute("fixture.consume", {}, {
    requestId: "fixture-registry", actorScope: "agent-host/fixture", allowedEffects: ["read-index"],
    signal: new AbortController().signal, budget: { requests: 0, timeoutMs: 1_000, bytes: 1_024 },
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "budget-exceeded");
});
