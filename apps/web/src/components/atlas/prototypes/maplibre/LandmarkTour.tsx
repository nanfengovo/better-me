import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, ArrowUpRight, Building2, Footprints, Pause, X } from "lucide-react";
import type { Map as AtlasMap } from "maplibre-gl";
import type { Building3DController } from "../building-3d-scene";
import { heightWindow, type DistrictHeights } from "../buildings3d/district-heights";
import { tourHeights } from "./tour-heights";
import { LANDMARKS, landmarkMaterialSeed } from "../buildings3d/city-landmarks";
import type { AtlasCamera, AtlasMode } from "../types";
import { type OfficeVolume } from "./building-depth";
import { followStreetArrival } from "./street-arrival";
import { moveAtlasCamera } from "./camera-transition";
import "./landmark-tour.css";

// The ordering also locates the corresponding Blender render in the contact sheet.
const stops = [
  ["ShanghaiTower", "上海", "上海中心大厦", -18],
  ["WorldFinancialCenter", "上海", "环球金融中心", 24],
  ["JinMao", "上海", "金茂大厦", 28],
  ["OrientalPearl", "上海", "东方明珠", -36],
  ["PingAn", "深圳", "平安金融中心", -26],
  ["SpringBamboo", "深圳", "春笋", 16],
  ["KK100", "深圳", "京基一百", -22],
  ["CivicCenter", "深圳", "市民中心", 7],
  ["EmpireState", "纽约", "帝国大厦", -29],
] as const;

export const destinations = stops.map(([key, city, name, bearing], index) => {
  const landmark = LANDMARKS.find(item => item.name === key)!;
  const { height, longitude, latitude } = landmark;
  const volume: OfficeVolume = { height, longitude, latitude, diameter: Math.hypot(...landmark.size),
    landmarkSeed: landmarkMaterialSeed(landmark) };
  return { key, city, name, bearing, volume, index };
});
type Destination = typeof destinations[number];

/** Offset the base below the midpoint, allowing the roof and the neighbouring
 * streets to stay on screen. Broad civic buildings are constrained by width. */
export function landmarkFraming(site: Destination, width: number, height: number) {
  const { volume, bearing } = site;
  const circumference = 40075016.69 * Math.cos(volume.latitude * Math.PI / 180);
  const scale = Math.min(width * .63 / volume.diameter, height * .50 / (volume.height + volume.diameter * .38));
  const zoom = Math.max(13.6, Math.min(17.2, Math.log2(circumference * scale / 512)));
  const offsetY = Math.min(.204 * height, volume.height * scale * .48);
  return { center: [volume.longitude, volume.latitude] as [number, number], zoom, pitch: 58, bearing, offset: [0, offsetY] as [number, number] };
}
export type LandmarkPicker = { open: boolean; setOpen: (open: boolean) => void };
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function Gallery({ mode, close, current, choose }: {
  mode: AtlasMode; close: () => void; current?: string; choose: (site: Destination, street: boolean) => boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [waiting, setWaiting] = useState(false);
  const [street, setStreet] = useState(false);
  useEffect(() => {
    const el = dialog.current;
    const previous = document.activeElement;
    el?.showModal();
    return () => {
      el?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="atlas-tour-gallery" aria-label="地标漫游" data-scope={mode}
    onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className="atlas-tour-body">
      <header><div><h2>地标漫游</h2><p>选择抵达视角和建筑。漫游会保留当前岗位。</p></div>
        <button type="button" aria-label="关闭地标漫游" onClick={close}><X size={17} aria-hidden="true" /></button>
      </header>
      <div className="atlas-tour-arrival" role="group" aria-label="抵达视角">
        <button type="button" aria-pressed={!street} onClick={() => setStreet(false)}>
          <Building2 size={15} aria-hidden />俯瞰楼宇
        </button>
        <button type="button" aria-pressed={street} onClick={() => {
          setStreet(true);
          void import("../buildings3d/street-scene").catch(() => {});
          void import("../buildings3d/street-flight").catch(() => {});
        }}>
          <Footprints size={15} aria-hidden />直达街头
        </button>
      </div>
      <div className="atlas-tour-grid">
        {destinations.filter(site => mode === "global" || site.city !== "纽约").map(site => (
          <button type="button" key={site.key} aria-current={current === site.key ? "location" : undefined}
            aria-label={`飞往${site.city} · ${site.name}`} onClick={() => { if (!choose(site, street)) setWaiting(true); }}>
            <span aria-hidden="true" className="atlas-tour-thumb" style={{
              backgroundImage: `url("${new URL("../buildings3d/landmark-gallery.webp", import.meta.url).href}")`,
              backgroundPosition: `${(site.index % 3) * 50}% ${Math.floor(site.index / 3) * 50}%`,
            }} />
            <span className="atlas-tour-label"><small>{site.city}</small><strong>{site.name}</strong>
              <span>{Math.round(site.volume.height)} 米</span></span>
            <ArrowUpRight className="atlas-tour-arrow" size={15} aria-hidden="true" />
          </button>
        ))}
      </div>
      <footer role="status">{waiting ? "地图正在准备中，请稍后再选。" : "沪深部分周边楼高采用 2020 年遥感估算，仅用于漫游。街区细节取决于地图覆盖。"}</footer>
    </div>
  </dialog>;
}

/** A tour owns only a temporary camera and framing target. No job, address,
 * source feature, route endpoint or user location is added to the data model. */
export function useLandmarkTour(picker: LandmarkPicker | undefined, mode: AtlasMode, mapRef: RefObject<AtlasMap | null>,
  ready: RefObject<boolean>, buildings: RefObject<Building3DController | null>, onEnter: (first: boolean) => void, onReturn: () => void,
  onArrive: () => void, backgroundRegion = -1) {
  const [tour, setTour] = useState<{ site: Destination; from: AtlasCamera; zoom: number } | null>(null);
  const [landing, setLanding] = useState<"street" | "unavailable">();
  const arrival = useRef(onArrive);
  arrival.current = onArrive;
  const [streetReady, setStreetReady] = useState(false);
  const active = picker && tour;
  const [grid, setGrid] = useState<DistrictHeights>();
  const region = active ? heightWindow(active.site.volume.longitude, active.site.volume.latitude) : backgroundRegion;
  useEffect(() => {
    const controller = buildings.current;
    if (region < 0 || !controller?.setTourHeights) return;
    let current = true;
    void tourHeights(region).then(value => {
      if (!current || !value) return;
      controller.setTourHeights?.(value);
      setGrid(value);
    });
    return () => {
      current = false;
      controller.setTourHeights?.(undefined);
      setGrid(undefined);
    };
  }, [region, buildings]);
  useEffect(() => {
    const map = mapRef.current;
    if (!active || !map) return;
    let visible = false;
    const sync = () => {
      const { volume } = active.site;
      const next = map.getZoom() >= 13.5 && !map.isMoving() &&
        Boolean(buildings.current?.hasLandmark?.(volume.landmarkSeed!)) &&
        map.getBounds().contains([volume.longitude, volume.latitude]);
      if (next !== visible) { visible = next; setStreetReady(next); }
    };
    map.on("render", sync);
    sync();
    return () => { map.off("render", sync); };
  }, [active, mapRef, buildings]);

  useEffect(() => {
    if (landing !== "street") return;
    const map = mapRef.current;
    if (!map || !active || picker?.open) { setLanding(undefined); return; }
    const volume = active.site.volume;
    return followStreetArrival(map, volume, active.zoom,
      () => Boolean(buildings.current?.hasLandmark?.(volume.landmarkSeed!)),
      outcome => {
        setLanding(outcome === "unavailable" ? "unavailable" : undefined);
        if (outcome === "ready" && mapRef.current === map) arrival.current();
      });
  }, [landing, active, picker?.open, buildings, mapRef]);

  const choose = (site: Destination, street = false) => {
    const map = mapRef.current;
    if (!map || !ready.current) return false;
    const { lng, lat } = map.getCenter();
    const from: AtlasCamera = active?.from ?? { center: [lng, lat], pitch: map.getPitch(), zoom: map.getZoom(), bearing: map.getBearing() };
    const canvas = map.getCanvas();
    const frame = landmarkFraming(site, canvas.clientWidth || 320, canvas.clientHeight || 480);
    picker?.setOpen(false);
    setStreetReady(false);
    setLanding(street ? "street" : undefined);
    setTour({ site, from, zoom: frame.zoom });
    onEnter(!active);
    moveAtlasCamera(map, frame, false, reduced());
    return true;
  };
  // Selection, scope and projection changes can end a tour without a
  // back flight. Release its temporary layer in both paths, while letting
  // the new selection own the camera.
  const restoreLayer = useRef(onReturn);
  restoreLayer.current = onReturn;
  const clear = useCallback(() => {
    setLanding(undefined);
    setTour(null);
    setStreetReady(false);
    restoreLayer.current();
  }, []);
  const back = () => {
    clear();
    const map = mapRef.current;
    if (active && map) moveAtlasCamera(map, active.from, false, reduced());
  };
  return {
    clear,
    frame: () => { if (active) choose(active.site); },
    gallery: picker?.open && <Gallery current={active?.site.key} mode={mode} choose={choose} close={() => picker.setOpen(false)} />,
    site: active?.site,
    grid: grid?.index === region ? grid : undefined,
    streetReady,
    stopLanding: () => setLanding(undefined),
    notice: active && <div className="atlas-tour-controls" role="group" aria-label="地标视角">
      <button type="button" title="返回原视角" aria-label="返回原视角" onClick={back}><ArrowLeft size={15} aria-hidden="true" />返回</button>
      <button type="button" aria-haspopup="dialog" title="切换地标" onClick={() => picker.setOpen(true)}>
        <span role="status">{landing === "street" ? "直达" : landing === "unavailable" ? "仅俯瞰" : "漫游"}</span><strong>{active.site.name}</strong><span aria-hidden="true">▾</span>
      </button>
      {landing === "street" && <button type="button" onClick={() => setLanding(undefined)}
        title="停在俯瞰视角" aria-label="停在俯瞰视角"><Pause size={14} aria-hidden /></button>}
    </div>,
  };
}
