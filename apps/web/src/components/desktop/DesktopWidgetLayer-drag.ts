import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  ALL_CARD_ORDER,
  DRAG_THRESHOLD_PX,
  MERGE_DISTANCE_PX,
  STACK_STEP_X,
  STACK_STEP_Y,
  WIDGET_HEIGHT,
  WIDGET_WIDTH,
  computeWidgetSnapAndGuides,
  createDefaultStacks,
  measureStageBounds,
  normalizeStackZOrder,
  separateIdenticalStacks,
  stacksOverlap,
  type PersistedWidgetState,
  type WidgetCardId,
  type WidgetGuideLine,
  type WidgetStackState,
} from "./DesktopWidgetLayer-snap";

export function useWidgetStackDragAndLayout({
  open,
  layerRef,
  persisted,
  setPersisted,
}: {
  open: boolean;
  layerRef: RefObject<HTMLDivElement | null>;
  persisted: PersistedWidgetState;
  setPersisted: Dispatch<SetStateAction<PersistedWidgetState>>;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<{
    stackId: string;
    dx: number;
    dy: number;
    snappedRight: number;
    snappedTop: number;
    guides: WidgetGuideLine[];
  } | null>(null);

  const stacksRef = useRef<WidgetStackState[]>(persisted.stacks);
  stacksRef.current = persisted.stacks;
  const handledPointerEventsRef = useRef<WeakSet<Event>>(new WeakSet());
  const suppressClickRef = useRef<{ stackId: string; until: number } | null>(null);
  const dragRef = useRef<{
    stackId: string;
    pointerId: number;
    startX: number;
    startY: number;
    origRight: number;
    origTop: number;
    snappedRight: number;
    snappedTop: number;
    moved: boolean;
    dropTarget: string | null;
    captureEl: HTMLElement | null;
  } | null>(null);

  const clearDragSession = useCallback(() => {
    dragRef.current = null;
    suppressClickRef.current = null;
    setDraggingId(null);
    setDropTargetId(null);
    setDragPreview(null);
  }, []);

  const resetStacks = useCallback(() => {
    clearDragSession();
    setPersisted({ stacks: createDefaultStacks(), cityIndex: 0 });
  }, [clearDragSession, setPersisted]);

  const processPointerMove = useCallback(
    (nativeEvent: Event, coords: { pointerId: number; clientX: number; clientY: number; altKey: boolean }) => {
      if (handledPointerEventsRef.current.has(nativeEvent)) return;
      const session = dragRef.current;
      if (!session || session.pointerId !== coords.pointerId) return;
      handledPointerEventsRef.current.add(nativeEvent);

      const rawDx = coords.clientX - session.startX;
      const rawDy = coords.clientY - session.startY;
      if (!session.moved) {
        if (Math.hypot(rawDx, rawDy) <= DRAG_THRESHOLD_PX) return;
        session.moved = true;
        suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        setDraggingId(session.stackId);
        try { session.captureEl?.setPointerCapture?.(coords.pointerId); } catch { /* synthetic */ }
      }

      const bounds = measureStageBounds(layerRef.current);
      const rawRight = Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, session.origRight - rawDx)));
      const rawTop = Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, session.origTop + rawDy)));

      let foundTarget: string | null = null;
      let closestDist = MERGE_DISTANCE_PX;
      const draggedCenterX = rawRight + WIDGET_WIDTH * 0.5;
      const draggedCenterY = rawTop + WIDGET_HEIGHT * 0.5;
      for (const other of stacksRef.current) {
        if (other.id === session.stackId) continue;
        const dist = Math.hypot(
          draggedCenterX - (other.right + WIDGET_WIDTH * 0.5),
          draggedCenterY - (other.top + WIDGET_HEIGHT * 0.5),
        );
        if (dist < closestDist) {
          closestDist = dist;
          foundTarget = other.id;
        }
      }

      const snap = computeWidgetSnapAndGuides({
        stackId: session.stackId,
        rawRight,
        rawTop,
        siblings: stacksRef.current,
        bounds,
        altKey: coords.altKey,
        isMerging: Boolean(foundTarget),
      });
      session.snappedRight = snap.right;
      session.snappedTop = snap.top;
      session.dropTarget = foundTarget;
      setDropTargetId(foundTarget);
      setDragPreview({
        stackId: session.stackId,
        dx: session.origRight - snap.right,
        dy: snap.top - session.origTop,
        snappedRight: snap.right,
        snappedTop: snap.top,
        guides: snap.guides,
      });
    },
    [layerRef],
  );

  const finalizePointerSession = useCallback(
    (nativeEvent: Event, pointerId: number, cancelled: boolean) => {
      if (handledPointerEventsRef.current.has(nativeEvent)) return;
      const session = dragRef.current;
      if (!session || session.pointerId !== pointerId) return;
      handledPointerEventsRef.current.add(nativeEvent);
      dragRef.current = null;

      if (session.moved) {
        try {
          if (session.captureEl?.hasPointerCapture?.(pointerId)) session.captureEl.releasePointerCapture(pointerId);
        } catch { /* ignore */ }
      }
      setDraggingId(null);
      setDropTargetId(null);
      setDragPreview(null);

      if (cancelled) {
        if (session.moved) suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        return;
      }

      if (session.moved) {
        suppressClickRef.current = { stackId: session.stackId, until: performance.now() + 120 };
        const mergeIntoId = session.dropTarget;
        if (mergeIntoId) {
          setPersisted((prev) => {
            const source = prev.stacks.find((s) => s.id === session.stackId);
            const target = prev.stacks.find((s) => s.id === mergeIntoId);
            if (!source || !target) return prev;
            const mergedCards = [...target.cards];
            for (const card of source.cards) if (!mergedCards.includes(card)) mergedCards.push(card);
            const activeCard = source.cards[source.activeIndex] ?? source.cards[0];
            const nextActiveIdx = activeCard ? Math.max(0, mergedCards.indexOf(activeCard)) : target.activeIndex;
            const mergedStacks = prev.stacks
              .filter((s) => s.id !== source.id)
              .map((s) => (s.id === target.id ? { ...s, cards: mergedCards, activeIndex: nextActiveIdx } : s));
            return { ...prev, stacks: normalizeStackZOrder(mergedStacks, target.id) };
          });
        } else {
          setPersisted((prev) => {
            const movedStacks = prev.stacks.map((s) =>
              s.id === session.stackId ? { ...s, right: session.snappedRight, top: session.snappedTop } : s,
            );
            return { ...prev, stacks: normalizeStackZOrder(movedStacks, session.stackId) };
          });
        }
      } else {
        setPersisted((prev) => {
          if (prev.stacks.length <= 1) return prev;
          const target = prev.stacks.find((s) => s.id === session.stackId);
          if (!target) return prev;
          const maxZ = Math.max(...prev.stacks.map((s, idx) => s.zOrder ?? idx + 1));
          const currentZ = target.zOrder ?? prev.stacks.indexOf(target) + 1;
          if (currentZ >= maxZ) return prev;
          return { ...prev, stacks: normalizeStackZOrder(prev.stacks, session.stackId) };
        });
      }
    },
    [setPersisted],
  );

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const onWinMove = (event: PointerEvent) => {
      if (!dragRef.current) return;
      processPointerMove(event, {
        pointerId: typeof event.pointerId === "number" ? event.pointerId : 1,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: Boolean(event.altKey),
      });
    };
    const onWinUp = (event: PointerEvent) => {
      if (!dragRef.current) return;
      finalizePointerSession(event, typeof event.pointerId === "number" ? event.pointerId : 1, false);
    };
    const onWinCancel = (event: PointerEvent) => {
      if (!dragRef.current) return;
      finalizePointerSession(event, typeof event.pointerId === "number" ? event.pointerId : 1, true);
    };
    window.addEventListener("pointermove", onWinMove);
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinCancel);
    return () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinCancel);
    };
  }, [open, processPointerMove, finalizePointerSession]);

  const handlePointerDown = useCallback((stack: WidgetStackState, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    suppressClickRef.current = null;
    dragRef.current = {
      stackId: stack.id,
      pointerId: typeof event.pointerId === "number" ? event.pointerId : 1,
      startX: event.clientX,
      startY: event.clientY,
      origRight: stack.right,
      origTop: stack.top,
      snappedRight: stack.right,
      snappedTop: stack.top,
      moved: false,
      dropTarget: null,
      captureEl: event.currentTarget,
    };
  }, []);

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      processPointerMove(event.nativeEvent, {
        pointerId: typeof event.pointerId === "number" ? event.pointerId : 1,
        clientX: event.clientX,
        clientY: event.clientY,
        altKey: Boolean(event.altKey),
      });
    },
    [processPointerMove],
  );

  const finishPointerDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      finalizePointerSession(
        event.nativeEvent,
        typeof event.pointerId === "number" ? event.pointerId : 1,
        event.type === "pointercancel",
      );
    },
    [finalizePointerSession],
  );

  const handleStackClickCapture = useCallback((stackId: string, event: ReactMouseEvent<HTMLDivElement>) => {
    const targetEl = event.target instanceof Element ? event.target : null;
    if (targetEl?.closest(".os-widget-hover-tools, .os-widget-dots")) return;
    const suppress = suppressClickRef.current;
    if (!suppress || suppress.stackId !== stackId) return;
    suppressClickRef.current = null;
    if (performance.now() <= suppress.until) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const handleStackKeyDown = useCallback(
    (stack: WidgetStackState, event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape" && dragRef.current) {
        event.preventDefault();
        finalizePointerSession(new Event("keydown"), dragRef.current.pointerId, true);
        return;
      }
      if (event.target !== event.currentTarget) return;
      const step = event.shiftKey ? 24 : 8;
      let dRight = 0;
      let dTop = 0;
      if (event.key === "ArrowLeft") dRight = step;
      else if (event.key === "ArrowRight") dRight = -step;
      else if (event.key === "ArrowUp") dTop = -step;
      else if (event.key === "ArrowDown") dTop = step;
      else return;
      event.preventDefault();
      event.stopPropagation();
      const bounds = measureStageBounds(layerRef.current);
      setPersisted((prev) => {
        const nextStacks = prev.stacks.map((s) =>
          s.id === stack.id
            ? {
                ...s,
                right: Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, s.right + dRight))),
                top: Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, s.top + dTop))),
              }
            : s,
        );
        return { ...prev, stacks: normalizeStackZOrder(nextStacks, stack.id) };
      });
    },
    [finalizePointerSession, layerRef, setPersisted],
  );

  const handleUnstack = useCallback(
    (stackId: string) => {
      const bounds = measureStageBounds(layerRef.current);
      setPersisted((prev) => {
        const target = prev.stacks.find((s) => s.id === stackId);
        if (!target || target.cards.length <= 1) return prev;
        const poppedCard = target.cards[target.activeIndex] ?? target.cards[0];
        if (!poppedCard) return prev;
        const remaining = target.cards.filter((c) => c !== poppedCard);
        const otherStacks = prev.stacks.map((s) =>
          s.id === stackId ? { ...s, cards: remaining, activeIndex: Math.min(s.activeIndex, remaining.length - 1) } : s,
        );
        const isSlotOpen = (candRight: number, candTop: number) =>
          candRight >= bounds.minRight &&
          candRight <= bounds.maxRight &&
          candTop >= bounds.minTop &&
          candTop <= bounds.maxTop &&
          !otherStacks.some((s) => stacksOverlap(candRight, candTop, s.right, s.top));

        const preferred = [
          { right: target.right, top: target.top + STACK_STEP_Y },
          { right: target.right + STACK_STEP_X, top: target.top },
          { right: target.right, top: target.top - STACK_STEP_Y },
          { right: target.right - STACK_STEP_X, top: target.top },
        ];
        let chosen = preferred.find((c) => isSlotOpen(c.right, c.top)) ?? null;
        if (!chosen) {
          for (let colRight = 16; colRight <= bounds.maxRight && !chosen; colRight += STACK_STEP_X) {
            for (let rowTop = 14; rowTop <= bounds.maxTop; rowTop += STACK_STEP_Y) {
              if (isSlotOpen(colRight, rowTop)) {
                chosen = { right: colRight, top: rowTop };
                break;
              }
            }
          }
        }
        if (!chosen) {
          chosen = {
            right: Math.round(Math.max(bounds.minRight, Math.min(bounds.maxRight, target.right + 28))),
            top: Math.round(Math.max(bounds.minTop, Math.min(bounds.maxTop, target.top + 28))),
          };
        }
        const spawnedId = `stack-${poppedCard}-${Date.now().toString(36)}`;
        return {
          ...prev,
          stacks: normalizeStackZOrder(
            [...otherStacks, { id: spawnedId, right: chosen.right, top: chosen.top, cards: [poppedCard], activeIndex: 0 }],
            spawnedId,
          ),
        };
      });
    },
    [layerRef, setPersisted],
  );

  const handleExpandAll = useCallback(() => {
    const bounds = measureStageBounds(layerRef.current);
    setPersisted((prev) => {
      const orderedCards: WidgetCardId[] = [];
      for (const stack of prev.stacks) for (const card of stack.cards) if (!orderedCards.includes(card)) orderedCards.push(card);
      for (const card of ALL_CARD_ORDER) if (!orderedCards.includes(card)) orderedCards.push(card);

      const col0Right = Math.max(bounds.minRight, Math.min(bounds.maxRight, 16));
      const col1Right = Math.max(bounds.minRight, Math.min(bounds.maxRight, col0Right + STACK_STEP_X));
      const col2Right = Math.max(bounds.minRight, Math.min(bounds.maxRight, col1Right + STACK_STEP_X));
      const row0Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, 14));
      const row1Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, row0Top + STACK_STEP_Y));
      const canFitThreeRows = row0Top + STACK_STEP_Y * 2 <= bounds.maxTop;
      const row2Top = Math.max(bounds.minTop, Math.min(bounds.maxTop, row0Top + STACK_STEP_Y * 2));

      const slots = canFitThreeRows
        ? [
            { right: col0Right, top: row0Top },
            { right: col0Right, top: row1Top },
            { right: col0Right, top: row2Top },
            { right: col1Right, top: row0Top },
            { right: col1Right, top: row1Top },
          ]
        : [
            { right: col0Right, top: row0Top },
            { right: col0Right, top: row1Top },
            { right: col1Right, top: row0Top },
            { right: col1Right, top: row1Top },
            { right: col2Right, top: row0Top },
          ];
      const expandedStacks: WidgetStackState[] = orderedCards.map((cardId, idx) => {
        const slot = slots[idx] ?? { right: col1Right, top: Math.min(bounds.maxTop, row0Top + idx * 28) };
        return { id: `stack-${cardId}`, right: slot.right, top: slot.top, cards: [cardId], activeIndex: 0, zOrder: idx + 1 };
      });
      return { ...prev, stacks: separateIdenticalStacks(expandedStacks, bounds) };
    });
  }, [layerRef, setPersisted]);

  return {
    draggingId,
    dropTargetId,
    dragPreview,
    clearDragSession,
    resetStacks,
    handlePointerDown,
    handlePointerMove,
    finishPointerDrag,
    handleStackClickCapture,
    handleStackKeyDown,
    handleUnstack,
    handleExpandAll,
  };
}
