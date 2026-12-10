import type { AgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";

export type CompanionSurface = "desktop" | "window" | "hidden";
export type CompanionPhase = "idle" | "running" | "attention";
export type CompanionPortrait = "betterme" | "antigravity" | "local";

export interface AgentCompanionSnapshot {
  pack: string | null;
  portrait?: CompanionPortrait;
  pose: string;
  name: string;
  model?: string;
  phase?: CompanionPhase;
  effort?: AgentCharacterEffortForm;
  locale: "zh" | "en";
  motion: boolean;
  showName: boolean;
  role: string;
  roles: { id: string; label: string }[];
  surface: CompanionSurface;
}

export type AgentCompanionCommand =
  | { type: "open-agent" | "open-settings" | "toggle-name" | "toggle-motion" }
  | { type: "set-role"; role: string }
  | { type: "set-surface"; surface: CompanionSurface };

export interface CompanionScene {
  name: string;
  model?: string;
  phase?: CompanionPhase;
  effort?: Exclude<AgentCharacterEffortForm, "default">;
  locale: "zh" | "en";
  motion: boolean;
  showName: boolean;
  artwork?: string;
  detailArtwork?: string;
  effortArtwork?: string;
  detailEffortArtwork?: string;
  layers?: [string, string];
}
