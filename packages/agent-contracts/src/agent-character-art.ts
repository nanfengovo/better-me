import type { AntigravityEffortLevel } from "./antigravity-acp.js";

export const AGENT_CHARACTER_PACKS = {
  betterme: undefined,
  codex: "gpt",
  claude: "claude",
  gemini: "gemini",
  antigravity: undefined,
  deepseek: "deepseek",
  qwen: "qwen",
  glm: "glm",
  kimi: "kimi",
  grok: "grok",
  minimax: "minimax",
  llama: "llama",
  mistral: "mistral",
  hunyuan: "hunyuan",
  seed: "seed",
  perplexity: "perplexity",
  ernie: "wenxin",
  jev: "jev",
  rwkv: "rwkv",
  local: undefined,
} as const;

export type AgentCharacterArtId = keyof typeof AGENT_CHARACTER_PACKS;
export type AgentCharacterEffortForm = "default" | AntigravityEffortLevel;

export const AGENT_CHARACTER_EFFORT_FORMS = [
  "default", "low", "medium", "high", "xhigh",
] as const satisfies readonly AgentCharacterEffortForm[];

export const AGENT_CHARACTER_DETAIL_ZOOM_THRESHOLD = 1.35;

export function isAgentCharacterEffortForm(value: unknown): value is AgentCharacterEffortForm {
  return AGENT_CHARACTER_EFFORT_FORMS.some(form => form === value);
}

export function agentCharacterEffortAssetPath(
  roleId: unknown, effort: unknown, variant?: "detail" | "thumbnail",
): string | undefined {
  if (!isAgentCharacterEffortForm(effort) || effort === "default") return;
  if (typeof roleId !== "string" || !Object.hasOwn(AGENT_CHARACTER_PACKS, roleId)) return;
  const pack = AGENT_CHARACTER_PACKS[roleId as AgentCharacterArtId];
  const suffix = variant === "detail" ? "-detail" : variant === "thumbnail" ? "-thumb" : "";
  const filename = `${effort}${suffix}.webp`;
  return pack
    ? `agent-characters/local/agent-speed/${pack}/effort/${filename}`
    : `agent-characters/bundled/effort/${roleId}/${filename}`;
}
