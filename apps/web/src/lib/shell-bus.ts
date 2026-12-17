import { useEffect, useRef } from "react";
import type { InstalledMicroApp } from "./micro-app-registry";
import type { SettingsSection } from "./settings-navigation";

export interface BetterMeShellEventMap {
  "betterme:inspect-agent": {
    taskId?: string;
    sequence?: number;
    tab?: "trace" | "context" | "workflow";
    traceMode?: "tree" | "waterfall" | "sequence";
    coveMode?: "task" | "roundtable";
  };
  "betterme:open-settings": SettingsSection;
  "betterme:open-public-view": "landing" | "app";
  "betterme:open-micro-app": InstalledMicroApp;
  "betterme:open-growth": undefined;
  "betterme:open-companion": undefined;
  "betterme:open-memory-network": undefined;
  "betterme:open-system-status": undefined;
  "betterme:native-tools-changed": undefined;
  "betterme:llm-config-changed": undefined;
  "betterme:opportunities-updated": undefined;
  "betterme:resume-preview-field": { resumeId: string; fingerprint: string; key?: string };
  "betterme:open-opportunity": { jobId: string };
  "betterme:inventory-profile": undefined;
  "betterme:before-sign-out": Array<Promise<unknown>>;
}

export type BetterMeShellEventName = keyof BetterMeShellEventMap;

type OptionalDetailEventName = {
  [K in BetterMeShellEventName]: BetterMeShellEventMap[K] extends undefined ? K : never;
}[BetterMeShellEventName];

type RequiredDetailEventName = Exclude<BetterMeShellEventName, OptionalDetailEventName>;

/**
 * Emits a typed shell event over `window` while preserving standard DOM CustomEvent
 * semantics for compatibility with isolated sandboxes and existing tests.
 */
export function emitShellEvent<K extends OptionalDetailEventName>(event: K): void;
export function emitShellEvent<K extends RequiredDetailEventName>(event: K, detail: BetterMeShellEventMap[K]): void;
export function emitShellEvent<K extends BetterMeShellEventName>(event: K, detail?: BetterMeShellEventMap[K]): void {
  if (typeof window === "undefined") return;
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(detail === undefined ? new EventCtor(event) : new EventCtor(event, { detail }));
}

export function subscribeShellEvent<K extends BetterMeShellEventName>(
  event: K,
  handler: (detail: BetterMeShellEventMap[K], rawEvent: Event) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (rawEvent: Event) => {
    const detail = (rawEvent as CustomEvent<BetterMeShellEventMap[K]>).detail;
    handler(detail, rawEvent);
  };
  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
}

export function useShellEvent<K extends BetterMeShellEventName>(
  event: K,
  handler: (detail: BetterMeShellEventMap[K], rawEvent: Event) => void,
): void {
  const latestHandler = useRef(handler);
  latestHandler.current = handler;
  useEffect(() => {
    return subscribeShellEvent(event, (detail, rawEvent) => latestHandler.current(detail, rawEvent));
  }, [event]);
}
