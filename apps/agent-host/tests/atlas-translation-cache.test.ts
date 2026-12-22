import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { AtlasTranslationCache } from "../src/http/atlas-translation-cache.js";
import {
  handleAtlasTranslation,
  handleAtlasTranslationStore,
} from "../src/http/atlas-translation-routes.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const MODEL_A = { name: "gemma:synthetic", digest: "a".repeat(64) };
const MODEL_B = { name: "qwen:synthetic", digest: "b".repeat(64) };

function mockJsonResponseCapture() {
  const result = { status: 0, payload: undefined as unknown, headers: new Map<string, string>() };
  const res = Object.assign(new EventEmitter(), {
    setHeader(name: string, value: string) { result.headers.set(name.toLowerCase(), value); },
    writeHead(status: number) { result.status = status; },
    end(payload: Buffer) { result.payload = JSON.parse(payload.toString()); },
  });
  return { result, res: res as unknown as ServerResponse };
}

test("handleAtlasTranslation serves cached segment batches without calling Ollama or consuming meter budget, and survives restart", async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-atlas-tr-cache-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let chatCalls = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(String(init.body)) as { model?: string; messages?: Array<{ content: string }> } : {};
    if (url.pathname === "/api/version") return Response.json({ version: "0.41.1" });
    if (url.pathname === "/api/tags") return Response.json({ models: [MODEL_A, MODEL_B] });
    if (url.pathname === "/api/show") {
      return Response.json({
        details: { format: "gguf" },
        capabilities: ["completion"],
        model_info: { "general.architecture": "gemma", "general.parameter_count": 123456 },
      });
    }
    if (url.pathname === "/api/chat") {
      chatCalls += 1;
      const chosen = body.model === MODEL_B.name ? MODEL_B.name : MODEL_A.name;
      const suffix = chosen === MODEL_B.name ? "（模型B）" : "";
      return Response.json({
        model: chosen,
        done: true,
        done_reason: "stop",
        message: { role: "assistant", content: JSON.stringify({ segments: [`全栈分析师${suffix}`] }) },
      });
    }
    throw new Error(`unexpected request: ${url.pathname}`);
  });

  const meter = new ModelUsageMeter();
  const cacheA1 = new AtlasTranslationCache(path.join(dir, OWNER_A), OWNER_A);
  const post = async (cache: AtlasTranslationCache, body: unknown, owner = true) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: "POST",
      socket: { remoteAddress: "127.0.0.1" },
    }) as unknown as IncomingMessage;
    const { result, res } = mockJsonResponseCapture();
    await handleAtlasTranslation(req, res, meter, async () => owner, cache);
    return result;
  };

  // First call misses cache -> calls Ollama once.
  const first = await post(cacheA1, { segments: ["Full Stack Analyst"] });
  assert.equal(first.status, 200);
  assert.deepEqual(first.payload, { model: MODEL_A.name, digest: MODEL_A.digest, segments: ["全栈分析师"] });
  assert.equal(chatCalls, 1);
  assert.equal(meter.snapshot().models[0]?.calls, 1);

  // Second call hits in-memory cache -> zero Ollama or meter calls.
  const second = await post(cacheA1, { segments: ["Full Stack Analyst"] });
  assert.equal(second.status, 200);
  assert.deepEqual(second.payload, first.payload);
  assert.equal(chatCalls, 1);
  assert.equal(meter.snapshot().models[0]?.calls, 1);

  // Reopen a fresh cache instance (process restart) -> hits disk cache with zero Ollama calls.
  const cacheA2 = new AtlasTranslationCache(path.join(dir, OWNER_A), OWNER_A);
  const third = await post(cacheA2, { segments: ["Full Stack Analyst"], model: MODEL_A.name, digest: MODEL_A.digest });
  assert.equal(third.status, 200);
  assert.deepEqual(third.payload, first.payload);
  assert.equal(chatCalls, 1);

  // Explicit different model misses cache and runs Ollama for the new model.
  const differentModel = await post(cacheA2, { segments: ["Full Stack Analyst"], model: MODEL_B.name });
  assert.equal(differentModel.status, 200);
  assert.deepEqual(differentModel.payload, { model: MODEL_B.name, digest: MODEL_B.digest, segments: ["全栈分析师（模型B）"] });
  assert.equal(chatCalls, 2);

  // Separate account cannot reuse Owner A's cache.
  const cacheB = new AtlasTranslationCache(path.join(dir, OWNER_B), OWNER_B);
  const otherOwner = await post(cacheB, { segments: ["Full Stack Analyst"] });
  assert.equal(otherOwner.status, 200);
  assert.equal(chatCalls, 3);

  // Revoked owner still returns 409 even when cache has an entry.
  const revoked = await post(cacheA2, { segments: ["Full Stack Analyst"] }, false);
  assert.equal(revoked.status, 409);
});

test("handleAtlasTranslationStore persists complete JD translations per owner and updates preferredView", async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-atlas-tr-doc-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const cacheA = new AtlasTranslationCache(path.join(dir, OWNER_A), OWNER_A);
  const cacheB = new AtlasTranslationCache(path.join(dir, OWNER_B), OWNER_B);
  const key = "1".repeat(64);
  const sourceHash = "2".repeat(64);

  const callStore = async (
    cache: AtlasTranslationCache,
    method: "GET" | "POST" | "PATCH",
    query: string,
    body?: unknown,
    owner = true,
  ) => {
    const req = Object.assign(
      Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
      { method, socket: { remoteAddress: "127.0.0.1" } },
    ) as unknown as IncomingMessage;
    const { result, res } = mockJsonResponseCapture();
    await handleAtlasTranslationStore(
      req,
      res,
      new URL(`http://127.0.0.1:5179/api/v1/agent/atlas/translations${query}`),
      async () => owner,
      cache,
    );
    return result;
  };

  assert.equal((await callStore(cacheA, "GET", `?key=${key}`)).status, 200);
  assert.deepEqual((await callStore(cacheA, "GET", `?key=${key}`)).payload, { entry: null });
  assert.equal((await callStore(cacheA, "GET", "?key=bad-key")).status, 400);

  const saved = await callStore(cacheA, "POST", "", {
    key,
    jobId: "job-polymer-1",
    snapshotId: "snap-1",
    sourceHash,
    title: "全栈开发人员 - 分析师，风险与量化分析",
    description: "我们通过代码评审与自动化测试保持高质量代码。",
    preferredView: "translated",
  });
  assert.equal(saved.status, 200);

  // Fresh instance reads from disk.
  const reopenedA = new AtlasTranslationCache(path.join(dir, OWNER_A), OWNER_A);
  const loaded = await callStore(reopenedA, "GET", `?key=${key}`);
  assert.equal(loaded.status, 200);
  assert.equal((loaded.payload as { entry: { title: string; preferredView: string } }).entry.title, "全栈开发人员 - 分析师，风险与量化分析");
  assert.equal((loaded.payload as { entry: { preferredView: string } }).entry.preferredView, "translated");

  // PATCH toggles preferredView without losing translated copy.
  const patched = await callStore(reopenedA, "PATCH", "", { key, preferredView: "original" });
  assert.equal(patched.status, 200);
  const afterPatch = await callStore(reopenedA, "GET", `?key=${key}`);
  assert.equal((afterPatch.payload as { entry: { preferredView: string; title: string } }).entry.preferredView, "original");
  assert.equal((afterPatch.payload as { entry: { title: string } }).entry.title, "全栈开发人员 - 分析师，风险与量化分析");

  // Owner B cannot see Owner A's translation document.
  const ownerBRead = await callStore(cacheB, "GET", `?key=${key}`);
  assert.deepEqual(ownerBRead.payload, { entry: null });

  // Identity change rejects access cleanly.
  assert.equal((await callStore(reopenedA, "GET", `?key=${key}`, undefined, false)).status, 409);

  // Poisoned translation document containing model control tokens / meta-chatter is rejected (422) and never persisted.
  const poisonedKey = "9".repeat(64);
  const poisonedSave = await callStore(cacheA, "POST", "", {
    key: poisonedKey,
    jobId: "job-poisoned",
    sourceHash,
    title: "全栈开发人员",
    description: "良好代码实践。\n}<tool_call|># 翻译结果如下：{\n}<tool_call|># 最终输出：{",
    preferredView: "translated",
  });
  assert.equal(poisonedSave.status, 422);
  assert.deepEqual((await callStore(cacheA, "GET", `?key=${poisonedKey}`)).payload, { entry: null });
});

test("handleAtlasTranslation validates model output, auto-repairs isolated token leaks, and fails closed without caching persistent garbage", async (t: TestContext) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "betterme-atlas-tr-gate-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let mode: "repairable" | "always-corrupt" = "repairable";
  let chatCalls = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(String(init.body)) as { messages?: Array<{ content: string }> } : {};
    if (url.pathname === "/api/version") return Response.json({ version: "0.41.1" });
    if (url.pathname === "/api/tags") return Response.json({ models: [MODEL_A] });
    if (url.pathname === "/api/show") {
      return Response.json({
        details: { format: "gguf" },
        capabilities: ["completion"],
        model_info: { "general.architecture": "gemma", "general.parameter_count": 123456 },
      });
    }
    if (url.pathname === "/api/chat") {
      chatCalls += 1;
      const userPayload = JSON.parse(body.messages?.[1]?.content ?? "{}") as { segments: string[] };
      if (userPayload.segments.length === 3) {
        return Response.json({
          model: MODEL_A.name,
          done: true,
          done_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({
              segments: [
                "我们在上海核心办公地全职工作。",
                "}<tool_call|># 翻译结果如下：{",
                "}<tool_call|># 最终输出：{",
              ],
            }),
          },
        });
      }
      // Single-segment repair call.
      if (mode === "always-corrupt") {
        return Response.json({
          model: MODEL_A.name,
          done: true,
          done_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify({ segments: ["}<tool_call|># 最终输出：{"] }),
          },
        });
      }
      const text = userPayload.segments[0]!;
      const fixed = text.includes("Equal") ? "我们是一家平等就业机会雇主。" : "欢迎通过官网投递简历。";
      return Response.json({
        model: MODEL_A.name,
        done: true,
        done_reason: "stop",
        message: { role: "assistant", content: JSON.stringify({ segments: [fixed] }) },
      });
    }
    throw new Error(`unexpected request: ${url.pathname}`);
  });

  const meter = new ModelUsageMeter();
  const cache = new AtlasTranslationCache(path.join(dir, OWNER_A), OWNER_A);
  const post = async (segments: string[]) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ segments }))]), {
      method: "POST",
      socket: { remoteAddress: "127.0.0.1" },
    }) as unknown as IncomingMessage;
    const { result, res } = mockJsonResponseCapture();
    await handleAtlasTranslation(req, res, meter, async () => true, cache);
    return result;
  };

  // 1. Corrupted trailing segments get auto-repaired singly, validated, and cached cleanly.
  const segments = [
    "You will work full-time in downtown Shanghai.",
    "We are an Equal Opportunity Employer.",
    "Apply through our careers website.",
  ];
  const repaired = await post(segments);
  assert.equal(repaired.status, 200);
  assert.deepEqual((repaired.payload as { segments: string[] }).segments, [
    "我们在上海核心办公地全职工作。",
    "我们是一家平等就业机会雇主。",
    "欢迎通过官网投递简历。",
  ]);
  assert.equal(chatCalls, 3, "initial batch + 2 single-segment repairs");

  // Re-requesting the same batch hits the clean cache with 0 Ollama calls.
  const cachedHit = await post(segments);
  assert.equal(cachedHit.status, 200);
  assert.equal(chatCalls, 3);

  // 2. Persistent token leakage after repair fails closed with 422 and NEVER pollutes the cache.
  mode = "always-corrupt";
  const badSegments = [
    "Collaborate across teams.",
    "Maintain production reliability.",
    "Document engineering decisions.",
  ];
  const failed = await post(badSegments);
  assert.equal(failed.status, 422);
  const callsAfterFail = chatCalls;
  // Subsequent request must NOT get a poisoned cache hit.
  const failedAgain = await post(badSegments);
  assert.equal(failedAgain.status, 422);
  assert.ok(chatCalls > callsAfterFail, "failed validation must never be cached");
});
