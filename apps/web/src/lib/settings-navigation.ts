import { emitShellEvent } from "./shell-bus";

export type SettingsSection =
  | "appearance"
  | "desktop"
  | "shortcuts"
  | "mcp"
  | "accessibility"
  | "connections"
  | "tools"
  | "sources"
  | "evals"
  | "research";

export function openSystemSettings(section: SettingsSection = "connections") {
  emitShellEvent("betterme:open-settings", section);
}
