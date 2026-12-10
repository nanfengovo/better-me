import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import type { PhoneMirrorWsSession, MirrorConnectionKind } from "../../services/iphone-mirror-client";
import {
  computeMirrorScreenAnchor,
  isMirrorDocumentVisible,
  type MirrorScreenAnchor,
  type ViewportScreenOffset,
} from "./IPhoneMirrorWindow-geometry-storage";

export function useMirrorShellDragAndHover({
  open,
  windowRef,
  wsSessionRef,
  isConnected,
  isWsLiveRef,
  connectionKindRef,
  singleWindowModeRef,
  topBarRevealed,
  setTopBarRevealed,
  clearTopBarHoverTimer,
  remotePointerDownRef,
  onCancelPendingRemoteMove,
  viewportScreenOffsetRef,
  lastSyncedAnchorRef,
  scheduleAnchorSync,
}: {
  open: boolean;
  windowRef: RefObject<HTMLDivElement | null>;
  wsSessionRef: MutableRefObject<PhoneMirrorWsSession | null>;
  isConnected: boolean;
  isWsLiveRef: MutableRefObject<boolean>;
  connectionKindRef: MutableRefObject<MirrorConnectionKind>;
  singleWindowModeRef: MutableRefObject<boolean>;
  topBarRevealed: boolean;
  setTopBarRevealed: Dispatch<SetStateAction<boolean>>;
  clearTopBarHoverTimer: () => void;
  remotePointerDownRef: MutableRefObject<boolean>;
  onCancelPendingRemoteMove: () => void;
  viewportScreenOffsetRef: MutableRefObject<ViewportScreenOffset | null>;
  lastSyncedAnchorRef: MutableRefObject<MirrorScreenAnchor | null>;
  scheduleAnchorSync: () => void;
}) {
  const [userOffset, setUserOffset] = useState<{ dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const lastHoverCalibrateAtRef = useRef<number>(0);
  const liveOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origDx: number;
    origDy: number;
    minDx: number;
    maxDx: number;
    minDy: number;
    maxDy: number;
    moved: boolean;
  } | null>(null);

  const calibrateViewportOffsetFromEvent = useCallback(
    (
      event: { screenX: number; screenY: number; clientX: number; clientY: number },
      options?: { forceImmediateCheck?: boolean },
    ) => {
      if (
        !Number.isFinite(event.screenX) ||
        !Number.isFinite(event.screenY) ||
        !Number.isFinite(event.clientX) ||
        !Number.isFinite(event.clientY) ||
        (event.screenX === 0 && event.screenY === 0)
      ) {
        return;
      }
      const nextOffset: ViewportScreenOffset = {
        dx: event.screenX - event.clientX,
        dy: event.screenY - event.clientY,
      };
      viewportScreenOffsetRef.current = nextOffset;
      if (remotePointerDownRef.current || dragSessionRef.current?.moved) return;

      if (
        isWsLiveRef.current &&
        connectionKindRef.current === "ws-ios" &&
        singleWindowModeRef.current &&
        isMirrorDocumentVisible()
      ) {
        const now = Date.now();
        const prevAnchor = lastSyncedAnchorRef.current;
        if (prevAnchor && !options?.forceImmediateCheck && now - lastHoverCalibrateAtRef.current < 240) return;
        lastHoverCalibrateAtRef.current = now;
        const session = wsSessionRef.current;
        const anchor = computeMirrorScreenAnchor(windowRef.current, nextOffset);
        if (session && session.isOpen && anchor) {
          const deltaExceeded =
            !prevAnchor ||
            Math.abs(prevAnchor.screenX - anchor.screenX) > 6 ||
            Math.abs(prevAnchor.screenY - anchor.screenY) > 6 ||
            Math.abs(prevAnchor.width - anchor.width) > 6 ||
            Math.abs(prevAnchor.height - anchor.height) > 6;
          if (deltaExceeded) {
            lastSyncedAnchorRef.current = anchor;
            session.send({ type: "syncAnchor", ...anchor });
          }
        }
      }
    },
    [
      connectionKindRef,
      isWsLiveRef,
      lastSyncedAnchorRef,
      remotePointerDownRef,
      singleWindowModeRef,
      viewportScreenOffsetRef,
      windowRef,
      wsSessionRef,
    ],
  );

  useEffect(() => {
    if (!open) return;
    const shellEl = windowRef.current;
    if (!shellEl) return;
    const onShellWheel = (event: WheelEvent) => {
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".os-phone-collector-wing, .os-iphone-continuity-panel, .os-iphone-android-panel, .os-iphone-usb-panel")) {
        event.preventDefault();
      }
    };
    shellEl.addEventListener("wheel", onShellWheel, { passive: false });
    return () => shellEl.removeEventListener("wheel", onShellWheel);
  }, [open, windowRef]);

  const handleShellPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      clearTopBarHoverTimer();
      calibrateViewportOffsetFromEvent(event, { forceImmediateCheck: true });
    },
    [calibrateViewportOffsetFromEvent, clearTopBarHoverTimer],
  );

  const handleShellPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      calibrateViewportOffsetFromEvent(event);
      if (!isConnected || dragging || dragSessionRef.current?.moved) return;
      if (remotePointerDownRef.current || event.buttons !== 0) {
        clearTopBarHoverTimer();
        return;
      }
      const el = windowRef.current;
      if (!el) return;
      const localY = event.clientY - el.getBoundingClientRect().top;
      if (!topBarRevealed && localY <= 30) {
        clearTopBarHoverTimer();
        setTopBarRevealed(true);
      } else if (topBarRevealed && localY > 74) {
        clearTopBarHoverTimer();
        setTopBarRevealed(false);
      }
    },
    [calibrateViewportOffsetFromEvent, clearTopBarHoverTimer, dragging, isConnected, remotePointerDownRef, setTopBarRevealed, topBarRevealed, windowRef],
  );

  const handleShellPointerLeave = useCallback(() => {
    clearTopBarHoverTimer();
    if (!dragging) setTopBarRevealed(false);
  }, [clearTopBarHoverTimer, dragging, setTopBarRevealed]);

  useEffect(() => {
    if (!open || !isConnected) return;
    const handleVisibilityChange = () => {
      if (!isMirrorDocumentVisible()) onCancelPendingRemoteMove();
      else if (isWsLiveRef.current && connectionKindRef.current === "ws-ios" && singleWindowModeRef.current) scheduleAnchorSync();
    };
    window.addEventListener("blur", onCancelPendingRemoteMove);
    window.addEventListener("pointerup", onCancelPendingRemoteMove);
    window.addEventListener("pointercancel", onCancelPendingRemoteMove);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("blur", onCancelPendingRemoteMove);
      window.removeEventListener("pointerup", onCancelPendingRemoteMove);
      window.removeEventListener("pointercancel", onCancelPendingRemoteMove);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [connectionKindRef, isConnected, isWsLiveRef, onCancelPendingRemoteMove, open, scheduleAnchorSync, singleWindowModeRef]);

  const handleTopbarPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      clearTopBarHoverTimer();
      if (event.button !== 0 || (event.target as HTMLElement | null)?.closest("button")) return;
      const el = windowRef.current;
      const winRect = el?.getBoundingClientRect();
      const parentRect = el?.parentElement?.getBoundingClientRect();
      const currentOffset = liveOffsetRef.current ?? userOffset;
      const origDx = currentOffset?.dx ?? 0;
      const origDy = currentOffset?.dy ?? 0;
      const hasParent = Boolean(winRect && parentRect && parentRect.width > 0 && parentRect.height > 0);
      const minDx = hasParent ? Math.round(parentRect!.left + 10 - winRect!.left + origDx) : -1400;
      const maxDx = hasParent ? Math.round(parentRect!.right - 10 - winRect!.right + origDx) : 400;
      const minDy = hasParent ? Math.round(parentRect!.top + 8 - winRect!.top + origDy) : -40;
      const maxDy = hasParent ? Math.round(parentRect!.bottom - 8 - winRect!.bottom + origDy) : 700;

      dragSessionRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origDx,
        origDy,
        minDx: Math.min(minDx, maxDx),
        maxDx: Math.max(minDx, maxDx),
        minDy: Math.min(minDy, maxDy),
        maxDy: Math.max(minDy, maxDy),
        moved: false,
      };
    },
    [clearTopBarHoverTimer, userOffset, windowRef],
  );

  const handleTopbarPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      event.stopPropagation();
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      const el = windowRef.current;
      const nextDx = Math.round(Math.max(session.minDx, Math.min(session.maxDx, session.origDx + dx)));
      const nextDy = Math.round(Math.max(session.minDy, Math.min(session.maxDy, session.origDy + dy)));
      if (!session.moved) {
        if (Math.hypot(dx, dy) <= 4) return;
        session.moved = true;
        liveOffsetRef.current = { dx: nextDx, dy: nextDy };
        el?.setAttribute("data-user-placed", "true");
        el?.setAttribute("data-dragging", "true");
        setDragging(true);
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      } else {
        liveOffsetRef.current = { dx: nextDx, dy: nextDy };
      }
      event.preventDefault();
      if (el) {
        el.style.setProperty("--mirror-dx", `${nextDx}px`);
        el.style.setProperty("--mirror-dy", `${nextDy}px`);
      }
    },
    [windowRef],
  );

  const handleTopbarPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      const session = dragSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      dragSessionRef.current = null;
      windowRef.current?.removeAttribute("data-dragging");
      if (session.moved) {
        try {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        } catch { /* ignore */ }
        if (liveOffsetRef.current) setUserOffset(liveOffsetRef.current);
        calibrateViewportOffsetFromEvent(event, { forceImmediateCheck: true });
        scheduleAnchorSync();
      } else {
        calibrateViewportOffsetFromEvent(event);
      }
      setDragging(false);
    },
    [calibrateViewportOffsetFromEvent, scheduleAnchorSync, windowRef],
  );

  const resetMirrorPosition = useCallback(() => {
    liveOffsetRef.current = null;
    const el = windowRef.current;
    if (el) {
      el.style.removeProperty("--mirror-dx");
      el.style.removeProperty("--mirror-dy");
      el.removeAttribute("data-user-placed");
    }
    setUserOffset(null);
    scheduleAnchorSync();
  }, [scheduleAnchorSync, windowRef]);

  return {
    userOffset,
    liveOffsetRef,
    dragging,
    calibrateViewportOffsetFromEvent,
    handleShellPointerDown,
    handleShellPointerMove,
    handleShellPointerLeave,
    handleTopbarPointerDown,
    handleTopbarPointerMove,
    handleTopbarPointerUp,
    resetMirrorPosition,
  };
}
