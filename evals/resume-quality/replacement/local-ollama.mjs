import { performance } from "node:perf_hooks";

const base = "http://127.0.0.1:11434";
const model = "gemma4:e2b-it-qat";
const options = { temperature: 0, seed: 1613, num_predict: 800, num_ctx: 4096 };

export async function modelConfiguration() {
  const tags = await (await fetch(base + "/api/tags", { redirect: "error" })).json();
  const installed = tags.models.find(entry => entry.name === model);
  if (!installed || installed.size < 1000000000 || model.includes("cloud")) throw Error("Local model weights are required.");
  const version = await (await fetch(base + "/api/version", { redirect: "error" })).json();
  return { version, model, digest: installed.digest, options };
}

export async function generate(messages) {
  const started = performance.now();
  try {
    const response = await fetch(base + "/api/chat", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, options, messages, stream: false, think: false, format: "json" }),
    });
    if (!response.ok) throw Error("HTTP " + response.status + " " + (await response.text()).slice(0, 300));
    const body = await response.json();
    return {
      ms: Math.round(performance.now() - started),
      raw: body.message?.content,
      doneReason: body.done_reason,
      promptTokens: body.prompt_eval_count,
      tokens: body.eval_count,
    };
  } catch (error) {
    return { ms: Math.round(performance.now() - started), error: String(error) };
  }
}
