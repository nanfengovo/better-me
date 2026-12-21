import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Crosshair, Minus, Plus, X } from "lucide-react";
import { activeMapFocus, mapFocusCameraOptions, mapFocusCompactPrecisionLabel } from "./map-focus";
import { frameSearchMap } from "./map-frame";
import { mapBucketPrecisionLabel, mappableOfficeBuckets } from "./prototypes/map-performance";
import { loadBoundary, NATURAL_EARTH_CREDIT, type AtlasPrototypeProps, type BoundaryFeature } from "./prototypes/types";
import { frameOverview, groupOverviewPoints, moveOverview, overviewPath, pixelsPerDegree, projectY, unprojectY,
  zoomOverview, type OverviewPoint, type OverviewView } from "./svg-overview";
import { mappableCities, matchesCity } from "./city-distribution";
import "./svg-overview.css";

const MapShapes = memo(function MapShapes({ features, selected }: { features: BoundaryFeature[]; selected?: string }) {
  const paths = useMemo(() => features.map(feature => ({ id: feature.id, d: overviewPath(feature) })), [features]);
  return <>{paths.map(path => <path key={path.id} data-region={path.id} data-active={path.id === selected} d={path.d}
    fillRule="evenodd" vectorEffect="non-scaling-stroke" />)}</>;
});
const world = (value: number) => Math.min(180, Math.max(-180, value));
const describe = ({ bucket, city }: OverviewPoint) =>
  [bucket.label, city ? "城市估算 · 非办公地址" : mapBucketPrecisionLabel(bucket), bucket.jobCount + " 个岗位"].join(" · ");

export function AtlasSvgOverview(props: AtlasPrototypeProps & { dataState?: "loading" | "failed" | "ready" }) {
  const surface = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 720, height: 440 });
  const [features, setFeatures] = useState<BoundaryFeature[] | null>();
  const [manual, setManual] = useState<OverviewView>();
  const [menu, setMenu] = useState<OverviewPoint[]>();
  const [page, setPage] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number; view: OverviewView } | null>(null);
  const pickRef = useRef<HTMLButtonElement>(null);
  const fromPin = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setFeatures(undefined);
    void loadBoundary(props.mode, abort.signal).then(data => {
      if (!abort.signal.aborted) setFeatures(data.features.length ? data.features : null);
    }).catch(() => { if (!abort.signal.aborted) setFeatures(null); });
    return () => abort.abort();
  }, [props.mode]);

  useEffect(() => {
    const element = surface.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || !entry.contentRect.width || !entry.contentRect.height) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { points, frame } = useMemo(() => {
    const offices = mappableOfficeBuckets(props.buckets);
    const cities = mappableCities(props.cityReferences);
    const project = (bucket: OverviewPoint["bucket"], city: boolean) =>
      ({ bucket, city, x: bucket.longitude, y: projectY(bucket.latitude) });
    return {
      points: [...offices.map(b => project(b, false)), ...cities.map(b => project(b, true))],
      frame: frameSearchMap([...offices, ...cities]),
    };
  }, [props.buckets, props.cityReferences]);
  const fit = useMemo(() => frameOverview(props.mode, size, props.bounds ?? frame?.bounds,
    Math.min(7, props.boundsMaxZoom ?? frame?.maxZoom ?? 7)), [props.mode, size, props.bounds, frame, props.boundsMaxZoom]);
  const focus = activeMapFocus(props.focus, props.selectedJobId);
  const view = manual ?? fit;
  const scale = pixelsPerDegree(view.zoom);
  const positions = useMemo(() => groupOverviewPoints(points, view, size), [points, view, size]);
  const current = useRef(view);
  current.current = view;
  const focusOptions = focus && mapFocusCameraOptions(focus, 16, true);
  const cx = focusOptions?.center[0], cy = focusOptions?.center[1], targetZoom = focusOptions?.zoom;
  const centerX = size.width / 2, centerY = size.height / 2;
  useEffect(() => { setManual(undefined); }, [props.mode, props.framingKey, props.reframeRequest]);
  useEffect(() => { setMenu(undefined); }, [points, props.reframeRequest, props.framingKey]);
  useEffect(() => {
    if (cx === undefined || cy === undefined || targetZoom === undefined) return;
    setManual({ x: cx, y: projectY(cy), zoom: Math.min(targetZoom, 12) });
  }, [cx, cy, focus?.requestId, targetZoom]);

  const { x, y, zoom } = view;
  const notify = props.onViewChange;
  useEffect(() => {
    notify?.({ center: [x, unprojectY(y)], zoom, pitch: 0, bearing: 0,
      bounds: [world(x - centerX / scale), unprojectY(y + centerY / scale), world(x + centerX / scale), unprojectY(y - centerY / scale)] });
  }, [x, y, zoom, scale, centerX, centerY, notify]);
  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const factor = event.deltaMode === 0 ? .003 : .08;
      const delta = Math.max(-1, Math.min(1, -event.deltaY * factor));
      setManual(previous => zoomOverview(previous ?? current.current, delta,
        event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => { if (menu) pickRef.current?.focus(); }, [menu, page]);

  function choose(point: OverviewPoint) {
    setMenu(undefined);
    if (point.city) props.onSelectCityReference?.(point.bucket.id);
    else { props.onPick?.(point.bucket); props.onActivateBucket?.(point.bucket); }
  }
  function closeMenu() {
    setMenu(undefined);
    if (fromPin.current?.isConnected) fromPin.current.focus();
    else surface.current?.focus();
  }
  const step = 2 ** Math.round(Math.log2(84 / scale));
  const grid = step * scale;
  const originX = centerX - x * scale, originY = centerY - y * scale;
  const pinLimit = 36;
  const locationStatus = props.dataState === "failed" ? "岗位查询失败，请在列表中重试"
    : props.dataState === "loading" ? "正在加载岗位位置"
    : !points.length ? "暂无可标注的位置"
    : !positions.length ? "当前视野无标记" : "实心为办公位置 · 空心为城市估算";
  return <div className="atlas-svg-overview" data-atlas-renderer="svg" data-atlas-mode={props.mode} data-atlas-view="flat">
    <div ref={surface} className="atlas-svg-surface" role="region" tabIndex={0}
      aria-label="岗位二维概览，拖动或方向键平移，加减号缩放，Home 显示全部"
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return;
        const moves: Record<string, [number, number]> = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] };
        const offset = moves[event.key];
        if (offset) setManual(moveOverview(view, ...offset));
        else if (event.key === "+" || event.key === "=") setManual(zoomOverview(view, 1));
        else if (event.key === "-") setManual(zoomOverview(view, -1));
        else if (event.key === "Home") setManual(undefined);
        else return;
        event.preventDefault(); event.stopPropagation();
      }}
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary || (event.target as Element).closest("button")) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, view };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (start?.id === event.pointerId) setManual(moveOverview(start.view, start.x - event.clientX, start.y - event.clientY));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
    >
      <svg width="100%" height="100%" aria-hidden="true" className="atlas-svg-land">
        <g transform={`translate(${originX} ${originY}) scale(${scale})`}>
          {features && <MapShapes features={features} selected={props.selectedRegionId} />}
        </g>
      </svg>
      <div className="atlas-svg-grid" style={{ backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${originX % grid}px ${originY % grid}px` }} />
      {positions.map(group => {
        const point = group.points[0]!, count = group.points.length;
        const selected = group.points.some(({ bucket, city }) =>
          city ? bucket.id === props.selectedCityId : bucket.id === props.selectedBucketId);
        const job = props.highlightedJobId || props.selectedJobId;
        const highlighted = job && group.points.some(({ bucket, city }) =>
          city ? matchesCity(bucket, undefined, job) : bucket.jobIds.includes(job));
        const preview = () => props.onPreviewCities?.(group.points.filter(p => p.city).map(p => p.bucket));
        const clear = () => props.onPreviewCities?.();
        const label = count === 1 ? describe(point) : `${count} 个位置，展开选择`;
        return <button key={point.bucket.id + ":" + point.city} data-atlas-pin={count > 1 ? "cluster" : point.city ? "city" : "office"}
          type="button" title={label} aria-label={label} aria-pressed={selected} data-highlighted={highlighted || undefined}
          onMouseEnter={preview} onFocus={preview} onMouseLeave={clear} onBlur={clear}
          style={{ left: group.x, top: group.y }}
          onClick={event => {
            if (count === 1) { choose(point); return; }
            fromPin.current = event.currentTarget; setPage(0); setMenu(group.points);
          }}>{count > 1 ? count : <i />}</button>;
      })}
      {focus && <span className="atlas-svg-focus" style={{ left: originX + focus.longitude * scale, top: originY + projectY(focus.latitude) * scale }}>
        <strong>{focus.label ?? focus.locationLabel ?? "当前定位"}</strong>{mapFocusCompactPrecisionLabel(focus)}
      </span>}
    </div>
    <div className="atlas-svg-caption" role="status">
      <span>{features === null ? "概略边界加载失败" : !features ? "正在加载概略边界" : NATURAL_EARTH_CREDIT}</span>
      <span>{locationStatus}</span>
    </div>
    <div className="atlas-svg-actions" role="group" aria-label="二维地图操作">
      <button type="button" aria-label="放大" title="放大" disabled={zoom >= 16} onClick={() => setManual(zoomOverview(view, 1))}><Plus size={16} /></button>
      <button type="button" aria-label="缩小" title="缩小" disabled={zoom <= -2} onClick={() => setManual(zoomOverview(view, -1))}><Minus size={16} /></button>
      <button type="button" aria-label="显示全部位置" title="显示全部位置" onClick={() => setManual(undefined)}><Crosshair size={16} /></button>
    </div>
    <output className="atlas-svg-coordinates" aria-live="off">{Math.abs(unprojectY(y)).toFixed(4)}°{y > 0 ? "S" : "N"} · {Math.abs(x).toFixed(4)}°{x < 0 ? "W" : "E"}</output>
    {menu && <section className="atlas-svg-menu" aria-label="附近的位置" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); closeMenu(); } }}>
      <header><strong>选择位置 · {menu.length}</strong><button type="button" aria-label="关闭位置选择" onClick={closeMenu}><X size={16} /></button></header>
      {menu.slice(page * pinLimit, (page + 1) * pinLimit).map((item, index) =>
        <button key={item.bucket.id + ":" + item.city} ref={index === 0 ? pickRef : undefined} type="button" onClick={() => choose(item)}>{describe(item)}</button>)}
      {page > 0 && <button type="button" onClick={() => setPage(page - 1)}>上一页</button>}
      {menu.length > (page + 1) * pinLimit && <button type="button" onClick={() => setPage(page + 1)}>下一页</button>}
    </section>}
  </div>;
}
