import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type SetStateAction,
} from "react";
import { useReducedMotion, useUiPreferences } from "../../lib/ui-preferences";
import {
  IPHONE_MIRROR_FIT_CROP,
  ZERO_MIRROR_CROP,
  computeMirrorVideoLayout,
  getDesktopIphoneMirrorApi,
  isMacHostPlatform,
  type MirrorCropInsets,
} from "../../services/iphone-mirror-client";
import { PhoneUseCollectorDrawer } from "./PhoneUseCollectorDrawer";
import {
  IPHONE_SCREENSHOT_EVENT,
  IPHONE_TOGGLE_REMOTE_EVENT,
  computeMirrorBoxDimensions,
  computeMirrorScreenAnchor,
  normalizeMirrorWheelDelta,
  resolveMirrorHeaderTitle,
  resolveMirrorIosStatusLine,
  type IPhoneMirrorWindowProps,
  type MirrorScreenAnchor,
  type ViewportScreenOffset,
} from "./IPhoneMirrorWindow-geometry-storage";
import {
  IPhoneMirrorFloatingTopbar,
  IPhoneMirrorLiveStage,
} from "./IPhoneMirrorWindow-live-topbar";
import { usePhoneCollectionPanel } from "../../lib/phone-collection-notice";
import { useMirrorRemoteInputAndDrag } from "./IPhoneMirrorWindow-remote-input";
import { IPhoneMirrorStandbyView } from "./IPhoneMirrorWindow-standby-view";
import { useMirrorStreamController } from "./IPhoneMirrorWindow-stream-controller";
import "./iphone-mirror.css";

export {
  IPHONE_SCREENSHOT_EVENT,
  IPHONE_TOGGLE_REMOTE_EVENT,
  normalizeMirrorWheelDelta,
  computeMirrorScreenAnchor,
};
export type { MirrorScreenAnchor, ViewportScreenOffset, IPhoneMirrorWindowProps };

export function IPhoneMirrorWindow(props: IPhoneMirrorWindowProps): JSX.Element | null {
  const {
    open,
    genieCloaked = false,
    suggestedRole,
    resumeStack,
    remoteControlActive,
    onToggleRemoteControl,
    onSetRemoteControl,
    onClose,
    onShow,
    onMinimize,
    onNavigate,
  } = props;
  const { t } = useUiPreferences();
  const reduceMotion = useReducedMotion();

  const [collectorOpen, setCollectorOpen] = useState(false);
  const [collectorMounted, setCollectorMounted] = useState(false);
  const phoneRequest = usePhoneCollectionPanel()?.request;
  useEffect(() => {
    if (!phoneRequest || !open) return;
    setCollectorMounted(true);
    setCollectorOpen(true);
  }, [phoneRequest, open]);
  const [backgroundTarget, setBackgroundTarget] = useState<HTMLDivElement | null>(null);
  const toggleCollector = useCallback((next: SetStateAction<boolean>) => {
    setCollectorMounted(true);
    setCollectorOpen(next);
  }, []);
  const revealCollector = useCallback(() => {
    setCollectorOpen(true);
    onShow?.();
  }, [onShow]);
  const [topBarRevealed, setTopBarRevealed] = useState(false);
  const [stageDims, setStageDims] = useState<{ width: number; height: number }>({ width: 288, height: 634 });

  const windowRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const topBarHoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const remotePointerDownRef = useRef(false);
  const composingRef = useRef(false);
  const viewportScreenOffsetRef = useRef<ViewportScreenOffset | null>(null);

  const clearTopBarHoverTimer = useCallback(() => {
    if (topBarHoverTimerRef.current !== undefined) {
      clearTimeout(topBarHoverTimerRef.current);
      topBarHoverTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    return () => clearTopBarHoverTimer();
  }, [clearTopBarHoverTimer]);

  const resetRemotePointerState = useCallback(() => {
    remotePointerDownRef.current = false;
    windowRef.current?.removeAttribute("data-touching");
  }, []);

  const stream = useMirrorStreamController({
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
  });

  const isElectronBridge = Boolean(getDesktopIphoneMirrorApi());
  const isMediaLive = stream.liveTransport === "media" && stream.activeStream !== null;
  const isConnected = stream.isWsLive || isMediaLive;
  const effectiveRemote = remoteControlActive ?? stream.internalRemote;
  const wsRemoteSupported = stream.isWsLive && (stream.streamMeta ? stream.streamMeta.remoteControlSupported : true);
  const canControlLive = (stream.isWsLive && wsRemoteSupported) || (isMediaLive && isElectronBridge);
  const isMac = isMacHostPlatform(stream.envStatus);

  const activeCropInsets: MirrorCropInsets = useMemo(() => {
    if (stream.cropMode === "fit") {
      return stream.connectionKind === "wireless-mirror" ? IPHONE_MIRROR_FIT_CROP : ZERO_MIRROR_CROP;
    }
    return ZERO_MIRROR_CROP;
  }, [stream.cropMode, stream.connectionKind]);

  const videoLayout = useMemo(
    () =>
      computeMirrorVideoLayout(
        stageDims.width,
        stageDims.height,
        stream.videoDims.width,
        stream.videoDims.height,
        activeCropInsets,
        stream.cropMode,
      ),
    [stageDims.width, stageDims.height, stream.videoDims.width, stream.videoDims.height, activeCropInsets, stream.cropMode],
  );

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

  const remote = useMirrorRemoteInputAndDrag({
    open,
    windowRef,
    stageRef,
    canvasRef: stream.canvasRef,
    videoRef,
    wsSessionRef: stream.wsSessionRef,
    isConnected,
    isWsLive: stream.isWsLive,
    isWsLiveRef: stream.isWsLiveRef,
    connectionKind: stream.connectionKind,
    connectionKindRef: stream.connectionKindRef,
    canControlLive,
    effectiveRemote,
    streamMeta: stream.streamMeta,
    accessibilityDeniedStatus: stream.envStatus.permissions.accessibility === "denied",
    activeCropInsets,
    cropMode: stream.cropMode,
    frameDims: stream.frameDims,
    videoDims: stream.videoDims,
    topBarRevealed,
    setTopBarRevealed,
    clearTopBarHoverTimer,
    remotePointerDownRef,
    resetRemotePointerState,
    composingRef,
    viewportScreenOffsetRef,
    lastSyncedAnchorRef: stream.lastSyncedAnchorRef,
    setAccessibilityPromptNeeded: stream.setAccessibilityPromptNeeded,
    commitRemoteState: stream.commitRemoteState,
    pulseStatus: stream.pulseStatus,
    scheduleAnchorSync: stream.scheduleAnchorSync,
    t,
  });

  const liveSource = useMemo(() => {
    if (stream.isWsLive) return stream.connectionKind === "ws-android" ? "android-scrcpy" : "ios-continuity";
    if (isMediaLive) return stream.connectionKind === "usb-video" ? "usb" : "wireless-mirror";
    return undefined;
  }, [stream.connectionKind, isMediaLive, stream.isWsLive]);

  const mirrorBoxDims = useMemo(
    () =>
      computeMirrorBoxDimensions({
        scalePreset: stream.scalePreset,
        isWsLive: stream.isWsLive,
        isConnected,
        connectionKind: stream.connectionKind,
        frameDims: stream.frameDims,
        videoDims: stream.videoDims,
        streamMeta: stream.streamMeta,
        envWindowBounds: stream.envStatus.iosStreamEngine.windowBounds,
      }),
    [
      stream.scalePreset,
      stream.isWsLive,
      isConnected,
      stream.connectionKind,
      stream.frameDims,
      stream.videoDims,
      stream.streamMeta,
      stream.envStatus.iosStreamEngine.windowBounds,
    ],
  );

  const headerTitle = resolveMirrorHeaderTitle({
    isWsLive: stream.isWsLive,
    isMediaLive,
    connectionKind: stream.connectionKind,
    streamMeta: stream.streamMeta,
    standbyTab: stream.standbyTab,
    t,
  });

  const iosStatusLine = resolveMirrorIosStatusLine({
    connectingTarget: stream.connectingTarget,
    envStatus: stream.envStatus,
    isMac,
    probing: stream.probing,
    t,
  });

  const screenRecDenied = stream.envStatus.permissions.screenRecording === "denied" || stream.screenRecPromptNeeded;
  const axDenied = stream.envStatus.permissions.accessibility === "denied" || stream.accessibilityPromptNeeded;
  const scaleTag = stream.scalePreset === "compact" ? t("小", "S") : stream.scalePreset === "large" ? t("大", "L") : t("标", "M");

  const effectiveOffset = remote.liveOffsetRef.current ?? remote.userOffset;
  const shellStyle: CSSProperties = {
    "--mirror-width": `${mirrorBoxDims.width}px`,
    "--mirror-height": `${mirrorBoxDims.height}px`,
    ...(effectiveOffset ? { "--mirror-dx": `${effectiveOffset.dx}px`, "--mirror-dy": `${effectiveOffset.dy}px` } : {}),
  } as CSSProperties;

  const mirror = (
    <section
      ref={windowRef}
      hidden={!open}
      className="os-iphone-mirror no-print"
      data-dragging={remote.dragging ? "true" : undefined}
      data-user-placed={effectiveOffset ? "true" : undefined}
      data-connected={isConnected ? "true" : undefined}
      data-live-source={liveSource}
      data-remote-active={effectiveRemote && canControlLive ? "true" : undefined}
      data-scale={stream.scalePreset}
      data-landscape={mirrorBoxDims.landscape ? "true" : undefined}
      data-genie-cloaked={genieCloaked && !reduceMotion ? "true" : undefined}
      data-reduced-motion={Boolean(reduceMotion)}
      aria-label={t("iPhone 与 Android 手机镜像窗口", "iPhone & Android Phone Mirror Window")}
      style={shellStyle}
      onPointerDown={remote.handleShellPointerDown}
      onPointerMove={remote.handleShellPointerMove}
      onPointerLeave={remote.handleShellPointerLeave}
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onDragStart={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {collectorMounted && (
        <PhoneUseCollectorDrawer
          open={open && collectorOpen}
          backgroundTarget={backgroundTarget}
          onReveal={revealCollector}
          resumeStack={resumeStack}
          suggestedRole={suggestedRole}
          anchorRef={windowRef}
          anchorLayoutKey={`${stream.scalePreset}-${remote.userOffset?.dx ?? 0}-${remote.userOffset?.dy ?? 0}`}
          onDragPointerDown={remote.handleTopbarPointerDown}
          onDragPointerMove={remote.handleTopbarPointerMove}
          onDragPointerUp={remote.handleTopbarPointerUp}
          onResetPosition={remote.resetMirrorPosition}
          onClose={() => setCollectorOpen(false)}
          onNavigate={onNavigate}
        />
      )}

      {(stream.statusPill || (isConnected && (stream.accessibilityPromptNeeded || stream.screenRecPromptNeeded))) && (
        <div className="os-iphone-status-pill" role="status" aria-live="polite">
          <span>
            {stream.statusPill ||
              (stream.screenRecPromptNeeded
                ? t("请先授权屏幕录制权限", "Grant Screen Recording")
                : t("请先授权辅助功能", "Grant Accessibility"))}
          </span>
          {isConnected && stream.accessibilityPromptNeeded && (
            <button type="button" className="os-iphone-pill-action" onClick={() => void stream.handleOpenPrivacy("accessibility")}>
              {t("授权辅助功能", "Grant")}
            </button>
          )}
          {isConnected && stream.screenRecPromptNeeded && (
            <button type="button" className="os-iphone-pill-action" onClick={() => void stream.handleOpenPrivacy("screen-recording")}>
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
        {remote.shutterFlash && <div className="os-iphone-shutter-flash" aria-hidden="true" />}

        <IPhoneMirrorFloatingTopbar
          windowRef={windowRef}
          headerTitle={headerTitle}
          isConnected={isConnected}
          isMediaLive={isMediaLive}
          connectionKind={stream.connectionKind}
          dragging={remote.dragging}
          topBarRevealed={topBarRevealed}
          probing={stream.probing}
          effectiveRemote={effectiveRemote}
          canControlLive={canControlLive}
          collectorOpen={collectorOpen}
          setCollectorOpen={toggleCollector}
          cropMode={stream.cropMode}
          setCropMode={stream.setCropMode}
          scaleTag={scaleTag}
          onCloseWindow={onClose}
          onMinimize={onMinimize}
          onResetPosition={remote.resetMirrorPosition}
          onDisconnect={() => stream.teardownAll({ userInitiated: true })}
          onRefreshEnvironment={() => void stream.refreshEnvironment(undefined, false)}
          onDeviceAction={remote.handleDeviceAction}
          onToggleRemote={remote.handleToggleRemote}
          onTriggerScreenshot={remote.triggerScreenshot}
          onPulseStatus={stream.pulseStatus}
          onCycleScalePreset={stream.cycleScalePreset}
          onTopbarPointerDown={remote.handleTopbarPointerDown}
          onTopbarPointerMove={remote.handleTopbarPointerMove}
          onTopbarPointerUp={remote.handleTopbarPointerUp}
          t={t}
        />

        {!isConnected ? (
          <IPhoneMirrorStandbyView
            standbyTab={stream.standbyTab}
            setStandbyTab={stream.setStandbyTab}
            inlineNotice={stream.inlineNotice}
            setInlineNotice={stream.setInlineNotice}
            envStatus={stream.envStatus}
            iosStatusLine={iosStatusLine}
            connectingTarget={stream.connectingTarget}
            probing={stream.probing}
            screenRecDenied={screenRecDenied}
            axDenied={axDenied}
            wifiExpanded={stream.wifiExpanded}
            setWifiExpanded={stream.setWifiExpanded}
            wifiAddress={stream.wifiAddress}
            setWifiAddress={stream.setWifiAddress}
            wifiConnecting={stream.wifiConnecting}
            wifiFeedback={stream.wifiFeedback}
            videoInputs={stream.videoInputs}
            selectedVideoDeviceId={stream.selectedVideoDeviceId}
            setSelectedVideoDeviceId={stream.setSelectedVideoDeviceId}
            onConnectIphonePrimary={stream.handleConnectIphonePrimary}
            onWebPickerFallback={stream.handleWebPickerFallback}
            onOpenPrivacy={stream.handleOpenPrivacy}
            onRefreshEnvironment={() => void stream.refreshEnvironment(undefined, false)}
            onConnectAndroidDevice={stream.handleConnectAndroidDevice}
            onAndroidWifiSubmit={stream.handleAndroidWifiSubmit}
            onConnectUsb={stream.handleConnectUsb}
            collectorOpen={collectorOpen}
            onToggleCollector={() => toggleCollector((prev) => !prev)}
            t={t}
          />
        ) : (
          <IPhoneMirrorLiveStage
            stageRef={stageRef}
            videoRef={videoRef}
            remoteSurfaceRef={remote.remoteSurfaceRef}
            imeInputRef={remote.imeInputRef}
            onCanvasRef={stream.handleCanvasRef}
            liveTransport={stream.liveTransport}
            isWsLive={stream.isWsLive}
            hasDecodedFrame={stream.hasDecodedFrame}
            wsPhase={stream.wsPhase}
            cropMode={stream.cropMode}
            videoLayout={videoLayout}
            setVideoDims={stream.setVideoDims}
            canControlLive={canControlLive}
            effectiveRemote={effectiveRemote}
            onRemotePointerDown={remote.handleRemotePointerDown}
            onRemotePointerMove={remote.handleRemotePointerMove}
            onRemotePointerUp={remote.handleRemotePointerUp}
            onResetRemotePointerState={resetRemotePointerState}
            onRemoteKeyDown={remote.handleRemoteKeyDown}
            onImeCompositionStart={remote.handleImeCompositionStart}
            onImeCompositionEnd={remote.handleImeCompositionEnd}
            onImeInput={remote.handleImeInput}
            onImePaste={remote.handleImePaste}
            t={t}
          />
        )}
      </div>
    </section>
  );

  return (
    <>
      <div ref={setBackgroundTarget} className="os-phone-background no-print">
        {!open && isConnected && (
          <div className="os-phone-background-task">
            <button type="button" onClick={onShow}>{t("手机镜像 · 已在后台", "Phone mirror · Running")}</button>
            <button type="button" onClick={() => stream.teardownAll({ userInitiated: true })}>
              {t("断开镜像", "Disconnect mirror")}
            </button>
          </div>
        )}
      </div>
      {mirror}
    </>
  );
}
