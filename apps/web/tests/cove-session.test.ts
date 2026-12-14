import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import { activatePrincipal } from "../src/lib/identity";
import { listCoveModels, runCoveSession, type CoveTurn } from "../src/components/agent-inspector/cove-session";

const principal = { id: "5b90c342-f790-46c8-ad31-55c41b109093", username: "test", displayName: "Test" };
const alice = { name: "a:local", digest: "a".repeat(64) };
const bob = { name: "b:local", digest: "b".repeat(64) };

function setup(t: TestContext, fetcher: typeof fetch) {
  const controller = new AbortController();
  const events: CoveTurn[] = [];
  activatePrincipal(principal);
  t.after(() => activatePrincipal(undefined));
  t.mock.method(globalThis, "fetch", fetcher);
  const options = {
    topic: "Synthetic exercise", language: "en" as const,
    models: [alice, bob], signal: controller.signal,
    onEvent(event: CoveTurn) { events.push(event); },
  };
  return { controller, options, events };
}

test("Cove pins the selected model per seat and transfers only completed messages", async t => {
  const replies: string[] = [];
  const { options, events } = setup(t, async (url, init) => {
    assert.equal(new Headers(init?.headers).get("X-BetterMe-Owner"), principal.id);
    assert.equal(init?.redirect, "error");
    if (String(url).endsWith("/cove/models")) return Response.json({ models: [alice, bob] });
    assert.equal(String(url), "http://127.0.0.1:5179/api/v1/agent/cove/turn");
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: replies.length === 1 ? bob : alice, topic: "Synthetic exercise", language: "en", seats: 2, messages: replies,
    });
    const text = "response " + replies.length;
    replies.push(text);
    return Response.json({ text });
  });
  assert.deepEqual(await listCoveModels(options.signal), [alice, bob]);
  await runCoveSession(options);
  assert.deepEqual(events.map(e => [e.phase, e.actor, e.from, e.state, e.text]), [
    ["proposal", 0, undefined, "started", undefined], ["proposal", 0, undefined, "completed", replies[0]],
    ["review", 1, 0, "started", undefined], ["review", 1, 0, "completed", replies[1]],
    ["synthesis", 0, 1, "started", undefined], ["synthesis", 0, 1, "completed", replies[2]],
  ]);
});

test("Cove supports six independent seats sharing a local model", async t => {
  const { options, events } = setup(t, async () => Response.json({ text: "One contribution" }));
  await runCoveSession({ ...options, models: Array(6).fill(alice) });
  assert.deepEqual(events.filter(e => e.state === "completed").map(e => e.actor), [0, 1, 2, 3, 4, 5, 0]);
});

test("Cove stops on a failed review without relaying an empty result or retrying", async t => {
  let calls = 0;
  const { options, events } = setup(t, async () => Response.json({ text: ++calls === 1 ? "Proposal" : "  " }));
  await assert.rejects(runCoveSession(options));
  assert.equal(calls, 2);
  assert.deepEqual(events.at(-1), { actor: 1, from: 0, phase: "review", state: "failed" });
});

for (const reason of ["abort", "identity"] as const) {
  test("Cove discards a late result on " + reason, async t => {
    const { options, events, controller } = setup(t, async () => {
      if (reason === "abort") controller.abort();
      else activatePrincipal(undefined);
      return Response.json({ text: "Never disclose this" });
    });
    await assert.rejects(runCoveSession(options));
    assert.deepEqual(events, [{ actor: 0, phase: "proposal", state: "started" }]);
  });
}

test("Cove rejects invalid session requests before sending", async t => {
  let calls = 0;
  const { options, events } = setup(t, async () => { calls++; return Response.json({}); });
  await assert.rejects(runCoveSession({ ...options, models: [alice] }));
  await assert.rejects(runCoveSession({ ...options, topic: "a".repeat(601) }));
  await assert.rejects(runCoveSession({ ...options, models: [alice, { ...bob, name: "gemma:31b-cloud" }] }));
  assert.equal(calls, 0);
  assert.deepEqual(events, []);
});
