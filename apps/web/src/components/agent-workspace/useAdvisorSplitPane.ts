import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { privateKey } from "../../lib/private-storage";

const AGENT_SPLIT_KEY = "betterme-agent-workspace-split";
const DEFAULT_SPLIT_PERCENT = 46;

function readSavedSplit(): number | null {
  try {
    const saved = localStorage.getItem(privateKey(AGENT_SPLIT_KEY)) ?? localStorage.getItem(AGENT_SPLIT_KEY);
    if (!saved) return null;
    const parsed = parseFloat(saved);
    return !Number.isNaN(parsed) && parsed >= 25 && parsed <= 75 ? parsed : null;
  } catch {
    return null;
  }
}

function writeSavedSplit(value: number): void {
  try {
    localStorage.setItem(privateKey(AGENT_SPLIT_KEY), String(value));
  } catch {
    /* Best-effort operation: preserve the surrounding fallback on failure. */
  }
}

export function useAdvisorSplitPane(isSetupMode: boolean) {
  const [splitPercent, setSplitPercent] = useState<number>(() => readSavedSplit() ?? DEFAULT_SPLIT_PERCENT);
  const [splitAdjusted, setSplitAdjusted] = useState<boolean>(() => readSavedSplit() !== null);
  const displaySplitPercent = splitAdjusted ? splitPercent : isSetupMode ? 65 : DEFAULT_SPLIT_PERCENT;
  const [isDraggingSplitter, setIsDraggingSplitter] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const splitDragRef = useRef<{ pointerId: number; percent: number } | null>(null);

  const handleSplitPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSplitPercent(displaySplitPercent);
    setSplitAdjusted(true);
    splitDragRef.current = { pointerId: e.pointerId, percent: displaySplitPercent };
    setIsDraggingSplitter(true);
  };

  const handleSplitPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== e.pointerId) return;
    const container = splitContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const totalWidth = rect.width;
    if (totalWidth <= 0) return;
    const nextPercent = Math.min(75, Math.max(25, ((e.clientX - rect.left) / totalWidth) * 100));
    splitDragRef.current.percent = nextPercent;
    setSplitPercent(nextPercent);
  };

  const handleSplitPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!splitDragRef.current || splitDragRef.current.pointerId !== e.pointerId) return;
    writeSavedSplit(splitDragRef.current.percent);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    splitDragRef.current = null;
    setIsDraggingSplitter(false);
  };

  const handleSplitKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 25
        : event.key === "End"
          ? 75
          : Math.min(75, Math.max(25, displaySplitPercent + (event.key === "ArrowLeft" ? -2 : 2)));
    setSplitAdjusted(true);
    setSplitPercent(next);
    writeSavedSplit(next);
  };

  const handleSplitReset = () => {
    setSplitAdjusted(false);
    setSplitPercent(DEFAULT_SPLIT_PERCENT);
    try {
      localStorage.removeItem(privateKey(AGENT_SPLIT_KEY));
      localStorage.removeItem(AGENT_SPLIT_KEY);
    } catch {
      /* Best-effort operation: preserve the surrounding fallback on failure. */
    }
  };

  return {
    splitPercent,
    displaySplitPercent,
    isDraggingSplitter,
    splitContainerRef,
    handleSplitPointerDown,
    handleSplitPointerMove,
    handleSplitPointerUp,
    handleSplitKeyDown,
    handleSplitReset,
  };
}
