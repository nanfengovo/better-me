import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import { subscribeIdentityChange } from "../../lib/identity";
import {
  PhoneMirrorWsSession,
  createFallbackMirrorStatus,
  getDesktopIphoneMirrorApi,
  hideNativeMirrorWindow,
  launchHostDeviceMirrorApp,
  probeMirrorEnvironment,
  requestDeviceMirrorStreamTicket,
  resolveMirrorWebSocketUrl,
  type MirrorConnectionKind,
  type MirrorCropMode,
  type MirrorDeviceType,
  type MirrorStreamMetaMessage,
  type UnifiedMirrorEnvironmentStatus,
} from "../../services/iphone-mirror-client";
import { PhoneStreamDecoder, isWebCodecsSupported } from "../../services/phone-stream-decoder";
import { formatPhoneUseErrorMessage } from "../../services/phone-use-client";
import { dispatchGlassToast } from "./DesktopToastStack";
import { useMirrorDeviceConnectors } from "./IPhoneMirrorWindow-device-connectors";
import {
  computeMirrorScreenAnchor,
  isMirrorDocumentVisible,
  readStoredPreferredDevice,
  readStoredScalePreset,
  stopMediaStream,
  writeStoredPreferredDevice,
  type LiveTransport,
  type MirrorScalePreset,
  type MirrorScreenAnchor,
  type StandbyTab,
  type ViewportScreenOffset,
} from "./IPhoneMirrorWindow-geometry-storage";

export function useMirrorStreamController({
  open,
  windowRef,
  videoRef,
  remoteControlActive,
  onSetRemoteControl,
  onToggleRemoteControl,
  clearTopBarHoverTimer,
  setTopBarRevealed,
  setCollectorOpen,
  resetRemotePointerState,
  composingRef,
  viewportScreenOffsetRef,
  t,
}: {
  open: boolean;
  windowRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  remoteControlActive?: boolean;
  onSetRemoteControl?: (active: boolean) => void;
  onToggleRemoteControl?: () => void;
  clearTopBarHoverTimer: () => void;
  setTopBarRevealed: Dispatch<SetStateAction<boolean>>;
  setCollectorOpen: Dispatch<SetStateAction<boolean>>;
  resetRemotePointerState: () => void;
  composingRef: MutableRefObject<boolean>;
  viewportScreenOffsetRef: MutableRefObject<ViewportScreenOffset | null>;
  t: (zh: string, en: string) => string;
}) {
  const [scalePreset, setScalePreset] = useState<MirrorScalePreset>(() => readStoredScalePreset());
  const [internalRemote, setInternalRemote] = useState(false);
  const [statusPill, setStatusPill] = useState<string | null>(null);

  const [standbyTab, setStandbyTab] = useState<StandbyTab>(() =>
    readStoredPreferredDevice() === "android-scrcpy" ? "android" : "ios",
  );
  const [envStatus, setEnvStatus] = useState<UnifiedMirrorEnvironmentStatus>(() => createFallbackMirrorStatus());
  const [connectingTarget, setConnectingTarget] = useState<string | null>(null);
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);
  const [accessibilityPromptNeeded, setAccessibilityPromptNeeded] = useState(false);
  const [screenRecPromptNeeded, setScreenRecPromptNeeded] = useState(false);

  const [liveTransport, setLiveTransport] = useState<LiveTransport>("none");
  const [connectionKind, setConnectionKind] = useState<MirrorConnectionKind>("ws-ios");
  const [wsPhase, setWsPhase] = useState<"idle" | "connecting" | "streaming" | "reconnecting">("idle");
  const [streamMeta, setStreamMeta] = useState<MirrorStreamMetaMessage | null>(null);
  const [hasDecodedFrame, setHasDecodedFrame] = useState(false);
  const [frameDims, setFrameDims] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [activeStream, setActiveStream] = useState<MediaStream | null>(null);
  const [cropMode, setCropMode] = useState<MirrorCropMode>("fit");
  const [videoDims, setVideoDims] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const wsSessionRef = useRef<PhoneMirrorWsSession | null>(null);
  const decoderRef = useRef<PhoneStreamDecoder | null>(null);
  const connectAttemptIdRef = useRef(0);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const userDisconnectedRef = useRef(false);
  const autoConnectAttemptedRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pillTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchorSyncRafRef = useRef<number>(0);
  const forceAnchorSyncRef = useRef(false);
  const lastSyncedAnchorRef = useRef<MirrorScreenAnchor | null>(null);

  const isWsLive = liveTransport === "ws";
  const isWsLiveRef = useRef(isWsLive);
  isWsLiveRef.current = isWsLive;
  const connectionKindRef = useRef(connectionKind);
  connectionKindRef.current = connectionKind;

  const releaseCanvasMemory = useCallback(() => {
    if (canvasRef.current) {
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
    }
  }, []);

  const commitRemoteState = useCallback(
    (next: boolean) => {
      if (onSetRemoteControl) onSetRemoteControl(next);
      else if (onToggleRemoteControl && next !== (remoteControlActive ?? internalRemote)) onToggleRemoteControl();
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

  const scheduleAnchorSync = useCallback((onlyIfChanged = false) => {
    // Explicit user actions also reassert the position on the native side.
    if (!onlyIfChanged) forceAnchorSyncRef.current = true;
    if (anchorSyncRafRef.current) return;
    anchorSyncRafRef.current = requestAnimationFrame(() => {
      anchorSyncRafRef.current = 0;
      const force = forceAnchorSyncRef.current;
      forceAnchorSyncRef.current = false;
      if (!mountedRef.current || !openRef.current) return;
      if (!isWsLiveRef.current || connectionKindRef.current !== "ws-ios") return;
      if (!isMirrorDocumentVisible()) return;
      const session = wsSessionRef.current;
      if (!session) return;
      const anchor = computeMirrorScreenAnchor(windowRef.current, viewportScreenOffsetRef.current);
      const previous = lastSyncedAnchorRef.current;
      if (anchor && (force || !previous || anchor.screenX !== previous.screenX || anchor.screenY !== previous.screenY ||
        anchor.width !== previous.width || anchor.height !== previous.height)) {
        lastSyncedAnchorRef.current = anchor;
        session.send({ type: "syncAnchor", ...anchor });
      }
    });
  }, [viewportScreenOffsetRef, windowRef]);

  const teardownAll = useCallback(
    (options: { notifyEndedToast?: boolean; userInitiated?: boolean; keepNotice?: boolean } = {}) => {
      const { notifyEndedToast = false, userInitiated = false, keepNotice = false } = options;
      connectAttemptIdRef.current += 1;
      clearTimeout(retryTimerRef.current);
      if (userInitiated) userDisconnectedRef.current = true;

      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      releaseCanvasMemory();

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
      if (userInitiated) setCollectorOpen(false);
      if (!keepNotice) setInlineNotice(null);
      setAccessibilityPromptNeeded(false);
      setScreenRecPromptNeeded(false);

      resetRemotePointerState();
      lastSyncedAnchorRef.current = null;
      forceAnchorSyncRef.current = false;
      composingRef.current = false;
      if (anchorSyncRafRef.current) {
        cancelAnimationFrame(anchorSyncRafRef.current);
        anchorSyncRafRef.current = 0;
      }

      const bridge = getDesktopIphoneMirrorApi();
      bridge?.disarmCapture();
      if (bridge && (remoteControlActive ?? internalRemote)) void bridge.setRemoteControl(false).catch(() => {});
      if (remoteControlActive ?? internalRemote) commitRemoteState(false);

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
    [
      clearTopBarHoverTimer,
      commitRemoteState,
      composingRef,
      internalRemote,
      pulseStatus,
      releaseCanvasMemory,
      remoteControlActive,
      resetRemotePointerState,
      setCollectorOpen,
      setTopBarRevealed,
      t,
    ],
  );

  const teardownAllRef = useRef(teardownAll);
  teardownAllRef.current = teardownAll;

  useEffect(() => {
    return subscribeIdentityChange(() => {
      autoConnectAttemptedRef.current = false;
      userDisconnectedRef.current = false;
      teardownAllRef.current({ notifyEndedToast: false });
      setCollectorOpen(false);
      const nextScale = readStoredScalePreset();
      setScalePreset(nextScale);
      setStandbyTab(readStoredPreferredDevice() === "android-scrcpy" ? "android" : "ios");
    });
  }, [setCollectorOpen]);

  const connectWebSocketStream = useCallback(
    async (
      deviceType: MirrorDeviceType,
      options?: { serial?: string; autoLaunchIos?: boolean; silentAuto?: boolean; reattaching?: boolean },
    ): Promise<boolean> => {
      clearTimeout(retryTimerRef.current);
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

      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      stopMediaStream(activeStreamRef.current);
      activeStreamRef.current = null;
      setActiveStream(null);

      let createdDecoder: PhoneStreamDecoder | null = null;
      try {
        if (deviceType === "ios-continuity" && options?.autoLaunchIos) {
          const bridge = getDesktopIphoneMirrorApi();
          if (bridge) {
            const launched = await bridge.launchMirroringApp("iphone-mirroring");
            if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) return false;
            if (!launched.ok && launched.error) throw new Error(launched.error);
          } else {
            const launched = await launchHostDeviceMirrorApp("iphone-mirroring");
            if (!mountedRef.current || !openRef.current || attemptId !== connectAttemptIdRef.current) return false;
            if (launched.status) setEnvStatus((prev) => ({ ...prev, ...launched.status, hostReachable: true }));
            if (!launched.ok && launched.error) throw new Error(launched.error);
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
            if (attemptId === connectAttemptIdRef.current) setFrameDims(dims);
          },
          onFirstFrame: (dims) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            setHasDecodedFrame(true);
            setFrameDims(dims);
            setWsPhase("streaming");
          },
          onError: (err) => {
            if (attemptId === connectAttemptIdRef.current) {
              pulseStatus(err.message || t("视频解码异常，等待关键帧恢复", "Decoder resyncing…"));
            }
          },
        });
        createdDecoder = decoder;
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
        let lastMetaSignature: string | undefined;
        lastSyncedAnchorRef.current = null;

        const applyIosSingleWindowOnConnect = (onlyIfChanged = false) => {
          if (deviceType !== "ios-continuity") return;
          const activeWs = wsSessionRef.current;
          if (!activeWs) return;
          if (!singleWindowSyncedOnConnect) {
            singleWindowSyncedOnConnect = true;
            activeWs.send({ type: "setSingleWindow", enabled: true });
            const anchor = openRef.current && isMirrorDocumentVisible()
              ? computeMirrorScreenAnchor(windowRef.current, viewportScreenOffsetRef.current)
              : null;
            if (anchor) {
              lastSyncedAnchorRef.current = anchor;
              activeWs.send({ type: "syncAnchor", ...anchor });
            } else {
              scheduleAnchorSync();
            }
            void hideNativeMirrorWindow(anchor ? { parkX: anchor.screenX, parkY: anchor.screenY } : undefined);
          } else if (isMirrorDocumentVisible()) {
            scheduleAnchorSync(onlyIfChanged);
          }
        };

        let streamFailed = false;
        const handleStreamEnd = () => {
          const retry = deviceType === "ios-continuity" && receivedAnyFrameOrMeta && !streamFailed &&
            !options?.reattaching && openRef.current && isMirrorDocumentVisible();
          teardownAllRef.current({ notifyEndedToast: receivedAnyFrameOrMeta && !retry, keepNotice: streamFailed });
          autoConnectAttemptedRef.current = false;
          if (!retry) return;

          // Reattach once to an existing source. Never restart the collection or
          // reopen a phone the user disconnected while the probe was in flight.
          const generation = connectAttemptIdRef.current;
          const stillNeeded = () => mountedRef.current && openRef.current && isMirrorDocumentVisible() &&
            generation === connectAttemptIdRef.current && !userDisconnectedRef.current;
          setConnectingTarget("ios-continuity");
          retryTimerRef.current = setTimeout(async () => {
            if (!stillNeeded()) {
              if (generation === connectAttemptIdRef.current) setConnectingTarget(null);
              return;
            }
            const status = await probeMirrorEnvironment().catch(() => null);
            if (generation !== connectAttemptIdRef.current) return;
            setConnectingTarget(null);
            if (!stillNeeded() || !status?.iphoneMirroringWindowFound || status.permissions.screenRecording === "denied") return;
            autoConnectAttemptedRef.current = true;
            void connectWebSocketStreamRef.current("ios-continuity", { reattaching: true });
          }, 500);
        };

        const session = new PhoneMirrorWsSession(wsUrl, {
          onOpen: () => { if (attemptId === connectAttemptIdRef.current) setConnectingTarget(null); },
          onMeta: (meta) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            receivedAnyFrameOrMeta = true;
            const signature = JSON.stringify(meta);
            if (signature !== lastMetaSignature) {
              lastMetaSignature = signature;
              setStreamMeta(meta);
            }
            if (meta.width > 0 && meta.height > 0) {
              setFrameDims(previous => previous.width === meta.width && previous.height === meta.height
                ? previous : { width: meta.width, height: meta.height });
            }
            setWsPhase("streaming");
            commitRemoteState(Boolean(meta.remoteControlSupported));
            if (meta.permissions?.accessibility && meta.permissions.accessibility !== "unknown") {
              setAccessibilityPromptNeeded(meta.permissions.accessibility === "denied");
            }
            if (meta.permissions?.screenRecording && meta.permissions.screenRecording !== "unknown") {
              setScreenRecPromptNeeded(meta.permissions.screenRecording === "denied");
            }
            applyIosSingleWindowOnConnect(true);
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
              if (statusMsg.errorCode === "screen_recording_denied") setScreenRecPromptNeeded(true);
              streamFailed = true;
              setInlineNotice(statusMsg.errorCode === "screen_recording_denied"
                ? formatPhoneUseErrorMessage(statusMsg.errorCode, t)
                : statusMsg.message || t("实时镜像引擎返回错误，请重试。", "Mirror stream reported an error."));
              if (!receivedAnyFrameOrMeta) teardownAllRef.current({ notifyEndedToast: false, keepNotice: true });
            } else if (statusMsg.state === "ended") {
              handleStreamEnd();
            }
          },
          onControlAck: (ack) => {
            if (attemptId !== connectAttemptIdRef.current || ack.ok) return;
            if (ack.error === "accessibility_denied") {
              setAccessibilityPromptNeeded(true);
              pulseStatus(t("请先授权辅助功能", "Grant Accessibility"));
            } else if (ack.error) {
              pulseStatus(ack.error);
            }
          },
          onBinaryFrame: (buffer) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            receivedAnyFrameOrMeta = true;
            if (canvasRef.current) decoder.attachCanvas(canvasRef.current);
            decoder.feedBinaryPacket(buffer);
          },
          onError: (err) => { if (attemptId === connectAttemptIdRef.current) setInlineNotice(err.message); },
          onClose: (closeEvt) => {
            if (attemptId !== connectAttemptIdRef.current) return;
            if (closeEvt.reason && !receivedAnyFrameOrMeta) {
              setInlineNotice(formatPhoneUseErrorMessage(closeEvt.reason, t));
              teardownAllRef.current({ notifyEndedToast: false, keepNotice: true });
            } else {
              handleStreamEnd();
            }
          },
        });

        wsSessionRef.current = session;
        return true;
      } catch (err: unknown) {
        createdDecoder?.destroy();
        if (attemptId !== connectAttemptIdRef.current) return false;
        wsSessionRef.current?.close();
        wsSessionRef.current = null;
        if (decoderRef.current && decoderRef.current !== createdDecoder) {
          decoderRef.current.destroy();
        }
        decoderRef.current = null;
        releaseCanvasMemory();
        isWsLiveRef.current = false;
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
    [
      commitRemoteState,
      pulseStatus,
      releaseCanvasMemory,
      scheduleAnchorSync,
      t,
      viewportScreenOffsetRef,
      windowRef,
    ],
  );

  const connectWebSocketStreamRef = useRef(connectWebSocketStream);
  connectWebSocketStreamRef.current = connectWebSocketStream;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      connectAttemptIdRef.current += 1;
      clearTimeout(pillTimerRef.current);
      clearTimeout(retryTimerRef.current);
      if (anchorSyncRafRef.current) cancelAnimationFrame(anchorSyncRafRef.current);
      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      releaseCanvasMemory();
      const current = activeStreamRef.current;
      activeStreamRef.current = null;
      stopMediaStream(current);
      const bridge = getDesktopIphoneMirrorApi();
      bridge?.disarmCapture();
      void bridge?.setRemoteControl(false).catch(() => {});
    };
  }, [releaseCanvasMemory]);

  const connectors = useMirrorDeviceConnectors({
    open,
    videoRef,
    envStatus,
    setEnvStatus,
    setStandbyTab,
    setInlineNotice,
    setConnectingTarget,
    setAccessibilityPromptNeeded,
    setScreenRecPromptNeeded,
    setConnectionKind,
    setCropMode,
    setLiveTransport,
    activeStream,
    setActiveStream,
    activeStreamRef,
    wsSessionRef,
    decoderRef,
    connectAttemptIdRef,
    mountedRef,
    openRef,
    userDisconnectedRef,
    autoConnectAttemptedRef,
    setScalePreset,
    isWsLive,
    connectionKind,
    connectWebSocketStreamRef,
    teardownAllRef,
    releaseCanvasMemory,
    pulseStatus,
    scheduleAnchorSync,
    t,
  });

  return {
    ...connectors,
    scalePreset,
    internalRemote,
    statusPill,
    standbyTab,
    setStandbyTab,
    envStatus,
    connectingTarget,
    inlineNotice,
    setInlineNotice,
    accessibilityPromptNeeded,
    setAccessibilityPromptNeeded,
    screenRecPromptNeeded,
    liveTransport,
    connectionKind,
    connectionKindRef,
    wsPhase,
    streamMeta,
    hasDecodedFrame,
    frameDims,
    activeStream,
    cropMode,
    setCropMode,
    videoDims,
    setVideoDims,
    canvasRef,
    wsSessionRef,
    isWsLive,
    isWsLiveRef,
    lastSyncedAnchorRef,
    commitRemoteState,
    pulseStatus,
    handleCanvasRef,
    scheduleAnchorSync,
    teardownAll,
  };
}
