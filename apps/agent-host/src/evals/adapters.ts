import dns from "node:dns/promises";
import net from "node:net";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { EvalTargetPublic, EvalTargetSpec } from "@better-me/agent-contracts";
import { buildModel } from "../model.js";
import { isPublicProviderAddress } from "../native-tools/process.js";
import { isStrictRawJson } from "./graders/hard-gates.js";
import type {
  EvalExecutionAttempt,
  EvalExecutionOptions,
  EvalExecutor,
  EvalModelPrompt,
  EvalRunDependencies,
  EvalTokenUsage,
} from "./types.js";

const DEFAULT_CASE_TIMEOUT_MS = 90_000;

function extractHost(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

function isLocalEndpoint(provider?: string, baseUrl?: string): boolean {
  if (provider === "ollama") return true;
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

export async function validateEvalApiBaseUrl(
  spec: Extract<EvalTargetSpec, { kind: "api" }>,
  options: { resolveDns?: boolean } = {},
): Promise<void> {
  if (!spec.baseUrl) {
    // An omitted URL selects the SDK's default remote endpoint.
    if (spec.provider === "ollama") {
      throw new Error("eval_target_url_forbidden: Ollama targets require an explicit loopback baseUrl.");
    }
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(spec.baseUrl);
  } catch {
    throw new Error("eval_target_url_forbidden: Invalid target baseUrl.");
  }
  if (parsed.username || parsed.password || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new Error("eval_target_url_forbidden: Target baseUrl protocol or credentials are forbidden.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (spec.provider === "ollama") {
    if (!isLoopback) {
      throw new Error("eval_target_url_forbidden: Ollama targets must use localhost or loopback addresses.");
    }
    return;
  }
  if (parsed.protocol !== "https:") {
    throw new Error("eval_target_url_forbidden: Non-local API targets must use HTTPS.");
  }
  if (isLoopback || (net.isIP(host) !== 0 && !isPublicProviderAddress(host))) {
    throw new Error("eval_target_url_forbidden: Private or loopback API target hosts are forbidden.");
  }
  if (options.resolveDns) {
    let records: Array<{ address: string }>;
    try {
      records = await dns.lookup(host, { all: true });
    } catch {
      throw new Error("eval_target_url_forbidden: Target hostname could not be resolved.");
    }
    if (!records.length || records.some(item => !isPublicProviderAddress(item.address))) {
      throw new Error("eval_target_url_forbidden: Target hostname resolved to a private or non-public address.");
    }
  }
}

export function sanitizeEvalTarget(spec: EvalTargetSpec): EvalTargetPublic {
  switch (spec.kind) {
    case "replay": {
      const mode = spec.mode ?? "meta_verify";
      return {
        kind: "replay",
        label: spec.label ?? (mode === "meta_verify" ? "离线 Meta-Eval（正反例验证）" : "离线 Golden Replay"),
        model: mode === "meta_verify" ? "replay:meta-verify" : "replay:golden-pass",
        mode,
      };
    }
    case "api": {
      const host = extractHost(spec.baseUrl);
      const prefix = spec.provider === "ollama" || isLocalEndpoint(spec.provider, spec.baseUrl)
        ? "Ollama"
        : spec.provider === "gemini"
          ? "Gemini"
          : host?.includes("deepseek")
            ? "DeepSeek"
            : "API";
      return {
        kind: "api",
        label: spec.label ?? `${prefix} · ${spec.model}`,
        model: spec.model,
        ...(spec.provider ? { provider: spec.provider } : {}),
        ...(host ? { baseUrlHost: host } : {}),
      };
    }
    case "chatgpt":
      return {
        kind: "chatgpt",
        label: spec.label ?? `ChatGPT · ${spec.model}`,
        model: spec.model,
        profileId: spec.profileId,
      };
    case "native":
      return {
        kind: "native",
        label: spec.label ?? `CLI · ${spec.runtimeId}`,
        model: spec.model ?? spec.runtimeId,
        runtimeId: spec.runtimeId,
      };
  }
}

export function targetIdentityKey(spec: EvalTargetSpec): string {
  switch (spec.kind) {
    case "replay":
      return `replay:${spec.mode ?? "meta_verify"}`;
    case "api":
      return `api:${spec.provider ?? "openai-compatible"}:${extractHost(spec.baseUrl) ?? "default"}:${spec.model.toLowerCase()}`;
    case "chatgpt":
      return `chatgpt:${spec.profileId}:${spec.model.toLowerCase()}`;
    case "native":
      return `native:${spec.runtimeId}:${(spec.model ?? spec.runtimeId).toLowerCase()}`;
  }
}

export function sumEvalTokenUsage(a?: EvalTokenUsage, b?: EvalTokenUsage): EvalTokenUsage | undefined {
  if (!a && !b) return undefined;
  return {
    inputTokens: (a?.inputTokens ?? 0) + (b?.inputTokens ?? 0),
    outputTokens: (a?.outputTokens ?? 0) + (b?.outputTokens ?? 0),
    ...((a?.cachedInputTokens ?? 0) + (b?.cachedInputTokens ?? 0) > 0
      ? { cachedInputTokens: (a?.cachedInputTokens ?? 0) + (b?.cachedInputTokens ?? 0) }
      : {}),
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
        return "";
      })
      .join("");
  }
  return String(content ?? "");
}

export function extractLangChainUsage(response: unknown): EvalTokenUsage | undefined {
  if (!response || typeof response !== "object") return undefined;
  const meta = (response as { usage_metadata?: { input_tokens?: number; output_tokens?: number; input_token_details?: { cache_read?: number } } }).usage_metadata;
  if (!meta) return undefined;
  const { input_tokens: inputTokens, output_tokens: outputTokens } = meta;
  if (inputTokens === undefined || outputTokens === undefined ||
      !Number.isSafeInteger(inputTokens) || inputTokens < 0 ||
      !Number.isSafeInteger(outputTokens) || outputTokens < 0) return undefined;
  const cachedInputTokens = typeof meta.input_token_details?.cache_read === "number" ? meta.input_token_details.cache_read : undefined;
  return { inputTokens, outputTokens, ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}) };
}

function buildRepairPrompt(prompt: EvalModelPrompt, badRaw: string, errorMessage: string): { systemPrompt: string; userPrompt: string; combinedPrompt: string } {
  const repairInstruction = [
    "Your previous reply failed strict JSON / schema validation.",
    `Validation error: ${errorMessage}`,
    "Return ONLY one corrected strict JSON object matching the exact required schema. No markdown fences, no commentary, no invented facts.",
  ].join("\n");
  const userPrompt = `${prompt.userPrompt}\n\nPrevious invalid output:\n${badRaw.slice(0, 4000)}\n\n${repairInstruction}`;
  return {
    systemPrompt: prompt.systemPrompt,
    userPrompt,
    combinedPrompt: `${prompt.combinedPrompt}\n\nPrevious invalid output:\n${badRaw.slice(0, 4000)}\n\n${repairInstruction}`,
  };
}

async function runWithBoundedRepair(
  callOnce: (systemPrompt: string, userPrompt: string, combinedPrompt: string, signal: AbortSignal) => Promise<{ text: string; usage?: EvalTokenUsage; finishReason?: string }>,
  prompt: EvalModelPrompt,
  options: EvalExecutionOptions & {
    billingMode: EvalExecutionAttempt["billingMode"];
    modelLabelForPricing: string;
  },
): Promise<EvalExecutionAttempt> {
  const startedAt = performance.now();
  const timeoutSignal = AbortSignal.timeout(DEFAULT_CASE_TIMEOUT_MS);
  const combinedSignal = AbortSignal.any([options.signal, timeoutSignal]);

  const first = await callOnce(prompt.systemPrompt, prompt.userPrompt, prompt.combinedPrompt, combinedSignal);
  const firstValidation = options.validateSchema(first.text);
  const strictOk = isStrictRawJson(first.text) && firstValidation.ok;

  let final = first;
  let totalUsage = first.usage;
  let repairAttempts = 0;

  if (!firstValidation.ok && options.allowRepair !== false) {
    repairAttempts = 1;
    const repair = buildRepairPrompt(prompt, first.text, firstValidation.error ?? "schema_invalid");
    final = await callOnce(repair.systemPrompt, repair.userPrompt, repair.combinedPrompt, combinedSignal);
    totalUsage = sumEvalTokenUsage(totalUsage, final.usage);
  }

  return {
    rawText: final.text,
    firstPassRawText: first.text,
    firstPassSchemaOk: strictOk,
    repairAttempts,
    latencyMs: Math.round(performance.now() - startedAt),
    ...(final.finishReason ? { finishReason: final.finishReason } : {}),
    ...(totalUsage ? { usage: totalUsage } : {}),
    billingMode: options.billingMode,
    modelLabelForPricing: options.modelLabelForPricing,
  };
}

export async function invokeEvalApiDefault(input: {
  target: Extract<EvalTargetSpec, { kind: "api" }>;
  systemPrompt: string;
  userPrompt: string;
  signal: AbortSignal;
}): Promise<{ text: string; usage?: EvalTokenUsage; finishReason?: string }> {
  const { target: spec, systemPrompt, userPrompt, signal } = input;
  await validateEvalApiBaseUrl(spec, { resolveDns: true });
  const local = isLocalEndpoint(spec.provider, spec.baseUrl);
  const model = buildModel(
    {
      provider: spec.provider,
      baseUrl: spec.baseUrl,
      model: spec.model,
      apiKey: spec.apiKey ?? (local ? "ollama-key" : ""),
      temperature: spec.temperature ?? 0,
      thinkingMode: spec.thinkingMode,
      reasoningEffort: spec.reasoningEffort,
    },
    { maxRetries: 0 },
  );
  const response = await model.invoke(
    [new SystemMessage(systemPrompt), new HumanMessage(userPrompt)],
    { signal },
  );
  return {
    text: extractMessageText(response.content),
    usage: extractLangChainUsage(response),
    finishReason: typeof response.response_metadata.finish_reason === "string"
      ? response.response_metadata.finish_reason
      : undefined,
  };
}

export function createEvalExecutor(spec: EvalTargetSpec, deps: EvalRunDependencies = {}): EvalExecutor {
  const targetPublic = sanitizeEvalTarget(spec);
  const targetKey = targetIdentityKey(spec);

  switch (spec.kind) {
    case "replay": {
      const isMetaVerify = (spec.mode ?? "meta_verify") === "meta_verify";
      return {
        targetPublic,
        targetKey,
        isReplay: true,
        isMetaVerify,
        async execute(_prompt, options) {
          const startedAt = performance.now();
          const rawText = options.replayOutput;
          if (rawText === undefined) throw new Error("eval_replay_output_missing");
          const validation = options.validateSchema(rawText);
          return {
            rawText,
            firstPassRawText: rawText,
            firstPassSchemaOk: isStrictRawJson(rawText) && validation.ok,
            repairAttempts: 0,
            latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
            usage: { inputTokens: 0, outputTokens: 0 },
            billingMode: "local-free",
            modelLabelForPricing: targetPublic.model,
          };
        },
      };
    }

    case "api": {
      const local = isLocalEndpoint(spec.provider, spec.baseUrl);
      const billingMode = local ? "local-free" : "api";
      return {
        targetPublic,
        targetKey,
        isReplay: false,
        isMetaVerify: false,
        async execute(prompt, options) {
          return runWithBoundedRepair(
            async (systemPrompt, userPrompt, _combined, signal) => {
              await validateEvalApiBaseUrl(spec, { resolveDns: !deps.apiInvoke });
              if (deps.apiInvoke) {
                return deps.apiInvoke({ target: spec, systemPrompt, userPrompt, signal });
              }
              return invokeEvalApiDefault({ target: spec, systemPrompt, userPrompt, signal });
            },
            prompt,
            {
              ...options,
              billingMode,
              modelLabelForPricing: spec.model,
            },
          );
        },
      };
    }

    case "chatgpt": {
      return {
        targetPublic,
        targetKey,
        isReplay: false,
        isMetaVerify: false,
        async execute(prompt, options) {
          if (!deps.chatGptRespond) {
            throw new Error("chatgpt_channel_unavailable: ChatGPT account runner is only available via an authenticated Agent Host.");
          }
          const respond = deps.chatGptRespond;
          return runWithBoundedRepair(
            async (systemPrompt, userPrompt, _combined, signal) =>
              respond({
                profileId: spec.profileId,
                model: spec.model,
                instructions: systemPrompt,
                input: userPrompt,
                signal,
              }),
            prompt,
            {
              ...options,
              billingMode: "plan-equivalent",
              modelLabelForPricing: `ChatGPT · ${spec.model}`,
            },
          );
        },
      };
    }

    case "native": {
      return {
        targetPublic,
        targetKey,
        isReplay: false,
        isMetaVerify: false,
        async execute(prompt, options) {
          if (!deps.nativeReason) {
            throw new Error("native_channel_unavailable: Native CLI runner requires an authenticated Agent Host.");
          }
          const reason = deps.nativeReason;
          return runWithBoundedRepair(
            async (_systemPrompt, _userPrompt, combinedPrompt, signal) =>
              reason({
                runtimeId: spec.runtimeId,
                prompt: combinedPrompt,
                signal,
              }),
            prompt,
            {
              ...options,
              billingMode: "plan-equivalent",
              modelLabelForPricing: spec.model ?? spec.runtimeId,
            },
          );
        },
      };
    }
  }
}
