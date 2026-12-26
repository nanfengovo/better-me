// Preloaded only in the disposable web Host. Observe the real loopback
// transfer without intercepting, replacing, or replaying the model response.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { motionFixtures } from "./program-ui-motion-qa.mjs";

const folder = process.env.LINKED_VISUAL_OUTPUT;
assert(process.send && process.env.NODE_ENV === "test");
assert.match(path.basename(process.env.HOME), /^betterme-agent-os-p0-[\w-]+$/);
assert.match(path.basename(folder), /^web-[\w-]+$/);
assert.equal(path.basename(path.dirname(folder)), "local-linked");
const save = (file, obj) => fs.writeFileSync(path.join(folder, file + ".json"), JSON.stringify(obj, null, 2) + "\n", { mode: 0o600 });
const request = globalThis.fetch;
let id = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const monitored = url.origin === "http://127.0.0.1:11434" &&
    ["/api/chat", "/v1/chat/completions"].includes(url.pathname) && init?.method?.toUpperCase() === "POST";
  if (!monitored) return request(input, init);
  const name = "ollama-" + ++id;
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  const synthetic = body?.model === "gemma4:e2b-it-qat" &&
    body.messages?.some(m => m.role === "user" && typeof m.content === "string" && m.content.includes(motionFixtures.projectile.prompt));
  const event = { route: url.pathname, model: body?.model, stream: body?.stream, synthetic: !!synthetic };
  if (synthetic) {
    // No headers, request authentication, hidden turns, or private data.
    const { messages, response_format, format, temperature, options, think, max_tokens, reasoning_effort } = body;
    Object.assign(event, { messages, response_format, format, temperature, options, think, max_tokens, reasoning_effort });
  }
  save(name + "-request", event);
  const result = await request(input, init);
  const receipt = { status: result.status, mime: result.headers.get("content-type") };
  if (!synthetic) {
    save(name + "-response", receipt);
    return result;
  }
  void result.clone().text().then(raw => {
    const data = raw.trim().split(/\r?\n/u).map(line => line.replace(/^data:\s*/u, ""))
      .filter(line => line && line !== "[DONE]").map(line => JSON.parse(line));
    let content = "";
    for (const frame of data) {
      const choice = frame.choices?.[0];
      content += frame.message?.content ?? choice?.delta?.content ?? choice?.message?.content ?? "";
      const reason = frame.done_reason ?? choice?.finish_reason;
      if (reason) receipt.finishReason = reason;
      if (frame.eval_count) receipt.generated = frame.eval_count;
      if (frame.prompt_eval_count) receipt.input = frame.prompt_eval_count;
    }
    save(name + "-response", { ...receipt, frames: data.length, content });
  }).catch(error => save(name + "-response", { ...receipt, observerError: error.name }));
  return result;
};
