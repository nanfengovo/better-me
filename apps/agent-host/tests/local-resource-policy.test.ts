import { strict as assert } from "node:assert";
import test from "node:test";
import { selectLocalWindow, type ChatResources } from "../src/tasks/local-resource-policy.js";
import { ConversationRunTraceSchema } from "@better-me/agent-contracts";

const idle: ChatResources = {
  runner: { state: "idle", window: 4096 }, pressure: "normal", memoryBytes: 16 * 1024 ** 3,
};

test("a known cold model uses the smallest adequate tier, bounded by memory and model limits", () => {
  const size = (demand: number) => selectLocalWindow(idle, demand, 131072).window;
  assert.deepEqual([3072, 4096, 4097, 8192, 8193, 12500].map(size), [4096, 4096, 8192, 8192, 12288, 12288]);
  assert.equal(selectLocalWindow(idle, 11000, 8192).window, 8192);
  assert.equal(selectLocalWindow(idle, 5000, 2048).window, 2048);
  assert.equal(selectLocalWindow({ ...idle, memoryBytes: 32 * 1024 ** 3 }, 14000, 131072).window, 16384);
  assert.equal(selectLocalWindow({ ...idle, memoryBytes: 8 * 1024 ** 3 }, 14000, 131072).window, 4096);
  assert.equal(selectLocalWindow(idle, 10000).window, 4096);
  assert.equal(selectLocalWindow({ ...idle, pressure: "warning" }, 10000, 131072).window, 4096);
  assert.equal(selectLocalWindow({ ...idle, runner: { state: "unavailable", window: 4096 } }, 13000, 131072).window, 4096);
});

test("never grows a pinned runner, suppresses reallocation, and reduces usage on critical pressure", () => {
  const loaded: ChatResources = { ...idle, runner: { window: 8192, state: "loaded", backend: "llamacpp" } };
  const pick = (window: number) => selectLocalWindow({ ...loaded, runner: { ...loaded.runner, window } }, 15000, 131072);
  assert.equal(pick(4096).window, 4096);
  assert.equal(selectLocalWindow({ ...loaded, managed: true }, 9100, 131072).window, 12288);
  assert.equal(selectLocalWindow({ ...loaded, pressure: "warning", managed: true }, 9100, 131072).window, 8192);
  assert.equal(pick(2048).window, 2048);
  assert.equal(pick(8192).profile.source, "loaded");
  assert.equal(pick(8192).profile.backend, "llamacpp");
  assert.equal(pick(65536).window, 12288);
  assert.equal(selectLocalWindow({ ...loaded, pressure: "critical" }, 12000).window, 4096);
  assert.equal(selectLocalWindow({ ...loaded, pressure: "warning" }, 1000).window, 8192);
});

test("timing receipts accept zero cache hits and old traces and reject arbitrary metadata", () => {
  const stamp = new Date().toISOString();
  const trace = { modelCalls: 2, startedAt: stamp, replyAt: stamp };
  assert.ok(ConversationRunTraceSchema.safeParse(trace).success);
  const localTiming = { queuedMs: 0, cachedTokens: 0, loadMs: 1, prefillMs: 240, decodeMs: 456 };
  assert.deepEqual(ConversationRunTraceSchema.parse({ ...trace, localTiming }).localTiming, localTiming);
  assert.ok(!ConversationRunTraceSchema.safeParse({ ...trace, localTiming: { ...localTiming, prompt: "private" } }).success);
});

