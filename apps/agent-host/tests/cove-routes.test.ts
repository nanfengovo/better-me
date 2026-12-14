import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, type TestContext } from "node:test";
import { handleCoveRoutes } from "../src/http/cove-routes.js";
import { ModelUsageMeter } from "../src/tasks/usage-meter.js";

const model = { name: "synthetic:local", digest: "a".repeat(64) };
const input = { model, topic: "fixture", language: "zh", seats: 2, messages: [] };

async function fixture(t: TestContext) {
  const meter = new ModelUsageMeter();
  const upstream = globalThis.fetch;
  const state = { owner: true, changeOwner: false, drift: false, calls: [] as string[] };
  const server = createServer(async (req, res) => {
    await handleCoveRoutes(req, res, req.url!, meter, async () => state.owner);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/api/v1/agent/cove/";
  const ollama: typeof fetch = async (url, options) => {
    assert.equal(options?.redirect, "error");
    assert.equal(new URL(String(url)).origin, "http://127.0.0.1:11434");
    switch (new URL(String(url)).pathname) {
      case "/api/version": return Response.json({ version: "0.41.1" });
      case "/api/tags": return Response.json({ models: [
        state.drift && state.calls.length ? { ...model, digest: "b".repeat(64) } : model,
        { ...model, name: "fake:cloud" }, { ...model, name: "alias", remote_host: "remote" },
        { ...model, name: "alias2", remote_model: "cloud" }, { ...model, name: "no-digest", digest: "" },
      ] });
      case "/api/generate": {
        const body = JSON.parse(String(options?.body));
        assert.equal(body.model, model.name);
        assert.equal(body.options.num_ctx, 4096);
        state.calls.push(body.prompt);
        if (state.changeOwner) state.owner = false;
        return Response.json({ done: true, done_reason: "stop", model: model.name, response: "fixture response" });
      }
      default: throw new Error("unexpected endpoint");
    }
  };
  t.mock.method(globalThis, "fetch", ollama);
  const send = (payload?: unknown) => upstream(base + (payload ? "turn" : "models"), payload ? {
    method: "POST", body: JSON.stringify(payload), headers: { "Content-Type": "application/json" },
  } : {});
  return { send, state, meter };
}

test("Cove exposes only installed local candidates and rejects impersonation and invalid inputs", async t => {
  const { send, state, meter } = await fixture(t);
  assert.deepEqual(await (await send()).json(), { models: [model] });
  for (const patch of [{ model: { ...model, name: "x-cloud" } }, { seats: 1 }, { messages: ["a", "b", "c"] },
    { topic: " " }, { extra: "private" }, { endpoint: "http://example.test" }]) {
    assert.equal((await send({ ...input, ...patch })).status, 400);
  }
  state.owner = false;
  assert.equal((await send(input)).status, 409);
  assert.equal(meter.snapshot().models.length, 0);
  assert.equal(state.calls.length, 0);
});

test("Cove relays transcripts with separate roles and accounts for model use", async t => {
  const { send, state, meter } = await fixture(t);
  for (const messages of [[], ["proposal"], ["proposal", "review"]]) {
    const response = await send({ ...input, messages });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { text: "fixture response" });
  }
  assert.match(state.calls[0]!, /提案人/);
  assert.match(state.calls[1]!, /核查前提[\s\S]+proposal/);
  assert.match(state.calls[2]!, /主持人[\s\S]+proposal[\s\S]+review/);
  assert.equal(meter.snapshot().models[0]?.calls, 3);
  assert.ok(!JSON.stringify(meter.snapshot()).includes("proposal"));
});

test("Cove suppresses replies after owner or digest changes and refuses proxy aliases", async t => {
  const { send, state } = await fixture(t);
  assert.equal((await send({ ...input, model: { ...model, name: "alias" } })).status, 503);
  assert.equal(state.calls.length, 0);
  state.drift = true;
  assert.equal((await send(input)).status, 503);
  state.drift = false;
  state.changeOwner = true;
  assert.equal((await send(input)).status, 409);
  assert.equal(state.calls.length, 2);
});

test("Cove waits behind the shared inference slot and checks the owner after waiting", async t => {
  const { withLocalInferenceSlot } = await import("../src/tasks/local-inference-queue.js");
  const { send, state } = await fixture(t);
  const release = Promise.withResolvers<void>();
  const blocker = withLocalInferenceSlot(new AbortController().signal, () => release.promise);
  const pending = send(input);
  try {
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(state.calls.length, 0);
    state.owner = false;
  } finally { release.resolve(); await blocker; }
  assert.equal((await pending).status, 409);
  assert.equal(state.calls.length, 0);
});
