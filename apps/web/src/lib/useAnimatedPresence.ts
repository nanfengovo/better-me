import { useCallback, useEffect, useState, type AnimationEvent } from "react";
import { useReducedMotion } from "./ui-preferences";

export type PresencePhase = "open" | "closing";

export interface AnimatedPresenceState {
  mounted: boolean;
  phase: PresencePhase;
  onAnimationEnd: (event: AnimationEvent<HTMLElement>) => void;
}

export function shouldSkipExitAnimation(reduceMotionPref = false): boolean {
  if (reduceMotionPref) return true;
  if (typeof window === "undefined" || typeof document === "undefined") return true;
  if (document.styleSheets.length === 0) return true;
  if (window.location?.hostname?.endsWith(".invalid")) return true;
  const rootDataset = document.documentElement?.dataset;
  if (rootDataset?.reduceMotion === "true" || rootDataset?.reducedMotion === "true") {
    return true;
  }
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return true;
  }
  return false;
}

export function useAnimatedPresence(
  open: boolean,
  exitDurationMs = 155,
): AnimatedPresenceState {
  const reduceMotion = useReducedMotion();
  const skipExit = shouldSkipExitAnimation(reduceMotion);
  const [state, setState] = useState<{ prevOpen: boolean; exiting: boolean }>(() => ({
    prevOpen: open,
    exiting: false,
  }));

  let exiting = state.exiting;
  if (open !== state.prevOpen) {
    exiting = open ? false : state.prevOpen && !skipExit;
    setState({ prevOpen: open, exiting });
  } else if (exiting && skipExit) {
    exiting = false;
    setState({ prevOpen: open, exiting: false });
  }

  useEffect(() => {
    if (!exiting) return;
    const timeoutMs = Math.max(0, exitDurationMs) + 45;
    const timer = globalThis.setTimeout(() => {
      setState((cur) => (cur.exiting ? { ...cur, exiting: false } : cur));
    }, timeoutMs);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [exiting, exitDurationMs]);

  const onAnimationEnd = useCallback((event: AnimationEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    setState((cur) => (cur.exiting ? { ...cur, exiting: false } : cur));
  }, []);

  return {
    mounted: open || exiting,
    phase: open ? "open" : "closing",
    onAnimationEnd,
  };
}
