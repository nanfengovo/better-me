import type { AgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentArtPose, AgentBundledPortrait } from "./agent-pet-characters";
import type { AgentCompanionSurface, UiLocale } from "./ui-preferences";

export type AgentCompanionRole = { id: string; label: string };

export interface AgentCompanionSnapshot {
  pack: string | null;
  portrait?: AgentBundledPortrait;
  pose: AgentArtPose;
  name: string;
  model?: string;
  phase?: "idle" | "running" | "attention";
  effort?: AgentCharacterEffortForm;
  locale: UiLocale;
  motion: boolean;
  showName: boolean;
  role: string;
  roles: AgentCompanionRole[];
  surface: AgentCompanionSurface;
}

export type AgentCompanionCommand =
  | { type: "open-agent" | "open-settings" | "toggle-name" | "toggle-motion" }
  | { type: "set-role"; role: string }
  | { type: "set-surface"; surface: AgentCompanionSurface };

export function canUseDesktopAgentCompanion() {
  if (typeof window === "undefined") return false;
  const api = window.desktopApi;
  return typeof api?.syncAgentCompanion === "function" && (api.platform === "darwin" || api.platform === "win32");
}

export function useAgentCompanionWindow(snapshot: AgentCompanionSnapshot | null, onCommand: (command: AgentCompanionCommand) => void) {
  const api = canUseDesktopAgentCompanion() ? window.desktopApi : undefined;
  const sync = api?.syncAgentCompanion;
  const subscribe = api?.onAgentCompanionCommand;
  const handler = useRef(onCommand);
  const [desktopVisible, setDesktopVisible] = useState(false);

  useLayoutEffect(() => { handler.current = onCommand; }, [onCommand]);
  useLayoutEffect(() => subscribe?.(command => handler.current(command)), [subscribe]);
  useLayoutEffect(() => () => { void sync?.(null).catch(() => {}); }, [sync]);
  useEffect(() => {
    if (!sync) return;
    let current = true;
    void sync(snapshot).then(visible => {
      if (current) setDesktopVisible(visible);
    }, () => {
      if (current) setDesktopVisible(false);
    });
    return () => { current = false; };
  }, [snapshot, sync]);

  return snapshot?.surface === "desktop" && desktopVisible;
}
