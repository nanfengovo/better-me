import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { MemorySaver } from "@langchain/langgraph";
import { handleEvalsHttp, type EvalHttpContext } from "../src/evals/http.js";
import { runInvestigationMatrix } from "../src/evals/investigation-matrix.js";
import { createAgentServer } from "../src/server.js";

const api = { kind: "api", model: "fixture", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "fake-secret" };
const request = { targets: [api], maxCalls: 10, consentToSend: true, consentToCost: true };
const unknown = { boundary: "unknown", guest: "unknown", role: "unknown", deployed: "unknown", sources: [] };

function syntheticReply(prompt: string) {
  if (prompt.includes("读取一次")) return JSON.stringify({ read: ["test", "code"] });
  if (!prompt.includes("code |")) return JSON.stringify(unknown);
  const inclusive = prompt.includes("minutes >= 60");
  const profile = prompt.includes("profile |");
  return JSON.stringify({
    boundary: inclusive ? "issue" : "wait",
    guest: inclusive ? "wait" : "issue",
    role: profile ? "reviewer" : "unknown",
    deployed: "unknown",
    sources: profile ? ["code", "test", "profile"] : ["code", "test"],
  });
}

test("replay verifies the harness only, with no recommendations or paid calls", async () => {
  const report = await runInvestigationMatrix({ targets: [{ kind: "replay" }], maxCalls: 10 });
  assert.equal(report.results[0]?.quality, 100);
  assert.equal(report.results[0]?.rows.length, 8);
  assert.equal(report.budget.calls, 10);
  assert.equal(report.results[0]?.latencyMs, null);
  assert.equal(report.decision.selectedTargetId, null);
  assert.deepEqual(report.results[0]?.reasons, ["replay_only"]);
});

test("same synthetic inputs, isolated CLI, no profile leakage, quality before speed", async () => {
  const prompts: string[][] = [[], [], []];
  const report = await runInvestigationMatrix({
    ...request,
    targets: [api, { kind: "native", runtimeId: "codex" }, { kind: "chatgpt", profileId: "mock-profile", model: "stub" }],
    maxCalls: 30,
  }, {
    apiInvoke: async ({ userPrompt }) => {
      prompts[0]!.push(userPrompt);
      const reply = syntheticReply(userPrompt);
      const missesOneLookup = userPrompt.includes("minutes >= 60") && !userPrompt.includes("archive |");
      return { text: missesOneLookup ? JSON.stringify(unknown) : reply };
    },
    nativeReason: async ({ prompt }) => {
      const user = prompt.slice(prompt.indexOf("\n") + 1);
      prompts[1]!.push(user);
      return { text: syntheticReply(user).replaceAll('"unknown"', '"yes"') };
    },
    chatGptRespond: async ({ input }) => {
      prompts[2]!.push(input);
      await new Promise(resolve => setTimeout(resolve, 2));
      return { text: syntheticReply(input), usage: { inputTokens: 12, outputTokens: 3 } };
    },
  });
  assert.deepEqual(prompts[0], prompts[1]);
  assert.deepEqual(prompts[0], prompts[2]);
  assert.equal(prompts[0]![0], prompts[0]![5]);
  assert.notEqual(prompts[0]![1], prompts[0]![6]);
  assert.equal(prompts[0]!.filter(p => p.includes("profile |")).length, 2);
  assert.deepEqual(report.results[0]!.reasons, []);
  assert.ok(report.results[0]!.quality! < report.results[2]!.quality!);
  assert.equal(report.results[1]?.channel, "isolated_cli");
  assert.equal(report.results[1]?.model, null);
  assert.ok(report.results[1]!.reasons.includes("incomplete_measurements"));
  assert.equal(report.decision.selectedTargetId, 3);
  assert.equal(report.results[2]!.rows[0]?.measurements[0]?.billedUsd, null);
  assert.equal(report.results[2]!.rows[0]?.measurements[0]?.tokens?.inputTokens, 12);
  assert.doesNotMatch(JSON.stringify(report), /fake-secret|mock-profile/);
});

test("forged citations, material outside the allowlist, and provider errors cannot pass", async () => {
  let calls = 0;
  const report = await runInvestigationMatrix(request, {
    apiInvoke: async ({ userPrompt }) => {
      calls++;
      if (userPrompt.includes("读取一次")) return { text: '{"read":["/etc/not-allowed"]}' };
      if (userPrompt.includes("profile |")) throw new Error("fake-secret-failure");
      return { text: JSON.stringify({ ...unknown, role: "author", sources: ["profile"] }) };
    },
  });
  assert.equal(calls, 8);
  assert.ok(report.results[0]!.reasons.includes("unsupported_claim"));
  assert.equal(report.results[0]!.rows[2]?.error, "invalid_reply");
  assert.equal(report.results[0]!.rows[3]?.error, "adapter_failure");
  assert.equal(report.decision.selectedTargetId, null);
  assert.doesNotMatch(JSON.stringify(report), /fake-secret|not-allowed/);
});

test("preflight rejects arbitrary data, missing consent and insufficient budget before any call", async () => {
  let calls = 0;
  for (const change of [
    { files: [] }, { prompt: "custom" }, { maxCalls: 9 }, { consentToSend: false }, { consentToCost: false },
    { targets: [{ kind: "native", runtimeId: "codex", model: "not-selectable" }] },
    { targets: [{ ...api, label: "free text" }] }, { targets: [{ ...api, model: "some arbitrary text" }] },
  ]) {
    await assert.rejects(runInvestigationMatrix({ ...request, ...change }, {
      apiInvoke: async () => { calls++; return { text: "" }; },
    }));
  }
  assert.equal(calls, 0);
});

test("an abort during an attempt prevents every follow-up call and any recommendation", async () => {
  const controller = new AbortController();
  const report = await runInvestigationMatrix(request, {
    apiInvoke: async () => { controller.abort(); return { text: JSON.stringify(unknown) }; },
  }, controller.signal);
  assert.equal(report.budget.calls, 1);
  assert.equal(report.decision.reason, "stopped");
  assert.equal(report.decision.selectedTargetId, null);
});

test("HTTP shares the Host lease and usage meter; rejected requests send no material", async () => {
  const path = "/api/v1/agent/evals/investigation";
  let metered = 0;
  let invoked = 0;
  async function attempt(body: unknown, authorized = true) {
    const req = Object.assign(new EventEmitter(), { method: "POST" }) as http.IncomingMessage;
    const res = new EventEmitter() as http.ServerResponse;
    let response: { status: number; data: unknown } | undefined;
    const ctx = {
      ownerId: "synthetic-test-owner",
      readBody: async () => body,
      lease: { valid: async () => authorized },
      sendJson: (_: unknown, status: number, data: unknown) => { response = { status, data }; },
      getPricingSnapshot: () => undefined,
      modelUsage: {
        dispatch: (_label: string, _kind: string, _signal: AbortSignal, run: () => Promise<unknown>) => {
          metered++;
          return run();
        },
      },
      evalApiInvoke: async ({ userPrompt }: { userPrompt: string }) => {
        invoked++;
        return { text: syntheticReply(userPrompt) };
      },
    } as unknown as EvalHttpContext;
    assert.equal(await handleEvalsHttp(req, res, path, new URL(path, "http://localhost"), ctx), true);
    return response;
  }
  assert.equal((await attempt(request, false))?.status, 403);
  for (const change of [{ consentToSend: false }, { consentToCost: false }, { maxCalls: 2 }, { prompt: "custom" }]) {
    assert.equal((await attempt({ ...request, ...change }))?.status, 400);
  }
  assert.equal((await attempt({ ...request, targets: [{ ...api, baseUrl: "http://invalid.example" }] }))?.status, 400);
  assert.equal(invoked, 0);
  assert.equal(metered, 0);
  const result = await attempt(request);
  assert.equal(result?.status, 200);
  assert.equal(invoked, 10);
  assert.equal(metered, 10);
  assert.doesNotMatch(JSON.stringify(result), /fake-secret/);
});

test("Host requires a bearer, a synthetic session and the matching owner before a multi-target comparison", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "investigation-synthetic-"));
  let calls = 0;
  const listen = t.mock.method(http.Server.prototype, "listen", function (this: http.Server) { return this; });
  const server = createAgentServer({
    host: "127.0.0.1", port: 0, allowedOrigins: [], authToken: "fixture-token",
    checkpointer: new MemorySaver() as never, identityDirectory: path.join(dir, "identity"),
    pricingDbPath: path.join(dir, "pricing.sqlite"), pricingSyncEnabled: false, evalDbPath: path.join(dir, "evals.sqlite"),
    evalApiInvoke: async ({ userPrompt }) => {
      calls++;
      return { text: syntheticReply(userPrompt), usage: { inputTokens: 40, outputTokens: 30 } };
    },
  });
  listen.mock.restore();
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const send = async (route: string, body: unknown, headers: Record<string, string>) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      url: "/api/v1/agent/" + route, method: "POST", headers, socket: { remoteAddress: "127.0.0.1" },
    });
    const responseHeaders = new Map<string, string>();
    let status = 0;
    let data = { principal: { id: "" }, report: { decision: { selectedTargetId: null } } };
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      setHeader: (key: string, value: string) => responseHeaders.set(key.toLowerCase(), value),
      writeHead: (code: number) => { status = code; },
      end: (text: string) => { data = JSON.parse(text); },
    });
    await Reflect.apply(server.listeners("request")[0]!, server, [req, res]);
    return { responseHeaders, status, data };
  };
  const route = "evals/investigation";
  const auth = { authorization: "Bearer fixture-token" };
  assert.equal((await send(route, request, {})).status, 401);
  assert.equal((await send(route, request, auth)).status, 401);
  const reg = await send("identity/register", {
    username: "comparison-fixture", password: "synthetic-password-2026", displayName: "Synthetic",
  }, auth);
  assert.equal(reg.status, 200);
  const session = { ...auth, cookie: reg.responseHeaders.get("set-cookie")!.split(";")[0]! };
  assert.equal((await send(route, request, session)).status, 409);
  const verified = { ...session, "x-betterme-owner": reg.data.principal.id };
  assert.equal((await send(route, { ...request, consentToCost: false }, verified)).status, 400);
  assert.equal(calls, 0);
  const out = await send(route, { ...request, targets: [api, { kind: "replay" }], maxCalls: 20 }, verified);
  assert.equal(out.status, 200);
  assert.equal(out.data.report.decision.selectedTargetId, 1);
  assert.equal(calls, 10);
  assert.equal(fs.existsSync(path.join(dir, "evals.sqlite")), false);
});
