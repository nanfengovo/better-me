import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Map, ChevronRight, Compass, Layers, List, MapPin, Minus, Plus, Radar, X } from "lucide-react";
import type { AtlasPrototypeProps } from "../prototypes/types";
import type { CesiumAtlasHandle, NativeSceneCamera, SceneStats, SceneStatus } from "./cesium-runtime";
import type { SceneQuality, SceneSource, SceneSurface, SceneSurfaceStatus } from "./config";
import { describeSceneFailure } from "./config";
import { mapBucketPrecisionLabel } from "../prototypes/map-performance";
import { mappableCities, CITY_DETAIL_ZOOM } from "../city-distribution";
import { isSceneOffice } from "./scene-model";
import { activeMapFocus } from "../map-focus";
import { useAnimatedPresence } from "../../../lib/useAnimatedPresence";
import "cesium/Build/Cesium/Widgets/CesiumWidget/CesiumWidget.css";

export type CesiumAtlasProps = AtlasPrototypeProps & {
  source: SceneSource; quality: SceneQuality; surface: SceneSurface; onStatus: (status: SceneStatus) => void;
  onSurfaceChange?: (surface: SceneSurface) => void;
  onSurfaceStatus: (status: SceneSurfaceStatus) => void;
  nativeCamera?: NativeSceneCamera; onNativeCamera: (view: NativeSceneCamera) => void;
};

function CesiumAtlas(props: CesiumAtlasProps) {
  const host = useRef<HTMLDivElement>(null), latest = useRef(props), runtime = useRef<CesiumAtlasHandle | undefined>(undefined);
  latest.current = props;
  const [candidates, setCandidates] = useState<string[]>([]);
  const [cityIds, setCityIds] = useState<string[]>();
  const [addressesOpen, setAddressesOpen] = useState(false);
  const [addressQuery, setAddressQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(100);
  const [stats, setStats] = useState<SceneStats>();
  const cityTrigger = useRef<HTMLButtonElement>(null);
  const listTrigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLElement>(null);
  const closePicker = useCallback(() => {
    setCityIds(undefined); setCandidates([]); setAddressesOpen(false); (cityTrigger.current?.getAttribute("aria-expanded") === "true" ? cityTrigger : listTrigger).current?.focus();
  }, []);
  const activate = useCallback((id: string, locate = false) => {
    const bucket = latest.current.buckets.find(bucket => bucket.id === id);
    if (!bucket || !isSceneOffice(bucket)) return;
    if (locate) runtime.current?.fitBuckets([id]);
    latest.current.onPick?.(bucket); latest.current.onActivateBucket?.(bucket);
    if (locate) closePicker();
    else { setCandidates([]); setAddressesOpen(false); }
  }, [closePicker]);
  useEffect(() => {
    let stopped = false;
    // Deferred import lets StrictMode's discarded mount exit without creating a Viewer/root request.
    void import("./cesium-runtime").then(({ createCesiumAtlas }) => {
      if (stopped || !host.current) return;
      const current = latest.current;
      const handle = createCesiumAtlas(host.current, current, { status: value => latest.current.onStatus(value),
        chooseCities: group => {
          if (group.length === 1) { latest.current.onSelectCityReference?.(group[0]!.id); return; }
          setAddressesOpen(false); setCandidates([]); setCityIds(group.map(city => city.id));
          setAddressQuery(""); setVisibleLimit(100);
        },
        pick: ids => {
          setCityIds(undefined);
          if (ids.length === 1) activate(ids[0]!);
          else { setAddressesOpen(false); setCandidates(ids); setAddressQuery(""); setVisibleLimit(100); }
        }, camera: view => latest.current.onNativeCamera(view), stats: setStats, surfaceStatus: status => latest.current.onSurfaceStatus(status), initialCamera: current.nativeCamera });
      runtime.current = handle; handle.quality(current.quality); handle.source(current.source); handle.surface(current.surface);
    }).catch(error => { if (!stopped) latest.current.onStatus({ phase: "error", rootRequests: 0, failure: describeSceneFailure(error) }); });
    return () => { stopped = true; runtime.current?.dispose(); runtime.current = undefined; };
  }, [activate]);
  useEffect(() => { runtime.current?.update(props); }, [props]);
  useEffect(() => { runtime.current?.quality(props.quality); }, [props.quality]);
  useEffect(() => { runtime.current?.source(props.source); }, [props.source]);
  useEffect(() => { runtime.current?.surface(props.surface); }, [props.surface]);
  const office = useMemo(() => props.buckets.filter(isSceneOffice), [props.buckets]);
  const selectedCandidates = useMemo(() => {
    const ids = new Set(candidates);
    return office.filter(bucket => ids.has(bucket.id));
  }, [office, candidates]);
  const coordinateCount = useMemo(() => new Set(selectedCandidates.map(bucket => `${bucket.longitude},${bucket.latitude}`)).size, [selectedCandidates]);
  const candidateMode = candidates.length > 0;
  const cities = useMemo(() => mappableCities(props.cityReferences), [props.cityReferences]);
  const cityMode = cityIds !== undefined;
  const citySource = useMemo(() => {
    if (!cityIds?.length) return cities;
    const ids = new Set(cityIds);
    return cities.filter(city => ids.has(city.id));
  }, [cities, cityIds]);
  const atStreet = stats?.detail === "exact" || (typeof stats?.detail === "number" && stats.detail >= CITY_DETAIL_ZOOM);
  const pickerOpen = cityMode || addressesOpen || candidateMode;
  const pickerPresence = useAnimatedPresence(pickerOpen, 150);
  useEffect(() => {
    if (pickerOpen) picker.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [pickerOpen, cityMode, pickerPresence.mounted]);
  const source = cityMode ? citySource : candidateMode ? selectedCandidates : office;
  const matches = useMemo(() => {
    const query = addressQuery.trim().toLocaleLowerCase();
    return query ? source.filter(bucket => bucket.label.toLocaleLowerCase().includes(query)) : source;
  }, [source, addressQuery]);
  const focus = activeMapFocus(props.focus, props.selectedJobId);
  return <div className="atlas-cesium" data-atlas-renderer="cesium">
    <div ref={host} className="atlas-cesium-canvas" aria-label="三维岗位地球，可拖动旋转、滚轮缩放" />
    <div className="atlas-cesium-head">
    {cities.length > 0 && <button type="button" ref={cityTrigger} className="atlas-cesium-addresses" aria-expanded={cityMode} onClick={() => {
      if (cityMode) closePicker();
      else { setCandidates([]); setAddressesOpen(false); setCityIds([]); setAddressQuery(""); setVisibleLimit(100); }
    }}><List size={16} aria-hidden />城市参考 <b>{cities.length}</b></button>}
    {office.length > 0 && <button type="button" ref={listTrigger} className="atlas-cesium-addresses" onClick={() => {
      if (addressesOpen && !candidateMode) closePicker();
      else { setCityIds(undefined); setCandidates([]); setAddressQuery(""); setVisibleLimit(100); setAddressesOpen(true); }
    }} aria-expanded={addressesOpen || candidateMode}><MapPin size={16} aria-hidden />办公地址 <b>{office.length.toLocaleString()}</b></button>}
    {atStreet && !office.length && cities.length > 0 && props.onReturnToDistribution &&
      <button type="button" className="atlas-cesium-addresses" onClick={props.onReturnToDistribution}>暂无办公点 · 返回城市分布</button>}
    {props.source.kind === "globe" && props.basemap !== null && props.onSurfaceChange && (
      <button
        type="button"
        className="atlas-cesium-surface-toggle"
        aria-pressed={props.surface === "streets"}
        title={props.surface === "streets" ? "切换回离线本地概略地球" : "在三维地球上叠加高精度在线街道纹理"}
        onClick={() => props.onSurfaceChange?.(props.surface === "streets" ? "local" : "streets")}
      >
        <Map size={15} aria-hidden="true" />
        <span>{props.surface === "streets" ? "街道纹理 · 开" : "启用街道纹理"}</span>
      </button>
    )}
    {stats?.canScan && props.onScanViewportArea && <button type="button" className="atlas-cesium-scan" title="以当前三维视野中心为目标探测周边企业" onClick={() => runtime.current?.scanViewport()}><Radar size={15} aria-hidden="true" /> 扫此区域企业</button>}
    {focus && <div className="atlas-cesium-focus-note">{focus.label ?? focus.locationLabel ?? "所选地点"}{focus.estimated ? " · 临时估算，不代表办公地址" : " · 来源坐标"}</div>}</div>
    <div className="atlas-cesium-navigation" role="group" aria-label="三维相机控制">
      <button type="button" title="放大" aria-label="放大三维地图" onClick={() => runtime.current?.navigate("in")}><Plus size={19}/></button>
      <button type="button" title="缩小" aria-label="缩小三维地图" onClick={() => runtime.current?.navigate("out")}><Minus size={19}/></button>
      <button type="button" title="朝北" aria-label="三维地图朝北" onClick={() => runtime.current?.navigate("north")}><Compass size={19}/></button>
      <span className="atlas-cesium-nav-divider" />
      <button type="button" title="俯视" aria-label="俯视三维地图" onClick={() => runtime.current?.navigate("overhead")}><Map size={19}/></button>
      <button type="button" title="倾斜视角" aria-label="倾斜三维地图" onClick={() => runtime.current?.navigate("tilt")}><Layers size={19}/></button>
    </div>
    {pickerPresence.mounted && <section ref={picker} tabIndex={-1} className="atlas-cesium-picker" data-presence={pickerPresence.phase} onAnimationEnd={pickerPresence.onAnimationEnd} role="dialog" aria-label={cityMode ? "选择城市参考" : candidateMode ? "选择地图标记中的地址" : "选择办公地址"} onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); closePicker(); } }}>
      <header><div><strong>{cityMode ? "按城市查看岗位" : candidateMode ? coordinateCount > 1 ? "区域聚合地址" : "同坐标地址" : "来源办公地址"}</strong><span>{source.length.toLocaleString()} {cityMode ? "个城市参考点" : "个地址"}{candidateMode && coordinateCount > 1 ? ` · ${coordinateCount} 个坐标` : ""}</span></div><button type="button" aria-label={cityMode ? "关闭城市列表" : "关闭地址列表"} onClick={closePicker}><X size={18}/></button></header>
      {candidateMode && coordinateCount > 1 && <button className="atlas-cesium-fit" type="button" onClick={() => { runtime.current?.fitBuckets(selectedCandidates.map(bucket => bucket.id)); closePicker(); }}>放大到这组地址 <ChevronRight size={16}/></button>}
      <input aria-label={cityMode ? "筛选城市" : "筛选办公地址"} value={addressQuery} onChange={event => { setAddressQuery(event.target.value); setVisibleLimit(100); }} placeholder={cityMode ? "搜索城市" : "搜索地址"} />
      <div className="atlas-cesium-picker-list">{matches.slice(0, visibleLimit).map(bucket => <button type="button" key={bucket.id}
          aria-pressed={cityMode ? props.selectedCityId === bucket.id : props.selectedBucketId === bucket.id}
          onClick={() => {
          if (cityMode) { props.onSelectCityReference?.(bucket.id); closePicker(); }
          else activate(bucket.id, true);
        }}><MapPin size={16} aria-hidden="true"/><div><strong>{bucket.label}</strong><span>{bucket.jobCount} 个岗位 · {mapBucketPrecisionLabel(bucket)}</span></div><ChevronRight size={16} aria-hidden="true"/></button>)}
        {matches.length > visibleLimit && <button type="button" className="atlas-cesium-more" onClick={() => setVisibleLimit(limit => limit + 100)}>显示更多（{Math.min(visibleLimit, matches.length).toLocaleString()} / {matches.length.toLocaleString()}）</button>}
        {!matches.length && <p>{cityMode ? "没有匹配的城市。" : source.length ? "没有匹配的地址。" : "当前结果中没有这组来源地址。"}</p>}
      </div>
    </section>}
  </div>;
}

export default memo(CesiumAtlas);
