import { Component, lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Building2 } from "lucide-react";
import { ATLAS_BASEMAPS } from "./prototypes/basemaps";
import { MapWindowButton } from "./MapWindowButton";
import { AtlasSvgOverview } from "./AtlasSvgOverview";
import type { AtlasCamera, AtlasMode, AtlasPrototypeProps } from "./prototypes/types";
import { observeCameraRequests, type AtlasCameraSession } from "./prototypes/camera-session";
import type { NativeSceneCamera, SceneStatus } from "./map3d/cesium-runtime";
import { SCENE_QUALITY, validateSceneSource, type SceneSource, type SceneQuality, type SceneSurface, type SceneSurfaceStatus } from "./map3d/config";
import { isPerfLiteActive, PERF_ATLAS_DOWNGRADE_EVENT, PERF_LITE_CHANGED_EVENT } from "../../lib/perf-remediation";
import { useAnimatedPresence } from "../../lib/useAnimatedPresence";
import "./map3d/map3d.css";

const loadWork = () => import("./prototypes/MapLibrePrototype");
const loadCesium = () => import("./map3d/CesiumAtlas");
const GLOBE_SCENE_SOURCE: SceneSource = { kind: "globe" };

class RendererBoundary extends Component<{ children: ReactNode; onRetry: () => void; onWork: () => void; onFailure?: () => void; resetRevision?: number }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure?.(); }
  componentDidUpdate(previous: Readonly<typeof this.props>) {
    if (this.state.failed && previous.resetRevision !== this.props.resetRevision) this.props.onRetry();
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="atlas-scene-status is-error" role="alert"><strong>地图引擎未能启动</strong><span>可能是资源加载或图形环境异常，岗位列表仍可继续使用。</span><div><button type="button" onClick={this.props.onRetry}>重新启动地图</button><button type="button" onClick={this.props.onWork}>返回工作地图</button></div></div>;
  }
}

function sameCameraView(previous: AtlasCamera | undefined, next: AtlasCamera) {
  if (!previous) return false;
  const angleGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
  return angleGap(previous.center[0], next.center[0]) < .00001
    && Math.abs(previous.center[1] - next.center[1]) < .00001
    && Math.abs(previous.zoom - next.zoom) < .005
    && Math.abs(previous.pitch - next.pitch) < .05
    && angleGap(previous.bearing, next.bearing) < .05;
}

export type AtlasMapViewportProps = AtlasPrototypeProps & {
  viewControls?: ReactNode;
  onProjection?: (mode: "flat" | "spatial", animate?: boolean) => void;
  sceneControls?: ReactNode;
  onOverviewModeChange?: (mode: AtlasMode) => void;
  overviewDataState?: "loading" | "failed" | "ready";
};

function showLandmarkPicker(props: AtlasPrototypeProps) {
  const { basemap } = props;
  if (props.visual?.viewMode === "flat" || props.commuteOverlay?.pickingMode) return false;
  return basemap === undefined || (basemap?.type === "vector-style" && ATLAS_BASEMAPS.some(provider =>
    provider.type === "vector-style" && provider.id.startsWith("openfreemap-") &&
    provider.id === basemap.id && provider.styleUrl === basemap.styleUrl));
}

/** Both real renderers share the query/selection interface. Configuration stays tab-memory only. */
function AtlasMapViewport({ viewControls, onProjection, sceneControls, onOverviewModeChange, overviewDataState, ...props }: AtlasMapViewportProps) {
  // Avoid an extra GPU context on healthy devices. Some browsers expose the
  // constructor but refuse context creation; handle that in the engine callback.
  const [overview, setOverview] = useState<"webgl" | "engine" | null>(() =>
    typeof window !== "undefined" && !window.WebGL2RenderingContext ? "webgl" : null);
  const handleWorkFailure = useCallback((error: Error) => {
    setOverview(/webgl|graphics context/i.test(error.message) ? "webgl" : "engine");
  }, []);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;
  const [WorkMap, setWorkMap] = useState(() => lazy(loadWork));
  const [CesiumMap, setCesiumMap] = useState(() => lazy(loadCesium));
  const [engine, setEngine] = useState<"work" | "globe" | "real">("work");
  const cameraSession = useRef<AtlasCameraSession>({});
  useEffect(() => {
    observeCameraRequests(cameraSession.current, latestPropsRef.current);
  }, [props.focus, props.selectedJobId, props.focusNearbyCompany, props.reframeRequest]);
  const returnToWork = useCallback(() => {
    if (engine === "work") return;
    cameraSession.current.captureView?.();
    setEngine("work");
  }, [engine]);
  const [source, setSource] = useState<SceneSource>(GLOBE_SCENE_SOURCE);
  const [quality, setQuality] = useState<SceneQuality>(() => (isPerfLiteActive() ? "economy" : "balanced"));
  const [surface, setSurface] = useState<SceneSurface>("local");
  const [surfaceStatus, setSurfaceStatus] = useState<SceneSurfaceStatus>("local");
  useEffect(() => {
    const downgradeIfNeeded = () => {
      if (isPerfLiteActive()) {
        setQuality("economy");
        if (engine === "globe") returnToWork();
      }
    };
    const forceDowngrade = () => {
      setQuality("economy");
      returnToWork();
    };
    window.addEventListener(PERF_LITE_CHANGED_EVENT, downgradeIfNeeded);
    window.addEventListener(PERF_ATLAS_DOWNGRADE_EVENT, forceDowngrade);
    return () => {
      window.removeEventListener(PERF_LITE_CHANGED_EVENT, downgradeIfNeeded);
      window.removeEventListener(PERF_ATLAS_DOWNGRADE_EVENT, forceDowngrade);
    };
  }, [engine, returnToWork]);
  const [landmarksOpen, setLandmarksOpen] = useState(false);
  const canTour = showLandmarkPicker(props);
  const [settings, setSettings] = useState(false), [configReason, setConfigReason] = useState<"general" | "real-setup">("general"), [provider, setProvider] = useState<"google" | "tileset">("google");
  const settingsPresence = useAnimatedPresence(settings, 150);
  const [key, setKey] = useState(""), [url, setUrl] = useState(""), [credit, setCredit] = useState("");
  const [consent, setConsent] = useState(false), [configError, setConfigError] = useState("");
  const [status, setStatus] = useState<SceneStatus>({ phase: "loading", rootRequests: 0 });
  const [attempt, setAttempt] = useState(0);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLDialogElement>(null);
  const options = useRef<HTMLDetailsElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const realKeyInput = useRef<HTMLInputElement>(null);
  const closeSettings = useCallback(() => {
    settingsPanel.current?.close?.();
    setSettings(false);
    setConfigReason("general");
    (returnFocus.current ?? settingsTrigger.current)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!settings) return;
    const panel = settingsPanel.current;
    if (panel && !panel.open) panel.showModal?.();
    if (configReason === "real-setup" && realKeyInput.current) {
      realKeyInput.current.focus();
      return;
    }
    settingsPanel.current?.focus();
  }, [settings, configReason, provider]);
  useEffect(() => {
    if (!settings) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [settings, closeSettings]);
  useEffect(() => {
    const details = options.current;
    if (!details) return;
    const dismiss = (e: Event) => {
      if (details.open && !details.contains(e.target as Node)) details.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [overview]);
  const nativeCamera = useRef<NativeSceneCamera | undefined>(undefined);
  const sharedCamera = useRef<AtlasCamera | undefined>(props.initialView);
  const cameraFrame = useRef<{ key: string | undefined } | undefined>(
    props.restoreInitialView && props.initialView ? { key: props.framingKey } : undefined,
  );
  const revision = useRef(props.resetRevision);
  if (revision.current !== props.resetRevision) {
    revision.current = props.resetRevision;
    sharedCamera.current = props.initialView;
    nativeCamera.current = undefined;
    cameraFrame.current = props.restoreInitialView && props.initialView ? { key: props.framingKey } : undefined;
  }
  const flat = props.visual?.viewMode === "flat";
  const showWork = engine === "work" || flat;
  useEffect(() => {
    if (!canTour || !showWork) setLandmarksOpen(false);
  }, [canTour, showWork]);
  const sameFrame = !cameraFrame.current || cameraFrame.current.key === props.framingKey;
  const handleWorkViewChange = useCallback((view: AtlasCamera & { bounds: [number, number, number, number] }) => {
    const current = latestPropsRef.current;
    if (revision.current !== current.resetRevision) return;
    if (!sameCameraView(sharedCamera.current, view)) nativeCamera.current = undefined;
    sharedCamera.current = view;
    cameraFrame.current = { key: current.framingKey };
    current.onViewChange?.(view);
  }, []);
  const handleCesiumViewChange = useCallback((view: AtlasCamera & { bounds: [number, number, number, number] }) => {
    const current = latestPropsRef.current;
    if (revision.current === current.resetRevision) {
      sharedCamera.current = view;
      cameraFrame.current = { key: current.framingKey };
      current.onViewChange?.(view);
    }
  }, []);
  const handleNativeCamera = useCallback((view: NativeSceneCamera) => {
    if (revision.current === latestPropsRef.current.resetRevision) nativeCamera.current = view;
  }, []);
  function retryRenderer() {
    if (showWork) setWorkMap(() => lazy(loadWork));
    else { setCesiumMap(() => lazy(loadCesium)); setStatus({ phase: "loading", rootRequests: status.rootRequests }); }
    setAttempt(value => value + 1);
  }
  function selectEngine(next: "work" | "globe" | "real") {
    if (options.current) options.current.open = false;
    if (next === "real" && source.kind === "globe") {
      if (settings && configReason === "real-setup") {
        closeSettings();
      } else {
        returnFocus.current = options.current?.querySelector("summary") ?? settingsTrigger.current;
        setConfigReason("real-setup");
        setSettings(true);
      }
      return;
    }
    if (showWork !== (next === "work")) cameraSession.current.captureView?.();
    if (next !== "work" && flat && onProjection) onProjection("spatial");
    if (settings) closeSettings();
    if (next === engine && !flat) return;
    if (next !== "work") setStatus({ phase: "loading", rootRequests: 0 });
    setEngine(next);
  }
  function useRealScene() {
    if (!consent) { setConfigError("请先确认该数据源的使用权限、网络请求与可能的费用。"); return; }
    try {
      const next = validateSceneSource(provider === "google" ? { kind: "google", apiKey: key } : { kind: "tileset", url, attribution: credit });
      if (showWork) cameraSession.current.captureView?.();
      if (flat) onProjection?.("spatial");
      if (engine === "real" && JSON.stringify(next) === JSON.stringify(source)) {
        if (status.phase === "error") retryRenderer();
      } else {
        setSource(next); setStatus({ phase: "loading", rootRequests: 0 }); setEngine("real");
      }
      closeSettings(); setConfigError("");
    } catch (error) { setConfigError(error instanceof Error ? error.message : "配置无效。"); }
  }
  if (overview) return <div className={`atlas-map-viewport ${props.visual?.theme ?? "light"}`} data-atlas-renderer="viewport">
    <div className="atlas-scene-sourcebar">
      <div className="atlas-svg-heading" role="status"><strong>二维概览</strong><span>{overview === "webgl" ? "WebGL2 不可用" : "图形引擎加载失败"}</span></div>
      {onOverviewModeChange && !onProjection && <div role="group" aria-label="地图范围">
        <button type="button" aria-pressed={props.mode === "global"} onClick={() => onOverviewModeChange("global")}>全球</button>
        <button type="button" aria-pressed={props.mode === "domestic"} onClick={() => onOverviewModeChange("domestic")}>国内</button>
      </div>}
      <button type="button" onClick={() => { closeSettings(); setEngine("work"); setOverview(null); retryRenderer(); }}>重试完整地图</button>
    </div>
    <div className="atlas-scene-stage"><AtlasSvgOverview dataState={overviewDataState} key={`${props.mode}:${props.resetRevision}`} {...props} onViewChange={handleWorkViewChange} /></div>
  </div>;
  return <div className={`atlas-map-viewport ${props.visual?.theme ?? "light"}`} data-atlas-renderer="viewport" data-settings-open={settingsPresence.mounted} data-settings-phase={settingsPresence.mounted ? settingsPresence.phase : undefined}>
    <div className="atlas-scene-sourcebar" aria-label="地图渲染来源">
      {onProjection && <div role="group" aria-label="地图视图" className="atlas-projections">
        <button type="button" aria-label="平面视角 2D" aria-pressed={flat} onClick={event => { selectEngine("work"); onProjection("flat", event.detail > 0); }}>平面</button>
        <button type="button" aria-label="空间视角 3D" aria-pressed={!flat && showWork} onClick={event => { selectEngine("work"); onProjection("spatial", event.detail > 0); }}>{props.mode === "global" ? "地球" : "立体"}</button>
      </div>}
      {showWork && canTour && <button type="button" className="atlas-tour-trigger" aria-label="地标漫游"
        title="地标漫游" aria-haspopup="dialog" aria-expanded={landmarksOpen}
        onClick={() => {
          if (options.current?.open) options.current.open = false;
          setLandmarksOpen(true);
        }}>
        <Building2 size={15} aria-hidden /><span><span>地标</span>漫游</span>
      </button>}
      {viewControls}
      <details className="atlas-scene-options" ref={options} onKeyDown={event => {
        if (event.key === "Escape" && options.current?.open) {
          event.stopPropagation(); event.preventDefault(); options.current.open = false;
          options.current.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label="更多地图选项">{showWork ? <>图层<span className="atlas-layer-caption">与视角</span></> : engine === "globe" ? "三维地球" : "实景 3D"} ▾</summary>
        <div role="group" aria-label="选择地图模式" className="atlas-scene-options-list" onClick={event => {
          if (!(event.target instanceof Element) || !event.target.closest("button") || !options.current?.open) return;
          options.current.open = false;
          options.current.querySelector("summary")?.focus({ preventScroll: true });
        }}>
          <button type="button" aria-pressed={showWork} onClick={() => selectEngine("work")}>工作地图</button>
          <button type="button" aria-pressed={!flat && engine === "globe"} disabled={flat && !onProjection} title="查看立体地球与城市分布" onClick={() => selectEngine("globe")}>三维地球</button>
          <button type="button" aria-pressed={!flat && engine === "real"} disabled={flat && !onProjection} title={source.kind === "globe" ? "需要配置授权数据源" : "查看实景建筑"} onClick={() => selectEngine("real")}>实景 3D</button>
          {sceneControls}
          <button type="button" ref={settingsTrigger} className="atlas-scene-config-trigger" onClick={() => {
            if (settings) { closeSettings(); return; }
            const menu = options.current;
            returnFocus.current = menu?.open ? menu.querySelector("summary") : settingsTrigger.current;
            if (menu) menu.open = false;
            setConfigReason("general"); setSettings(true);
          }} aria-haspopup="dialog" aria-expanded={settings}>数据与画质</button>
        </div>
      </details>
      <MapWindowButton />
    </div>
    {settingsPresence.mounted && <dialog onCancel={event => { event.preventDefault(); closeSettings(); }} className="atlas-scene-config" data-presence={settingsPresence.phase} onAnimationEnd={settingsPresence.onAnimationEnd} aria-label="三维地图配置" ref={settingsPanel} tabIndex={-1} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSettings(); } }}>
      <header><strong>{configReason === "real-setup" ? "配置实景 3D 数据源" : "实景数据与画质"}</strong><button type="button" aria-label="关闭三维配置" onClick={closeSettings}>关闭</button></header>
      {configReason === "real-setup" && (
        <div className="atlas-scene-setup-banner" role="status">
          <strong>启用「实景 3D」需先配置数据源</strong>
          <span>填写 Google Map Tiles API Key 或自有 3D Tiles 地址，勾选确认后点击「加载实景数据」即可切换。</span>
        </div>
      )}
      <div className="atlas-scene-compact-row">
        <label>三维画质<select aria-label="三维画质" value={quality} onChange={event => setQuality(event.target.value as SceneQuality)}>{Object.entries(SCENE_QUALITY).map(([value, profile]) => <option value={value} key={value}>{profile.label}</option>)}</select></label>
        <label>地球底图<select aria-label="地球底图" disabled={props.basemap === null} value={props.basemap === null ? "local" : surface} onChange={event => setSurface(event.target.value as SceneSurface)}><option value="local">本地概略地球</option><option value="streets">在线道路底图</option></select></label>
      </div>
      <label>实景数据源<select aria-label="实景数据源" value={provider} onChange={event => { setProvider(event.target.value as "google" | "tileset"); setConsent(false); setConfigError(""); }}><option value="google">Google Photorealistic 3D Tiles</option><option value="tileset">自有 / 获准使用的 3D Tiles</option></select></label>
      {provider === "google" ? <><label>Map Tiles API Key<input ref={realKeyInput} type="password" autoComplete="off" spellCheck={false} value={key} onChange={event => setKey(event.target.value)} placeholder="仅保留在当前页面内存" /></label><p className="atlas-scene-coverage-note">需启用计费；上海等国内街区的实景覆盖尚未验证。</p><details className="atlas-scene-help"><summary>权限、隐私与覆盖说明</summary><p>{props.basemap === null ? "当前地图使用离线配置。" : "道路底图使用注册的 OpenStreetMap 栅格服务，按当前视野加载并保留署名。"}</p><p>Key 会随地图请求发送至 Google，浏览器可见；请按实际接入方式限制 Key。不会读取简历、岗位正文或家庭地址。</p><p>接入成功不代表该街区有实景建筑。三维地球本身不等于卫星影像。</p><a href="https://developers.google.com/maps/documentation/tile/3d-tiles" target="_blank" rel="noreferrer">服务设置、覆盖与使用要求 ↗</a></details></> : <><label>tileset.json 地址<input ref={realKeyInput} type="url" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://your-provider/tileset.json" /></label><label>数据来源署名<input value={credit} onChange={event => setCredit(event.target.value)} maxLength={500} /></label><p className="atlas-scene-coverage-note">需允许浏览器跨域加载并拥有使用许可；不下载离线包。</p></>}
      <label className="atlas-scene-consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />我已确认使用权限与请求范围，了解供应商可能计费。</label>
      {configError && <p role="alert">{configError}</p>}
      <div className="atlas-scene-config-actions"><button type="button" onClick={useRealScene} disabled={flat && !onProjection}>加载实景数据</button><button type="button" onClick={() => { returnToWork(); setSource(GLOBE_SCENE_SOURCE); setKey(""); setUrl(""); setCredit(""); setConsent(false); setConfigError(""); closeSettings(); }}>清除本页凭据并返回工作地图</button></div>
    </dialog>}
    <div className="atlas-scene-stage">
      <RendererBoundary key={`${showWork ? "work" : "cesium"}:${attempt}`} onFailure={showWork ? () => setOverview("engine") : undefined} onRetry={retryRenderer} resetRevision={props.resetRevision} onWork={() => selectEngine("work")}><Suspense fallback={<div className="atlas-scene-preparing" role="status">正在准备地图引擎，岗位列表可继续使用。</div>}>
        {showWork ? <WorkMap key={`${props.resetRevision}:${attempt}`} {...props} landmarkPicker={canTour ? { open: landmarksOpen, setOpen: setLandmarksOpen } : undefined} cameraSession={cameraSession.current} initialView={sameFrame ? sharedCamera.current : undefined} restoreInitialView={(Boolean(props.restoreInitialView) || Boolean(cameraFrame.current)) && sameFrame} onViewChange={handleWorkViewChange} onError={handleWorkFailure} />
          : <CesiumMap key={attempt} {...props} cameraSession={cameraSession.current} initialView={sameFrame ? sharedCamera.current : undefined} restoreInitialView={(Boolean(props.restoreInitialView) || Boolean(cameraFrame.current)) && sameFrame} source={engine === "globe" ? GLOBE_SCENE_SOURCE : source} quality={quality} surface={surface} onSurfaceChange={setSurface} onSurfaceStatus={setSurfaceStatus} nativeCamera={sameFrame ? nativeCamera.current : undefined}
              onViewChange={handleCesiumViewChange}
              onNativeCamera={handleNativeCamera} onStatus={setStatus} />}
      </Suspense></RendererBoundary>
      {!showWork && status.phase === "loading" && <div className="atlas-scene-status" role="status"><strong>正在加载三维数据</strong><span>岗位列表与搜索可继续使用，不必等待地图。</span></div>}
      {!showWork && status.phase === "error" && <div className="atlas-scene-status is-error" role="alert"><strong>{status.failure?.title}</strong><span>{status.failure?.detail}</span><div><button type="button" onClick={retryRenderer}>重试三维场景</button><button type="button" onClick={() => selectEngine("work")}>返回工作地图</button></div></div>}
    </div>
    {!showWork && (surfaceStatus === "unavailable" || engine === "real" && status.phase === "ready") &&
      <div className="atlas-scene-caption" role="status">{surfaceStatus === "unavailable" ? "道路底图不可用，已回到本地地球" :
        status.tiles?.visible ? "实景图像仅供环境参考" : "数据源已连接，等待当前区域的实景瓦片"}</div>}
  </div>;
}

export default memo(AtlasMapViewport);
