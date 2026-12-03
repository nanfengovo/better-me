import { startTransition, useCallback, useEffect, useRef, useState } from "react";

export interface IdleCoalesceOptions<T> {
  /** Quiet window (ms) to coalesce rapid consecutive updates (e.g. typing bursts). */
  quietMs?: number;
  /** Idle callback timeout (ms) after the quiet window elapses. */
  idleTimeoutMs?: number;
  /** Changing this key flushes the latest value synchronously during render (e.g. workspace/tab switch). */
  flushKey?: unknown;
  /** Predicate to bypass coalescing for structural switches (e.g. documentId / activeResumeId change). */
  shouldFlushImmediately?: (current: T, next: T) => boolean;
}

function scheduleIdle(cb: () => void, timeoutMs: number): { cancel: () => void } {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(() => cb(), { timeout: timeoutMs });
    return {
      cancel: () => {
        if (typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(id);
        }
      },
    };
  }
  const timer = setTimeout(cb, 16);
  return { cancel: () => clearTimeout(timer) };
}

interface CoalescedState<T> {
  coalesced: T;
  prevFlushKey: unknown;
}

/**
 * Coalesces rapid state bursts (such as 60Hz keystrokes in an editor) so expensive
 * downstream projections, regex scans, and preview layout passes run once after
 * typing pauses rather than after every individual keystroke commit.
 *
 * Flushes immediately on structural changes, flushKey transitions, editor blur,
 * tab visibility hide, or pagehide.
 */
export function useIdleCoalescedValue<T>(value: T, options: IdleCoalesceOptions<T> = {}): T {
  const { quietMs = 240, idleTimeoutMs = 120, flushKey, shouldFlushImmediately } = options;
  const [state, setState] = useState<CoalescedState<T>>(() => ({
    coalesced: value,
    prevFlushKey: flushKey,
  }));

  const flushKeyChanged = !Object.is(state.prevFlushKey, flushKey);
  const immediate =
    flushKeyChanged ||
    (!Object.is(state.coalesced, value) &&
      (shouldFlushImmediately ? shouldFlushImmediately(state.coalesced, value) : false));

  if (immediate) {
    setState({ coalesced: value, prevFlushKey: flushKey });
  }

  const effectiveCoalesced = immediate ? value : state.coalesced;

  const latestRef = useRef<T>(value);
  const committedRef = useRef<T>(effectiveCoalesced);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleRef = useRef<{ cancel: () => void } | null>(null);

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (idleRef.current !== null) {
      idleRef.current.cancel();
      idleRef.current = null;
    }
  }, []);

  const flushNow = useCallback(() => {
    clearScheduled();
    const latest = latestRef.current;
    if (!Object.is(committedRef.current, latest)) {
      committedRef.current = latest;
      startTransition(() => {
        setState(prev => (Object.is(prev.coalesced, latest) ? prev : { ...prev, coalesced: latest }));
      });
    }
  }, [clearScheduled]);

  useEffect(() => {
    latestRef.current = value;
    committedRef.current = effectiveCoalesced;
    if (Object.is(effectiveCoalesced, value)) {
      clearScheduled();
      return;
    }
    clearScheduled();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      idleRef.current = scheduleIdle(() => {
        idleRef.current = null;
        const latest = latestRef.current;
        if (!Object.is(committedRef.current, latest)) {
          committedRef.current = latest;
          startTransition(() => {
            setState(prev => (Object.is(prev.coalesced, latest) ? prev : { ...prev, coalesced: latest }));
          });
        }
      }, idleTimeoutMs);
    }, quietMs);

    return clearScheduled;
  }, [value, effectiveCoalesced, quietMs, idleTimeoutMs, clearScheduled]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)
      ) {
        flushNow();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    window.addEventListener("blur", flushNow);
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flushNow);
      window.removeEventListener("pagehide", flushNow);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flushNow]);

  return effectiveCoalesced;
}
