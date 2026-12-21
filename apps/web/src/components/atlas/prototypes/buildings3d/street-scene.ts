import type { Map as MapLibreMap } from "maplibre-gl";
import type { DistrictHeights } from "./district-heights";
import type { Building3DWorkerRequest, Building3DWorkerResponse } from "../building-3d-worker";
import { OFFICE_GROUND, officeFrame, type OfficeVolume } from "../maplibre/building-depth";
import { officeHitPoint } from "../maplibre/office-frame";
import { MAX_BUILDINGS, planDistrict, StreetOfficeUnavailable, type District, type DistrictInput } from "./street-district";
import { lngLatToMercatorXY, type ArchitecturalChunkData } from "./mercator-camera-math";
import { STREET_NEAR_METRES, STREET_FAR_METRES } from "./street-edge";
import { drawStreetGround } from "./street-ground";
import { streetPlanting } from "./street-planting";
import { shadeStreetGround } from "./street-shading";
import { nativeStreetTiles } from "./street-tiles";

function runWorker<T>(worker: Worker, request: unknown, signal: AbortSignal, timeout: number,
  transfer: Transferable[] = []) {
  return new Promise<T | null>(resolve => {
    function finish(value: T | null) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.terminate();
      resolve(value);
    }
    const stop = () => finish(null);
    const timer = setTimeout(stop, timeout);
    worker.onmessage = ({ data }: MessageEvent<T>) => finish(data);
    worker.onerror = stop;
    worker.onmessageerror = stop;
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", stop, { once: true });
    try { worker.postMessage(request, transfer); } catch { stop(); }
  });
}

async function buildScene(request: Building3DWorkerRequest, signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("../building-3d-worker.ts", import.meta.url), { type: "module" });
  const result = await runWorker<Building3DWorkerResponse>(worker, request, signal, 13000);
  signal.throwIfAborted();
  if (!result?.chunk) throw new Error("当前街区的立体模型未就绪，请稍后再试");
  return result.chunk;
}

/** An extrusion can be dropped during mesh preparation even if another roof
 * or a tree still produced vertices. Check the rendered roof over the office. */
function hasOfficeRoof(chunk: ArchitecturalChunkData, target: OfficeVolume) {
  if (!chunk.solidVertexCount) return false;
  if (target.landmarkSeed !== undefined) return chunk.landmarkSeeds?.includes(target.landmarkSeed);
  const aim = officeHitPoint(target);
  const [mx, my] = lngLatToMercatorXY(aim.longitude, aim.latitude);
  const x = mx - chunk.originX - Math.round(mx - chunk.originX), y = my - chunk.originY;
  const v = chunk.solidVertices, height = Math.fround(target.height);
  // Ordinary roof triangles have material role 1, with 14 floats per vertex.
  const end = Math.min(v.length, chunk.solidVertexCount * 14);
  for (let i = 0; i + 41 < end; i += 42) {
    if (v[i + 7] !== 1 || v[i + 2] !== height) continue;
    const ax = v[i]!, ay = v[i + 1]!, bx = v[i + 14]!, by = v[i + 15]!, cx = v[i + 28]!, cy = v[i + 29]!;
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx) || y < Math.min(ay, by, cy) || y > Math.max(ay, by, cy)) continue;
    const ux = bx - ax, uy = by - ay, vx = cx - ax, vy = cy - ay;
    const area = ux * vy - uy * vx;
    if (!area) continue;
    const u = ((x - ax) * vy - (y - ay) * vx) / area, w = (ux * (y - ay) - uy * (x - ax)) / area;
    if (u >= -1e-6 && w >= -1e-6 && u + w <= 1 + 1e-6) return true;
  }
  return false;
}

async function buildDistrict({ features, ground, stand, greenery, water }: District, target: OfficeVolume, signal: AbortSignal) {
  signal.throwIfAborted();
  const placements = streetPlanting(ground, stand, features);
  const chunk = await buildScene({
    requestId: 1, features, originLng: target.longitude, originLat: target.latitude, maxBuildings: MAX_BUILDINGS, greenery,
    water, street: placements, streetEye: { longitude: stand.longitude, latitude: stand.latitude, track: stand.track },
  }, signal);
  signal.throwIfAborted();
  if (!hasOfficeRoof(chunk, target)) throw new StreetOfficeUnavailable(target);
  return { features, ground, stand, placements, chunk };
}

export async function prepareStreetDistrict(map: MapLibreMap, input: DistrictInput, signal: AbortSignal) {
  signal.throwIfAborted();
  let live: District | undefined;
  try {
    live = planDistrict(map, input);
    return await buildDistrict(live, input.target, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!input.filter || (live && !(error instanceof StreetOfficeUnavailable))) throw error;
    const aim = officeHitPoint(input.target);
    const tiles = nativeStreetTiles(map, aim.longitude, aim.latitude);
    if (!tiles.length) throw error;
    let worker: Worker;
    try { worker = new Worker(new URL("./street-tile-worker.ts", import.meta.url), { type: "module" }); }
    catch { throw error; }
    const fallback = await runWorker<District | { missingOffice: true }>(worker, { ...input, tiles }, signal, 9000, tiles.map(tile => tile.bytes));
    signal.throwIfAborted();
    if (!fallback) throw error;
    if ("missingOffice" in fallback) throw new StreetOfficeUnavailable(input.target);
    return buildDistrict(fallback, input.target, signal);
  }
}

/** Fix the currently loaded buildings and ground in one metric frame before
 * lowering the eye. The live map keeps its valid Mercator tile cover and pitch. */
export async function prepareStreetScene(map: MapLibreMap, volume: OfficeVolume, signal: AbortSignal, grid?: DistrictHeights) {
  signal.throwIfAborted();
  const target = officeFrame(volume);
  const filter = map.getFilter(OFFICE_GROUND);
  // The compiled office layer always supplies its style predicate. During a
  // style replacement, querying without it could resurrect excluded roofs.
  if (filter == null) throw new StreetOfficeUnavailable(target);
  const { features, ground, stand, placements, chunk } = await prepareStreetDistrict(map, {
    target, grid, bearing: map.getBearing(), zoom: map.getZoom(), filter,
  }, signal);
  let highest = target.height;
  for (let i = 2; i < chunk.solidVertices.length; i += 14) highest = Math.max(highest, chunk.solidVertices[i]!);
  const near = drawStreetGround(ground, stand, STREET_NEAR_METRES, 1024);
  const far = drawStreetGround(ground, target, STREET_FAR_METRES, 2048);
  const street = placements.filter(prop => chunk.streetModels?.includes(prop.model));
  shadeStreetGround(near, far, ground, stand, target, street, features, chunk.groveContacts);
  return { target, stand, chunk, highest, near, far, street };
}

export type StreetScene = Awaited<ReturnType<typeof prepareStreetScene>>;
