/** The official Gemini 4 OpenAI-compat thinking levels are provider-specific.
 * Do not infer support for another service from its model name alone.
 * https://aistudio.google.com/docs/openai#thinking
 */
const GEMINI_4_MODELS = new Set([
  "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-helium",
]);
export type GeminiReasoningEffort = "low" | "medium" | "high" | "xhigh";

export function isOfficialGeminiOpenAiEndpoint(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const url = new URL(baseUrl.trim());
    return url.origin === "https://generativelanguage.googleapis.com" &&
      !url.port && !url.username && !url.password && !url.search && !url.hash &&
      /^\/v1beta\/openai(?:\/chat\/completions)?\/?$/.test(url.pathname);
  } catch { return false; }
}

export function supportsGeminiConfiguredThinking(config: { baseUrl?: string; model: string }): boolean {
  return isOfficialGeminiOpenAiEndpoint(config.baseUrl) && GEMINI_4_MODELS.has(config.model);
}

/** Undefined retains provider defaults. Explicit selections fail closed for
 * unsupported models/levels rather than silently becoming a default run. */
export function geminiRequestReasoningEffort(config: {
  baseUrl?: string;
  model: string;
  reasoningEffort?: string;
}): GeminiReasoningEffort | undefined {
  if (!isOfficialGeminiOpenAiEndpoint(config.baseUrl) || config.reasoningEffort === undefined) return;
  const effort = config.reasoningEffort;
  if (!supportsGeminiConfiguredThinking(config))
    throw new Error("当前 Google 模型没有已核实的思考强度映射，请选择服务商默认值或支持该设置的模型。");
  if (effort === "low" || effort === "medium" || effort === "high") return effort;
  if (effort === "xhigh" && config.model !== "gemini-4-carbon") return effort;
  throw new Error("当前 Google 模型不支持所选思考强度；未发送生成请求。");
}
