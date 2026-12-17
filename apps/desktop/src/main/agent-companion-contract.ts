import type { AgentCompanionTelemetry, SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
import type { AgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";

export type CompanionSurface = "desktop" | "window" | "hidden";
export type CompanionPhase = "idle" | "running" | "attention";
export type CompanionPortrait = "betterme" | "antigravity" | "local";

export interface CompanionPhoneNotice {
  sessionId: string;
  label: string;
  detail?: string;
  tone: "running" | "attention";
}

export interface AgentCompanionSnapshot {
  pack: string | null;
  portrait?: CompanionPortrait;
  pose: string;
  name: string;
  model?: string;
  telemetry?: AgentCompanionTelemetry;
  phase?: CompanionPhase;
  phoneNotice?: CompanionPhoneNotice;
  effort?: AgentCharacterEffortForm;
  locale: "zh" | "en";
  motion: boolean;
  showName: boolean;
  speedTheme?: SpeedTitleTheme;
  idleHide?: boolean;
  toolbarDocked?: boolean;
  role: string;
  roles: { id: string; label: string }[];
  surface: CompanionSurface;
}

export type AgentCompanionCommand =
  | { type: "open-agent" | "open-settings" | "toggle-name" | "toggle-motion" | "toggle-idle-hide" }
  | { type: "open-phone-collection"; sessionId: string }
  | { type: "set-role"; role: string }
  | { type: "set-speed-theme"; theme: SpeedTitleTheme }
  | { type: "set-surface"; surface: CompanionSurface };

export interface CompanionScene {
  name: string;
  model?: string;
  telemetry?: AgentCompanionTelemetry;
  phase?: CompanionPhase;
  phoneNotice?: CompanionPhoneNotice;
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
