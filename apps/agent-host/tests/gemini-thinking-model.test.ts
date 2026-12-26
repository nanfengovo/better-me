import assert from "node:assert/strict";
import test from "node:test";
import { HumanMessage } from "@langchain/core/messages";
import { buildModel, configuredModelRequestEffort, streamConfiguredTaskReply, type ModelSettings } from "../src/model.js";

const settings: ModelSettings = {
  provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
  model: "gemini-4-neon", apiKey: "synthetic-fixture", reasoningEffort: "high",
};
function answer() {
  return Response.json({ id: "synthetic", object: "chat.completion", created: 1, model: settings.model,
    choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
}
test("official Neon high appears on the exact SDK Chat Completions body and dispatch receipt", async t => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return answer();
  });
  const model = buildModel(settings);
  assert.equal(configuredModelRequestEffort(model), "high");
  assert.equal((await model.invoke([new HumanMessage("Synthetic")])).content, "OK");
  const result = await streamConfiguredTaskReply(model, "System", "Synthetic", new AbortController().signal, () => {});
  assert.equal(result?.text, "OK");
  assert.equal(calls.length, 2);
  for (const { url, body } of calls) {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.equal(body.model, "gemini-4-neon");
    assert.equal(body.reasoning_effort, "high");
    assert.equal(body.thinking, undefined);
    assert.equal(body.extra_body, undefined);
  }
  assert.equal(calls[1]!.body.stream, true);
});
test("provider defaults, unknown models, unsupported max and lookalike origin do not fabricate high", async t => {
  let calls = 0;
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    calls++;
    bodies.push(JSON.parse(String(init?.body)));
    return answer();
  });
  assert.throws(() => buildModel({ ...settings, reasoningEffort: "max" }), /不支持/);
  assert.throws(() => buildModel({ ...settings, model: "gemini-unknown" }), /没有已核实/);
  assert.equal(calls, 0);
  const noEffort = buildModel({ ...settings, reasoningEffort: undefined });
  assert.equal(configuredModelRequestEffort(noEffort), undefined);
  await noEffort.invoke([new HumanMessage("Synthetic")]);
  const unrelated = buildModel({ ...settings, baseUrl: "https://generativelanguage.googleapis.com.evil.invalid/v1beta/openai/" });
  assert.equal(configuredModelRequestEffort(unrelated), undefined);
  await unrelated.invoke([new HumanMessage("Synthetic")]);
  assert.equal(calls, 2);
  assert.ok(bodies.every(body => body.reasoning_effort === undefined));
});
