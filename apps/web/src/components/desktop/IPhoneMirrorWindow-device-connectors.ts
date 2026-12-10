import {
  useCallback,
  useEffect,
  useState,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  PhoneMirrorWsSession,
  connectAndroidWifiDevice,
  connectElectronWirelessMirror,
  connectUsbMirrorStream,
  enumerateUsbVideoInputs,
  getDesktopIphoneMirrorApi,
  hideNativeMirrorWindow,
  openHostPrivacySettings,
  probeMirrorEnvironment,
  requestWebDisplayMirrorStream,
  showNativeMirrorWindow,
  type MirrorConnectionKind,
  type MirrorCropMode,
  type MirrorDeviceType,
  type UnifiedMirrorEnvironmentStatus,
  type UsbVideoInputOption,
} from "../../services/iphone-mirror-client";
import { PhoneStreamDecoder, isWebCodecsSupported } from "../../services/phone-stream-decoder";
import {
  SCALE_ORDER,
  computeMirrorScreenAnchor,
  describeMediaError,
  readStoredPreferredDevice,
  stopMediaStream,
  writeStoredScalePreset,
  writeStoredSingleWindowMode,
  type LiveTransport,
  type MirrorScalePreset,
  type MirrorScreenAnchor,
  type StandbyTab,
  type ViewportScreenOffset,
} from "./IPhoneMirrorWindow-geometry-storage";

export function useMirrorDeviceConnectors({
  open,
  windowRef,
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
  nativeMirrorHiddenRef,
  connectAttemptIdRef,
  mountedRef,
  openRef,
  userDisconnectedRef,
  autoConnectAttemptedRef,
  singleWindowMode,
  setSingleWindowMode,
  singleWindowModeRef,
  setScalePreset,
  isWsLive,
  connectionKind,
  viewportScreenOffsetRef,
  lastSyncedAnchorRef,
  connectWebSocketStreamRef,
  teardownAllRef,
  releaseCanvasMemory,
  restoreHiddenNativeMirrorWindow,
  pulseStatus,
  scheduleAnchorSync,
  t,
}: {
  open: boolean;
  windowRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  envStatus: UnifiedMirrorEnvironmentStatus;
  setEnvStatus: Dispatch<SetStateAction<UnifiedMirrorEnvironmentStatus>>;
  setStandbyTab: Dispatch<SetStateAction<StandbyTab>>;
  setInlineNotice: Dispatch<SetStateAction<string | null>>;
  setConnectingTarget: Dispatch<SetStateAction<string | null>>;
  setAccessibilityPromptNeeded: Dispatch<SetStateAction<boolean>>;
  setScreenRecPromptNeeded: Dispatch<SetStateAction<boolean>>;
  setConnectionKind: Dispatch<SetStateAction<MirrorConnectionKind>>;
  setCropMode: Dispatch<SetStateAction<MirrorCropMode>>;
  setLiveTransport: Dispatch<SetStateAction<LiveTransport>>;
  activeStream: MediaStream | null;
  setActiveStream: Dispatch<SetStateAction<MediaStream | null>>;
  activeStreamRef: MutableRefObject<MediaStream | null>;
  wsSessionRef: MutableRefObject<PhoneMirrorWsSession | null>;
  decoderRef: MutableRefObject<PhoneStreamDecoder | null>;
  nativeMirrorHiddenRef: MutableRefObject<boolean>;
  connectAttemptIdRef: MutableRefObject<number>;
  mountedRef: MutableRefObject<boolean>;
  openRef: MutableRefObject<boolean>;
  userDisconnectedRef: MutableRefObject<boolean>;
  autoConnectAttemptedRef: MutableRefObject<boolean>;
  singleWindowMode: boolean;
  setSingleWindowMode: Dispatch<SetStateAction<boolean>>;
  singleWindowModeRef: MutableRefObject<boolean>;
  setScalePreset: Dispatch<SetStateAction<MirrorScalePreset>>;
  isWsLive: boolean;
  connectionKind: MirrorConnectionKind;
  viewportScreenOffsetRef: MutableRefObject<ViewportScreenOffset | null>;
  lastSyncedAnchorRef: MutableRefObject<MirrorScreenAnchor | null>;
  connectWebSocketStreamRef: MutableRefObject<
    (
      deviceType: MirrorDeviceType,
      options?: { serial?: string; autoLaunchIos?: boolean; silentAuto?: boolean },
    ) => Promise<boolean>
  >;
  teardownAllRef: MutableRefObject<
    (options?: { notifyEndedToast?: boolean; userInitiated?: boolean; keepNotice?: boolean }) => void
  >;
  releaseCanvasMemory: () => void;
  restoreHiddenNativeMirrorWindow: () => void;
  pulseStatus: (label: string) => void;
  scheduleAnchorSync: () => void;
  t: (zh: string, en: string) => string;
}) {
  const [probing, setProbing] = useState(false);
  const [wifiExpanded, setWifiExpanded] = useState(false);
  const [wifiAddress, setWifiAddress] = useState("");
  const [wifiConnecting, setWifiConnecting] = useState(false);
  const [wifiFeedback, setWifiFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [videoInputs, setVideoInputs] = useState<UsbVideoInputOption[]>([]);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] = useState<string>("");

  const refreshEnvironment = useCallback(
    async (signal?: AbortSignal, allowAutoConnect = false, statusMode: "fresh" | "cached" = "fresh") => {
      setProbing(true);
      try {
        const [status, inputs] = await Promise.all([probeMirrorEnvironment(signal, undefined, statusMode), enumerateUsbVideoInputs()]);
        if (signal?.aborted) return;
        setEnvStatus(status);
        setVideoInputs(inputs);
        if (inputs.length > 0) {
          setSelectedVideoDeviceId((prev) => {
            if (prev && inputs.some((item) => item.deviceId === prev)) return prev;
            return inputs.find((item) => item.isLikelyIos)?.deviceId ?? inputs[0]!.deviceId;
          });
        }
        if (status.permissions.accessibility === "granted") setAccessibilityPromptNeeded(false);
        if (status.permissions.screenRecording === "granted") setScreenRecPromptNeeded(false);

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
          const iosReady = status.iosStreamEngine.screenCaptureKitAvailable && status.iphoneMirroringWindowFound;

          if (preferred === "android-scrcpy" && readyAndroid) {
            autoConnectAttemptedRef.current = true;
            setStandbyTab("android");
            void connectWebSocketStreamRef.current("android-scrcpy", { serial: readyAndroid.serial, silentAuto: true });
          } else if (iosReady) {
            autoConnectAttemptedRef.current = true;
            setStandbyTab("ios");
            void connectWebSocketStreamRef.current("ios-continuity", { autoLaunchIos: false, silentAuto: true });
          } else if (readyAndroid && !status.iphoneMirroringRunning) {
            setStandbyTab("android");
          }
        }
      } finally {
        if (!signal?.aborted) setProbing(false);
      }
    },
    [
      activeStreamRef,
      autoConnectAttemptedRef,
      connectWebSocketStreamRef,
      setAccessibilityPromptNeeded,
      setEnvStatus,
      setScreenRecPromptNeeded,
      setStandbyTab,
      userDisconnectedRef,
      wsSessionRef,
    ],
  );

  useEffect(() => {
    if (!open) {
      if (!wsSessionRef.current && !activeStreamRef.current && !userDisconnectedRef.current) {
        autoConnectAttemptedRef.current = false;
        teardownAllRef.current({ notifyEndedToast: false });
      }
      return;
    }
    const controller = new AbortController();
    void refreshEnvironment(controller.signal, true, "cached");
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
  }, [activeStreamRef, autoConnectAttemptedRef, open, refreshEnvironment, teardownAllRef, userDisconnectedRef, wsSessionRef]);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || !activeStream) return;
    try {
      videoEl.srcObject = activeStream;
      videoEl.muted = true;
      const playPromise = videoEl.play?.();
      if (playPromise && typeof playPromise.catch === "function") void playPromise.catch(() => {});
    } catch { /* synthetic DOM */ }

    const tracks = activeStream.getTracks();
    const onTrackEnded = () => {
      if (activeStreamRef.current === activeStream) teardownAllRef.current({ notifyEndedToast: true });
    };
    for (const track of tracks) track.addEventListener?.("ended", onTrackEnded);
    return () => {
      for (const track of tracks) track.removeEventListener?.("ended", onTrackEnded);
      if (videoEl.srcObject === activeStream) {
        try { videoEl.srcObject = null; } catch { /* ignore */ }
      }
    };
  }, [activeStream, activeStreamRef, teardownAllRef, videoRef]);

  const attachMediaFallbackStream = useCallback(
    (stream: MediaStream, kind: "wireless-mirror" | "usb-video") => {
      wsSessionRef.current?.close();
      wsSessionRef.current = null;
      decoderRef.current?.destroy();
      decoderRef.current = null;
      releaseCanvasMemory();
      restoreHiddenNativeMirrorWindow();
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
    [
      activeStreamRef,
      decoderRef,
      pulseStatus,
      releaseCanvasMemory,
      restoreHiddenNativeMirrorWindow,
      setActiveStream,
      setConnectionKind,
      setCropMode,
      setInlineNotice,
      setLiveTransport,
      t,
      userDisconnectedRef,
      wsSessionRef,
    ],
  );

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
        if (mountedRef.current && attemptId === connectAttemptIdRef.current) setConnectingTarget(null);
      });
  }, [attachMediaFallbackStream, connectAttemptIdRef, mountedRef, openRef, setConnectingTarget, setInlineNotice, t]);

  const handleConnectIphonePrimary = useCallback(() => {
    setInlineNotice(null);
    if (envStatus.iosStreamEngine.screenCaptureKitAvailable && isWebCodecsSupported()) {
      void connectWebSocketStreamRef.current("ios-continuity", { autoLaunchIos: !envStatus.iphoneMirroringWindowFound });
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
          if (mountedRef.current && attemptId === connectAttemptIdRef.current) setConnectingTarget(null);
        });
      return;
    }
    handleWebPickerFallback();
  }, [
    attachMediaFallbackStream,
    connectAttemptIdRef,
    connectWebSocketStreamRef,
    envStatus.iosStreamEngine.screenCaptureKitAvailable,
    envStatus.iphoneMirroringWindowFound,
    handleWebPickerFallback,
    mountedRef,
    openRef,
    refreshEnvironment,
    setConnectingTarget,
    setInlineNotice,
    t,
  ]);

  const handleConnectAndroidDevice = useCallback(
    (serial: string) => {
      void connectWebSocketStreamRef.current("android-scrcpy", { serial });
    },
    [connectWebSocketStreamRef],
  );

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
        setWifiFeedback({ tone: "ok", text: res.output || t(`已连接 ${target}`, `Connected to ${target}`) });
        setWifiAddress("");
        if (!res.status) void refreshEnvironment();
      } catch (err: unknown) {
        setWifiFeedback({
          tone: "error",
          text: err instanceof Error ? err.message : t("连接无线设备失败", "Failed to connect Wi-Fi device"),
        });
      } finally {
        setWifiConnecting(false);
      }
    },
    [refreshEnvironment, setEnvStatus, t, wifiAddress],
  );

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
        if (mountedRef.current && attemptId === connectAttemptIdRef.current) setConnectingTarget(null);
      });
  }, [attachMediaFallbackStream, connectAttemptIdRef, mountedRef, openRef, selectedVideoDeviceId, setConnectingTarget, setInlineNotice, t]);

  const handleOpenPrivacy = useCallback(
    async (pane: "screen-recording" | "accessibility") => {
      try {
        const res = await openHostPrivacySettings(pane);
        if (!res.ok && res.error) {
          setInlineNotice(res.error);
          return;
        }
        pulseStatus(pane === "accessibility" ? t("已打开辅助功能设置", "Opened Accessibility") : t("已打开屏幕录制设置", "Opened Screen Recording"));
      } catch {
        setInlineNotice(t("请在 macOS「系统设置 → 隐私与安全性」中开启对应权限。", "Open macOS System Settings -> Privacy & Security to grant permission."));
      }
    },
    [pulseStatus, setInlineNotice, t],
  );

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
      pulseStatus(t("单窗模式已开启（仅保留当前镜像）", "Single-window mode on (only this mirror visible)"));
      nativeMirrorHiddenRef.current = true;
      await hideNativeMirrorWindow(anchor ? { parkX: anchor.screenX, parkY: anchor.screenY } : undefined);
    } else {
      session?.send({ type: "setSingleWindow", enabled: false });
      pulseStatus(t("已恢复显示系统原生镜像窗口", "Restored native iPhone Mirroring window"));
      nativeMirrorHiddenRef.current = false;
      await showNativeMirrorWindow();
    }
  }, [
    connectionKind,
    isWsLive,
    lastSyncedAnchorRef,
    nativeMirrorHiddenRef,
    pulseStatus,
    setSingleWindowMode,
    singleWindowModeRef,
    t,
    viewportScreenOffsetRef,
    windowRef,
    wsSessionRef,
  ]);

  const cycleScalePreset = useCallback(() => {
    setScalePreset((prev) => {
      const next = SCALE_ORDER[(SCALE_ORDER.indexOf(prev) + 1) % SCALE_ORDER.length]!;
      writeStoredScalePreset(next);
      pulseStatus(
        next === "compact"
          ? t("尺寸：小 (0.86x)", "Size: Compact (0.86x)")
          : next === "standard"
            ? t("尺寸：标准 (1x)", "Size: Standard (1x)")
            : t("尺寸：大 (1.15x)", "Size: Large (1.15x)"),
      );
      return next;
    });
    scheduleAnchorSync();
  }, [pulseStatus, scheduleAnchorSync, setScalePreset, t]);

  useEffect(() => {
    if (!open || !isWsLive || connectionKind !== "ws-ios" || !singleWindowMode) return;
    const onResize = () => scheduleAnchorSync();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [connectionKind, isWsLive, open, scheduleAnchorSync, singleWindowMode]);

  return {
    probing,
    wifiExpanded,
    setWifiExpanded,
    wifiAddress,
    setWifiAddress,
    wifiConnecting,
    wifiFeedback,
    videoInputs,
    selectedVideoDeviceId,
    setSelectedVideoDeviceId,
    refreshEnvironment,
    handleConnectIphonePrimary,
    handleWebPickerFallback,
    handleConnectAndroidDevice,
    handleAndroidWifiSubmit,
    handleConnectUsb,
    handleOpenPrivacy,
    handleToggleSingleWindow,
    cycleScalePreset,
  };
}
