import type { LlmConfig } from "@better-me/core";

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
