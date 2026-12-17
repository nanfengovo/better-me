import type { AgentCompanionTelemetry, SpeedTitleTheme } from "@better-me/agent-contracts/agent-companion-telemetry";
import type { AgentCharacterEffortForm } from "@better-me/agent-contracts/agent-character-art";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentArtPose, AgentBundledPortrait } from "./agent-pet-characters";
import type { AgentCompanionSurface, UiLocale } from "./ui-preferences";

export type AgentCompanionRole = { id: string; label: string };

export interface CompanionPhoneNotice {
  sessionId: string;
  label: string;
  detail?: string;
  tone: "running" | "attention";
}

export interface AgentCompanionSnapshot {
  pack: string | null;
  portrait?: AgentBundledPortrait;
  pose: AgentArtPose;
  name: string;
  model?: string;
  telemetry?: AgentCompanionTelemetry;
  phase?: "idle" | "running" | "attention";
  phoneNotice?: CompanionPhoneNotice;
  effort?: AgentCharacterEffortForm;
  locale: UiLocale;
  motion: boolean;
  showName: boolean;
  speedTheme?: SpeedTitleTheme;
  idleHide?: boolean;
  toolbarDocked?: boolean;
  role: string;
  roles: AgentCompanionRole[];
  surface: AgentCompanionSurface;
}

export type AgentCompanionCommand =
  | { type: "open-agent" | "open-settings" | "toggle-name" | "toggle-motion" | "toggle-idle-hide" }
  | { type: "open-phone-collection"; sessionId: string }
  | { type: "set-role"; role: string }
  | { type: "set-speed-theme"; theme: SpeedTitleTheme }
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
  const lastSyncedKeyRef = useRef<string | undefined>(undefined);
  const lastVisibleRef = useRef(false);

  useLayoutEffect(() => { handler.current = onCommand; }, [onCommand]);
  useLayoutEffect(() => subscribe?.(command => handler.current(command)), [subscribe]);
  useLayoutEffect(() => () => {
    lastSyncedKeyRef.current = undefined;
    void sync?.(null).catch(() => {});
  }, [sync]);
  useEffect(() => {
    if (!sync) return;
    const nextKey = snapshot === null ? "null" : JSON.stringify(snapshot);
    if (nextKey === lastSyncedKeyRef.current) {
      return;
    }
    lastSyncedKeyRef.current = nextKey;
    let current = true;
    void sync(snapshot).then(visible => {
      if (current) {
        lastVisibleRef.current = visible;
        setDesktopVisible(visible);
      }
    }, () => {
      lastSyncedKeyRef.current = undefined;
      if (current) {
        lastVisibleRef.current = false;
        setDesktopVisible(false);
      }
    });
    return () => { current = false; };
  }, [snapshot, sync]);

  return snapshot?.surface === "desktop" && desktopVisible;
}
