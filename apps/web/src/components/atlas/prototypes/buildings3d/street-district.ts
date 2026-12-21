import type { FilterSpecification } from "maplibre-gl";
import { officeFootprints, type OfficeVolume } from "../maplibre/building-depth";
import { officeHitPoint } from "../maplibre/office-frame";
import { landmarkForPolygon, landmarkMaterialSeed } from "./city-landmarks";
import { tourBuildings, type DistrictHeights } from "./district-heights";
import { extractSerializableBuildings } from "./building-gl-resources";
import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat, type BuildingFeatureInput } from "./mercator-camera-math";
import { collectStreetGround } from "./street-ground";
import type { StreetSource, StreetTile } from "./street-tiles";
import { chooseStreetStand, type StreetTarget } from "./street-view-plan";
import { collectWater } from "./water-geometry";
import { collectGreenery } from "./urban-greenery";

const SOURCE = "basemap:openmaptiles";
export const MAX_BUILDINGS = 4800;

/** Buffered features may extend beyond the last fully decoded source tile.
 * A road end in that fringe is not a usable place to turn the camera. */
export function coveredStreetArea(records: readonly unknown[], target: StreetTarget) {
  const cells = new Map<number, Set<number>>();
  for (const record of records) {
    const tile = (record as { tile?: { x: number; y: number; z: number } }).tile;
    if (!tile || !(tile.z >= 12 && tile.z <= 22)) continue;
    const side = 2 ** tile.z;
    let keys = cells.get(side);
    if (!keys) { keys = new Set(); cells.set(side, keys); }
    keys.add(tile.y * side + tile.x);
  }
  if (!cells.size) return undefined;
  const [x, y] = lngLatToMercatorXY(target.longitude, target.latitude);
  const unit = mercatorUnitsPerMeterAtLat(target.latitude);
  const margin = unit * Math.min(118, Math.max(32, target.height * .15));
  return (east: number, north: number) => {
    const px = x + east * unit, py = y - north * unit;
    for (const [size, tiles] of cells) {
      let complete = true;
      for (let col = Math.floor((px - margin) * size); complete && col <= (px + margin) * size; col++) {
        for (let row = Math.floor((py - margin) * size); row <= (py + margin) * size; row++) {
          if (!tiles.has(row * size + (col + size) % size)) { complete = false; break; }
        }
      }
      if (complete) return true;
    }
    return false;
  };
}

export class StreetOfficeUnavailable extends Error {
  constructor(target: OfficeVolume) {
    super(target.landmarkSeed === undefined ? "当前街区缺少与所选办公楼轮廓和高度一致的模型，请放大地图后再试"
      : "这栋楼的精细模型还没加载好，请稍后再试");
  }
}

function containsOffice(target: OfficeVolume, features: BuildingFeatureInput[]) {
  if (target.landmarkSeed === undefined) {
    const hit = officeFootprints(officeHitPoint(target), features).volume;
    return hit !== null && hit.height === target.height && hit.landmarkSeed === undefined;
  }
  // The real mesh replaces any recognised source component. A spire or podium
  // can be off-axis and its OMT height can differ from the catalogued model.
  return features.some(({ id, geometry }) => {
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    return polygons.some(rings => {
      const site = landmarkForPolygon(id, rings[0]);
      return site && landmarkMaterialSeed(site) === target.landmarkSeed &&
        site.longitude === target.longitude && site.latitude === target.latitude && site.height === target.height;
    });
  });
}

export type DistrictInput = { target: OfficeVolume; bearing: number; zoom: number; grid?: DistrictHeights; filter?: FilterSpecification };
export type DistrictRequest = DistrictInput & { tiles: StreetTile[] };
export function planDistrict(map: StreetSource, { target, bearing, zoom, filter, grid }: DistrictInput) {
  const { longitude, latitude } = target;
  const raw = map.querySourceFeatures(SOURCE, { sourceLayer: "building", filter });
  const geometry = tourBuildings(raw as BuildingFeatureInput[], target.landmarkSeed === undefined ? undefined : grid);
  const radius = Math.min(1760, Math.max(680, target.height * 3.2 + target.diameter + 275));
  const covered = coveredStreetArea(raw, target);
  const east = Math.max(.08, Math.cos(latitude * Math.PI / 180));
  const extract = (metres: number) => {
    const lat = metres / 111319.49, lng = lat / east;
    return extractSerializableBuildings(geometry, longitude, latitude, MAX_BUILDINGS,
      [longitude - lng, latitude - lat, longitude + lng, latitude + lat]).features;
  };
  // Shrink the surrounding district as a unit in very dense city centres.
  // The visible corridor and a buffer beyond the eye must remain complete.
  let reach = radius, features = extract(reach);
  while (!features.length && raw.length && reach > 470) {
    reach *= .73;
    features = extract(reach);
  }
  if (!containsOffice(target, features)) throw new StreetOfficeUnavailable(target);
  const ground = collectStreetGround(map, { longitude, latitude });
  if (!ground) throw new Error("附近缺少可用的街道数据，可用天际线查看全貌");
  const water = ground.areas.filter(area => area.material === "water");
  const stand = chooseStreetStand(target, ground.roads, features, bearing, (x, y) =>
    Math.max(Math.abs(x), Math.abs(y)) + 85 < reach && (!covered || covered(x, y)), water);
  if (!stand) throw new Error("附近没有视野开阔的街头位置，可切换天际线");
  const greenery = collectGreenery(map, SOURCE, stand.longitude, stand.latitude, Math.max(zoom, 14.5));
  return { ground, stand, features, greenery, water: collectWater(map, SOURCE, longitude, latitude) };
}

export type District = ReturnType<typeof planDistrict>;
