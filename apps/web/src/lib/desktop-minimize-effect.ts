import { useCallback, useEffect, useState } from "react";

export type MinimizeEffectKind = "genie" | "scale";

export const MINIMIZE_EFFECT_STORAGE_KEY = "betterme.desktop.minimize.effect";
export const MINIMIZE_EFFECT_CHANGED_EVENT = "betterme:minimize-effect-changed";
export const MINIMIZE_CHOREO_EVENT = "betterme:minimize-choreo";

export interface MinimizeChoreoDetail {
  jobId: number;
  mode: "minimize" | "restore";
  effect: MinimizeEffectKind;
  targetAppId: string;
  p: number;
  velocity: number;
  phase: "start" | "flight" | "impact" | "complete";
}

export function isMinimizeEffectKind(value: unknown): value is MinimizeEffectKind {
  return value === "genie" || value === "scale";
}

export function readMinimizeEffect(fallback: MinimizeEffectKind = "genie"): MinimizeEffectKind {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage?.getItem(MINIMIZE_EFFECT_STORAGE_KEY);
    if (isMinimizeEffectKind(raw)) return raw;
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeMinimizeEffect(effect: MinimizeEffectKind): void {
  const normalized: MinimizeEffectKind = effect === "scale" ? "scale" : "genie";
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(MINIMIZE_EFFECT_STORAGE_KEY, normalized);
  } catch {
    /* Storage restrictions must never interrupt desktop interactions. */
  }
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(MINIMIZE_EFFECT_CHANGED_EVENT, { detail: normalized }));
}

export function useMinimizeEffect(): readonly [MinimizeEffectKind, (next: MinimizeEffectKind) => void] {
  const [effect, setEffectState] = useState<MinimizeEffectKind>(() => readMinimizeEffect("genie"));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChanged = (raw: Event) => {
      const detail = (raw as CustomEvent<unknown>).detail;
      setEffectState(isMinimizeEffectKind(detail) ? detail : readMinimizeEffect("genie"));
    };
    const onStorage = (event: StorageEvent) => {
      if (!event.key || event.key === MINIMIZE_EFFECT_STORAGE_KEY) {
        setEffectState(readMinimizeEffect("genie"));
      }
    };
    window.addEventListener(MINIMIZE_EFFECT_CHANGED_EVENT, onChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(MINIMIZE_EFFECT_CHANGED_EVENT, onChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const setEffect = useCallback((next: MinimizeEffectKind) => {
    const normalized: MinimizeEffectKind = next === "scale" ? "scale" : "genie";
    setEffectState(normalized);
    writeMinimizeEffect(normalized);
  }, []);

  return [effect, setEffect] as const;
}

export function emitMinimizeChoreo(detail: MinimizeChoreoDetail): void {
  if (typeof window === "undefined") return;
  const EventCtor = window.CustomEvent ?? CustomEvent;
  window.dispatchEvent(new EventCtor(MINIMIZE_CHOREO_EVENT, { detail }));
}

export function subscribeMinimizeChoreo(callback: (detail: MinimizeChoreoDetail) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (raw: Event) => {
    const detail = (raw as CustomEvent<MinimizeChoreoDetail | undefined>).detail;
    if (!detail || typeof detail.targetAppId !== "string") return;
    callback(detail);
  };
  window.addEventListener(MINIMIZE_CHOREO_EVENT, listener);
  return () => window.removeEventListener(MINIMIZE_CHOREO_EVENT, listener);
}
