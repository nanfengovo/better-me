import { AGENT_CHARACTER_PACKS, type AgentCharacterArtId } from "@better-me/agent-contracts/agent-character-art";
import { publicAssetUrl } from "./public-assets";

function character<Id extends AgentCharacterArtId>(id: Id, zh: string, en: string, accent: string, monogram: string) {
  return { id, name: { zh, en }, accent, monogram, pack: AGENT_CHARACTER_PACKS[id] };
}

export const AGENT_PET_CHARACTERS = [
  character("betterme", "BetterMe Agent", "BetterMe Agent", "#aa812f", "BM"),
  character("codex", "Codex", "Codex", "#10a37f", "Cx"),
  character("claude", "Claude", "Claude", "#d97757", "Cl"),
  character("gemini", "Gemini", "Gemini", "#7b8cff", "Ge"),
  character("antigravity", "Antigravity", "Antigravity", "#289bc6", "Ag"),
  character("deepseek", "DeepSeek", "DeepSeek", "#4d6bfe", "DS"),
  character("qwen", "通义千问", "Qwen", "#615ced", "Qw"),
  character("glm", "GLM", "GLM", "#3e6bff", "GLM"),
  character("kimi", "Kimi", "Kimi", "#8e8cff", "Ki"),
  character("grok", "Grok", "Grok", "#e8c25a", "Gr"),
  character("minimax", "MiniMax", "MiniMax", "#ff5f7e", "MM"),
  character("llama", "Llama", "Llama", "#0668e1", "Ll"),
  character("mistral", "Mistral", "Mistral", "#fa520f", "Mi"),
  character("hunyuan", "腾讯混元", "Hunyuan", "#0052d9", "混元"),
  character("seed", "豆包", "Doubao", "#4e8df5", "豆包"),
  character("perplexity", "Perplexity", "Perplexity", "#20b8cd", "Px"),
  character("ernie", "文心", "ERNIE", "#2932e1", "文心"),
  character("jev", "JEV", "JEV", "#e0408a", "JEV"),
  character("rwkv", "RWKV", "RWKV", "#7b4dff", "RW"),
  character("local", "本地模型", "Local model", "#d98234", "LM"),
] as const;

export type AgentPetCharacterId = (typeof AGENT_PET_CHARACTERS)[number]["id"];

const charactersById = new Map(AGENT_PET_CHARACTERS.map((character) => [character.id, character]));

export function isAgentPetCharacter(value: unknown): value is AgentPetCharacterId {
  return typeof value === "string" && charactersById.has(value as AgentPetCharacterId);
}

export function getAgentPetCharacter(id: AgentPetCharacterId) {
  return charactersById.get(id) ?? AGENT_PET_CHARACTERS[0];
}

export function resolveAgentPetCharacter({ family }: { family?: string }): AgentPetCharacterId {
  return isAgentPetCharacter(family) ? family : "betterme";
}

const modelFamilies: ReadonlyArray<readonly [AgentPetCharacterId, RegExp]> = [
  ["claude", /(?:^|[/._:-])claude(?:$|[\d/._:-])/i],
  ["gemini", /(?:^|[/._:-])gemini(?:$|[\d/._:-])/i],
  ["codex", /(?:^|[/._:-])(?:gpt|codex|o[134])(?:$|[\d/._:-])/i],
  ["deepseek", /(?:^|[/._:-])deepseek(?:$|[\d/._:-])/i],
  ["qwen", /(?:^|[/._:-])(?:qwen|qwq)(?:$|[\d/._:-])/i],
  ["glm", /(?:^|[/._:-])(?:glm|chatglm)(?:$|[\d/._:-])/i],
  ["kimi", /(?:^|[/._:-])(?:kimi|moonshot)(?:$|[\d/._:-])/i],
  ["grok", /(?:^|[/._:-])grok(?:$|[\d/._:-])/i],
  ["minimax", /(?:^|[/._:-])(?:minimax|abab)(?:$|[\d/._:-])/i],
  ["llama", /(?:^|[/._:-])llama(?:$|[\d/._:-])/i],
  ["mistral", /(?:^|[/._:-])(?:mistral|mixtral|ministral|magistral|codestral|pixtral|devstral)(?:$|[\d/._:-])/i],
  ["hunyuan", /(?:^|[/._:-])hunyuan(?:$|[\d/._:-])/i],
  ["seed", /(?:^|[/._:-])(?:doubao|seed)(?:$|[\d/._:-])/i],
  ["perplexity", /(?:^|[/._:-])(?:perplexity|sonar)(?:$|[\d/._:-])/i],
  ["rwkv", /(?:^|[/._:-])rwkv(?:$|[\d/._:-])/i],
  ["jev", /(?:^|[/._:-])jev(?:$|[\d/._:-])/i],
  ["ernie", /(?:^|[/._:-])ernie(?:$|[\d/._:-])/i],
];

export function modelFamily(model?: string): AgentPetCharacterId | undefined {
  return model ? modelFamilies.find(([, pattern]) => pattern.test(model))?.[0] : undefined;
}

export function resolveAgentPetArtwork(character: AgentPetCharacterId) {
  const role = getAgentPetCharacter(character);
  const { id } = role;
  const portrait = id === "betterme" || id === "antigravity" || id === "local" ? id : undefined;
  return { ...role, portrait };
}

export type AgentBundledPortrait = NonNullable<ReturnType<typeof resolveAgentPetArtwork>["portrait"]>;

export function agentPortraitUrl(portrait: AgentBundledPortrait, detail = false) {
  return publicAssetUrl(`agent-characters/bundled/${portrait}-v3${detail ? "-detail" : ""}.webp`);
}

export const AGENT_ART_POSES = {
  idle: ["待机", "Idle"],
  think: ["思考", "Thinking"],
  wait: ["等待", "Waiting"],
  focus: ["专注", "Focused"],
  cheer: ["庆祝", "Celebrating"],
  greet: ["问候", "Greeting"],
  sleepy: ["困倦", "Sleepy"],
  cruise: ["巡航", "Cruising"],
  boost: ["加速", "Accelerating"],
  overdrive: ["疾速", "Overdrive"],
  redline: ["全速", "Full speed"],
} as const;

export type AgentArtPose = keyof typeof AGENT_ART_POSES;
export type AgentPetCharacterState = "idle" | "working" | "attention" | "happy";

export const AGENT_TASK_POSES: Record<AgentPetCharacterState, AgentArtPose> = {
  idle: "idle", working: "focus", attention: "wait", happy: "cheer",
};

export function agentArtUrl(pack: string, image: AgentArtPose | "thumbnail" | "portrait" | "idle-back" | "idle-front") {
  return publicAssetUrl(`agent-characters/local/agent-speed/${pack}/${image}.webp`);
}
