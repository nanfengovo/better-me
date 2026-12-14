import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  PhoneMirrorWsSession,
  captureCanvasFramePng,
  captureLiveVideoFramePng,
  computeNormalizedMirrorPoint,
  getDesktopIphoneMirrorApi,
  type MirrorActionKind,
  type MirrorConnectionKind,
  type MirrorControlEvent,
  type MirrorCropInsets,
  type MirrorCropMode,
  type MirrorStreamMetaMessage,
  type MirrorWsClientMessage,
} from "../../services/iphone-mirror-client";
import { computeCanvasNormalizedPoint } from "../../services/phone-stream-decoder";
import { takeOverPhoneControl } from "../../services/phone-use-client";
import { captureIdentityLease } from "../../lib/identity";
import { dispatchGlassToast } from "./DesktopToastStack";
import {
  IPHONE_SCREENSHOT_EVENT,
  IPHONE_TOGGLE_REMOTE_EVENT,
  normalizeMirrorWheelDelta,
  type MirrorScreenAnchor,
  type ViewportScreenOffset,
} from "./IPhoneMirrorWindow-geometry-storage";
import { useMirrorShellDragAndHover } from "./IPhoneMirrorWindow-shell-drag";

export function useMirrorRemoteInputAndDrag({
  open,
  windowRef,
  stageRef,
  canvasRef,
  videoRef,
  wsSessionRef,
  isConnected,
  isWsLive,
  isWsLiveRef,
  connectionKind,
  connectionKindRef,
  canControlLive,
  effectiveRemote,
  streamMeta,
  accessibilityDeniedStatus,
  activeCropInsets,
  cropMode,
  frameDims,
  videoDims,
  topBarRevealed,
  setTopBarRevealed,
  clearTopBarHoverTimer,
  remotePointerDownRef,
  resetRemotePointerState,
  composingRef,
  viewportScreenOffsetRef,
  lastSyncedAnchorRef,
  setAccessibilityPromptNeeded,
  commitRemoteState,
  pulseStatus,
  scheduleAnchorSync,
  t,
}: {
  open: boolean;
  windowRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLDivElement | null>;
  canvasRef: MutableRefObject<HTMLCanvasElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  wsSessionRef: MutableRefObject<PhoneMirrorWsSession | null>;
  isConnected: boolean;
  isWsLive: boolean;
  isWsLiveRef: MutableRefObject<boolean>;
  connectionKind: MirrorConnectionKind;
  connectionKindRef: MutableRefObject<MirrorConnectionKind>;
  canControlLive: boolean;
  effectiveRemote: boolean;
  streamMeta: MirrorStreamMetaMessage | null;
  accessibilityDeniedStatus: boolean;
  activeCropInsets: MirrorCropInsets;
  cropMode: MirrorCropMode;
  frameDims: { width: number; height: number };
  videoDims: { width: number; height: number };
  topBarRevealed: boolean;
  setTopBarRevealed: Dispatch<SetStateAction<boolean>>;
  clearTopBarHoverTimer: () => void;
  remotePointerDownRef: MutableRefObject<boolean>;
  resetRemotePointerState: () => void;
  composingRef: MutableRefObject<boolean>;
  viewportScreenOffsetRef: MutableRefObject<ViewportScreenOffset | null>;
  lastSyncedAnchorRef: MutableRefObject<MirrorScreenAnchor | null>;
  setAccessibilityPromptNeeded: Dispatch<SetStateAction<boolean>>;
  commitRemoteState: (next: boolean) => void;
  pulseStatus: (label: string) => void;
  scheduleAnchorSync: () => void;
  t: (zh: string, en: string) => string;
}) {
  const [shutterFlash, setShutterFlash] = useState(false);

  const remoteSurfaceRef = useRef<HTMLDivElement>(null);
  const takeover = useRef<Promise<void> | null>(null);
  const imeInputRef = useRef<HTMLInputElement>(null);
  const shutterTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const moveRafRef = useRef<number>(0);
  const releasePointerRef = useRef<(() => void) | null>(null);
  const pendingMoveRef = useRef<{ nx: number; ny: number; buttons: number; crop?: MirrorCropInsets } | null>(null);
  const lastCommittedTextRef = useRef<{ text: string; at: number } | null>(null);

  const cancelPendingRemoteMove = useCallback(() => {
    if (moveRafRef.current) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = 0;
    }
    pendingMoveRef.current = null;
    if (remotePointerDownRef.current) releasePointerRef.current?.();
    releasePointerRef.current = null;
    resetRemotePointerState();
  }, [remotePointerDownRef, resetRemotePointerState]);

  useEffect(() => {
    if (!open || !effectiveRemote) cancelPendingRemoteMove();
  }, [cancelPendingRemoteMove, effectiveRemote, open]);

  useEffect(() => {
    return () => { clearTimeout(shutterTimerRef.current); if (moveRafRef.current) cancelAnimationFrame(moveRafRef.current); };
  }, []);

  const shellDrag = useMirrorShellDragAndHover({
    open,
    windowRef,
    wsSessionRef,
    isConnected,
    isWsLiveRef,
    connectionKindRef,
    topBarRevealed,
    setTopBarRevealed,
    clearTopBarHoverTimer,
    remotePointerDownRef,
    onCancelPendingRemoteMove: cancelPendingRemoteMove,
    viewportScreenOffsetRef,
    lastSyncedAnchorRef,
    scheduleAnchorSync,
  });

  const triggerScreenshot = useCallback(async () => {
    if (!isConnected) {
      pulseStatus(t("请先连接真机画面", "Connect Device First"));
      dispatchGlassToast({
        id: "iphone-mirror-screenshot-disconnected",
        title: t("尚未连接手机画面", "No Live Phone Stream"),
        body: t("连接实时画面后，按 F9 即可抓取原生分辨率 PNG 真机帧。", "Connect a live stream first, then press F9."),
        tone: "amber",
      });
      return;
    }
    const canvasEl = canvasRef.current;
    const videoEl = videoRef.current;
    if (isWsLive && (!canvasEl || canvasEl.width <= 0 || canvasEl.height <= 0)) {
      pulseStatus(t("正在等待首帧画面…", "Waiting for first frame…"));
      return;
    }
    if (!isWsLive && !videoEl) {
      pulseStatus(t("请先连接真机画面", "Connect Device First"));
      return;
    }

    setShutterFlash(true);
    clearTimeout(shutterTimerRef.current);
    shutterTimerRef.current = setTimeout(() => setShutterFlash(false), 180);
    pulseStatus(t("已截取真机画面", "Frame Captured"));

    try {
      const captured = isWsLive
        ? await captureCanvasFramePng(canvasEl!, connectionKind === "ws-android" ? "android-mirror" : "iphone-mirror")
        : await captureLiveVideoFramePng(videoEl!, activeCropInsets);
      dispatchGlassToast({
        id: "iphone-mirror-screenshot",
        title: t("已截取真机画面", "Live Frame Captured"),
        body:
          captured.delivery === "clipboard"
            ? t(`已将 ${captured.width}×${captured.height} 原生 PNG 真机帧复制到剪贴板`, `Copied ${captured.width}×${captured.height} native PNG to clipboard`)
            : t(`已导出 ${captured.width}×${captured.height} 原生 PNG 真机画面`, `Saved ${captured.width}×${captured.height} native PNG download`),
        badge: captured.delivery === "clipboard" ? t("✓ 已复制 PNG", "✓ Clipboard PNG") : t("✓ 已保存 PNG", "✓ Downloaded PNG"),
        tone: "cyan",
      });
    } catch (err: unknown) {
      dispatchGlassToast({
        id: "iphone-mirror-screenshot-error",
        title: t("截取画面失败", "Frame Capture Failed"),
        body: err instanceof Error ? err.message : t("无法读取当前视频帧", "Could not capture current frame"),
        tone: "rose",
      });
    }
  }, [activeCropInsets, canvasRef, connectionKind, isConnected, isWsLive, pulseStatus, t, videoRef]);

  const handleToggleRemote = useCallback(async () => {
    if (!isConnected) {
      pulseStatus(t("请先连接真机画面", "Connect Stream First"));
      dispatchGlassToast({
        id: "iphone-mirror-remote-need-stream",
        title: t("请先连接手机画面", "Connect Phone First"),
        body: t("连接 60fps 镜像画面后即可使用 F8 框内反控。", "Connect a live stream before toggling F8 remote control."),
        tone: "amber",
      });
      return;
    }
    if (isWsLive) {
      if (streamMeta && !streamMeta.remoteControlSupported) {
        pulseStatus(t("当前通道仅支持监看", "View-Only Stream"));
        return;
      }
      const next = !effectiveRemote;
      commitRemoteState(next);
      if (next) requestAnimationFrame(() => imeInputRef.current?.focus({ preventScroll: true }));
      pulseStatus(next ? t("F8 反控已开启", "F8 Control On") : t("F8 反控已暂停", "F8 Control Off"));
      return;
    }
    const bridge = getDesktopIphoneMirrorApi();
    if (!bridge) {
      pulseStatus(t("请切换至 60fps 直连通道", "Use 60fps Stream for Control"));
      dispatchGlassToast({
        id: "iphone-mirror-remote-web",
        title: t("兜底选窗模式仅支持监看与截屏", "Window Picker Fallback Is View-Only"),
        body: t(
          "请断开后使用「连接 iPhone 镜像」或「Android 60fps 镜像」通道，即可在浏览器内直接键鼠反控与输入中文。",
          "Disconnect and use the 60fps iOS/Android stream for full in-browser touch, scroll, and IME input.",
        ),
        badge: t("仅监看", "View Only"),
        tone: "amber",
      });
      return;
    }
    const next = !effectiveRemote;
    try {
      const res = await bridge.setRemoteControl(next);
      if (!res.ok) {
        if (res.error === "accessibility_denied" || accessibilityDeniedStatus) setAccessibilityPromptNeeded(true);
        pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
        return;
      }
      setAccessibilityPromptNeeded(false);
      commitRemoteState(res.active);
      if (res.active) requestAnimationFrame(() => imeInputRef.current?.focus({ preventScroll: true }));
      pulseStatus(res.active ? t("F8 反控已开启", "F8 Control On") : t("F8 反控已暂停", "F8 Control Off"));
    } catch (err: unknown) {
      pulseStatus(err instanceof Error ? err.message : t("反控状态切换失败", "Remote control error"));
    }
  }, [
    accessibilityDeniedStatus,
    commitRemoteState,
    effectiveRemote,
    isConnected,
    isWsLive,
    pulseStatus,
    setAccessibilityPromptNeeded,
    streamMeta,
    t,
  ]);

  useEffect(() => {
    if (!open) return;
    const onShot = () => void triggerScreenshot();
    const onRemote = () => void handleToggleRemote();
    window.addEventListener(IPHONE_SCREENSHOT_EVENT, onShot);
    window.addEventListener(IPHONE_TOGGLE_REMOTE_EVENT, onRemote);
    return () => {
      window.removeEventListener(IPHONE_SCREENSHOT_EVENT, onShot);
      window.removeEventListener(IPHONE_TOGGLE_REMOTE_EVENT, onRemote);
    };
  }, [open, triggerScreenshot, handleToggleRemote]);

  const dispatchControl = useCallback(
    async (event: MirrorControlEvent): Promise<boolean> => {
      if (isWsLive) {
        const session = wsSessionRef.current;
        if (!session) return false;
        let payload: MirrorWsClientMessage;
        if (event.type === "pointerDown") payload = { type: "pointerDown", nx: event.nx, ny: event.ny, button: event.button };
        else if (event.type === "pointerMove") payload = { type: "pointerMove", nx: event.nx, ny: event.ny, buttons: event.buttons };
        else if (event.type === "pointerUp") payload = { type: "pointerUp", nx: event.nx, ny: event.ny, button: event.button };
        else if (event.type === "wheel") payload = { type: "wheel", nx: event.nx, ny: event.ny, deltaX: event.deltaX, deltaY: event.deltaY };
        else payload = event;
        return session.send(payload);
      }
      const bridge = getDesktopIphoneMirrorApi();
      if (!bridge) return false;
      try {
        // WebSocket gestures are fenced by the Host. Native IPC needs an
        // explicit handoff before the first event of each manual gesture.
        const identity = captureIdentityLease();
        if (!takeover.current && event.type !== "pointerMove" && event.type !== "pointerUp") {
          takeover.current = takeOverPhoneControl(identity.signal).finally(() => { takeover.current = null; });
        }
        if (takeover.current) await takeover.current;
        identity.assert();
        const res = await bridge.sendControlEvent(event);
        if (!res.ok) {
          if (res.error === "accessibility_denied") {
            setAccessibilityPromptNeeded(true);
            commitRemoteState(false);
            pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
          } else if (res.error === "remote_control_inactive") {
            commitRemoteState(false);
            pulseStatus(t("先按 F8 开启反控", "Enable F8 First"));
          }
          return false;
        }
        return true;
      } catch {
        pulseStatus(t("暂时无法接管手机，请重试", "Could not take control. Try again."));
        return false;
      }
    },
    [commitRemoteState, isWsLive, pulseStatus, setAccessibilityPromptNeeded, t, wsSessionRef],
  );

  const resolveStagePoint = useCallback(
    (clientX: number, clientY: number) => {
      const stageEl = stageRef.current;
      if (!stageEl) return { nx: 0.5, ny: 0.5 };
      const rect = stageEl.getBoundingClientRect();
      if (isWsLive) {
        return computeCanvasNormalizedPoint(
          clientX,
          clientY,
          rect,
          frameDims.width || streamMeta?.width || 0,
          frameDims.height || streamMeta?.height || 0,
        );
      }
      return computeNormalizedMirrorPoint(clientX, clientY, rect, videoDims.width, videoDims.height, activeCropInsets, cropMode);
    },
    [activeCropInsets, cropMode, frameDims.height, frameDims.width, isWsLive, stageRef, streamMeta?.height, streamMeta?.width, videoDims.height, videoDims.width],
  );

  const handleDeviceAction = useCallback(
    async (action: MirrorActionKind) => {
      if (!canControlLive) {
        pulseStatus(t("当前连接不支持反控", "Remote Control Unavailable"));
        return;
      }
      if (!effectiveRemote) {
        pulseStatus(t("先按 F8 开启反控", "Enable F8 First"));
        return;
      }
      const ok = await dispatchControl({ type: "action", action });
      if (!ok) return;
      pulseStatus(
        action === "home"
          ? t("返回主屏幕", "Home")
          : action === "back"
            ? t("返回上一级", "Back")
            : action === "switcher"
              ? t("多任务切换", "App Switcher")
              : t("Spotlight 搜索", "Spotlight"),
      );
    },
    [canControlLive, dispatchControl, effectiveRemote, pulseStatus, t],
  );

  const handleRemotePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      clearTopBarHoverTimer();
      if (topBarRevealed) setTopBarRevealed(false);
      shellDrag.calibrateViewportOffsetFromEvent(event, { forceImmediateCheck: true });
      if (!canControlLive || !effectiveRemote) return;
      event.preventDefault();
      imeInputRef.current?.focus({ preventScroll: true });
      remotePointerDownRef.current = true;
      windowRef.current?.setAttribute("data-touching", "true");
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* synthetic */ }
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      const button = event.button === 2 ? "right" : "left";
      releasePointerRef.current = () => {
        void dispatchControl({ type: "pointerUp", nx, ny, button, ...(isWsLive ? {} : { crop: activeCropInsets }) });
      };
      void dispatchControl({
        type: "pointerDown",
        nx,
        ny,
        button: event.button === 2 ? "right" : "left",
        ...(isWsLive ? {} : { crop: activeCropInsets }),
      });
    },
    [
      activeCropInsets,
      canControlLive,
      clearTopBarHoverTimer,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      remotePointerDownRef,
      resolveStagePoint,
      setTopBarRevealed,
      shellDrag,
      topBarRevealed,
      windowRef,
    ],
  );

  const handleRemotePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      shellDrag.calibrateViewportOffsetFromEvent(event);
      if (event.buttons === 0) {
        cancelPendingRemoteMove();
        return;
      }
      if (!canControlLive || !effectiveRemote || !remotePointerDownRef.current || event.buttons <= 0) return;
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      const button = event.buttons & 2 ? "right" : "left";
      releasePointerRef.current = () => {
        void dispatchControl({ type: "pointerUp", nx, ny, button, ...(isWsLive ? {} : { crop: activeCropInsets }) });
      };
      const nextMove = { nx, ny, buttons: event.buttons, ...(isWsLive ? {} : { crop: activeCropInsets }) };
      if (!moveRafRef.current) {
        void dispatchControl({
          type: "pointerMove",
          nx: nextMove.nx,
          ny: nextMove.ny,
          buttons: nextMove.buttons,
          ...(nextMove.crop ? { crop: nextMove.crop } : {}),
        });
        pendingMoveRef.current = null;
        moveRafRef.current = requestAnimationFrame(() => {
          moveRafRef.current = 0;
          const payload = pendingMoveRef.current;
          pendingMoveRef.current = null;
          if (!payload || !remotePointerDownRef.current || payload.buttons <= 0) return;
          void dispatchControl({
            type: "pointerMove",
            nx: payload.nx,
            ny: payload.ny,
            buttons: payload.buttons,
            ...(payload.crop ? { crop: payload.crop } : {}),
          });
        });
        return;
      }
      pendingMoveRef.current = nextMove;
    },
    [
      activeCropInsets,
      cancelPendingRemoteMove,
      canControlLive,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      remotePointerDownRef,
      resolveStagePoint,
      shellDrag,
    ],
  );

  const handleRemotePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (!canControlLive || !effectiveRemote || !remotePointerDownRef.current) {
        resetRemotePointerState();
        shellDrag.calibrateViewportOffsetFromEvent(event);
        return;
      }
      releasePointerRef.current = null;
      resetRemotePointerState();
      shellDrag.calibrateViewportOffsetFromEvent(event);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      } catch { /* ignore */ }
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      void dispatchControl({
        type: "pointerUp",
        nx,
        ny,
        button: event.button === 2 ? "right" : "left",
        ...(isWsLive ? {} : { crop: activeCropInsets }),
      });
    },
    [
      activeCropInsets,
      canControlLive,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      remotePointerDownRef,
      resetRemotePointerState,
      resolveStagePoint,
      shellDrag,
    ],
  );

  const handleNativeRemoteWheel = useCallback(
    (event: WheelEvent) => {
      shellDrag.calibrateViewportOffsetFromEvent(event);
      if (!canControlLive || !effectiveRemote) return;
      event.preventDefault();
      event.stopPropagation();
      const { deltaX, deltaY } = normalizeMirrorWheelDelta(event.deltaX, event.deltaY, event.deltaMode);
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      void dispatchControl({ type: "wheel", nx, ny, deltaX, deltaY, ...(isWsLive ? {} : { crop: activeCropInsets }) });
    },
    [activeCropInsets, canControlLive, dispatchControl, effectiveRemote, isWsLive, resolveStagePoint, shellDrag],
  );

  const nativeWheelHandlerRef = useRef(handleNativeRemoteWheel);
  nativeWheelHandlerRef.current = handleNativeRemoteWheel;

  useEffect(() => {
    if (!open || !isConnected || !canControlLive || !effectiveRemote) return;
    const el = remoteSurfaceRef.current;
    if (!el) return;
    const onNativeWheel = (event: WheelEvent) => nativeWheelHandlerRef.current(event);
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => el.removeEventListener("wheel", onNativeWheel);
  }, [canControlLive, effectiveRemote, isConnected, open]);

  const handleRemoteKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!canControlLive || !effectiveRemote) return;
      if (event.key === "F8") { event.preventDefault(); event.stopPropagation(); void handleToggleRemote(); return; }
      if (event.key === "F9") { event.preventDefault(); event.stopPropagation(); void triggerScreenshot(); return; }
      if (composingRef.current || event.nativeEvent?.isComposing || event.key === "Process" || event.keyCode === 229) return;
      if (["Meta", "Control", "Alt", "Shift", "CapsLock"].includes(event.key)) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        if (event.key === "1") { event.preventDefault(); event.stopPropagation(); void handleDeviceAction("home"); return; }
        if (event.key === "2") { event.preventDefault(); event.stopPropagation(); void handleDeviceAction("switcher"); return; }
        if (event.key === "3") { event.preventDefault(); event.stopPropagation(); void handleDeviceAction("spotlight"); return; }
      }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void handleDeviceAction("back"); return; }
      event.preventDefault();
      event.stopPropagation();
      const printable = event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey ? event.key : undefined;
      void dispatchControl({
        type: "key",
        key: event.key,
        code: event.code,
        text: printable,
        meta: event.metaKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        shift: event.shiftKey,
      });
    },
    [canControlLive, composingRef, dispatchControl, effectiveRemote, handleDeviceAction, handleToggleRemote, triggerScreenshot],
  );

  const handleImeCompositionStart = useCallback(() => { composingRef.current = true; }, [composingRef]);
  const handleImeCompositionEnd = useCallback(
    (event: ReactCompositionEvent<HTMLInputElement>) => {
      composingRef.current = false;
      const committed = event.data || event.currentTarget.value;
      event.currentTarget.value = "";
      if (committed && canControlLive && effectiveRemote) {
        lastCommittedTextRef.current = { text: committed, at: Date.now() };
        void dispatchControl({ type: "text", text: committed });
      }
    },
    [canControlLive, composingRef, dispatchControl, effectiveRemote],
  );
  const handleImeInput = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (composingRef.current || (event.nativeEvent as InputEvent | undefined)?.isComposing) return;
      const text = event.currentTarget.value;
      if (!text) return;
      event.currentTarget.value = "";
      const prev = lastCommittedTextRef.current;
      if (prev && prev.text === text && Date.now() - prev.at < 80) {
        lastCommittedTextRef.current = null;
        return;
      }
      if (canControlLive && effectiveRemote) void dispatchControl({ type: "text", text });
    },
    [canControlLive, composingRef, dispatchControl, effectiveRemote],
  );
  const handleImePaste = useCallback(
    (event: ReactClipboardEvent<HTMLInputElement>) => {
      if (!canControlLive || !effectiveRemote) return;
      const pasted = event.clipboardData?.getData("text");
      if (!pasted) return;
      event.preventDefault();
      event.currentTarget.value = "";
      void dispatchControl({ type: "text", text: pasted });
    },
    [canControlLive, dispatchControl, effectiveRemote],
  );

  return {
    ...shellDrag,
    shutterFlash,
    remoteSurfaceRef,
    imeInputRef,
    triggerScreenshot,
    handleToggleRemote,
    handleDeviceAction,
    handleRemotePointerDown,
    handleRemotePointerMove,
    handleRemotePointerUp,
    handleRemoteKeyDown,
    handleImeCompositionStart,
    handleImeCompositionEnd,
    handleImeInput,
    handleImePaste,
  };
}
