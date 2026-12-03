import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type CompositionEvent as ReactCompositionEvent,
  type CSSProperties,
  type FormEvent,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronUp,
  Crop,
  Home,
  Layers,
  Loader2,
  Maximize2,
  MousePointerClick,
  PowerOff,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  Smartphone,
  Usb,
  Wifi,
} from "lucide-react";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import {
  IPHONE_MIRROR_FIT_CROP,
  PhoneMirrorWsSession,
  ZERO_MIRROR_CROP,
  captureCanvasFramePng,
  captureLiveVideoFramePng,
  computeMirrorVideoLayout,
  computeNormalizedMirrorPoint,
  connectAndroidWifiDevice,
  connectElectronWirelessMirror,
  connectUsbMirrorStream,
  createFallbackMirrorStatus,
  enumerateUsbVideoInputs,
  getDesktopIphoneMirrorApi,
  hideNativeMirrorWindow,
  isMacHostPlatform,
  launchHostDeviceMirrorApp,
  openHostPrivacySettings,
  probeMirrorEnvironment,
  requestDeviceMirrorStreamTicket,
  requestWebDisplayMirrorStream,
  resolveMirrorWebSocketUrl,
  showNativeMirrorWindow,
  type MirrorActionKind,
  type MirrorConnectionKind,
  type MirrorControlEvent,
  type MirrorCropInsets,
  type MirrorCropMode,
  type MirrorDeviceType,
  type MirrorStreamMetaMessage,
  type MirrorWsClientMessage,
  type UnifiedMirrorEnvironmentStatus,
  type UsbVideoInputOption,
} from "../../services/iphone-mirror-client";
import {
  PhoneStreamDecoder,
  computeCanvasNormalizedPoint,
  isWebCodecsSupported,
} from "../../services/phone-stream-decoder";
import type { DesktopPage } from "./DesktopDock";
import { dispatchGlassToast } from "./DesktopToastStack";
import { PhoneUseCollectorDrawer } from "./PhoneUseCollectorDrawer";
import "./iphone-mirror.css";

export const IPHONE_SCREENSHOT_EVENT = "betterme:iphone-screenshot";
export const IPHONE_TOGGLE_REMOTE_EVENT = "betterme:iphone-toggle-remote";

const PREFERRED_MODE_STORAGE_KEY = "betterme.phoneMirror.preferredDevice";
const SCALE_PRESET_STORAGE_KEY = "betterme.phoneMirror.scalePreset";
const SINGLE_WINDOW_STORAGE_KEY = "betterme.phoneMirror.singleWindow";

export interface MirrorScreenAnchor {
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

export interface ViewportScreenOffset {
  dx: number;
  dy: number;
}

export function normalizeMirrorWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode = 0,
): { deltaX: number; deltaY: number } {
  const multiplier = deltaMode === 1 ? 24 : deltaMode === 2 ? 240 : 1;
  const dx = Number.isFinite(deltaX) ? Math.round(deltaX * multiplier) : 0;
  const dy = Number.isFinite(deltaY) ? Math.round(deltaY * multiplier) : 0;
  return { deltaX: dx, deltaY: dy };
}

function isMirrorDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return typeof document.visibilityState !== "string" || document.visibilityState === "visible";
}

export function computeMirrorScreenAnchor(
  el: HTMLElement | null,
  viewportOffset?: ViewportScreenOffset | null,
): MirrorScreenAnchor | null {
  if (!el || typeof window === "undefined") return null;
  const rect = el.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 100 || rect.height < 100) {
    return null;
  }
  let screenX: number;
  let screenY: number;
  if (viewportOffset && Number.isFinite(viewportOffset.dx) && Number.isFinite(viewportOffset.dy)) {
    screenX = Math.round(viewportOffset.dx + rect.left);
    screenY = Math.round(viewportOffset.dy + rect.top);
  } else {
    const innerW = Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
    const outerW = Number.isFinite(window.outerWidth) && window.outerWidth > 0 ? window.outerWidth : innerW;
    if (Math.max(0, outerW - innerW) > 80) {
      return null;
    }
    const winX = Number.isFinite(window.screenX) ? window.screenX : 0;
    const winY = Number.isFinite(window.screenY) ? window.screenY : 0;
    const innerH = Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
    const outerH = Number.isFinite(window.outerHeight) && window.outerHeight > 0 ? window.outerHeight : innerH;
    const chromeTop = Math.max(0, Math.min(180, outerH - innerH));
    screenX = Math.round(winX + rect.left);
    screenY = Math.round(winY + chromeTop + rect.top);
  }
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);
  if (
    screenX < -16000 ||
    screenX > 16000 ||
    screenY < -16000 ||
    screenY > 16000 ||
    width < 100 ||
    width > 3000 ||
    height < 100 ||
    height > 3000
  ) {
    return null;
  }
  return { screenX, screenY, width, height };
}

type StandbyTab = "ios" | "android" | "usb";
type LiveTransport = "none" | "ws" | "media";
type MirrorScalePreset = "compact" | "standard" | "large";

const SCALE_FACTORS: Record<MirrorScalePreset, number> = {
  compact: 0.86,
  standard: 1,
  large: 1.15,
};

const SCALE_ORDER: readonly MirrorScalePreset[] = ["compact", "standard", "large"];

export interface IPhoneMirrorWindowProps {
  open: boolean;
  genieCloaked?: boolean;
  remoteControlActive?: boolean;
  onToggleRemoteControl?: () => void;
  onSetRemoteControl?: (active: boolean) => void;
  onClose: () => void;
  onMinimize?: (rect: DOMRect, options?: { element?: HTMLElement | null; shiftKey?: boolean }) => void;
  onNavigate: (page: DesktopPage) => void;
}

function readStoredPreferredDevice(): MirrorDeviceType | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PREFERRED_MODE_STORAGE_KEY);
    if (raw === "ios-continuity" || raw === "android-scrcpy") return raw;
    return null;
  } catch {
    return null;
  }
}

function writeStoredPreferredDevice(deviceType: MirrorDeviceType): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFERRED_MODE_STORAGE_KEY, deviceType);
  } catch {
    /* Ignore storage quota / sandbox errors */
  }
}

function readStoredScalePreset(): MirrorScalePreset {
  if (typeof window === "undefined") return "standard";
  try {
    const raw = window.localStorage.getItem(SCALE_PRESET_STORAGE_KEY);
    if (raw === "compact" || raw === "standard" || raw === "large") return raw;
    return "standard";
  } catch {
    return "standard";
  }
}

function writeStoredScalePreset(preset: MirrorScalePreset): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SCALE_PRESET_STORAGE_KEY, preset);
  } catch {
    /* Ignore storage errors */
  }
}

function readStoredSingleWindowMode(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(SINGLE_WINDOW_STORAGE_KEY);
    if (raw === "false" || raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

function writeStoredSingleWindowMode(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SINGLE_WINDOW_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    /* Ignore storage errors */
  }
}

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  } catch {
    /* Ignore track teardown errors in synthetic DOMs */
  }
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function describeMediaError(err: unknown, t: (zh: string, en: string) => string): { cancelled: boolean; message: string } {
  const name = err instanceof Error ? err.name : "";
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (name === "AbortError") {
    return { cancelled: true, message: "" };
  }
  if (name === "NotAllowedError" || /permission|denied|not allowed/i.test(raw)) {
    if (/transient activation/i.test(raw)) {
      return {
        cancelled: false,
        message: t(
          "浏览器要求直接点击触发窗口选择，请再次点击。",
          "Browser requires a direct click gesture to pick a window. Please click again.",
        ),
      };
    }
    return {
      cancelled: false,
      message: t(
        "未获得窗口或摄像头采集授权，请检查系统屏幕录制权限。",
        "Screen or camera capture was cancelled or denied. Check System Settings permissions.",
      ),
    };
  }
  if (name === "NotFoundError" || /requested device not found/i.test(raw)) {
    return {
      cancelled: false,
      message: t("未找到所选 USB 视频设备，请检查数据线并刷新。", "Selected USB video device was not found."),
    };
  }
  return {
    cancelled: false,
    message: raw || t("无法建立真机画面连接，请重试。", "Unable to start live device mirror stream."),
  };
}

export function IPhoneMirrorWindow(props: IPhoneMirrorWindowProps): JSX.Element | null {
  const {
    open,
    genieCloaked = false,
    remoteControlActive,
    onToggleRemoteControl,
    onSetRemoteControl,
    onClose,
    onMinimize,
    onNavigate,
  } = props;
  const { t } = useUiPreferences();
  const reduceMotion = useReducedMotion();

  // Positioning, dragging, scale & hover chrome
  const [userOffset, setUserOffset] = useState<{ dx: number; dy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [scalePreset, setScalePreset] = useState<MirrorScalePreset>(() => readStoredScalePreset());
  const [singleWindowMode, setSingleWindowMode] = useState<boolean>(() => readStoredSingleWindowMode());
  const [collectorOpen, setCollectorOpen] = useState(false);
  const [topBarRevealed, setTopBarRevealed] = useState(false);
  const [internalRemote, setInternalRemote] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [statusPill, setStatusPill] = useState<string | null>(null);

  // Standby mode tabs & environment probe
  const [standbyTab, setStandbyTab] = useState<StandbyTab>(() =>
    readStoredPreferredDevice() === "android-scrcpy" ? "android" : "ios",
  );
  const [envStatus, setEnvStatus] = useState<UnifiedMirrorEnvironmentStatus>(() => createFallbackMirrorStatus());
  const [probing, setProbing] = useState(false);
  const [connectingTarget, setConnectingTarget] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [accessibilityPromptNeeded, setAccessibilityPromptNeeded] = useState(false);
  const [screenRecPromptNeeded, setScreenRecPromptNeeded] = useState(false);

  // Android Wi-Fi adb connect drawer
  const [wifiExpanded, setWifiExpanded] = useState(false);
  const [wifiAddress, setWifiAddress] = useState("");
  const [wifiConnecting, setWifiConnecting] = useState(false);
  const [wifiFeedback, setWifiFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  // USB fallback video input selection
  const [videoInputs, setVideoInputs] = useState<UsbVideoInputOption[]>([]);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState<string>("");

  // Active live stream state (unified WS WebCodecs <canvas> + fallback MediaStream <video>)
  const [liveTransport, setLiveTransport] = useState<LiveTransport>("none");
  const [connectionKind, setConnectionKind] = useState<MirrorConnectionKind>("ws-ios");
  const [wsPhase, setWsPhase] = useState<"idle" | "connecting" | "streaming" | "reconnecting">("idle");
  const [streamMeta, setStreamMeta] = useState<MirrorStreamMetaMessage | null>(null);
  const [hasDecodedFrame, setHasDecodedFrame] = useState(false);
  const [frameDims, setFrameDims] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [cropMode, setCropMode] = useState<MirrorCropMode>("fit");
  const [stageDims, setStageDims] = useState<{ width: number; height: number }>({ width: 288, height: 634 });
  const [videoDims, setVideoDims] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const windowRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const remoteSurfaceRef = useRef<HTMLDivElement>(null);
  const imeInputRef = useRef<HTMLInputElement>(null);

  const activeStreamRef = useRef<MediaStream | null>(null);
  const wsSessionRef = useRef<PhoneMirrorWsSession | null>(null);
  const decoderRef = useRef<PhoneStreamDecoder | null>(null);
  const connectAttemptIdRef = useRef(0);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const userDisconnectedRef = useRef(false);
  const autoConnectAttemptedRef = useRef(false);

  const shutterTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pillTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const topBarHoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const moveRafRef = useRef<number>(0);
  const anchorSyncRafRef = useRef<number>(0);
  const lastHoverCalibrateAtRef = useRef<number>(0);
  const liveOffsetRef = useRef<{ dx: number; dy: number } | null>(null);
  const singleWindowModeRef = useRef(singleWindowMode);
  singleWindowModeRef.current = singleWindowMode;
  const viewportScreenOffsetRef = useRef<ViewportScreenOffset | null>(null);
  const lastSyncedAnchorRef = useRef<MirrorScreenAnchor | null>(null);
  const pendingMoveRef = useRef<{ nx: number; ny: number; buttons: number; crop?: MirrorCropInsets } | null>(null);
  const remotePointerDownRef = useRef(false);
  const composingRef = useRef(false);
  const lastCommittedTextRef = useRef<{ text: string; at: number } | null>(null);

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

  const isElectronBridge = Boolean(getDesktopIphoneMirrorApi());
  const isWsLive = liveTransport === "ws";
  const isWsLiveRef = useRef(isWsLive);
  isWsLiveRef.current = isWsLive;
  const connectionKindRef = useRef(connectionKind);
  connectionKindRef.current = connectionKind;
  const isMediaLive = liveTransport === "media" && activeStream !== null;
  const isConnected = isWsLive || isMediaLive;
  const effectiveRemote = remoteControlActive ?? internalRemote;
  const wsRemoteSupported = isWsLive && (streamMeta ? streamMeta.remoteControlSupported : true);
  const canControlLive = (isWsLive && wsRemoteSupported) || (isMediaLive && isElectronBridge);
  const isMac = isMacHostPlatform(envStatus);

  const activeCropInsets: MirrorCropInsets = useMemo(() => {
    if (cropMode === "fit") {
      return connectionKind === "wireless-mirror" ? IPHONE_MIRROR_FIT_CROP : ZERO_MIRROR_CROP;
    }
    return ZERO_MIRROR_CROP;
  }, [cropMode, connectionKind]);

  const videoLayout = useMemo(
    () =>
      computeMirrorVideoLayout(
        stageDims.width,
        stageDims.height,
        videoDims.width,
        videoDims.height,
        activeCropInsets,
        cropMode,
      ),
    [stageDims.width, stageDims.height, videoDims.width, videoDims.height, activeCropInsets, cropMode],
  );

  // Dynamically size floating phone silhouette:
  // - iOS Continuity: exact 1:1 logical point sizing (`meta.windowWidth × meta.windowHeight` or `frame / dpr`)
  //   so `标 (1x)` renders 588×1298 native Retina pixels inside 294×649 CSS px with ZERO resampling blur.
  // - Android / USB / Fallback: aspect-fitted 294px-based chassis.
  const liveSource = useMemo(() => {
    if (isWsLive) {
      return connectionKind === "ws-android" ? "android-scrcpy" : "ios-continuity";
    }
    if (isMediaLive) {
      return connectionKind === "usb-video" ? "usb" : "wireless-mirror";
    }
    return undefined;
  }, [connectionKind, isMediaLive, isWsLive]);

  const mirrorBoxDims = useMemo(() => {
    const scale = SCALE_FACTORS[scalePreset];
    const sourceW = isWsLive ? frameDims.width || streamMeta?.width || 0 : videoDims.width;
    const sourceH = isWsLive ? frameDims.height || streamMeta?.height || 0 : videoDims.height;

    if (isWsLive && connectionKind === "ws-ios") {
      const metaWinW =
        typeof streamMeta?.windowWidth === "number" && streamMeta.windowWidth > 0 ? streamMeta.windowWidth : 0;
      const metaWinH =
        typeof streamMeta?.windowHeight === "number" && streamMeta.windowHeight > 0 ? streamMeta.windowHeight : 0;

      let logicalW = 0;
      let logicalH = 0;

      if (metaWinW > 0 && metaWinH > 0) {
        const frameRotated = sourceW > 0 && sourceH > 0 && (sourceW > sourceH) !== (metaWinW > metaWinH);
        logicalW = Math.round(frameRotated ? metaWinH : metaWinW);
        logicalH = Math.round(frameRotated ? metaWinW : metaWinH);
      } else if (sourceW > 0 && sourceH > 0) {
        const dpr =
          typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
            ? window.devicePixelRatio
            : 1;
        logicalW = Math.round(sourceW / dpr);
        logicalH = Math.round(sourceH / dpr);
      } else if (
        envStatus.iosStreamEngine.windowBounds &&
        envStatus.iosStreamEngine.windowBounds.width > 0 &&
        envStatus.iosStreamEngine.windowBounds.height > 0
      ) {
        logicalW = Math.round(envStatus.iosStreamEngine.windowBounds.width);
        logicalH = Math.round(envStatus.iosStreamEngine.windowBounds.height);
      }

      if (logicalW > 0 && logicalH > 0) {
        return {
          width: Math.round(logicalW * scale),
          height: Math.round(logicalH * scale),
          landscape: logicalW > logicalH * 1.05,
        };
      }
    }

    if (isConnected && sourceW > 0 && sourceH > 0) {
      if (sourceW > sourceH * 1.05) {
        const h = Math.round(294 * scale);
        const w = clamp(Math.round(h * (sourceW / sourceH)), 440, 680);
        return { width: w, height: h, landscape: true };
      }
      const w = Math.round(294 * scale);
      const h = clamp(Math.round(w * (sourceH / sourceW)), 460, 740);
      return { width: w, height: h, landscape: false };
    }

    return {
      width: Math.round(294 * scale),
      height: Math.round(640 * scale),
      landscape: false,
    };
  }, [
    connectionKind,
    envStatus.iosStreamEngine.windowBounds,
    frameDims.height,
    frameDims.width,
    isConnected,
    isWsLive,
    scalePreset,
    streamMeta?.height,
    streamMeta?.width,
    streamMeta?.windowHeight,
    streamMeta?.windowWidth,
    videoDims.height,
    videoDims.width,
  ]);

  const commitRemoteState = useCallback(
    (next: boolean) => {
      if (onSetRemoteControl) {
        onSetRemoteControl(next);
      } else if (onToggleRemoteControl && next !== (remoteControlActive ?? internalRemote)) {
        onToggleRemoteControl();
      }
      setInternalRemote(next);
    },
    [internalRemote, onSetRemoteControl, onToggleRemoteControl, remoteControlActive],
  );

  const pulseStatus = useCallback((label: string) => {
    setStatusPill(label);
    clearTimeout(pillTimerRef.current);
    pillTimerRef.current = setTimeout(() => setStatusPill(null), 1900);
  }, []);

  const handleCanvasRef = useCallback((el: HTMLCanvasElement | null) => {
    canvasRef.current = el;
    decoderRef.current?.attachCanvas(el);
  }, []);

  const clearTopBarHoverTimer = useCallback(() => {
    if (topBarHoverTimerRef.current !== undefined) {
      clearTimeout(topBarHoverTimerRef.current);
      topBarHoverTimerRef.current = undefined;
    }
  }, []);

  const resetRemotePointerState = useCallback(() => {
    remotePointerDownRef.current = false;
    windowRef.current?.removeAttribute("data-touching");
    if (moveRafRef.current) {
      cancelAnimationFrame(moveRafRef.current);
      moveRafRef.current = 0;
    }
    pendingMoveRef.current = null;
  }, []);

  const scheduleAnchorSync = useCallback(() => {
    if (anchorSyncRafRef.current) {
      cancelAnimationFrame(anchorSyncRafRef.current);
    }
    anchorSyncRafRef.current = requestAnimationFrame(() => {
      anchorSyncRafRef.current = 0;
      if (!mountedRef.current || !openRef.current || !singleWindowModeRef.current) return;
      if (!isWsLiveRef.current || connectionKindRef.current !== "ws-ios") return;
      if (!isMirrorDocumentVisible()) return;
      const session = wsSessionRef.current;
      if (!session) return;
      const anchor = computeMirrorScreenAnchor(windowRef.current, viewportScreenOffsetRef.current);
      if (anchor) {
        lastSyncedAnchorRef.current = anchor;
        session.send({ type: "syncAnchor", ...anchor });
      }
    });
  }, []);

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

      // Never trigger synchronous DOM layout reads or native window moves mid-gesture or mid-window-drag.
      if (remotePointerDownRef.current || dragSessionRef.current?.moved) {
        return;
      }

      if (
        isWsLiveRef.current &&
        connectionKindRef.current === "ws-ios" &&
        singleWindowModeRef.current &&
        isMirrorDocumentVisible()
      ) {
        const now = Date.now();
        const prevAnchor = lastSyncedAnchorRef.current;
        if (prevAnchor && !options?.forceImmediateCheck && now - lastHoverCalibrateAtRef.current < 240) {
          return;
        }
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
    [],
  );

  const teardownAll = useCallback(
    (options: { notifyEndedToast?: boolean; userInitiated?: boolean; keepNotice?: boolean } = {}) => {
      const { notifyEndedToast = false, userInitiated = false, keepNotice = false } = options;
      connectAttemptIdRef.current += 1;
      if (userInitiated) {
        userDisconnectedRef.current = true;
      }

      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;

      const currentMedia = activeStreamRef.current;
      activeStreamRef.current = null;
      stopMediaStream(currentMedia);

      setLiveTransport("none");
      setActiveStream(null);
      setWsPhase("idle");
      setStreamMeta(null);
      setHasDecodedFrame(false);
      setFrameDims({ width: 0, height: 0 });
      setVideoDims({ width: 0, height: 0 });
      setConnectingTarget(null);
      clearTopBarHoverTimer();
      setTopBarRevealed(false);
      setCollectorOpen(false);
      if (!keepNotice) {
        setInlineNotice(null);
      }
      setAccessibilityPromptNeeded(false);
      setScreenRecPromptNeeded(false);

      resetRemotePointerState();
      lastSyncedAnchorRef.current = null;
      composingRef.current = false;
      if (anchorSyncRafRef.current) {
        cancelAnimationFrame(anchorSyncRafRef.current);
        anchorSyncRafRef.current = 0;
      }

      const bridge = getDesktopIphoneMirrorApi();
      bridge?.disarmCapture();
      if (bridge && (remoteControlActive ?? internalRemote)) {
        void bridge.setRemoteControl(false).catch(() => {});
      }
      if (remoteControlActive ?? internalRemote) {
        commitRemoteState(false);
      }

      if (notifyEndedToast) {
        pulseStatus(t("镜像已断开", "Disconnected"));
        dispatchGlassToast({
          id: "iphone-mirror-disconnected",
          title: t("手机镜像已断开", "Phone Mirror Disconnected"),
          body: t("实时视频流已结束，可随时一键重新连接。", "Live video stream ended. Reconnect anytime."),
          tone: "amber",
        });
      }
    },
    [clearTopBarHoverTimer, commitRemoteState, internalRemote, pulseStatus, remoteControlActive, resetRemotePointerState, t],
  );

  const teardownAllRef = useRef(teardownAll);
  teardownAllRef.current = teardownAll;

  // Connect to unified 60fps loopback WebSocket H.264 stream (iOS ScreenCaptureKit OR Android scrcpy)
  const connectWebSocketStream = useCallback(
    async (
      deviceType: MirrorDeviceType,
      options?: { serial?: string; autoLaunchIos?: boolean; silentAuto?: boolean },
    ) => {
      const attemptId = ++connectAttemptIdRef.current;
      userDisconnectedRef.current = false;
      setInlineNotice(null);
      setAccessibilityPromptNeeded(false);
      setScreenRecPromptNeeded(false);
      setConnectingTarget(options?.serial ?? deviceType);

      if (!isWebCodecsSupported()) {
        setConnectingTarget(null);
        if (!options?.silentAuto) {
          setInlineNotice(
            t(
              "当前浏览器不支持 WebCodecs 硬件解码，请点击下方「浏览器选窗兜底」。",
              "WebCodecs VideoDecoder is unavailable in this browser. Use browser window picker fallback.",
            ),
          );
        }
        return false;
      }

      // Close any existing session before starting the new one
      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      stopMediaStream(activeStreamRef.current);
      activeStreamRef.current = null;
      setActiveStream(null);

      try {
        // For manual iOS connect when iPhone Mirroring window isn't open yet, launch it automatically
        if (deviceType === "ios-continuity" && options?.autoLaunchIos) {
          const bridge = getDesktopIphoneMirrorApi();
          if (bridge) {
            const launched = await bridge.launchMirroringApp("iphone-mirroring");
            if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) return false;
            if (!launched.ok && launched.error) {
              throw new Error(launched.error);
            }
          } else {
            const launched = await launchHostDeviceMirrorApp("iphone-mirroring");
            if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) return false;
            if (launched.status) {
              setEnvStatus((prev) => ({ ...prev, ...launched.status, hostReachable: true }));
            }
            if (!launched.ok && launched.error) {
              throw new Error(launched.error);
            }
          }
        }

        const ticket = await requestDeviceMirrorStreamTicket({
          deviceType,
          serial: options?.serial,
          maxDim: deviceType === "ios-continuity" ? 2160 : 1280,
          fps: 60,
        });
        if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) return false;

        const wsUrl = resolveMirrorWebSocketUrl(ticket);

        const decoder = new PhoneStreamDecoder({
          canvas: canvasRef.current,
          onFrameDimensions: (dims) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            setFrameDims(dims);
          },
          onFirstFrame: (dims) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            setHasDecodedFrame(true);
            setFrameDims(dims);
            setWsPhase("streaming");
          },
          onError: (err) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            pulseStatus(err.message || t("视频解码异常，等待关键帧恢复", "Decoder resyncing…"));
          },
        });
        decoderRef.current = decoder;

        setConnectionKind(deviceType === "android-scrcpy" ? "ws-android" : "ws-ios");
        connectionKindRef.current = deviceType === "android-scrcpy" ? "ws-android" : "ws-ios";
        setLiveTransport("ws");
        isWsLiveRef.current = true;
        setWsPhase("connecting");
        setHasDecodedFrame(false);
        setStreamMeta(null);
        writeStoredPreferredDevice(deviceType);

        let receivedAnyFrameOrMeta = false;
        let singleWindowSyncedOnConnect = false;
        lastSyncedAnchorRef.current = null;

        const applyIosSingleWindowOnConnect = () => {
          if (deviceType !== "ios-continuity") return;
          const activeWs = wsSessionRef.current;
          if (!activeWs) return;

          if (!singleWindowSyncedOnConnect) {
            singleWindowSyncedOnConnect = true;
            if (singleWindowModeRef.current) {
              activeWs.send({ type: "setSingleWindow", enabled: true });
              if (isMirrorDocumentVisible()) {
                const anchor = computeMirrorScreenAnchor(windowRef.current, viewportScreenOffsetRef.current);
                if (anchor) {
                  lastSyncedAnchorRef.current = anchor;
                  activeWs.send({ type: "syncAnchor", ...anchor });
                  void hideNativeMirrorWindow({ parkX: anchor.screenX, parkY: anchor.screenY });
                } else {
                  void hideNativeMirrorWindow();
                  scheduleAnchorSync();
                }
              }
            } else {
              activeWs.send({ type: "setSingleWindow", enabled: false });
            }
          } else if (singleWindowModeRef.current && isMirrorDocumentVisible()) {
            scheduleAnchorSync();
          }
        };

        const session = new PhoneMirrorWsSession(wsUrl, {
          onOpen: () => {
            if (attemptId !== connectAttemptIdRef.current) return;
            setConnectingTarget(null);
          },
          onMeta: (meta) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            receivedAnyFrameOrMeta = true;
            setStreamMeta(meta);
            if (meta.width > 0 && meta.height > 0) {
              setFrameDims({ width: meta.width, height: meta.height });
            }
            setWsPhase("streaming");
            if (meta.remoteControlSupported) {
              commitRemoteState(true);
            } else {
              commitRemoteState(false);
            }
            if (meta.permissions?.accessibility === "denied") {
              setAccessibilityPromptNeeded(true);
            }
            if (meta.permissions?.screenRecording === "denied") {
              setScreenRecPromptNeeded(true);
            }
            applyIosSingleWindowOnConnect();
          },
          onStatus: (statusMsg) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            if (statusMsg.state === "streaming") {
              receivedAnyFrameOrMeta = true;
              setWsPhase("streaming");
              setInlineNotice(null);
              applyIosSingleWindowOnConnect();
            } else if (statusMsg.state === "reconnecting") {
              setWsPhase("reconnecting");
              pulseStatus(statusMsg.message || t("正在重连真机画面…", "Reconnecting stream…"));
            } else if (statusMsg.state === "error") {
              if (statusMsg.errorCode === "accessibility_denied") {
                setAccessibilityPromptNeeded(true);
                pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
                return;
              }
              if (statusMsg.errorCode === "screen_recording_denied") {
                setScreenRecPromptNeeded(true);
              }
              setInlineNotice(statusMsg.message || t("实时镜像引擎返回错误，请重试。", "Mirror stream reported an error."));
              if (!receivedAnyFrameOrMeta) {
                teardownAllRef.current({ notifyEndedToast: false, keepNotice: true });
              }
            } else if (statusMsg.state === "ended") {
              teardownAllRef.current({ notifyEndedToast: receivedAnyFrameOrMeta });
            }
          },
          onControlAck: (ack) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            if (!ack.ok) {
              if (ack.error === "accessibility_denied") {
                setAccessibilityPromptNeeded(true);
                pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
              } else if (ack.error) {
                pulseStatus(ack.error);
              }
            }
          },
          onBinaryFrame: (buffer) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            receivedAnyFrameOrMeta = true;
            if (canvasRef.current) {
              decoder.attachCanvas(canvasRef.current);
            }
            decoder.feedBinaryPacket(buffer);
          },
          onError: (err) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            setInlineNotice(err.message);
          },
          onClose: (closeEvt) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            if (closeEvt.reason && !receivedAnyFrameOrMeta) {
              setInlineNotice(closeEvt.reason);
              teardownAllRef.current({ notifyEndedToast: false, keepNotice: true });
            } else {
              teardownAllRef.current({ notifyEndedToast: receivedAnyFrameOrMeta });
            }
          },
        });

        wsSessionRef.current = session;
        return true;
      } catch (err: unknown) {
        if (attemptId !== connectAttemptIdRef.current) return false;
        setConnectingTarget(null);
        setLiveTransport("none");
        setWsPhase("idle");
        if (!options?.silentAuto) {
          const msg = err instanceof Error ? err.message : String(err ?? "");
          setInlineNotice(msg || t("无法建立 60fps 镜像通道，请重试。", "Could not start 60fps mirror stream."));
        }
        return false;
      }
    },
    [commitRemoteState, pulseStatus, scheduleAnchorSync, t],
  );

  const connectWebSocketStreamRef = useRef(connectWebSocketStream);
  connectWebSocketStreamRef.current = connectWebSocketStream;

  const refreshEnvironment = useCallback(async (signal?: AbortSignal, allowAutoConnect = false) => {
    setProbing(true);
    try {
      const [status, inputs] = await Promise.all([probeMirrorEnvironment(signal), enumerateUsbVideoInputs()]);
      if (signal?.aborted) return;
      setEnvStatus(status);
      setVideoInputs(inputs);
      if (inputs.length > 0) {
        setSelectedVideoDeviceId((prev) => {
          if (prev && inputs.some((item) => item.deviceId === prev)) return prev;
          const preferredIos = inputs.find((item) => item.isLikelyIos);
          return preferredIos?.deviceId ?? inputs[0]!.deviceId;
        });
      }
      if (status.permissions.accessibility === "granted") {
        setAccessibilityPromptNeeded(false);
      }
      if (status.permissions.screenRecording === "granted") {
        setScreenRecPromptNeeded(false);
      }

      // Seamless zero-picker auto-connect when opening the mirror window
      if (
        allowAutoConnect &&
        !autoConnectAttemptedRef.current &&
        !userDisconnectedRef.current &&
        !wsSessionRef.current &&
        !activeStreamRef.current &&
        isWebCodecsSupported()
      ) {
        const preferred = readStoredPreferredDevice();
        const readyAndroid = status.android.scrcpyInstalled
          ? status.android.devices.find((d) => d.state === "device")
          : undefined;
        const iosReady =
          status.iosStreamEngine.screenCaptureKitAvailable && status.iphoneMirroringWindowFound;

        if (preferred === "android-scrcpy" && readyAndroid) {
          autoConnectAttemptedRef.current = true;
          setStandbyTab("android");
          void connectWebSocketStreamRef.current("android-scrcpy", {
            serial: readyAndroid.serial,
            silentAuto: true,
          });
        } else if (iosReady) {
          autoConnectAttemptedRef.current = true;
          setStandbyTab("ios");
          void connectWebSocketStreamRef.current("ios-continuity", {
            autoLaunchIos: false,
            silentAuto: true,
          });
        } else if (readyAndroid && !status.iphoneMirroringRunning) {
          setStandbyTab("android");
        }
      }
    } finally {
      if (!signal?.aborted) setProbing(false);
    }
  }, []);

  // Probe environment & auto-connect whenever the mirror window opens
  useEffect(() => {
    if (!open) {
      autoConnectAttemptedRef.current = false;
      userDisconnectedRef.current = false;
      // Always tear down & advance connectAttemptIdRef even before WS/MediaStream attaches,
      // cancelling any in-flight launch/ticket/picker/USB promises cleanly.
      teardownAllRef.current({ notifyEndedToast: false });
      return;
    }
    const controller = new AbortController();
    void refreshEnvironment(controller.signal, true);
    const onDeviceChange = () => {
      void enumerateUsbVideoInputs().then((inputs) => {
        if (!controller.signal.aborted) setVideoInputs(inputs);
      });
    };
    navigator.mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      controller.abort();
      navigator.mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
    };
  }, [open, refreshEnvironment]);

  // Clean up everything on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      connectAttemptIdRef.current += 1;
      clearTimeout(shutterTimerRef.current);
      clearTimeout(pillTimerRef.current);
      clearTimeout(topBarHoverTimerRef.current);
      if (moveRafRef.current) cancelAnimationFrame(moveRafRef.current);
      if (anchorSyncRafRef.current) cancelAnimationFrame(anchorSyncRafRef.current);
      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      const current = activeStreamRef.current;
      activeStreamRef.current = null;
      stopMediaStream(current);
      const bridge = getDesktopIphoneMirrorApi();
      bridge?.disarmCapture();
      void bridge?.setRemoteControl(false).catch(() => {});
    };
  }, []);

  // Attach fallback MediaStream to `<video>` (depends ONLY on activeStream)
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !activeStream) return;

    try {
      videoEl.srcObject = activeStream;
      videoEl.muted = true;
      const playPromise = videoEl.play?.();
      if (playPromise && typeof playPromise.catch === "function") {
        void playPromise.catch(() => {});
      }
    } catch {
      /* Ignore readonly media stubs in synthetic DOM environments */
    }

    const tracks = activeStream.getTracks();
    const onTrackEnded = () => {
      if (activeStreamRef.current === activeStream) {
        teardownAllRef.current({ notifyEndedToast: true });
      }
    };
    for (const track of tracks) {
      track.addEventListener?.("ended", onTrackEnded);
    }
    return () => {
      for (const track of tracks) {
        track.removeEventListener?.("ended", onTrackEnded);
      }
      if (videoEl.srcObject === activeStream) {
        try {
          videoEl.srcObject = null;
        } catch {
          /* Ignore */
        }
      }
    };
  }, [activeStream]);

  // Track `.os-iphone-live-stage` geometry for accurate crop & remote coordinate mapping
  useEffect(() => {
    if (!open || !isConnected) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const measure = () => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 20 && rect.height > 20) {
        setStageDims((prev) =>
          Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(measure);
      ro.observe(stageEl);
      return () => ro.disconnect();
    }
    return undefined;
  }, [open, isConnected]);

  const attachMediaFallbackStream = useCallback(
    (stream: MediaStream, kind: "wireless-mirror" | "usb-video") => {
      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      stopMediaStream(activeStreamRef.current);
      activeStreamRef.current = stream;
      userDisconnectedRef.current = false;
      setConnectionKind(kind);
      setCropMode(kind === "wireless-mirror" ? "fit" : "full");
      setInlineNotice(null);
      setLiveTransport("media");
      setActiveStream(stream);
      pulseStatus(kind === "wireless-mirror" ? t("已接入实时画面", "Live Stream") : t("USB 实时画面已连接", "USB Live"));
    },
    [pulseStatus, t],
  );

  // Primary iPhone CTA: prefers ScreenCaptureKit WebSocket 60fps stream (zero picker), else Electron/Web fallback
  const handleConnectIphonePrimary = useCallback(() => {
    setInlineNotice(null);
    if (envStatus.iosStreamEngine.screenCaptureKitAvailable && isWebCodecsSupported()) {
      void connectWebSocketStream("ios-continuity", {
        autoLaunchIos: !envStatus.iphoneMirroringWindowFound,
      });
      return;
    }

    const bridge = getDesktopIphoneMirrorApi();
    if (bridge) {
      const attemptId = ++connectAttemptIdRef.current;
      setConnectingTarget("ios-electron");
      void connectElectronWirelessMirror(null)
        .then(({ stream }) => {
          if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) {
            stopMediaStream(stream);
            bridge.disarmCapture();
            return;
          }
          attachMediaFallbackStream(stream, "wireless-mirror");
          void refreshEnvironment();
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || attemptId !== connectAttemptIdRef.current) return;
          const { cancelled, message } = describeMediaError(err, t);
          if (!cancelled && message) setInlineNotice(message);
          void refreshEnvironment();
        })
        .finally(() => {
          if (mountedRef.current && attemptId === connectAttemptIdRef.current) {
            setConnectingTarget(null);
          }
        });
      return;
    }

    // Direct Web user-gesture fallback when ScreenCaptureKit engine is unavailable
    const attemptId = ++connectAttemptIdRef.current;
    setConnectingTarget("web-picker");
    requestWebDisplayMirrorStream()
      .then((stream) => {
        if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) {
          stopMediaStream(stream);
          return;
        }
        attachMediaFallbackStream(stream, "wireless-mirror");
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || attemptId !== connectAttemptIdRef.current) return;
        const { cancelled, message } = describeMediaError(err, t);
        if (!cancelled && message) setInlineNotice(message);
      })
      .finally(() => {
        if (mountedRef.current && attemptId === connectAttemptIdRef.current) {
          setConnectingTarget(null);
        }
      });
  }, [
    attachMediaFallbackStream,
    connectWebSocketStream,
    envStatus.iosStreamEngine.screenCaptureKitAvailable,
    envStatus.iphoneMirroringWindowFound,
    refreshEnvironment,
    t,
  ]);

  // Explicit synchronous browser window picker fallback (always preserves user gesture)
  const handleWebPickerFallback = useCallback(() => {
    setInlineNotice(null);
    const attemptId = ++connectAttemptIdRef.current;
    setConnectingTarget("web-picker");
    requestWebDisplayMirrorStream()
      .then((stream) => {
        if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) {
          stopMediaStream(stream);
          return;
        }
        attachMediaFallbackStream(stream, "wireless-mirror");
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || attemptId !== connectAttemptIdRef.current) return;
        const { cancelled, message } = describeMediaError(err, t);
        if (!cancelled && message) setInlineNotice(message);
      })
      .finally(() => {
        if (mountedRef.current && attemptId === connectAttemptIdRef.current) {
          setConnectingTarget(null);
        }
      });
  }, [attachMediaFallbackStream, t]);

  // Connect Android scrcpy 60fps WebSocket stream
  const handleConnectAndroidDevice = useCallback(
    (serial: string) => {
      void connectWebSocketStream("android-scrcpy", { serial });
    },
    [connectWebSocketStream],
  );

  // Android Wi-Fi ADB Connect form submit
  const handleAndroidWifiSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const target = wifiAddress.trim();
      if (!target) return;
      setWifiConnecting(true);
      setWifiFeedback(null);
      try {
        const res = await connectAndroidWifiDevice(target);
        if (res.status) {
          setEnvStatus((prev) => ({
            ...prev,
            ...res.status,
            iosStreamEngine: res.status?.iosStreamEngine ?? prev.iosStreamEngine,
            android: res.status?.android ?? prev.android,
            hostReachable: true,
          }));
        }
        if (!res.ok) {
          setWifiFeedback({
            tone: "error",
            text: res.error || res.output || t("无线调试连接失败，请核对 IP 与端口。", "ADB Wi-Fi connect failed."),
          });
          return;
        }
        setWifiFeedback({
          tone: "ok",
          text: res.output || t(`已连接 ${target}`, `Connected to ${target}`),
        });
        setWifiAddress("");
        if (!res.status) {
          void refreshEnvironment();
        }
      } catch (err: unknown) {
        setWifiFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : t("连接无线设备失败", "Failed to connect Wi-Fi device"),
        });
      } finally {
        setWifiConnecting(false);
      }
    },
    [refreshEnvironment, t, wifiAddress],
  );

  // Connect USB Wired Video Fallback
  const handleConnectUsb = useCallback(() => {
    setInlineNotice(null);
    const attemptId = ++connectAttemptIdRef.current;
    setConnectingTarget("usb-video");
    connectUsbMirrorStream(selectedVideoDeviceId || undefined)
      .then((stream) => {
        if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) {
          stopMediaStream(stream);
          getDesktopIphoneMirrorApi()?.disarmCapture();
          return;
        }
        attachMediaFallbackStream(stream, "usb-video");
        void enumerateUsbVideoInputs().then((inputs) => {
          if (mountedRef.current) setVideoInputs(inputs);
        });
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || attemptId !== connectAttemptIdRef.current) return;
        const { cancelled, message } = describeMediaError(err, t);
        if (!cancelled && message) setInlineNotice(message);
      })
      .finally(() => {
        if (mountedRef.current && attemptId === connectAttemptIdRef.current) {
          setConnectingTarget(null);
        }
      });
  }, [attachMediaFallbackStream, selectedVideoDeviceId, t]);

  // Open macOS Privacy Settings pane
  const handleOpenPrivacy = useCallback(
    async (pane: "screen-recording" | "accessibility") => {
      try {
        const res = await openHostPrivacySettings(pane);
        if (!res.ok && res.error) {
          setInlineNotice(res.error);
          return;
        }
        pulseStatus(
          pane === "accessibility"
            ? t("已打开辅助功能设置", "Opened Accessibility")
            : t("已打开屏幕录制设置", "Opened Screen Recording"),
        );
      } catch {
        setInlineNotice(
          t(
            "请在 macOS「系统设置 → 隐私与安全性」中开启对应权限。",
            "Open macOS System Settings -> Privacy & Security to grant permission.",
          ),
        );
      }
    },
    [pulseStatus, t],
  );

  // Real F9 Native-Resolution PNG Capture (live <canvas> OR <video> fallback)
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
        ? await captureCanvasFramePng(
            canvasEl!,
            connectionKind === "ws-android" ? "android-mirror" : "iphone-mirror",
          )
        : await captureLiveVideoFramePng(videoEl!, activeCropInsets);

      dispatchGlassToast({
        id: "iphone-mirror-screenshot",
        title: t("已截取真机画面", "Live Frame Captured"),
        body:
          captured.delivery === "clipboard"
            ? t(
                `已将 ${captured.width}×${captured.height} 原生 PNG 真机帧复制到剪贴板`,
                `Copied ${captured.width}×${captured.height} native PNG to clipboard`,
              )
            : t(
                `已导出 ${captured.width}×${captured.height} 原生 PNG 真机画面`,
                `Saved ${captured.width}×${captured.height} native PNG download`,
              ),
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
  }, [activeCropInsets, connectionKind, isConnected, isWsLive, pulseStatus, t]);

  // Real F8 Remote Control Toggle (works in BOTH Web browser WS mode AND Electron!)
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

    // Unified WebSocket 60fps mode: works in BOTH Web browser AND Electron!
    if (isWsLive) {
      if (streamMeta && !streamMeta.remoteControlSupported) {
        pulseStatus(t("当前通道仅支持监看", "View-Only Stream"));
        return;
      }
      const next = !effectiveRemote;
      commitRemoteState(next);
      if (next) {
        requestAnimationFrame(() => {
          imeInputRef.current?.focus({ preventScroll: true });
        });
      }
      pulseStatus(next ? t("F8 反控已开启", "F8 Control On") : t("F8 反控已暂停", "F8 Control Off"));
      return;
    }

    // Fallback MediaStream mode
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
        if (res.error === "accessibility_denied" || envStatus.permissions.accessibility === "denied") {
          setAccessibilityPromptNeeded(true);
        }
        pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
        return;
      }
      setAccessibilityPromptNeeded(false);
      commitRemoteState(res.active);
      if (res.active) {
        requestAnimationFrame(() => {
          imeInputRef.current?.focus({ preventScroll: true });
        });
      }
      pulseStatus(res.active ? t("F8 反控已开启", "F8 Control On") : t("F8 反控已暂停", "F8 Control Off"));
    } catch (err: unknown) {
      pulseStatus(err instanceof Error ? err.message : t("反控状态切换失败", "Remote control error"));
    }
  }, [commitRemoteState, effectiveRemote, envStatus.permissions.accessibility, isConnected, isWsLive, pulseStatus, streamMeta, t]);

  // Global F9 screenshot & F8 remote-toggle shell events
  useEffect(() => {
    if (!open) return;
    const onShot = () => {
      void triggerScreenshot();
    };
    const onRemote = () => {
      void handleToggleRemote();
    };
    window.addEventListener(IPHONE_SCREENSHOT_EVENT, onShot);
    window.addEventListener(IPHONE_TOGGLE_REMOTE_EVENT, onRemote);
    return () => {
      window.removeEventListener(IPHONE_SCREENSHOT_EVENT, onShot);
      window.removeEventListener(IPHONE_TOGGLE_REMOTE_EVENT, onRemote);
    };
  }, [open, triggerScreenshot, handleToggleRemote]);

  // Unified control dispatcher: WebSocket JSON when WS-live, Electron IPC when fallback media-live
  const dispatchControl = useCallback(
    async (event: MirrorControlEvent): Promise<boolean> => {
      if (isWsLive) {
        const session = wsSessionRef.current;
        if (!session) return false;
        let payload: MirrorWsClientMessage;
        if (event.type === "pointerDown") {
          payload = { type: "pointerDown", nx: event.nx, ny: event.ny, button: event.button };
        } else if (event.type === "pointerMove") {
          payload = { type: "pointerMove", nx: event.nx, ny: event.ny, buttons: event.buttons };
        } else if (event.type === "pointerUp") {
          payload = { type: "pointerUp", nx: event.nx, ny: event.ny, button: event.button };
        } else if (event.type === "wheel") {
          payload = { type: "wheel", nx: event.nx, ny: event.ny, deltaX: event.deltaX, deltaY: event.deltaY };
        } else {
          payload = event;
        }
        return session.send(payload);
      }

      const bridge = getDesktopIphoneMirrorApi();
      if (!bridge) return false;
      try {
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
        return false;
      }
    },
    [commitRemoteState, isWsLive, pulseStatus, t],
  );

  // Coordinate mapping for pointer/wheel events on the live canvas or fallback video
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
      return computeNormalizedMirrorPoint(
        clientX,
        clientY,
        rect,
        videoDims.width,
        videoDims.height,
        activeCropInsets,
        cropMode,
      );
    },
    [activeCropInsets, cropMode, frameDims.height, frameDims.width, isWsLive, streamMeta?.height, streamMeta?.width, videoDims.height, videoDims.width],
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
      const label =
        action === "home"
          ? t("返回主屏幕", "Home")
          : action === "back"
            ? t("返回上一级", "Back")
            : action === "switcher"
              ? t("多任务切换", "App Switcher")
              : t("Spotlight 搜索", "Spotlight");
      pulseStatus(label);
    },
    [canControlLive, dispatchControl, effectiveRemote, pulseStatus, t],
  );

  const handleRemotePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      clearTopBarHoverTimer();
      if (topBarRevealed) {
        setTopBarRevealed(false);
      }
      calibrateViewportOffsetFromEvent(event, { forceImmediateCheck: true });
      if (!canControlLive || !effectiveRemote) return;
      event.preventDefault();
      imeInputRef.current?.focus({ preventScroll: true });
      remotePointerDownRef.current = true;
      windowRef.current?.setAttribute("data-touching", "true");
      if (!(isWsLive && connectionKind === "ws-ios" && singleWindowMode)) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* Ignore synthetic pointer capture errors */
        }
      }
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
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
      calibrateViewportOffsetFromEvent,
      canControlLive,
      clearTopBarHoverTimer,
      connectionKind,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      resolveStagePoint,
      singleWindowMode,
      topBarRevealed,
    ],
  );

  const handleRemotePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      calibrateViewportOffsetFromEvent(event);
      if (event.buttons === 0) {
        resetRemotePointerState();
        return;
      }
      if (!canControlLive || !effectiveRemote) return;
      if (!remotePointerDownRef.current || event.buttons <= 0) return;
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      const nextMove = {
        nx,
        ny,
        buttons: event.buttons,
        ...(isWsLive ? {} : { crop: activeCropInsets }),
      };
      if (!moveRafRef.current) {
        // Dispatch the leading frame immediately (0ms wait) and pace intra-frame bursts to display refresh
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
      calibrateViewportOffsetFromEvent,
      canControlLive,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      resetRemotePointerState,
      resolveStagePoint,
    ],
  );

  const handleRemotePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (!canControlLive || !effectiveRemote) {
        resetRemotePointerState();
        calibrateViewportOffsetFromEvent(event);
        return;
      }
      if (!remotePointerDownRef.current) {
        calibrateViewportOffsetFromEvent(event);
        return;
      }
      resetRemotePointerState();
      calibrateViewportOffsetFromEvent(event);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        /* Ignore */
      }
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
      calibrateViewportOffsetFromEvent,
      canControlLive,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      resetRemotePointerState,
      resolveStagePoint,
    ],
  );

  const handleNativeRemoteWheel = useCallback(
    (event: WheelEvent) => {
      calibrateViewportOffsetFromEvent(event);
      if (!canControlLive || !effectiveRemote) return;
      event.preventDefault();
      event.stopPropagation();
      const { deltaX, deltaY } = normalizeMirrorWheelDelta(event.deltaX, event.deltaY, event.deltaMode);
      const { nx, ny } = resolveStagePoint(event.clientX, event.clientY);
      void dispatchControl({
        type: "wheel",
        nx,
        ny,
        deltaX,
        deltaY,
        ...(isWsLive ? {} : { crop: activeCropInsets }),
      });
    },
    [
      activeCropInsets,
      calibrateViewportOffsetFromEvent,
      canControlLive,
      dispatchControl,
      effectiveRemote,
      isWsLive,
      resolveStagePoint,
    ],
  );

  const nativeWheelHandlerRef = useRef(handleNativeRemoteWheel);
  nativeWheelHandlerRef.current = handleNativeRemoteWheel;

  // Non-passive native wheel listener on `.os-iphone-remote-surface` (React 18+ JSX onWheel is passive in Chromium)
  useEffect(() => {
    if (!open || !isConnected || !canControlLive || !effectiveRemote) return;
    const el = remoteSurfaceRef.current;
    if (!el) return;
    const onNativeWheel = (event: WheelEvent) => {
      nativeWheelHandlerRef.current(event);
    };
    el.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onNativeWheel);
    };
  }, [canControlLive, effectiveRemote, isConnected, open]);

  const handleRemoteKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!canControlLive || !effectiveRemote) return;
      if (event.key === "F8") {
        event.preventDefault();
        event.stopPropagation();
        void handleToggleRemote();
        return;
      }
      if (event.key === "F9") {
        event.preventDefault();
        event.stopPropagation();
        void triggerScreenshot();
        return;
      }
      if (
        composingRef.current ||
        event.nativeEvent?.isComposing ||
        event.key === "Process" ||
        event.keyCode === 229
      ) {
        return;
      }
      if (["Meta", "Control", "Alt", "Shift", "CapsLock"].includes(event.key)) return;

      // Apple iPhone Mirroring & Android quick hardware shortcuts
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        if (event.key === "1") {
          event.preventDefault();
          event.stopPropagation();
          void handleDeviceAction("home");
          return;
        }
        if (event.key === "2") {
          event.preventDefault();
          event.stopPropagation();
          void handleDeviceAction("switcher");
          return;
        }
        if (event.key === "3") {
          event.preventDefault();
          event.stopPropagation();
          void handleDeviceAction("spotlight");
          return;
        }
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void handleDeviceAction("back");
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      const printable =
        event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey ? event.key : undefined;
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
    [canControlLive, dispatchControl, effectiveRemote, handleDeviceAction, handleToggleRemote, triggerScreenshot],
  );

  const handleImeCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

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
    [canControlLive, dispatchControl, effectiveRemote],
  );

  const handleImeInput = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (composingRef.current) return;
      const nativeEvt = event.nativeEvent as InputEvent | undefined;
      if (nativeEvt?.isComposing) return;
      const text = event.currentTarget.value;
      if (!text) return;
      event.currentTarget.value = "";
      const prev = lastCommittedTextRef.current;
      if (prev && prev.text === text && Date.now() - prev.at < 80) {
        lastCommittedTextRef.current = null;
        return;
      }
      if (canControlLive && effectiveRemote) {
        void dispatchControl({ type: "text", text });
      }
    },
    [canControlLive, dispatchControl, effectiveRemote],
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

  // Non-passive wheel containment on `.os-iphone-mirror` shell so scrolling over topbar/bezel/paused screen never scrolls underlying BetterMe workspace
  useEffect(() => {
    if (!open) return;
    const shellEl = windowRef.current;
    if (!shellEl) return;
    const onShellWheel = (event: WheelEvent) => {
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      if (
        !target?.closest(
          ".os-phone-collector-wing, .os-iphone-continuity-panel, .os-iphone-android-panel, .os-iphone-usb-panel",
        )
      ) {
        event.preventDefault();
      }
    };
    shellEl.addEventListener("wheel", onShellWheel, { passive: false });
    return () => {
      shellEl.removeEventListener("wheel", onShellWheel);
    };
  }, [open]);

  // Hover-only top overlay reveal tracking (zero layout shift, zero app-header obstruction, hover-intent guarded)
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
      // Never pop open the floating window titlebar while a phone touch/swipe or mouse button is active!
      if (remotePointerDownRef.current || event.buttons !== 0) {
        clearTopBarHoverTimer();
        return;
      }
      const el = windowRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const localY = event.clientY - rect.top;
      if (!topBarRevealed && localY <= 30) {
        clearTopBarHoverTimer();
        setTopBarRevealed(true);
      } else if (topBarRevealed && localY > 74) {
        clearTopBarHoverTimer();
        setTopBarRevealed(false);
      }
    },
    [calibrateViewportOffsetFromEvent, clearTopBarHoverTimer, dragging, isConnected, topBarRevealed],
  );

  const handleShellPointerLeave = useCallback(() => {
    clearTopBarHoverTimer();
    if (!dragging) {
      setTopBarRevealed(false);
    }
  }, [clearTopBarHoverTimer, dragging]);

  // Reset remote pointer state immediately on window blur, global pointer end, or tab hide
  useEffect(() => {
    if (!open || !isConnected) return;
    const handleWindowBlurOrPointerEnd = () => {
      resetRemotePointerState();
    };
    const handleVisibilityChange = () => {
      if (!isMirrorDocumentVisible()) {
        resetRemotePointerState();
      } else if (isWsLiveRef.current && connectionKindRef.current === "ws-ios" && singleWindowModeRef.current) {
        scheduleAnchorSync();
      }
    };
    window.addEventListener("blur", handleWindowBlurOrPointerEnd);
    window.addEventListener("pointerup", handleWindowBlurOrPointerEnd);
    window.addEventListener("pointercancel", handleWindowBlurOrPointerEnd);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("blur", handleWindowBlurOrPointerEnd);
      window.removeEventListener("pointerup", handleWindowBlurOrPointerEnd);
      window.removeEventListener("pointercancel", handleWindowBlurOrPointerEnd);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isConnected, open, resetRemotePointerState, scheduleAnchorSync]);

  // Window Topbar Dragging (Zero-React-render direct GPU CSS variable updates during 120Hz drag)
  const handleTopbarPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      clearTopBarHoverTimer();
      if (event.button !== 0) return;
      if ((event.target as HTMLElement | null)?.closest("button")) return;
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
    [clearTopBarHoverTimer, userOffset],
  );

  const handleTopbarPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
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
      // Update liveOffsetRef BEFORE setDragging(true) so React's single drag-start re-render preserves exact --mirror-dx/--mirror-dy!
      liveOffsetRef.current = { dx: nextDx, dy: nextDy };
      el?.setAttribute("data-dragging", "true");
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Ignore */
      }
    } else {
      liveOffsetRef.current = { dx: nextDx, dy: nextDy };
    }
    event.preventDefault();
    if (el) {
      el.style.setProperty("--mirror-dx", `${nextDx}px`);
      el.style.setProperty("--mirror-dy", `${nextDy}px`);
      el.setAttribute("data-user-placed", "true");
    }
  }, []);

  const handleTopbarPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      event.stopPropagation();
      const session = dragSessionRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      dragSessionRef.current = null;
      const el = windowRef.current;
      el?.removeAttribute("data-dragging");
      if (session.moved) {
        try {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        } catch {
          /* Ignore */
        }
        if (liveOffsetRef.current) {
          setUserOffset(liveOffsetRef.current);
        }
        calibrateViewportOffsetFromEvent(event, { forceImmediateCheck: true });
        scheduleAnchorSync();
      } else {
        calibrateViewportOffsetFromEvent(event);
      }
      setDragging(false);
    },
    [calibrateViewportOffsetFromEvent, scheduleAnchorSync],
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
  }, [scheduleAnchorSync]);

  // Keep hidden native window aligned if browser window resizes while streaming in single-window mode
  useEffect(() => {
    if (!open || !isWsLive || connectionKind !== "ws-ios" || !singleWindowMode) return;
    const onResize = () => {
      scheduleAnchorSync();
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
    };
  }, [connectionKind, isWsLive, open, scheduleAnchorSync, singleWindowMode]);

  const handleToggleSingleWindow = useCallback(async () => {
    if (!isWsLive || connectionKind !== "ws-ios") return;
    const next = !singleWindowModeRef.current;
    singleWindowModeRef.current = next;
    setSingleWindowMode(next);
    writeStoredSingleWindowMode(next);

    const session = wsSessionRef.current;
    if (next) {
      session?.send({ type: "setSingleWindow", enabled: true });
      const anchor = computeMirrorScreenAnchor(windowRef.current, viewportScreenOffsetRef.current);
      if (anchor) {
        lastSyncedAnchorRef.current = anchor;
        session?.send({ type: "syncAnchor", ...anchor });
      }
      pulseStatus(
        t(
          "单窗模式已开启（仅保留当前镜像）",
          "Single-window mode on (only this mirror visible)",
        ),
      );
      await hideNativeMirrorWindow(
        anchor ? { parkX: anchor.screenX, parkY: anchor.screenY } : undefined,
      );
    } else {
      session?.send({ type: "setSingleWindow", enabled: false });
      pulseStatus(
        t(
          "已恢复显示系统原生镜像窗口",
          "Restored native iPhone Mirroring window",
        ),
      );
      await showNativeMirrorWindow();
    }
  }, [connectionKind, isWsLive, pulseStatus, t]);

  const cycleScalePreset = useCallback(() => {
    setScalePreset((prev) => {
      const next = SCALE_ORDER[(SCALE_ORDER.indexOf(prev) + 1) % SCALE_ORDER.length]!;
      writeStoredScalePreset(next);
      const label =
        next === "compact"
          ? t("尺寸：小 (0.86x)", "Size: Compact (0.86x)")
          : next === "standard"
            ? t("尺寸：标准 (1x)", "Size: Standard (1x)")
            : t("尺寸：大 (1.15x)", "Size: Large (1.15x)");
      pulseStatus(label);
      return next;
    });
    scheduleAnchorSync();
  }, [pulseStatus, scheduleAnchorSync, t]);

  if (!open) return null;

  const headerTitle = (() => {
    if (isWsLive) {
      if (connectionKind === "ws-android") {
        const model = streamMeta?.deviceName?.trim();
        return model ? `Android · ${model}` : "Android 镜像";
      }
      return streamMeta?.deviceName?.trim() || t("iPhone 镜像", "iPhone Mirroring");
    }
    if (isMediaLive) {
      return connectionKind === "usb-video"
        ? t("USB 实时画面", "USB Live")
        : t("iPhone 镜像", "iPhone Mirroring");
    }
    if (standbyTab === "android") return t("Android 镜像", "Android Mirror");
    if (standbyTab === "usb") return t("USB 画面", "USB Video");
    return t("iPhone 镜像", "iPhone Mirroring");
  })();

  const iosStatusLine = (() => {
    if (connectingTarget === "ios-continuity" || connectingTarget === "ios-electron") {
      return t("正在建立 60fps 硬件解码通道…", "Connecting 60fps hardware stream…");
    }
    if (envStatus.iphoneMirroringWindowFound) {
      return t("系统「iPhone 镜像」运行中", "macOS iPhone Mirroring Ready");
    }
    if (envStatus.iphoneMirroringRunning) {
      return t("系统「iPhone 镜像」运行中 · 点击连接", "iPhone Mirroring Running · Connect");
    }
    if (envStatus.iphoneMirroringAppInstalled) {
      return t("点击一键唤起并连接", "Click to launch & mirror");
    }
    if (!isMac) {
      return t("无线 Continuity 需 macOS，可切换 Android 或 USB", "Continuity requires macOS; try Android or USB");
    }
    if (probing) {
      return t("正在检测本机镜像状态…", "Checking device status…");
    }
    return t("点击一键唤起并连接", "Click to connect iPhone Mirroring");
  })();

  const screenRecDenied = envStatus.permissions.screenRecording === "denied" || screenRecPromptNeeded;
  const axDenied = envStatus.permissions.accessibility === "denied" || accessibilityPromptNeeded;
  const scaleTag = scalePreset === "compact" ? t("小", "S") : scalePreset === "large" ? t("大", "L") : t("标", "M");

  const effectiveOffset = liveOffsetRef.current ?? userOffset;
  const shellStyle: CSSProperties = {
    "--mirror-width": `${mirrorBoxDims.width}px`,
    "--mirror-height": `${mirrorBoxDims.height}px`,
    ...(effectiveOffset
      ? {
          "--mirror-dx": `${effectiveOffset.dx}px`,
          "--mirror-dy": `${effectiveOffset.dy}px`,
        }
      : {}),
  } as CSSProperties;

  return (
    <section
      ref={windowRef}
      className="os-iphone-mirror no-print"
      data-dragging={dragging ? "true" : undefined}
      data-user-placed={effectiveOffset ? "true" : undefined}
      data-connected={isConnected ? "true" : undefined}
      data-live-source={liveSource}
      data-remote-active={effectiveRemote && canControlLive ? "true" : undefined}
      data-scale={scalePreset}
      data-landscape={mirrorBoxDims.landscape ? "true" : undefined}
      data-genie-cloaked={genieCloaked && !reduceMotion ? "true" : undefined}
      data-reduced-motion={Boolean(reduceMotion)}
      aria-label={t("iPhone 与 Android 手机镜像窗口", "iPhone & Android Phone Mirror Window")}
      style={shellStyle}
      onPointerDown={handleShellPointerDown}
      onPointerMove={handleShellPointerMove}
      onPointerLeave={handleShellPointerLeave}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {isConnected && collectorOpen && (
        <PhoneUseCollectorDrawer
          open={collectorOpen}
          anchorRef={windowRef}
          anchorLayoutKey={`${scalePreset}-${userOffset?.dx ?? 0}-${userOffset?.dy ?? 0}`}
          onDragPointerDown={handleTopbarPointerDown}
          onDragPointerMove={handleTopbarPointerMove}
          onDragPointerUp={handleTopbarPointerUp}
          onResetPosition={resetMirrorPosition}
          onClose={() => setCollectorOpen(false)}
          onNavigate={onNavigate}
        />
      )}

      {/* External Auto-Fading Status / Permission Pill (floats OUTSIDE bottom rim, never occludes screen or clips under menubar) */}
      {(statusPill || (isConnected && (accessibilityPromptNeeded || screenRecPromptNeeded))) && (
        <div className="os-iphone-status-pill" role="status" aria-live="polite">
          <span>
            {statusPill ||
              (screenRecPromptNeeded
                ? t("请先授权屏幕录制权限", "Grant Screen Recording")
                : t("请先授权辅助功能", "Grant Accessibility"))}
          </span>
          {isConnected && accessibilityPromptNeeded && (
            <button
              type="button"
              className="os-iphone-pill-action"
              onClick={() => void handleOpenPrivacy("accessibility")}
            >
              {t("授权辅助功能", "Grant")}
            </button>
          )}
          {isConnected && screenRecPromptNeeded && (
            <button
              type="button"
              className="os-iphone-pill-action"
              onClick={() => void handleOpenPrivacy("screen-recording")}
            >
              {t("授权录屏", "Grant")}
            </button>
          )}
        </div>
      )}

      <div
        className="os-iphone-screen"
        data-live={isConnected ? "true" : undefined}
        data-remote={effectiveRemote && canControlLive ? "true" : undefined}
      >
        {shutterFlash && <div className="os-iphone-shutter-flash" aria-hidden="true" />}

        {/* Hover-Only Floating Apple Titlebar Overlay (pinned gently on standby, pure edge-to-edge while streaming) */}
        <div
          className="os-iphone-top-zone"
          data-pinned={!isConnected || dragging ? "true" : undefined}
          data-revealed={topBarRevealed ? "true" : undefined}
          onPointerDown={handleTopbarPointerDown}
          onPointerMove={handleTopbarPointerMove}
          onPointerUp={handleTopbarPointerUp}
          onPointerCancel={handleTopbarPointerUp}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement | null)?.closest("button")) return;
            resetMirrorPosition();
          }}
        >
          <header className="os-iphone-topbar">
            <div className="os-iphone-topbar-row">
              <div className="os-iphone-traffic">
                <button
                  type="button"
                  className="is-close"
                  aria-label={t("关闭 iPhone 镜像", "Close iPhone Mirror")}
                  onClick={() => {
                    teardownAll({ userInitiated: true });
                    onClose();
                  }}
                />
                <button
                  type="button"
                  className="is-minimize"
                  aria-label={t("最小化 iPhone 镜像", "Minimize iPhone Mirror")}
                  onClick={(event) => {
                    const el = windowRef.current;
                    const rect = el?.getBoundingClientRect();
                    if (rect && onMinimize) onMinimize(rect, { element: el, shiftKey: event.shiftKey });
                    else onClose();
                  }}
                />
                <button
                  type="button"
                  className="is-snap"
                  aria-label={t("复位 iPhone 镜像窗口位置", "Reset iPhone Mirror position")}
                  onClick={resetMirrorPosition}
                />
              </div>

              <span className="os-iphone-title">{headerTitle}</span>

              <div className="os-iphone-topbar-end">
                {isConnected ? (
                  <button
                    type="button"
                    className="os-iphone-mini-btn is-danger"
                    aria-label={t("断开镜像连接", "Disconnect mirror")}
                    title={t("断开连接", "Disconnect")}
                    onClick={() => teardownAll({ userInitiated: true })}
                  >
                    <PowerOff size={11} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="os-iphone-mini-btn"
                    aria-label={t("刷新设备状态", "Refresh device status")}
                    title={t("刷新状态", "Refresh")}
                    disabled={probing}
                    onClick={() => void refreshEnvironment(undefined, false)}
                  >
                    <RefreshCw size={11} className={probing ? "is-spinning" : undefined} />
                  </button>
                )}
              </div>
            </div>

            {isConnected && (
              <div className="os-iphone-topbar-actions" role="toolbar" aria-label={t("镜像快捷操作", "Mirror quick actions")}>
                <button
                  type="button"
                  className="os-iphone-tool-btn"
                  aria-label={t("返回主屏幕", "Home screen")}
                  title={t("主屏 (⌘1)", "Home (⌘1)")}
                  onClick={() => void handleDeviceAction("home")}
                >
                  <Home size={11.5} />
                </button>
                <button
                  type="button"
                  className="os-iphone-tool-btn"
                  aria-label={t("返回上一级", "Back")}
                  title={t("返回 (Esc)", "Back (Esc)")}
                  onClick={() => void handleDeviceAction("back")}
                >
                  <ArrowLeft size={11.5} />
                </button>
                <button
                  type="button"
                  className="os-iphone-tool-btn"
                  aria-label={t("多任务切换", "App switcher")}
                  title={t("多任务 (⌘2)", "App Switcher (⌘2)")}
                  onClick={() => void handleDeviceAction("switcher")}
                >
                  <Layers size={11.5} />
                </button>
                <button
                  type="button"
                  className="os-iphone-tool-btn"
                  aria-pressed={effectiveRemote && canControlLive}
                  aria-label={t("切换 F8 框内反控", "Toggle F8 remote control")}
                  title={t("F8 键鼠反控", "F8 Remote Control")}
                  onClick={() => void handleToggleRemote()}
                >
                  <MousePointerClick size={11.5} />
                </button>
                <button
                  type="button"
                  className="os-iphone-tool-btn"
                  aria-label={t("截取真机画面 (F9)", "Capture frame (F9)")}
                  title={t("F9 截屏", "F9 Screenshot")}
                  onClick={() => void triggerScreenshot()}
                >
                  <Camera size={11.5} />
                </button>
                <button
                  type="button"
                  className="os-iphone-tool-btn is-pill is-collector"
                  aria-pressed={collectorOpen}
                  aria-label={t("采集", "Collect jobs")}
                  title={t("视觉岗位采集 · phone-use", "Visual Job Collector · phone-use")}
                  onClick={() => setCollectorOpen((prev) => !prev)}
                >
                  <ScanSearch size={11} />
                  <span>{t("采集", "Collect")}</span>
                </button>
                {isMediaLive && connectionKind === "wireless-mirror" && (
                  <button
                    type="button"
                    className="os-iphone-tool-btn"
                    aria-pressed={cropMode === "fit"}
                    aria-label={
                      cropMode === "fit"
                        ? t("切换为完整原始窗口", "Switch to full view")
                        : t("切换为贴合裁切", "Switch to fit crop")
                    }
                    title={cropMode === "fit" ? t("贴合裁切", "Fit crop") : t("完整窗口", "Full window")}
                    onClick={() => {
                      const nextMode: MirrorCropMode = cropMode === "fit" ? "full" : "fit";
                      setCropMode(nextMode);
                      pulseStatus(nextMode === "fit" ? t("已贴合画面", "Edge Fit") : t("完整窗口", "Full View"));
                    }}
                  >
                    {cropMode === "fit" ? <Crop size={11.5} /> : <Maximize2 size={11.5} />}
                  </button>
                )}
                {isWsLive && connectionKind === "ws-ios" && (
                  <button
                    type="button"
                    className="os-iphone-tool-btn is-pill"
                    aria-pressed={singleWindowMode}
                    aria-label={t("单窗", "Single window")}
                    title={
                      singleWindowMode
                        ? t(
                            "单窗模式已开启：系统原生窗口已藏于后方（点击恢复显示原生窗口）",
                            "Single-window mode on: native window hidden behind (click to restore)",
                          )
                        : t(
                            "将系统原生 iPhone 镜像退到后方，屏幕只保留这一台",
                            "Move native iPhone Mirroring behind so only this mirror stays visible",
                          )
                    }
                    onClick={() => void handleToggleSingleWindow()}
                  >
                    <span>{t("单窗", "1W")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="os-iphone-tool-btn is-scale"
                  aria-label={t("切换窗口尺寸", "Cycle window size")}
                  title={t("切换窗口尺寸 (小 / 标准 / 大)", "Cycle size (Compact / Standard / Large)")}
                  onClick={cycleScalePreset}
                >
                  <span>{scaleTag}</span>
                </button>
              </div>
            )}
          </header>
        </div>

        {!isConnected ? (
          /* STANDBY: Minimal Apple Continuity OLED Screen */
          <div className="os-iphone-standby">
            <div className="os-iphone-segmented" role="tablist" aria-label={t("镜像模式切换", "Mirror mode")}>
              <button
                type="button"
                role="tab"
                className="os-iphone-seg-btn"
                aria-selected={standbyTab === "ios"}
                onClick={() => {
                  setStandbyTab("ios");
                  setInlineNotice(null);
                }}
              >
                iPhone
              </button>
              <button
                type="button"
                role="tab"
                className="os-iphone-seg-btn"
                aria-selected={standbyTab === "android"}
                onClick={() => {
                  setStandbyTab("android");
                  setInlineNotice(null);
                }}
              >
                Android
                {envStatus.android.devices.some((d) => d.state === "device") && (
                  <span className="os-iphone-seg-dot" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                role="tab"
                className="os-iphone-seg-btn"
                aria-selected={standbyTab === "usb"}
                onClick={() => {
                  setStandbyTab("usb");
                  setInlineNotice(null);
                }}
              >
                USB
              </button>
            </div>

            {inlineNotice && (
              <div className="os-iphone-inline-alert" role="status">
                <ShieldAlert size={12} />
                <span>{inlineNotice}</span>
              </div>
            )}

            {standbyTab === "ios" && (
              <div className="os-iphone-continuity-panel" role="tabpanel" aria-label="iPhone Continuity">
                <div className="os-iphone-hero">
                  <div
                    className={`os-iphone-outline-glow${connectingTarget ? " is-pulsing" : ""}`}
                    aria-hidden="true"
                  >
                    <svg width="64" height="122" viewBox="0 0 64 122" fill="none">
                      <rect
                        x="2"
                        y="2"
                        width="60"
                        height="118"
                        rx="14"
                        stroke="url(#ios-outline-grad)"
                        strokeWidth="1.6"
                      />
                      <rect
                        x="23"
                        y="9.5"
                        width="18"
                        height="4.5"
                        rx="2.25"
                        fill="rgba(255,255,255,0.22)"
                      />
                      <rect
                        x="22"
                        y="112"
                        width="20"
                        height="2.2"
                        rx="1.1"
                        fill="rgba(255,255,255,0.28)"
                      />
                      <defs>
                        <linearGradient id="ios-outline-grad" x1="32" y1="2" x2="32" y2="120" gradientUnits="userSpaceOnUse">
                          <stop stopColor="rgba(125,211,252,0.85)" />
                          <stop offset="0.55" stopColor="rgba(148,163,184,0.34)" />
                          <stop offset="1" stopColor="rgba(10,132,255,0.52)" />
                        </linearGradient>
                      </defs>
                    </svg>
                  </div>

                  <h3 className="os-iphone-hero-title">{t("iPhone 镜像", "iPhone Mirroring")}</h3>
                  <p className="os-iphone-hero-status" data-ready={envStatus.iphoneMirroringWindowFound ? "true" : undefined}>
                    {envStatus.iphoneMirroringWindowFound && <span className="os-iphone-ready-dot" aria-hidden="true" />}
                    <span>{iosStatusLine}</span>
                  </p>
                </div>

                <div className="os-iphone-hero-actions">
                  <button
                    type="button"
                    className="os-iphone-cta-apple"
                    disabled={connectingTarget !== null}
                    onClick={handleConnectIphonePrimary}
                  >
                    {connectingTarget === "ios-continuity" || connectingTarget === "ios-electron" ? (
                      <Loader2 size={14} className="is-spinning" />
                    ) : (
                      <Smartphone size={14} />
                    )}
                    <span>
                      {connectingTarget === "ios-continuity" || connectingTarget === "ios-electron"
                        ? t("正在连接…", "Connecting…")
                        : t("连接 iPhone 镜像", "Connect iPhone Mirroring")}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="os-iphone-link-btn"
                    disabled={connectingTarget !== null}
                    onClick={handleWebPickerFallback}
                  >
                    {t("浏览器选窗兜底", "Browser Window Picker Fallback")}
                  </button>
                </div>

                {(screenRecDenied || axDenied) && (
                  <div className="os-iphone-perm-pills" role="group" aria-label={t("系统权限授权", "System permissions")}>
                    {screenRecDenied && (
                      <button
                        type="button"
                        className="os-iphone-perm-pill"
                        aria-label={t("前往授权屏幕录制", "Grant Screen Recording")}
                        onClick={() => void handleOpenPrivacy("screen-recording")}
                      >
                        <ShieldAlert size={11} />
                        <span>{t("屏幕录制", "Screen Recording")}</span>
                      </button>
                    )}
                    {axDenied && (
                      <button
                        type="button"
                        className="os-iphone-perm-pill"
                        aria-label={t("前往授权辅助功能", "Grant Accessibility")}
                        onClick={() => void handleOpenPrivacy("accessibility")}
                      >
                        <ShieldAlert size={11} />
                        <span>{t("辅助功能", "Accessibility")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {standbyTab === "android" && (
              <div className="os-iphone-android-panel" role="tabpanel" aria-label="Android Mirror">
                <div className="os-iphone-panel-head">
                  <div>
                    <h3>{t("Android 设备", "Android Devices")}</h3>
                    <p>
                      {envStatus.android.scrcpyVersion
                        ? `scrcpy ${envStatus.android.scrcpyVersion} · 60fps`
                        : t("USB / 无线调试 60fps 直连", "USB / Wi-Fi 60fps stream")}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="os-iphone-icon-btn"
                    aria-label={t("刷新 Android 设备", "Refresh Android devices")}
                    disabled={probing}
                    onClick={() => void refreshEnvironment(undefined, false)}
                  >
                    <RefreshCw size={12} className={probing ? "is-spinning" : undefined} />
                  </button>
                </div>

                {envStatus.android.devices.length > 0 ? (
                  <ul className="os-iphone-device-list">
                    {envStatus.android.devices.map((dev) => {
                      const ready = dev.state === "device" && envStatus.android.scrcpyInstalled;
                      const displayName = dev.model || dev.product || dev.serial;
                      return (
                        <li key={dev.serial} className="os-iphone-device-item">
                          <div className="os-iphone-device-meta">
                            <span className="os-iphone-device-name">{displayName}</span>
                            <span className="os-iphone-device-sub">
                              <span className="os-iphone-transport-tag">
                                {dev.transport === "wifi" ? "Wi-Fi" : "USB"}
                              </span>
                              <span>{dev.serial}</span>
                            </span>
                          </div>
                          {ready ? (
                            <button
                              type="button"
                              className="os-iphone-device-connect"
                              disabled={connectingTarget !== null}
                              onClick={() => handleConnectAndroidDevice(dev.serial)}
                            >
                              {connectingTarget === dev.serial ? (
                                <Loader2 size={12} className="is-spinning" />
                              ) : null}
                              <span>{t("连接 60fps 镜像", "Connect 60fps")}</span>
                            </button>
                          ) : (
                            <span className="os-iphone-device-state" data-state={dev.state}>
                              {dev.state === "unauthorized"
                                ? t("请在手机确认允许 USB 调试", "Authorize USB debugging on phone")
                                : !envStatus.android.scrcpyInstalled
                                  ? t("缺少 scrcpy", "scrcpy missing")
                                  : dev.state}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="os-iphone-empty-card">
                    <Smartphone size={20} className="os-iphone-empty-icon" />
                    {!envStatus.android.adbInstalled || !envStatus.android.scrcpyInstalled ? (
                      <p>
                        {t(
                          `未检测到 ${[!envStatus.android.adbInstalled && "adb", !envStatus.android.scrcpyInstalled && "scrcpy"].filter(Boolean).join(" / ")}，请先安装 Android 调试工具（如 brew install android-platform-tools scrcpy）。`,
                          `Missing ${[!envStatus.android.adbInstalled && "adb", !envStatus.android.scrcpyInstalled && "scrcpy"].filter(Boolean).join(" / ")}. Install android-platform-tools and scrcpy first.`,
                        )}
                      </p>
                    ) : (
                      <p>
                        {t(
                          "连接 USB 数据线并开启开发者「USB 调试」，或在下方通过局域网无线调试直连。",
                          "Plug in via USB with USB Debugging enabled, or connect over Wi-Fi below.",
                        )}
                      </p>
                    )}
                  </div>
                )}

                <div className="os-iphone-wifi-drawer">
                  <button
                    type="button"
                    className="os-iphone-wifi-toggle"
                    aria-expanded={wifiExpanded}
                    onClick={() => setWifiExpanded((prev) => !prev)}
                  >
                    <span className="os-iphone-wifi-toggle-label">
                      <Wifi size={12} />
                      <span>{t("Wi-Fi 无线调试 (IP:端口)", "Wi-Fi Debugging (IP:Port)")}</span>
                    </span>
                    {wifiExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>

                  {wifiExpanded && (
                    <form className="os-iphone-wifi-form" onSubmit={(e) => void handleAndroidWifiSubmit(e)}>
                      <input
                        type="text"
                        className="os-iphone-wifi-input"
                        aria-label={t("Android Wi-Fi 调试地址", "Android Wi-Fi address")}
                        placeholder="192.168.1.88:5555"
                        value={wifiAddress}
                        onChange={(e) => setWifiAddress(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="os-iphone-wifi-submit"
                        disabled={wifiConnecting || !wifiAddress.trim()}
                      >
                        {wifiConnecting ? <Loader2 size={12} className="is-spinning" /> : t("连接", "Connect")}
                      </button>
                      {wifiFeedback && (
                        <p className={`os-iphone-wifi-feedback is-${wifiFeedback.tone}`} role="status">
                          {wifiFeedback.text}
                        </p>
                      )}
                    </form>
                  )}
                </div>
              </div>
            )}

            {standbyTab === "usb" && (
              <div className="os-iphone-usb-panel" role="tabpanel" aria-label="USB Video Fallback">
                <div className="os-iphone-panel-head">
                  <div>
                    <h3>{t("USB 有线视频输入", "USB Video Input")}</h3>
                    <p>{t("适用于有线接入的 iPhone / 采集卡画面", "Wired iPhone or UVC capture fallback")}</p>
                  </div>
                  <button
                    type="button"
                    className="os-iphone-icon-btn"
                    aria-label={t("刷新 USB 视频设备", "Refresh USB video devices")}
                    disabled={probing}
                    onClick={() => void refreshEnvironment(undefined, false)}
                  >
                    <RefreshCw size={12} className={probing ? "is-spinning" : undefined} />
                  </button>
                </div>

                {envStatus.usbIosDevices.length > 0 && (
                  <div className="os-iphone-usb-chips">
                    {envStatus.usbIosDevices.map((dev, idx) => (
                      <span key={`${dev.name}-${dev.serialSuffix ?? idx}`} className="os-iphone-usb-chip">
                        {dev.name}
                        {dev.serialSuffix ? ` ···${dev.serialSuffix}` : ""}
                      </span>
                    ))}
                  </div>
                )}

                <div className="os-iphone-select-row">
                  <select
                    className="os-iphone-device-select"
                    aria-label={t("选择 USB 视频输入设备", "Select USB video input device")}
                    value={selectedVideoDeviceId}
                    onChange={(e) => setSelectedVideoDeviceId(e.target.value)}
                  >
                    {videoInputs.length === 0 ? (
                      <option value="">{t("默认视频输入（授权后显示设备名）", "Default video input")}</option>
                    ) : (
                      videoInputs.map((dev) => (
                        <option key={dev.deviceId} value={dev.deviceId}>
                          {dev.isLikelyIos ? `★ ${dev.label}` : dev.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <button
                  type="button"
                  className="os-iphone-cta-apple"
                  disabled={connectingTarget !== null}
                  onClick={handleConnectUsb}
                >
                  {connectingTarget === "usb-video" ? (
                    <Loader2 size={14} className="is-spinning" />
                  ) : (
                    <Usb size={14} />
                  )}
                  <span>
                    {connectingTarget === "usb-video"
                      ? t("正在接入 USB 画面…", "Connecting USB…")
                      : t("连接 USB 画面", "Connect USB Video")}
                  </span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* LIVE STAGE: 100% Bare-Screen Edge-to-Edge Real Phone Pixels */
          <div ref={stageRef} className="os-iphone-live-stage" data-transport={liveTransport}>
            {isWsLive ? (
              <>
                <canvas
                  ref={handleCanvasRef}
                  className="os-iphone-canvas"
                  aria-label={t("手机 60fps 实时解码画面", "Live 60fps phone mirror canvas")}
                />
                {(!hasDecodedFrame || wsPhase === "connecting" || wsPhase === "reconnecting") && (
                  <div className="os-iphone-stream-loading" role="status">
                    <Loader2 size={18} className="is-spinning" />
                    <span>
                      {wsPhase === "reconnecting"
                        ? t("正在重连真机画面…", "Reconnecting…")
                        : t("正在解码 60fps 真机画面…", "Decoding 60fps stream…")}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <video
                ref={videoRef}
                className="os-iphone-video"
                autoPlay
                playsInline
                muted
                data-crop={cropMode}
                onLoadedMetadata={(event) => {
                  const vw = event.currentTarget.videoWidth;
                  const vh = event.currentTarget.videoHeight;
                  if (vw > 0 && vh > 0) setVideoDims({ width: vw, height: vh });
                }}
                onResize={(event) => {
                  const vw = event.currentTarget.videoWidth;
                  const vh = event.currentTarget.videoHeight;
                  if (vw > 0 && vh > 0) setVideoDims({ width: vw, height: vh });
                }}
                style={{
                  left: `${videoLayout.videoLeft.toFixed(1)}px`,
                  top: `${videoLayout.videoTop.toFixed(1)}px`,
                  width: `${videoLayout.videoWidth.toFixed(1)}px`,
                  height: `${videoLayout.videoHeight.toFixed(1)}px`,
                }}
              />
            )}

            {/* Live Direct Manipulation Touch / Swipe / Wheel / Keyboard / Chinese IME Surface */}
            {canControlLive && effectiveRemote && (
              <>
                <div
                  ref={remoteSurfaceRef}
                  tabIndex={0}
                  role="application"
                  aria-label={t("手机框内键鼠与触控反控画布", "Phone remote control touch surface")}
                  className="os-iphone-remote-surface"
                  onPointerDown={handleRemotePointerDown}
                  onPointerMove={handleRemotePointerMove}
                  onPointerUp={handleRemotePointerUp}
                  onPointerCancel={handleRemotePointerUp}
                  onLostPointerCapture={resetRemotePointerState}
                  onKeyDown={handleRemoteKeyDown}
                  onContextMenu={(e) => e.preventDefault()}
                />
                <input
                  ref={imeInputRef}
                  type="text"
                  className="os-iphone-ime-input"
                  aria-label={t("手机键盘与中文输入法捕获", "Phone keyboard and Chinese IME input")}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  onCompositionStart={handleImeCompositionStart}
                  onCompositionEnd={handleImeCompositionEnd}
                  onChange={handleImeInput}
                  onPaste={handleImePaste}
                  onKeyDown={handleRemoteKeyDown}
                />
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
