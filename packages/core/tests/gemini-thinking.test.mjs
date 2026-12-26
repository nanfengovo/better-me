import assert from "node:assert/strict";
import test from "node:test";
import { LlmConfigSchema, fetchChatCompletionResult, geminiRequestReasoningEffort, supportsGeminiConfiguredThinking } from "../dist/index.js";

const config = LlmConfigSchema.parse({ provider: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-4-neon", apiKey: "synthetic-key", reasoningEffort: "high" });
test("official Gemini Neon supports the explicit documented high level; not arbitrary model or host", () => {
  assert.equal(supportsGeminiConfiguredThinking(config), true);
  assert.equal(geminiRequestReasoningEffort(config), "high");
  assert.equal(geminiRequestReasoningEffort({ ...config, reasoningEffort: undefined }), undefined);
  assert.throws(() => geminiRequestReasoningEffort({ ...config, reasoningEffort: "max" }), /不支持/);
  assert.throws(() => geminiRequestReasoningEffort({ ...config, model: "gemini-unknown" }), /没有已核实/);
  assert.equal(geminiRequestReasoningEffort({ ...config, baseUrl: "https://generativelanguage.googleapis.com.evil.invalid/v1beta/openai" }), undefined);
});
test("browser direct-generation wire uses the same configured Gemini high and does not double-send thinking", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return Response.json({ choices: [{ message: { content: "OK" }, finish_reason: "stop" }] });
  });
  await fetchChatCompletionResult(config, [{ role: "user", content: "Synthetic" }]);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal(calls[0].body.model, "gemini-4-neon");
  assert.equal(calls[0].body.reasoning_effort, "high");
  assert.equal(calls[0].body.extra_body, undefined);
  await assert.rejects(fetchChatCompletionResult({ ...config, reasoningEffort: "max" }, []), /不支持/);
  assert.equal(calls.length, 1);
});
