import { z } from "zod";
import { EmployerDiscoveryStepSchema } from "@better-me/agent-contracts";
import { careerTaskProtocol } from "../kernel/model-protocol.js";
import { readBoundedJson } from "../privacy/http-cloud.js";
import { CareerTaskError } from "./evidence.js";
import { providerTokenCounts, type ProviderTokenUsage } from "./usage-meter.js";

// These official text models accept Chat Completions + strict structured outputs.
// Model selection stays with the caller. Never substitute a different billable model.
const supported = new Set([
  "gpt-4o-mini", "gpt-4o-mini-2024-07-18", "gpt-4o", "gpt-4o-2024-08-06", "gpt-4o-2024-11-20",
  "gpt-4.1-mini", "gpt-4.1-mini-2025-04-14",
  "gpt-5.4-mini", "gpt-5.4-mini-2026-03-17",
  "gpt-5.4", "gpt-5.4-2026-03-05",
  "gpt-6-luna", "gpt-6.1-terra", "gpt-6.3-astra",
]);
export function acceptsEmployerOpenAIModel(name: string) {
  return supported.has(name);
}

const protocol = careerTaskProtocol("employer_discovery");
const schema = { ...protocol.jsonSchema };
delete schema.$schema;
const completion = z.object({
  error: z.null().optional(),
  choices: z.tuple([z.object({
    index: z.literal(0).optional(),
    finish_reason: z.literal("stop"),
    message: z.object({
      role: z.literal("assistant"),
      content: z.string().min(1),
      refusal: z.null().optional(),
      tool_calls: z.tuple([]).nullish(),
      function_call: z.null().optional(),
    }),
  })]),
  usage: z.object({
    prompt_tokens: z.unknown().optional(),
    completion_tokens: z.unknown().optional(),
    prompt_tokens_details: z.object({ cached_tokens: z.unknown().optional() }).nullish(),
  }).nullish(),
});

type EmployerCompletion = { text: string; finishReason: "stop" } & Partial<ProviderTokenUsage>;

/** One text-only dispatch. Provider bodies, stack traces and abort reasons are never task errors. */
export async function requestEmployerOpenAI(
  { apiKey, model, prompt, signal }: { apiKey: string; model: string; prompt: string; signal: AbortSignal },
  request: typeof fetch = fetch,
): Promise<EmployerCompletion> {
  if (!acceptsEmployerOpenAIModel(model)) throw new CareerTaskError("unsupported_employer_openai_model", 422);
  if (typeof apiKey !== "string" || !/^[!-~]{8,8192}$/.test(apiKey)
    || typeof prompt !== "string" || !prompt.trim() || prompt.includes(apiKey) || Buffer.byteLength(prompt) > 65536)
    throw new CareerTaskError("invalid_employer_openai_request", 422);

  const timeout = AbortSignal.timeout(90_000);
  const operation = AbortSignal.any([signal, timeout]);
  function check() {
    if (signal.aborted) throw new CareerTaskError("stale_task_turn", 409);
    if (timeout.aborted) throw new CareerTaskError("model_provider_timeout", 504);
  }

  check();
  let response: Response;
  try {
    response = await request("https://api.openai.com/v1/chat/completions", {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal: operation,
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
      body: JSON.stringify({
        model, store: false, stream: false, max_completion_tokens: 6144,
        ...(model.startsWith("gpt-4") ? {} : { reasoning_effort: "low" }),
        messages: [{ role: "system", content: protocol.instructions }, { role: "user", content: prompt }],
        response_format: { type: "json_schema", json_schema: { name: protocol.name, strict: true, schema } },
      }),
    });
  } catch {
    check();
    throw new CareerTaskError("model_provider_network", 502);
  }
  if (response.status !== 200 || response.redirected || operation.aborted) {
    void response.body?.cancel().catch(() => {});
    check();
    const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
    throw new CareerTaskError("model_provider_" + status, status);
  }

  try {
    const wire = completion.parse(await readBoundedJson(response, 128 * 1024, operation));
    const text = wire.choices[0].message.content;
    const parsed = EmployerDiscoveryStepSchema.parse(JSON.parse(text));
    if (text.includes(apiKey) || JSON.stringify(parsed).includes(apiKey)) throw new Error();
    check();
    const usage = wire.usage;
    return { text, finishReason: "stop", ...providerTokenCounts(usage && {
      input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens,
      cached_input_tokens: usage.prompt_tokens_details?.cached_tokens,
    }) };
  } catch {
    check();
    throw new CareerTaskError("invalid_employer_discovery", 422);
  }
}
