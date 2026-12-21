import { useEffect, useRef, useState } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { ArrowLeft, ChevronLeft, ChevronRight, Crosshair, LoaderCircle, MapPin, Moon, Sun, Sunset } from "lucide-react";
import type { DistrictHeights } from "../buildings3d/district-heights";
import type { BuildingLayerVisualMode } from "../buildings3d/mercator-camera-math";
import type { streetFlight, StreetPhase } from "../buildings3d/street-flight";
import type { OfficeVolume } from "./building-depth";
import "./street-explorer.css";

export interface StreetVisit {
  map: MapLibreMap;
  maxDpr: number;
  volume: OfficeVolume;
  grid?: DistrictHeights;
  light: BuildingLayerVisualMode;
  address: string;
}

const lights = [["street", "日间", Sun], ["evening", "夕照", Sunset], ["dark", "夜景", Moon]] as const;

export function StreetExplorer({ visit, themeKey, day, onClose }: { visit: StreetVisit; themeKey: string; day: boolean; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const flight = useRef<Awaited<ReturnType<typeof streetFlight>> | undefined>(undefined);
  const [phase, setPhase] = useState<StreetPhase>("loading");
  const [light, setLight] = useState(visit.light);
  const lastTheme = useRef(themeKey);
  const pendingLight = useRef(visit.light);
  useEffect(() => {
    if (lastTheme.current === themeKey) return;
    lastTheme.current = themeKey;
    pendingLight.current = day ? "street" : "dark";
    setLight(pendingLight.current);
    flight.current?.setMode(pendingLight.current);
  }, [themeKey, day]);
  const [error, setError] = useState("");
  const [distance, setDistance] = useState(0);
  const [track, setTrack] = useState<{ min: number; max: number }>();
  const [offset, setOffset] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;
  const leave = () => {
    if (phase === "error" || !flight.current) close.current();
    else flight.current.leave();
  };

  useEffect(() => {
    const view = canvas.current;
    if (!view) return;
    const controller = new AbortController();
    const fail = (message: string) => {
      if (controller.signal.aborted) return;
      flight.current?.dispose();
      flight.current = undefined;
      view.style.opacity = "0";
      setError(message);
      setPhase("error");
    };
    // The viewport toolbar is intentionally usable while walking (e.g.
    // expanding the window). Escape there should still return to the map.
    const panel = view.closest(".atlas-map-viewport");
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !(event.target instanceof Element) ||
        !panel?.contains(event.target) || !event.target.closest(".atlas-scene-sourcebar") ||
        panel.querySelector("dialog[open], details[open]")) return;
      event.preventDefault();
      if (flight.current) flight.current.leave();
      else close.current();
    }, { signal: controller.signal });
    const previous = document.activeElement;
    const controls = Array.from(view.parentElement?.parentElement?.children ?? [])
      .filter((element): element is HTMLElement => element instanceof HTMLElement && !element.inert && element !== view.parentElement);
    controls.forEach(element => { element.inert = true; });
    view.focus({ preventScroll: true });
    const { map, volume } = visit;
    const prepare = async () => {
      const [{ prepareStreetScene }, { streetFlight }] = await Promise.all([
        import("../buildings3d/street-scene"), import("../buildings3d/street-flight"),
      ]);
      controller.signal.throwIfAborted();
      const scene = await prepareStreetScene(map, volume, controller.signal, visit.grid);
      controller.signal.throwIfAborted();
      setDistance(Math.round(scene.stand.distance));
      const path = scene.stand.track;
      setTrack(path ? { min: path.min, max: path.max } : undefined);
      setOffset(0);
      const next = await streetFlight(map, view, scene, pendingLight.current, setPhase, () => close.current(), fail, visit.maxDpr,
        (position, metres) => { setOffset(position); setDistance(metres); }, controller.signal);
      if (controller.signal.aborted) next.dispose();
      else {
        flight.current = next;
        next.setMode(pendingLight.current);
      }
    };
    void prepare().catch((cause: unknown) => {
      if (!controller.signal.aborted) fail(cause instanceof Error && /[\u4e00-\u9fa5]/.test(cause.message)
        ? cause.message : "暂时无法绘制这片街区，可返回地图查看天际线");
    });
    return () => {
      controller.abort();
      flight.current?.dispose();
      flight.current = undefined;
      controls.forEach(element => { element.inert = false; });
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [visit]);

  return (
    <section className="atlas-street-scene" data-phase={phase} role="region" aria-label="街头视角"
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); leave(); return; }
        if (phase !== "look" || event.target === canvas.current || event.metaKey || event.ctrlKey || event.altKey) return;
        const key = event.key.toLowerCase();
        if (track && (key === "a" || key === "d")) {
          event.preventDefault();
          flight.current?.stepBy(key === "a" ? -1 : 1);
        } else if (key === "home" && !(event.target instanceof HTMLInputElement)) {
          event.preventDefault();
          flight.current?.reset();
        }
      }}>
      <canvas ref={canvas} tabIndex={0} aria-label={`拖动或按方向键环顾，滚轮或双指缩放，${track ? "A 和 D 沿街移动，" : ""}Home 复位，Esc 返回地图`} />
      <div className="atlas-street-top">
        <button type="button" onClick={leave}><ArrowLeft size={16} aria-hidden />返回地图</button>
        {phase === "look" && <div className="atlas-street-light" role="group" aria-label="选择光照">
          {lights.map(([id, text, Icon]) => (
            <button key={id} type="button" aria-pressed={id === light} onClick={() => {
              pendingLight.current = id;
              setLight(id);
              flight.current?.setMode(id);
            }}><Icon size={15} aria-hidden />{text}</button>
          ))}
        </div>}
      </div>
      {(phase === "loading" || phase === "error") && <div className="atlas-street-wait" role="status">
        {phase === "error" ? error : <><LoaderCircle size={17} aria-hidden />正在准备街区模型</>}
      </div>}
      {phase === "look" && <div className="atlas-street-caption">
        <div className="atlas-street-place">
          <MapPin size={18} aria-hidden />
          <div><strong>{visit.address || "选中办公楼"}</strong>
            <span>距楼约 {distance} 米<span className="atlas-street-hint"> · 拖动环顾，滚轮或双指缩放</span></span></div>
        </div>
        <div className="atlas-street-navigation">
          {track && <div className="atlas-street-track" role="group" aria-label="沿街移动">
            <button type="button" aria-label="沿街后移" title="沿街后移 (A)" aria-keyshortcuts="A"
              disabled={offset <= track.min} onClick={() => flight.current?.stepBy(-1)}><ChevronLeft size={17} aria-hidden /></button>
            <label>沿街<input type="range" min={track.min} max={track.max} step={.5} value={offset}
              aria-label="沿街机位" aria-valuetext={offset ? `沿街${offset > 0 ? "前移" : "后移"}${Math.abs(offset)}米，距楼约${distance}米` : "起点"}
              onChange={e => flight.current?.moveTo(e.currentTarget.valueAsNumber, true)} /></label>
            <button type="button" aria-label="沿街前移" title="沿街前移 (D)" aria-keyshortcuts="D"
              disabled={offset >= track.max} onClick={() => flight.current?.stepBy(1)}><ChevronRight size={17} aria-hidden /></button>
          </div>}
          <button type="button" title="重新对准办公楼" aria-label="对准楼宇" onClick={() => flight.current?.reset()}>
            <Crosshair size={16} aria-hidden /><span>对准楼宇</span>
          </button>
        </div>
      </div>}
      <small className="atlas-street-source">{visit.grid ? <><a href={`${import.meta.env.BASE_URL}legal/geography/`} target="_blank" rel="noreferrer">CNBH 估算</a> · </> : "地图建模 · "}OpenFreeMap · OpenMapTiles · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a></small>
    </section>
  );
}
