import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { careerRuntimeBinding } from "@better-me/agent-contracts";
import { createEmployerConnection, isLocalEmployerRequest } from "../src/tasks/employer-connection.js";
import { createCareerTaskRuntimeResolver } from "../src/tasks/runtime.js";
import type { NativeAccountTools } from "../src/native-tools/service.js";
import type { AgentRouting } from "../src/routing/service.js";
import { providerObservation } from "../src/tasks/provider-observation.js";
import { linkEmployerOpenAI } from "../scripts/link-employer-openai.js";

const model = "gpt-5.4-mini", none = async () => {};
const lease = { session: "synthetic-only", valid: async () => true };
const fixture = async (t: TestContext) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "test-employer-key-")));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const ownerId = randomUUID(), key = "sk-" + randomUUID();
  const ref = path.join(dir, "private-models", "employer-openai.json"), env = path.join(dir, ".env.local");
  await mkdir(path.dirname(ref), { mode: 0o700 });
  await writeFile(ref, JSON.stringify({ path: env, ownerId, model }), { mode: 0o600 });
  await writeFile(env, "OPENAI_API_KEY=" + key, { mode: 0o600 });
  const connection = createEmployerConnection(dir, ownerId);
  const descriptor = await connection.describe(lease.session);
  assert.ok(descriptor);
  const runtime = { kind: "model", modelSettings: { provider: "openai-compatible", baseUrl: "https://api.openai.com/v1", model,
    employerConnection: descriptor.revision, apiKey: "" } } as const;
  const resolver = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting,
    scan: none, employerOpenAI: connection });
  t.after(() => resolver.close());
  const task = { id: "demo", kind: "free_chat", responseContract: "employer_discovery_v1", runtimeBinding: careerRuntimeBinding(runtime) };
  return { descriptor, dir, ref, key, env, ownerId, connection, resolver, runtime, task };
};

test("only a trusted local web or desktop invocation can request an owner connection", () => {
  const make = (headers: Record<string, string>, remoteAddress = "127.0.0.1") => ({
    headers, method: "POST", socket: { remoteAddress },
  }) as unknown as IncomingMessage;
  const local = { origin: "http://localhost:5173" };
  const dev = { ...local, "x-betterme-local-employer": "dev" };
  assert.ok(isLocalEmployerRequest(make(local), "desktop"));
  assert.ok(isLocalEmployerRequest(make(dev), "dev"));
  assert.ok(!isLocalEmployerRequest(make(local), "dev"));
  assert.ok(!isLocalEmployerRequest(make(dev), undefined));
  for (const surface of ["dev", "desktop"] as const) {
    assert.ok(!isLocalEmployerRequest(make({ ...dev, origin: "https://preview.example" }), surface));
    assert.ok(!isLocalEmployerRequest(make({ ...dev, "x-forwarded-for": "10.0.0.2" }), surface));
    assert.ok(!isLocalEmployerRequest(make(dev, "10.0.0.1"), surface));
    assert.ok(!isLocalEmployerRequest(make({}), surface));
  }
});

test("a private file and a per-account reference are required, and authorization expires on session or credential change",
  { skip: !process.getuid }, async t => {
    const { connection, dir, key, env, descriptor } = await fixture(t);
    assert.deepEqual(Object.keys(descriptor).sort(), ["model", "revision"]);
    assert.ok(!JSON.stringify(descriptor).includes(key));
    const current = () => connection.requireCurrent(lease.session, descriptor.revision, model);
    assert.equal(await current(), key);
    assert.equal(await createEmployerConnection(dir, randomUUID()).describe(lease.session), null);
    await assert.rejects(connection.requireCurrent("another-login", descriptor.revision, model));
    await chmod(env, 0o644);
    assert.equal(await connection.describe(lease.session), null);
    await chmod(env, 0o600);
    await writeFile(env, "OPENAI_API_KEY=sk-" + randomUUID());
    await assert.rejects(current());
    await writeFile(env, "OPENAI_API_KEY=" + key + "\nUNRELATED=also-private");
    assert.equal(await connection.describe(lease.session), null);
    const second = path.join(dir, "linked.env");
    await writeFile(second, "OPENAI_API_KEY=" + key, { mode: 0o600 });
    await rm(env); await symlink(second, env);
    assert.equal(await connection.describe(lease.session), null);
    for (let i = 0; i < 6; i++) connection.admit();
    assert.throws(() => connection.admit(), /employer_model_rate_limited/);
  });

test("linking a model is local, exclusive, references one owner and cannot replace an existing connection",
  { skip: !process.getuid }, async t => {
    const { dir, env, key, ownerId } = await fixture(t);
    const owner = path.join(dir, "owners", ownerId);
    const file = path.join(owner, "private-models", "employer-openai.json");
    const request = t.mock.method(globalThis, "fetch", async () => assert.fail());
    await assert.rejects(linkEmployerOpenAI(owner, env, model));
    await mkdir(owner, { recursive: true });
    await assert.rejects(linkEmployerOpenAI(dir, env, model));
    await assert.rejects(linkEmployerOpenAI(owner, env, "unknown"));
    await chmod(env, 0o644);
    await assert.rejects(linkEmployerOpenAI(owner, env, model));
    await assert.rejects(stat(file), { code: "ENOENT" });
    await chmod(env, 0o600);
    await linkEmployerOpenAI(owner, env, model);
    await assert.rejects(linkEmployerOpenAI(owner, env, "gpt-4o-mini"), { code: "EEXIST" });
    const reference = await readFile(file, "utf8");
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.ok(!reference.includes(key));
    assert.deepEqual(JSON.parse(reference), { ownerId, model, path: env });
    assert.equal((await createEmployerConnection(owner, ownerId).describe(lease.session))?.model, model);
    assert.equal(request.mock.callCount(), 0);
  });

test("the existing OpenAI-compatible default uses structured outputs without a local reference", async t => {
  const key = "sk-" + randomUUID();
  const runtime = { kind: "model", modelSettings: { provider: "openai-compatible", model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1/", apiKey: key } } as const;
  const resolver = createCareerTaskRuntimeResolver({ nativeTools: {} as NativeAccountTools, routing: {} as AgentRouting, scan: none });
  t.after(() => resolver.close());
  const task = { id: "demo", kind: "free_chat", responseContract: "employer_discovery_v1", runtimeBinding: careerRuntimeBinding(runtime) };
  const text = JSON.stringify({ queries: [], leads: [] });
  const request = t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
    assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + key);
    const json = JSON.parse(String(init.body));
    assert.equal(json.model, "gpt-4o-mini"); assert.equal(json.response_format.json_schema.strict, true);
    assert.ok(!("reasoning_effort" in json)); assert.equal(json.store, false);
    return Response.json({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] });
  });
  const adapter = await resolver(runtime, lease, task, none);
  const output = await adapter.reasoner("public company search", new AbortController().signal, "employer_discovery");
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(output, { text, finishReason: "stop" });
  assert.ok(!JSON.stringify([task, output, adapter.runtimeFingerprint]).includes(key));
  adapter.release?.();
});

test("a real Host resolver meters one isolated GPT call, pins the account and never exposes the secret to task state",
  { skip: !process.getuid }, async t => {
    const { descriptor, key, ref, resolver, runtime, task } = await fixture(t);
    const text = JSON.stringify({ queries: ["Blue light"], leads: [] });
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (url: unknown, init: RequestInit) => {
      calls++;
      assert.equal(String(url), "https://api.openai.com/v1/chat/completions");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + key);
      assert.ok(!String(init.body).includes(key) && !String(init.body).includes(descriptor.revision));
      return Response.json({ choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 21, completion_tokens: 9 } });
    });
    const adapter = await resolver(runtime, lease, task, none);
    const signal = new AbortController().signal;
    const output = await adapter.reasoner("public company search", signal, "employer_discovery");
    assert.deepEqual(output, { text, finishReason: "stop" });
    assert.equal(providerObservation(output)?.inputTokens, 21);
    assert.equal(providerObservation(output)?.outputTokens, 9);
    assert.ok(!JSON.stringify([runtime, task, output, adapter.runtimeFingerprint]).includes(key));
    await assert.rejects(adapter.reasoner("chat", signal, "free_chat"), /text_only/);
    const unrelated = { ...task, responseContract: undefined };
    await assert.rejects(resolver(runtime, lease, unrelated, none));
    await assert.rejects(resolver(runtime, { ...lease, session: "other" }, task, none));
    await assert.rejects(resolver({ ...runtime, modelSettings: { ...runtime.modelSettings, temperature: 0 } }, lease, task, none));
    const custom = { ...runtime, modelSettings: { ...runtime.modelSettings, baseUrl: "https://example.org/v1" } };
    const changed = { ...task, runtimeBinding: careerRuntimeBinding(custom) };
    await assert.rejects(resolver(custom, lease, changed, none));
    await rm(ref);
    await assert.rejects(adapter.reasoner("public company search", signal, "employer_discovery"), /connection_changed/);
    assert.equal(calls, 1);
    adapter.release?.();
  });
