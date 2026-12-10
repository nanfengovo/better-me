import type {
  ChangeEvent,
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
  SetStateAction,
} from "react";
import {
  ArrowLeft,
  Camera,
  Crop,
  Home,
  Layers,
  Loader2,
  Maximize2,
  MousePointerClick,
  PowerOff,
  RefreshCw,
  ScanSearch,
} from "lucide-react";
import type {
  MirrorActionKind,
  MirrorConnectionKind,
  MirrorCropMode,
} from "../../services/iphone-mirror-client";
import type { LiveTransport } from "./IPhoneMirrorWindow-geometry-storage";

export function IPhoneMirrorFloatingTopbar({
  windowRef,
  headerTitle,
  isConnected,
  isWsLive,
  isMediaLive,
  connectionKind,
  dragging,
  topBarRevealed,
  probing,
  effectiveRemote,
  canControlLive,
  collectorOpen,
  setCollectorOpen,
  cropMode,
  setCropMode,
  singleWindowMode,
  scaleTag,
  onCloseWindow,
  onMinimize,
  onResetPosition,
  onDisconnect,
  onRefreshEnvironment,
  onDeviceAction,
  onToggleRemote,
  onTriggerScreenshot,
  onPulseStatus,
  onToggleSingleWindow,
  onCycleScalePreset,
  onTopbarPointerDown,
  onTopbarPointerMove,
  onTopbarPointerUp,
  t,
}: {
  windowRef: RefObject<HTMLDivElement | null>;
  headerTitle: string;
  isConnected: boolean;
  isWsLive: boolean;
  isMediaLive: boolean;
  connectionKind: MirrorConnectionKind;
  dragging: boolean;
  topBarRevealed: boolean;
  probing: boolean;
  effectiveRemote: boolean;
  canControlLive: boolean;
  collectorOpen: boolean;
  setCollectorOpen: Dispatch<SetStateAction<boolean>>;
  cropMode: MirrorCropMode;
  setCropMode: Dispatch<SetStateAction<MirrorCropMode>>;
  singleWindowMode: boolean;
  scaleTag: string;
  onCloseWindow: () => void;
  onMinimize?: (rect: DOMRect, options?: { element?: HTMLElement | null; shiftKey?: boolean }) => void;
  onResetPosition: () => void;
  onDisconnect: () => void;
  onRefreshEnvironment: () => void;
  onDeviceAction: (action: MirrorActionKind) => Promise<void>;
  onToggleRemote: () => Promise<void>;
  onTriggerScreenshot: () => Promise<void>;
  onPulseStatus: (label: string) => void;
  onToggleSingleWindow: () => Promise<void>;
  onCycleScalePreset: () => void;
  onTopbarPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onTopbarPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onTopbarPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  t: (zh: string, en: string) => string;
}) {
  return (
    <div
      className="os-iphone-top-zone"
      data-pinned={!isConnected || dragging ? "true" : undefined}
      data-revealed={topBarRevealed ? "true" : undefined}
      onPointerDown={onTopbarPointerDown}
      onPointerMove={onTopbarPointerMove}
      onPointerUp={onTopbarPointerUp}
      onPointerCancel={onTopbarPointerUp}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement | null)?.closest("button")) return;
        onResetPosition();
      }}
    >
      <header className="os-iphone-topbar">
        <div className="os-iphone-topbar-row">
          <div className="os-iphone-traffic">
            <button
              type="button"
              className="is-close"
              aria-label={t("关闭 iPhone 镜像", "Close iPhone Mirror")}
              onClick={onCloseWindow}
            />
            <button
              type="button"
              className="is-minimize"
              aria-label={t("最小化 iPhone 镜像", "Minimize iPhone Mirror")}
              onClick={(event) => {
                const el = windowRef.current;
                const rect = el?.getBoundingClientRect();
                if (rect && onMinimize) onMinimize(rect, { element: el, shiftKey: event.shiftKey });
                else onCloseWindow();
              }}
            />
            <button
              type="button"
              className="is-snap"
              aria-label={t("复位 iPhone 镜像窗口位置", "Reset iPhone Mirror position")}
              onClick={onResetPosition}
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
                onClick={onDisconnect}
              >
                <PowerOff size={11} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={`os-iphone-mini-btn is-collector${collectorOpen ? " is-active" : ""}`}
                  aria-pressed={collectorOpen}
                  aria-label={t("视觉岗位采集（OpenCV / OCR）", "Visual Job Collector (OpenCV / OCR)")}
                  title={t("视觉岗位采集 · OpenCV / Apple Vision", "Visual Job Collector · OpenCV / Apple Vision")}
                  onClick={() => setCollectorOpen((prev) => !prev)}
                >
                  <ScanSearch size={11} />
                </button>
                <button
                  type="button"
                  className="os-iphone-mini-btn"
                  aria-label={t("刷新设备状态", "Refresh device status")}
                  title={t("刷新状态", "Refresh")}
                  disabled={probing}
                  onClick={onRefreshEnvironment}
                >
                  <RefreshCw size={11} className={probing ? "is-spinning" : undefined} />
                </button>
              </>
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
              onClick={() => void onDeviceAction("home")}
            >
              <Home size={11.5} />
            </button>
            <button
              type="button"
              className="os-iphone-tool-btn"
              aria-label={t("返回上一级", "Back")}
              title={t("返回 (Esc)", "Back (Esc)")}
              onClick={() => void onDeviceAction("back")}
            >
              <ArrowLeft size={11.5} />
            </button>
            <button
              type="button"
              className="os-iphone-tool-btn"
              aria-label={t("多任务切换", "App switcher")}
              title={t("多任务 (⌘2)", "App Switcher (⌘2)")}
              onClick={() => void onDeviceAction("switcher")}
            >
              <Layers size={11.5} />
            </button>
            <button
              type="button"
              className="os-iphone-tool-btn"
              aria-pressed={effectiveRemote && canControlLive}
              aria-label={t("切换 F8 框内反控", "Toggle F8 remote control")}
              title={t("F8 键鼠反控", "F8 Remote Control")}
              onClick={() => void onToggleRemote()}
            >
              <MousePointerClick size={11.5} />
            </button>
            <button
              type="button"
              className="os-iphone-tool-btn"
              aria-label={t("截取真机画面 (F9)", "Capture frame (F9)")}
              title={t("F9 截屏", "F9 Screenshot")}
              onClick={() => void onTriggerScreenshot()}
            >
              <Camera size={11.5} />
            </button>
            <button
              type="button"
              className="os-iphone-tool-btn is-pill is-collector"
              aria-pressed={collectorOpen}
              aria-label={t("采集", "Collect jobs")}
              title={t("视觉岗位采集 · OpenCV / Apple Vision", "Visual Job Collector · OpenCV / Apple Vision")}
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
                aria-label={cropMode === "fit" ? t("切换为完整原始窗口", "Switch to full view") : t("切换为贴合裁切", "Switch to fit crop")}
                title={cropMode === "fit" ? t("贴合裁切", "Fit crop") : t("完整窗口", "Full window")}
                onClick={() => {
                  const nextMode: MirrorCropMode = cropMode === "fit" ? "full" : "fit";
                  setCropMode(nextMode);
                  onPulseStatus(nextMode === "fit" ? t("已贴合画面", "Edge Fit") : t("完整窗口", "Full View"));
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
                    ? t("单窗模式已开启：系统原生窗口已藏于后方（点击恢复显示原生窗口）", "Single-window mode on: native window hidden behind (click to restore)")
                    : t("将系统原生 iPhone 镜像退到后方，屏幕只保留这一台", "Move native iPhone Mirroring behind so only this mirror stays visible")
                }
                onClick={() => void onToggleSingleWindow()}
              >
                <span>{t("单窗", "1W")}</span>
              </button>
            )}
            <button
              type="button"
              className="os-iphone-tool-btn is-scale"
              aria-label={t("切换窗口尺寸", "Cycle window size")}
              title={t("切换窗口尺寸 (小 / 标准 / 大)", "Cycle size (Compact / Standard / Large)")}
              onClick={onCycleScalePreset}
            >
              <span>{scaleTag}</span>
            </button>
          </div>
        )}
      </header>
    </div>
  );
}

export function IPhoneMirrorLiveStage({
  stageRef,
  videoRef,
  remoteSurfaceRef,
  imeInputRef,
  onCanvasRef,
  liveTransport,
  isWsLive,
  hasDecodedFrame,
  wsPhase,
  cropMode,
  videoLayout,
  setVideoDims,
  canControlLive,
  effectiveRemote,
  onRemotePointerDown,
  onRemotePointerMove,
  onRemotePointerUp,
  onResetRemotePointerState,
  onRemoteKeyDown,
  onImeCompositionStart,
  onImeCompositionEnd,
  onImeInput,
  onImePaste,
  t,
}: {
  stageRef: RefObject<HTMLDivElement | null>;
  videoRef: RefObject<HTMLVideoElement | null>;
  remoteSurfaceRef: RefObject<HTMLDivElement | null>;
  imeInputRef: RefObject<HTMLInputElement | null>;
  onCanvasRef: (el: HTMLCanvasElement | null) => void;
  liveTransport: LiveTransport;
  isWsLive: boolean;
  hasDecodedFrame: boolean;
  wsPhase: "idle" | "connecting" | "streaming" | "reconnecting";
  cropMode: MirrorCropMode;
  videoLayout: { videoLeft: number; videoTop: number; videoWidth: number; videoHeight: number };
  setVideoDims: Dispatch<SetStateAction<{ width: number; height: number }>>;
  canControlLive: boolean;
  effectiveRemote: boolean;
  onRemotePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onRemotePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onRemotePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResetRemotePointerState: () => void;
  onRemoteKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onImeCompositionStart: () => void;
  onImeCompositionEnd: (event: ReactCompositionEvent<HTMLInputElement>) => void;
  onImeInput: (event: ChangeEvent<HTMLInputElement>) => void;
  onImePaste: (event: ReactClipboardEvent<HTMLInputElement>) => void;
  t: (zh: string, en: string) => string;
}) {
  return (
    <div ref={stageRef} className="os-iphone-live-stage" data-transport={liveTransport}>
      {isWsLive ? (
        <>
          <canvas
            ref={onCanvasRef}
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

      {canControlLive && effectiveRemote && (
        <>
          <div
            ref={remoteSurfaceRef}
            tabIndex={0}
            role="application"
            aria-label={t("手机框内键鼠与触控反控画布", "Phone remote control touch surface")}
            className="os-iphone-remote-surface"
            onPointerDown={onRemotePointerDown}
            onPointerMove={onRemotePointerMove}
            onPointerUp={onRemotePointerUp}
            onPointerCancel={onRemotePointerUp}
            onLostPointerCapture={onResetRemotePointerState}
            onKeyDown={onRemoteKeyDown}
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
            onCompositionStart={onImeCompositionStart}
            onCompositionEnd={onImeCompositionEnd}
            onChange={onImeInput}
            onPaste={onImePaste}
            onKeyDown={onRemoteKeyDown}
          />
        </>
      )}
    </div>
  );
}
