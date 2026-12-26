import assert from "node:assert/strict";
import test from "node:test";
import { buildModel, streamConfiguredTaskReply } from "../src/model.js";

const key = "synthetic-only";
const reply = { id: "fixture", object: "chat.completion", created: 1, model: "gpt-6.2-sol", choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }] };

test("official reasoning models send no sampling temperature in SDK and streamed requests; other endpoints retain it", async t => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url: String(url), body });
    return Response.json({ ...reply, model: body.model });
  });
  const settings = { baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-sol", apiKey: key, temperature: 0.3 };
  await buildModel(settings, { maxRetries: 0 }).invoke([{ role: "user", content: "Synthetic" }]);
  await streamConfiguredTaskReply(buildModel(settings, { maxRetries: 0 }), "System", "Synthetic", new AbortController().signal, () => {});
  await buildModel({ ...settings, model: "gpt-4o-mini" }, { maxRetries: 0 }).invoke([{ role: "user", content: "Synthetic" }]);
  await buildModel({ ...settings, baseUrl: "https://compatible.invalid/v1" }, { maxRetries: 0 }).invoke([{ role: "user", content: "Synthetic" }]);
  assert.equal(requests.length, 4);
  assert.equal(requests[0]!.body.temperature, undefined);
  assert.equal(requests[1]!.body.temperature, undefined);
  assert.equal(requests[1]!.body.stream, true);
  assert.equal(requests[2]!.body.temperature, 0.3);
  assert.equal(requests[3]!.body.temperature, 0.3);
});
