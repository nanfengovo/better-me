import { z } from "zod";
import { careerTaskProtocol } from "../src/kernel/model-protocol.js";
import { createLocalOllamaClient } from "../src/privacy/local-ollama.js";
import { DEFAULT_SEMANTIC_VERIFIER_MODEL } from "../src/verification/semantic-verifier.js";

// Only the standalone benchmark owns this switch. The product uses the local-only client.
const cloud = process.argv.includes("--synthetic-gemma31b");
const endpoint = "http://127.0.0.1:11434";
export const model = process.argv.find(arg => arg.startsWith("--model="))?.slice(8) ?? DEFAULT_SEMANTIC_VERIFIER_MODEL;
const tags = await (await fetch(endpoint + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(15000) })).json();
const installed = tags.models.find((entry: { name: string }) => entry.name === model);
if (cloud) {
  if (model !== "gemma4:31b-cloud" || installed?.remote_model !== "gemma4:31b" ||
      installed.remote_host !== "https://ollama.com:443" || !process.argv.includes("--contrast")) {
    throw Error("Expected the approved synthetic Gemma 31B contrast suite.");
  }
} else if (!installed || installed.remote_host || installed.remote_model) throw Error("Local model unavailable");
export const digest: string = installed.digest;
const transport = cloud ? undefined : createLocalOllamaClient({ model, expectedDigest: digest, metadataTimeoutMs: 15000 });

export async function generate(prompt: string, contract: Record<string, unknown>, seed: number) {
  const protocol = careerTaskProtocol("resume_text_draft", undefined, contract);
  await transport?.binding();
  const response = await fetch(endpoint + "/api/generate", { method: "POST", redirect: "error", signal: AbortSignal.timeout(90000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ model, prompt: protocol.instructions + "\n" + prompt,
      stream: false, think: false, truncate: false, shift: false,
      format: z.toJSONSchema(protocol.schema, { target: "draft-7" }),
      options: { num_ctx: 4096, num_predict: 256, seed, temperature: 0.4 } }) });
  if (cloud && [401, 402, 403, 429, 502].includes(response.status)) {
    console.error("Cloud benchmark stopped. Ollama HTTP " + response.status);
    process.exit(1);
  }
  if (!response.ok) throw Error("Ollama HTTP " + response.status);
  const generated = await response.json();
  await transport?.binding();
  if (!generated.done || generated.done_reason !== "stop" || (generated.model !== model && !(cloud && generated.model === installed.remote_model))) throw Error("incomplete generation");
  return protocol.schema.parse(JSON.parse(generated.response));
}
