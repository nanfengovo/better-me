import { DEFAULT_ANTIGRAVITY_MODEL_CATALOG, parseAntigravityModelSlug, parseNativeRuntimeSlot, type CareerRuntimeBinding, type NativeProviderId } from "@better-me/agent-contracts";
import { deepSeekRequestParameters, isOfficialDeepSeek, type LlmConfig } from "@better-me/core";
import type { UnderstandingRuntime } from "../services/understanding-client";
import { modelFamily, type AgentPetCharacterId } from "./agent-pet-characters";
import { NATIVE_PROVIDER_DISPLAY_NAMES, formatNativeLocalExecutorName } from "./agent-task-runtime";
import type { AgentPetEffortForm } from "../components/AgentPetEffortBadge";

export type PetAgentFamily = AgentPetCharacterId;

export interface PetAgentIdentity {
  family: PetAgentFamily;
  provider: string;
  label: string;
  model?: string;
  location?: CareerRuntimeBinding["location"];
  effortForm?: AgentPetEffortForm;
  phase: "selected" | "running" | "attention";
}

type AgentIdentity = Omit<PetAgentIdentity, "phase">;

export function getEndpointPetEffortForm(config: LlmConfig): AgentPetEffortForm | undefined {
  if (!isOfficialDeepSeek(config)) return;
  const parameters = deepSeekRequestParameters(config);
  const effort = "reasoning_effort" in parameters ? parameters.reasoning_effort : undefined;
  return effort === "max" ? "xhigh" : effort ?? "default";
}

export function getSelectedPetEffortForm(runtime: UnderstandingRuntime, config: LlmConfig): AgentPetEffortForm | undefined {
  switch (runtime.kind) {
    case "chatgpt": return runtime.effort;
    case "native": return runtime.effort;
    case "antigravity": {
      const { baseModelId, effort } = parseAntigravityModelSlug(runtime.model);
      const descriptor = DEFAULT_ANTIGRAVITY_MODEL_CATALOG.find(model => model.id === baseModelId);
      if (!baseModelId || descriptor?.isOrchestrator) return;
      return runtime.effort ?? effort;
    }
    case "model": return getEndpointPetEffortForm(config);
    default: return undefined;
  }
}

const nativeFamilies: Partial<Record<NativeProviderId, PetAgentFamily>> = {
  "claude-code": "claude",
  codex: "codex",
  "gemini-cli": "gemini",
};

const additionalApiHosts = new Map<string, { provider: string; family?: PetAgentFamily }>([
  ["open.bigmodel.cn", { provider: "GLM API", family: "glm" }],
  ["api.z.ai", { provider: "GLM API", family: "glm" }],
  ["api.moonshot.cn", { provider: "Kimi API", family: "kimi" }],
  ["api.moonshot.ai", { provider: "Kimi API", family: "kimi" }],
  ["api.x.ai", { provider: "xAI API", family: "grok" }],
  ["api.minimax.io", { provider: "MiniMax API", family: "minimax" }],
  ["api.minimaxi.com", { provider: "MiniMax API", family: "minimax" }],
  ["api.mistral.ai", { provider: "Mistral API" }],
  ["api.perplexity.ai", { provider: "Perplexity API" }],
  ["api.hunyuan.cloud.tencent.com", { provider: "Hunyuan API", family: "hunyuan" }],
]);

function identify(provider: string, model?: string, family?: PetAgentFamily): AgentIdentity {
  const displayModel = model?.trim().slice(0, 120) || undefined;
  return {
    family: family ?? modelFamily(displayModel) ?? "betterme",
    provider,
    label: displayModel ? `${provider} · ${displayModel}` : provider,
    ...(displayModel ? { model: displayModel } : {}),
  };
}

function identifyNative(runtimeId?: string, model?: string): AgentIdentity | undefined {
  if (!runtimeId) return;
  const slot = parseNativeRuntimeSlot(runtimeId);
  if (!slot) return identify("CLI", model);
  return identify(NATIVE_PROVIDER_DISPLAY_NAMES[slot.providerId], model, nativeFamilies[slot.providerId]);
}

function identifyModel(provider: string, model: string, baseUrl?: string): AgentIdentity {
  if (provider === "ollama") {
    let local = false;
    try { local = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl ?? "").hostname) && !/cloud/i.test(model); }
    catch { /* The endpoint must be known to report local billing. */ }
    const identity = identify("Ollama", model, modelFamily(model) ?? "local");
    return local ? { ...identity, location: "local" } : identity;
  }
  if (provider === "gemini") return identify("Gemini API", model, "gemini");
  let host: string | undefined;
  if (baseUrl) {
    try { host = new URL(baseUrl).hostname; } catch { /* an invalid endpoint cannot change the brand */ }
  }
  if (host === "api.openai.com") return identify("OpenAI API", model, "codex");
  if (host === "api.anthropic.com") return identify("Anthropic API", model, "claude");
  if (host === "api.deepseek.com") return identify("DeepSeek API", model, "deepseek");
  if (host === "generativelanguage.googleapis.com") return identify("Gemini API", model, "gemini");
  const api = host ? additionalApiHosts.get(host) : undefined;
  if (api) return identify(api.provider, model, modelFamily(model) ?? api.family);
  return identify(provider === "openai-compatible" ? "OpenAI-compatible API" : "API", model);
}

export function identifySelectedPetAgent(runtime: UnderstandingRuntime, preferredRuntimeId?: string): AgentIdentity | undefined {
  switch (runtime.kind) {
    case "native-local": return identify(`${formatNativeLocalExecutorName(runtime.executorId)} · Ollama local`,runtime.model,"local");
    case "native": return identifyNative(runtime.runtimeId, runtime.model);
    case "unified": return identifyNative(preferredRuntimeId);
    case "chatgpt": return identify("ChatGPT", runtime.model, "codex");
    case "antigravity": return identify("Antigravity", parseAntigravityModelSlug(runtime.model).baseModelId, "antigravity");
    case "model": {
      const { provider, model, baseUrl, apiKey } = runtime.modelSettings;
      if (!apiKey?.trim() && provider !== "ollama") return;
      return identifyModel(provider, model, baseUrl);
    }
  }
}

/** Use the validated task binding so changing the picker can't relabel a pending dispatch. */
export function identifyBoundPetAgent(binding: CareerRuntimeBinding): AgentIdentity | undefined {
  const { id } = binding;
  if (id.startsWith("native-local:")) return {...identify("Ollama local",binding.model??binding.label,"local"),location:binding.location};
  if (id.startsWith("native:")) return identifyNative(id.split(":")[1], binding.model);
  if (id.startsWith("unified:")) return identifyNative(id.split(":")[1]);
  if (id.startsWith("chatgpt:")) return identify("ChatGPT", binding.label, "codex");
  if (id.startsWith("antigravity:")) {
    const slug = binding.label.split(" · ")[1];
    return identify("Antigravity", slug ? parseAntigravityModelSlug(slug).baseModelId : undefined, "antigravity");
  }
  const model = /^model:([^:]+):(.+):[a-f0-9]{64}$/.exec(id);
  if (!model) return;
  const publicOrigin = binding.label.includes(" · ") ? binding.label.split(" · ")[0] : undefined;
  const identity = identifyModel(model[1]!, model[2]!, publicOrigin);
  return binding.location === "local" ? { ...identity, location: "local" } : identity;
}
