import { startTransition, useCallback, useEffect, useRef, type RefObject } from "react";
import { IS_HAPPY_DOM_ENV } from "./AtlasVirtualizedJobRows";

export function useAtlasDeferredIdleQueue(
  active: boolean,
  sceneRef: RefObject<HTMLDivElement | null>,
  workspaceRef: RefObject<HTMLElement | null>,
) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const mapInteractingRef = useRef(false);
  const mapInteractSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferredMapIdleTasksRef = useRef(new Map<string, () => void>());

  const flushDeferredQueue = useCallback(() => {
    if (!activeRef.current || mapInteractingRef.current || !deferredMapIdleTasksRef.current.size) return;
    const entries = [...deferredMapIdleTasksRef.current.entries()];
    deferredMapIdleTasksRef.current.clear();
    const runNext = (index: number) => {
      if (index >= entries.length) return;
      if (!activeRef.current || mapInteractingRef.current) {
        for (let k = index; k < entries.length; k++) {
          const [slot, pendingTask] = entries[k]!;
          if (!deferredMapIdleTasksRef.current.has(slot)) {
            deferredMapIdleTasksRef.current.set(slot, pendingTask);
          }
        }
        return;
      }
      const [, currentTask] = entries[index]!;
      startTransition(() => {
        currentTask();
      });
      if (index + 1 < entries.length) {
        setTimeout(() => runNext(index + 1), 48);
      }
    };
    runNext(0);
  }, []);

  const runWhenMapIdle = useCallback((slot: string, task: () => void) => {
    if ((activeRef.current || IS_HAPPY_DOM_ENV) && !mapInteractingRef.current) {
      deferredMapIdleTasksRef.current.delete(slot);
      task();
      return;
    }
    deferredMapIdleTasksRef.current.set(slot, task);
  }, []);

  useEffect(() => {
    if (!active) return;
    if (IS_HAPPY_DOM_ENV || typeof window === "undefined") {
      flushDeferredQueue();
      return;
    }
    const timer = window.setTimeout(() => {
      flushDeferredQueue();
    }, 36);
    return () => window.clearTimeout(timer);
  }, [active, flushDeferredQueue]);

  useEffect(() => {
    const el = sceneRef.current;
    if (!el || !active) return;
    let pointerDown = false;
    const flushDeferred = () => {
      mapInteractSettleTimerRef.current = null;
      mapInteractingRef.current = false;
      flushDeferredQueue();
    };
    const armSettle = (ms: number) => {
      mapInteractingRef.current = true;
      if (mapInteractSettleTimerRef.current !== null) clearTimeout(mapInteractSettleTimerRef.current);
      mapInteractSettleTimerRef.current = setTimeout(flushDeferred, ms);
    };
    const onPointerDown = () => {
      pointerDown = true;
      armSettle(4000);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pointerDown) return;
      if (event.buttons === 0) {
        pointerDown = false;
        armSettle(180);
      }
    };
    const onPointerEnd = () => {
      if (!pointerDown) return;
      pointerDown = false;
      armSettle(180);
    };
    const onWheel = () => armSettle(200);
    const wsEl = workspaceRef.current;
    const onScroll = () => armSettle(400);
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("pointermove", onPointerMove, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    wsEl?.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointerEnd, { passive: true });
    window.addEventListener("pointercancel", onPointerEnd, { passive: true });
    window.addEventListener("blur", onPointerEnd);
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("wheel", onWheel);
      wsEl?.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("blur", onPointerEnd);
      if (mapInteractSettleTimerRef.current !== null) {
        clearTimeout(mapInteractSettleTimerRef.current);
        mapInteractSettleTimerRef.current = null;
      }
      flushDeferred();
    };
  }, [active, sceneRef, workspaceRef, flushDeferredQueue]);

  return {
    activeRef,
    mapInteractingRef,
    deferredMapIdleTasksRef,
    runWhenMapIdle,
  };
}
