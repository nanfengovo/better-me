import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { careerTaskProtocol } from "../../apps/agent-host/src/kernel/model-protocol.ts";
import { recordProviderObservation } from "../../apps/agent-host/src/tasks/provider-observation.ts";
import { compareProjectContextRuns } from "./project-context-efficiency.mjs";
import { runLiveProject } from "./project-evidence-live.mjs";

const { toJsonSchema } = createRequire(new URL("../../apps/agent-host/package.json", import.meta.url))("@langchain/core/utils/json_schema");
const url = "https://api.openai.com/v1/responses";
const model = "gpt-6.2-sol";
const maxInput = 32_768;
const maxOutput = 4_096;
const maxAttempts = 20;
const firstPairMax = 12;
const maxMicrousd = 8_000_000;
const requestPolicy = { model, service_tier: "default", prompt_cache_options: { ttl: "30m" },
  max_output_tokens: maxOutput, store: false };
const save = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const binding = {
  model,
  endpoint: new URL("/v1", url).href,
  revision: createHash("sha256").update(JSON.stringify(requestPolicy)).digest("hex"),
  revisionBasis: "requested_api_configuration",
};

function safeProviderError(error) {
  const field = value => typeof value === "string" && /^[a-zA-Z0-9_.\[\]]{1,80}$/.test(value) ? value : undefined;
  return {
    providerCode: field(error?.code), providerType: field(error?.type), providerParameter: field(error?.param),
    ...(typeof error?.message === "string" && /must contain[^\n]{0,100}\bjson\b/i.test(error.message) ? { jsonInstructionMissing: true } : {}),
  };
}

export function createOpenAiProjectTrial({ apiKey, directory, send = fetch }) {
  if (!apiKey?.trim()) throw Error("secure_trial_api_key_required");
  let attempts = 0;
  let reservedMicrousd = 0;
  let servedModel;
  let closed = false;
  async function request(endpoint, body, signal, receipt, phase) {
    let httpStatus;
    let providerError;
    try {
      const response = await send(endpoint, { method: "POST", redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body), signal });
      httpStatus = response.status;
      if (!response.ok) {
        const rejected = await response.json().catch(() => undefined);
        providerError = safeProviderError(rejected?.error);
        throw Error(`openai_trial_http_${response.status}`);
      }
      return await response.json();
    } catch (error) {
      closed = true;
      const rawCode = error?.cause?.code;
      const transportCode = typeof rawCode === "string" && /^[A-Z][A-Z0-9_]{0,60}$/.test(rawCode) ? rawCode : undefined;
      // A provider error body or network exception can contain credential text.
      await save(receipt + "-" + phase + "-failure.json", {
        phase, ...(httpStatus !== undefined ? { httpStatus } : {}), ...(transportCode ? { transportCode } : {}),
        ...providerError, ...(signal.aborted ? { aborted: true } : {}),
      });
      if (error instanceof Error && /^openai_trial_http_\d+$/.test(error.message)) throw error;
      signal.throwIfAborted();
      throw Error("openai_trial_transport_failed");
    }
  }
  return {
    ...binding,
    async reasoner(prompt, signal, phase, images, source, contract) {
      if (phase !== "project_understanding" || images?.length) throw Error("openai_trial_unexpected_input");
      signal.throwIfAborted();
      if (closed) throw Error("openai_trial_stopped");
      if (attempts >= firstPairMax) throw Error("openai_trial_attempt_limit");
      const ordinal = ++attempts;
      const receipt = path.join(directory, String(ordinal).padStart(2, "0"));
      const protocol = careerTaskProtocol(phase, source, contract);
      const content = {
        // Responses checks the input itself for an explicit JSON instruction.
        // Some follow-up phases only list the requested object fields.
        model, input: "Return one JSON object that matches the Host schema.\n\n" + prompt,
        instructions: `${protocol.instructions}\n\nHost output schema: ${JSON.stringify(protocol.jsonSchema ?? toJsonSchema(protocol.schema))}`,
        text: { format: { type: "json_object" } },
      };
      await save(receipt + "-preflight.json", { ordinal, phase, model });
      const started = performance.now();
      const count = await request(url + "/input_tokens", content, signal, receipt, "input_tokens");
      if (!Number.isSafeInteger(count.input_tokens) || count.input_tokens < 1 || count.input_tokens > maxInput) {
        throw Error("openai_trial_input_token_limit");
      }
      const cost = Math.ceil(count.input_tokens * 2.5 + maxOutput * 10);
      if (reservedMicrousd + cost > maxMicrousd) throw Error("openai_trial_spending_limit");
      reservedMicrousd += cost;
      await save(receipt + "-dispatch.json", { ordinal, inputTokens: count.input_tokens, outputTokenLimit: maxOutput, reservedMicrousd: cost });
      const result = await request(url, { ...content, ...requestPolicy }, signal, receipt, "generation");
      const inputTokens = result.usage?.input_tokens;
      const outputTokens = result.usage?.output_tokens;
      const cachedInputTokens = result.usage?.input_tokens_details?.cached_tokens;
      await save(receipt + "-response.json", { ordinal, status: result.status, servedModel: result.model, serviceTier: result.service_tier,
        inputTokens, outputTokens, cachedInputTokens });
      if (typeof result.model !== "string" ||
        (result.model !== model && !new RegExp(`^${model}-\\d{4}-\\d{2}-\\d{2}$`).test(result.model)) ||
        (servedModel && result.model !== servedModel) || result.service_tier !== "default") {
        closed = true;
        throw Error("openai_trial_runtime_changed");
      }
      servedModel = result.model;
      if (![inputTokens, outputTokens].every(value => Number.isSafeInteger(value) && value >= 0)
        || inputTokens !== count.input_tokens || outputTokens > maxOutput) {
        closed = true;
        throw Error("openai_trial_metering_mismatch");
      }
      const text = result.output?.filter(item => item.type === "message" && item.role === "assistant")
        .flatMap(item => item.content.filter(part => part.type === "output_text").map(part => part.text)).join("");
      const incomplete = result.status === "incomplete" && result.incomplete_details?.reason === "max_output_tokens";
      if (typeof text !== "string" || (result.status !== "completed" && !incomplete)) {
        closed = true;
        throw Error("openai_trial_response_incomplete");
      }
      const output = { text, finishReason: incomplete ? "length" : "stop" };
      recordProviderObservation(output, { wallMs: Math.round(performance.now() - started), inputTokens, outputTokens,
        ...(Number.isSafeInteger(cachedInputTokens) && cachedInputTokens >= 0 && cachedInputTokens <= inputTokens ? { cachedInputTokens } : {}) });
      return output;
    },
    usage: () => ({ attempts, reservedMicrousd, servedModel }),
  };
}

async function runFirstPair(out) {
  if (!out) throw Error("required: --out NEW_DIRECTORY");
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey?.trim()) throw Error("secure_trial_api_key_required");
  await mkdir(out, { mode: 0o700 });
  const directory = path.join(out, "requests");
  await mkdir(directory, { mode: 0o700 });
  const trial = createOpenAiProjectTrial({ apiKey, directory });
  await save(path.join(out, "limits.json"), { firstPairMax, maxAttempts, maxInput, maxOutput, maxMicrousd, ...binding });
  try {
    for (const contextMode of ["expanded", "compact"]) {
      await runLiveProject({ model, out: path.join(out, contextMode), case: "warehouse",
        scenario: "investigation", contextMode, trial });
    }
    const read = async (mode, file) => JSON.parse(await readFile(path.join(out, mode, file + ".json"), "utf8"));
    const load = async mode => ({ plan: await read(mode, "plan"), result: await read(mode, "result") });
    const comparison = compareProjectContextRuns(await load("expanded"), await load("compact"));
    await save(path.join(out, "comparison.json"), comparison);
    return comparison;
  } finally {
    await save(path.join(out, "usage.json"), trial.usage());
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  const comparison = await runFirstPair(values.out);
  console.log(JSON.stringify(comparison, null, 2));
  if (!comparison.comparable) process.exitCode = 1;
}
