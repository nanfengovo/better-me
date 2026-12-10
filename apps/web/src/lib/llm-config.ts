import { LlmConfigSchema, type LlmConfig } from "@better-me/core";
import { privateStorage } from "./identity";
import { emitShellEvent } from "./shell-bus";

export const LLM_CONFIG_KEY = "better-me:llm-config";
export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  provider: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
  apiKey: "",
  model: DEFAULT_GEMINI_MODEL,
  temperature: 0.3,
};

/** Upgrade only the former official default when reading an existing configuration. */
export function upgradeGeminiDefault(config: LlmConfig): LlmConfig {
  if (config.provider === "gemini" && config.model === "gemini-1.5-flash") {
    try {
      if (new URL(config.baseUrl).origin === "https://generativelanguage.googleapis.com") {
        return { ...config, model: DEFAULT_GEMINI_MODEL };
      }
    } catch {
      return config;
    }
  }
  return config;
}

/**
 * Validates, persists to both `localStorage` and `privateStorage`, and broadcasts
 * `betterme:llm-config-changed` so App shell, Settings, and composer stay synchronized.
 */
export function persistAndBroadcastLlmConfig(config: LlmConfig): LlmConfig {
  const validated = LlmConfigSchema.parse(config);
  const serialized = JSON.stringify(validated);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LLM_CONFIG_KEY, serialized);
    } catch {
      /* ignore storage quota failures */
    }
    try {
      privateStorage.setItem(LLM_CONFIG_KEY, serialized);
    } catch {
      /* ignore privateStorage quota failures */
    }
  }
  emitShellEvent("betterme:llm-config-changed");
  return validated;
}
