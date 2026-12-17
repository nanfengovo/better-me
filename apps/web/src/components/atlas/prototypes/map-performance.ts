import type { MapBucket } from "@better-me/opportunities";
import { formatAtlasAddress } from "../address-format";
import { bucketRadius, categories, validBuckets } from "./types";

export type BucketGeoJSON = { type: "FeatureCollection"; features: Array<{ type: "Feature"; properties: { featureId: string; bucketId: string; kind: string; color: string; radius: number; label: string; fullLabel: string; labelVisible: boolean; grade: string; stackLocationCount?: number; stackJobCount?: number; stackLabel?: string }; geometry: { type: "Point"; coordinates: [number, number] } }> };
export type AtlasMapGeometry = { data: BucketGeoJSON; signature: string; officeBucketIds: string[]; coordinateStacks: AtlasCoordinateStack[] };

export function mapBucketPrecisionLabel(bucket: MapBucket): string {
  if (bucket.displayGrade === "building") {
    const meaning = bucket.coordinateMeaning;
    if (meaning === "building") return "本机记录 · 楼宇坐标";
    if (meaning === "entrance") return "本机记录 · 入口坐标";
    if (meaning === "site") return "本机记录 · 园区位置";
    return "办公楼级来源坐标";
  }
  if (bucket.displayGrade === "street") return "街道级来源坐标";
  if (bucket.displayGrade === "address") return "地址级来源坐标";
  if (bucket.displayGrade === "city" || bucket.positionBasis === "city-reference") return "城市级估算 · 非办公地址";
  return "来源坐标 · 精度未标明";
}

/** Cities and estimated references belong in search results, never on the office-address map. */
export function isMappableOfficeBucket(bucket: MapBucket): boolean {
  if (bucket.positionBasis === "city-reference") return false;
  return bucket.displayGrade === "building" || bucket.displayGrade === "street" || bucket.displayGrade === "address";
}

/**
 * Return the same source-backed office points used by the map renderer in a
 * stable order for the keyboard/touch address browser. City references and
 * ungraded coordinates stay out of this list by design.
 */
export function mappableOfficeBuckets(input: readonly MapBucket[]): MapBucket[] {
  return validBuckets(input)
    .filter(isMappableOfficeBucket)
    .slice()
    .sort((left, right) => right.jobCount - left.jobCount || left.label.localeCompare(right.label, "zh-CN") || left.id.localeCompare(right.id));
}

export type AtlasCoordinateStack = { id: string; latitude: number; longitude: number; bucketIds: string[]; locationCount: number; jobCount: number };

/**
 * Per-frame HUD text writer. `textContent =` replaces the Text node, and every
 * node insertion/removal makes Blink re-evaluate the many ancestor `:has()`
 * rules (`.os-desktop`, `.agent-layout`, `body`), which invalidates whole
 * subtrees and forces a full-document style + layout pass on each camera frame.
 * Mutating the existing Text node's data only dirties the label's own layout.
 */
export function writeFrameText(element: HTMLElement | null | undefined, text: string): void {
  if (!element) return;
  const first = element.firstChild;
  if (first && first === element.lastChild && first.nodeType === 3) {
    if ((first as Text).data !== text) (first as Text).data = text;
    return;
  }
  if (element.textContent !== text) element.textContent = text;
}

type ScaleControlLike = { _onMove?: () => void };
type ScaleControlMap = { getZoom?: () => number; on: (type: string, listener: () => void) => unknown; off: (type: string, listener: () => void) => unknown };

/**
 * MapLibre's ScaleControl rewrites its width (and label) on every `move` frame.
 * That per-frame layout/`:has()` churn is the main source of 30–50 ms layout
 * passes while panning. Sample large zoom changes and settle at the exact scale.
 */
export function settleScaleControlUpdates(map: ScaleControlMap, control: unknown): () => void {
  const onMove = (control as ScaleControlLike | null)?._onMove;
  if (typeof onMove !== "function") return () => {};
  let lastZoom = map.getZoom?.();
  let tail: ReturnType<typeof setTimeout> | undefined;
  const redraw = () => {
    if (tail !== undefined) clearTimeout(tail);
    tail = undefined;
    lastZoom = map.getZoom?.();
    onMove();
  };
  const sample = () => {
    const zoom = map.getZoom?.();
    if (zoom !== undefined && lastZoom !== undefined && Math.abs(zoom - lastZoom) >= 0.8) redraw();
  };
  const finish = (event?: { atlasScrub?: boolean }) => {
    if (!event?.atlasScrub) { redraw(); return; }
    if (tail !== undefined) clearTimeout(tail);
    tail = setTimeout(redraw, 160);
  };
  map.off("move", onMove);
  map.on("zoom", sample);
  map.on("moveend", finish);
  const dispose = () => {
    if (tail !== undefined) clearTimeout(tail);
    map.off("zoom", sample);
    map.off("moveend", finish);
    map.off("remove", dispose);
  };
  map.on("remove", dispose);
  return dispose;
}

function stacksFromSortedBuckets(buckets: readonly MapBucket[]): AtlasCoordinateStack[] {
  const groups = new Map<string, MapBucket[]>();
  for (const bucket of buckets) {
    const id = `${bucket.longitude},${bucket.latitude}`;
    const group = groups.get(id);
    if (group) group.push(bucket);
    else groups.set(id, [bucket]);
  }
  return [...groups.entries()].flatMap(([id, group]) => {
    if (group.length < 2) return [];
    const jobs = new Set(group.flatMap(bucket => bucket.jobIds ?? []));
    return [{ id, longitude: group[0]!.longitude, latitude: group[0]!.latitude, bucketIds: group.map(bucket => bucket.id),
      locationCount: group.length, jobCount: jobs.size || group.reduce((sum, bucket) => sum + bucket.jobCount, 0) }];
  });
}

/** Exact-coordinate groups are display summaries only; the underlying office buckets remain individually selectable. */
export function atlasCoordinateStacks(input: readonly MapBucket[]): AtlasCoordinateStack[] {
  return stacksFromSortedBuckets(mappableOfficeBuckets(input));
}

function buildAtlasBucketData(buckets: readonly MapBucket[], stacks: readonly AtlasCoordinateStack[]): BucketGeoJSON {
  const features: BucketGeoJSON["features"] = [];
  const labelIds = new Set([...buckets].sort((a, b) => b.jobCount - a.jobCount || a.id.localeCompare(b.id)).slice(0, 6).map(bucket => bucket.id));
  for (const bucket of buckets) {
    const colors = categories(bucket), base = bucketRadius(bucket);
    const point = { type: "Point" as const, coordinates: [bucket.longitude, bucket.latitude] as [number, number] };
    const precision = mapBucketPrecisionLabel(bucket);
    const place = bucket.label.length > 28 ? `${bucket.label.slice(0, 26)}…` : bucket.label;
    const label = `${place} · ${bucket.jobCount}${precision ? ` · ${precision}` : ""}`;
    const conciseDetail = formatAtlasAddress(bucket.label).conciseLabel || bucket.label;
    const fullLabel = `${conciseDetail} · ${bucket.jobCount}`;
    const grade = bucket.displayGrade ?? (bucket.positionBasis === "city-reference" ? "city" : "");
    features.push({ type: "Feature", geometry: point, properties: { featureId: `core:${bucket.id}`, bucketId: bucket.id, kind: "core", color: colors.length === 1 ? colors[0]!.color : "#a5bbb6", radius: base * .46, label, fullLabel, labelVisible: labelIds.has(bucket.id), grade } });
    colors.forEach((category, index) => features.push({ type: "Feature", geometry: point, properties: { featureId: `category:${bucket.id}:${index}`, bucketId: bucket.id, kind: "category", color: category.color, radius: base * .58 + index * 2.1, label, fullLabel, labelVisible: false, grade } }));
  }
  const bucketsById = new Map(buckets.map(bucket => [bucket.id, bucket]));
  for (const stack of stacks) {
    const first = bucketsById.get(stack.bucketIds[0]!)!;
    const radius = 12 + Math.min(12, Math.log2(stack.locationCount) * 3);
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [stack.longitude, stack.latitude] },
      properties: {
        featureId: `stack:${stack.id}`, bucketId: first.id, kind: "stack", color: "#d5f4e8", radius,
        label: `${stack.locationCount} 个来源地址 · ${stack.jobCount} 个岗位`, fullLabel: `${stack.locationCount} 个来源地址 · ${stack.jobCount} 个岗位`,
        labelVisible: false, grade: first.displayGrade ?? "address",
        stackLocationCount: stack.locationCount, stackJobCount: stack.jobCount, stackLabel: `${stack.locationCount}址 · ${stack.jobCount}岗`,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

/** Only source facts live in GeoJSON. Selection uses layer filters without re-indexing points in a worker. */
export function atlasBucketData(input: readonly MapBucket[]): BucketGeoJSON {
  const buckets = mappableOfficeBuckets(input);
  return buildAtlasBucketData(buckets, stacksFromSortedBuckets(buckets));
}

/** Compute-owned immutable projection; the renderer need not sort, hash or
 * re-project the whole library on its UI thread for each committed batch. */
export async function prepareAtlasMapGeometry(input: readonly MapBucket[]): Promise<AtlasMapGeometry> {
  const buckets = mappableOfficeBuckets(input);
  const coordinateStacks = stacksFromSortedBuckets(buckets);
  const data = buildAtlasBucketData(buckets, coordinateStacks);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(data)));
  return {
    data,
    signature: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join(""),
    officeBucketIds: buckets.map(bucket => bucket.id),
    coordinateStacks,
  };
}

function isValidOfficeBucket(bucket: MapBucket): boolean {
  return (
    isMappableOfficeBucket(bucket)
    && Number.isFinite(bucket.latitude)
    && Number.isFinite(bucket.longitude)
    && bucket.latitude >= -90
    && bucket.latitude <= 90
    && bucket.longitude >= -180
    && bucket.longitude <= 180
    && bucket.jobCount > 0
  );
}

/** Deduplicate core/ring hits and rank nearby locations by their actual screen-space distance. */
export function rankAtlasBucketHits(
  features: readonly { properties?: { bucketId?: unknown }; layer?: { id?: string } }[],
  buckets: readonly MapBucket[],
  pointer: { x: number; y: number },
  project: (bucket: MapBucket) => { x: number; y: number },
  maxDistancePx = 22,
  includeProjectedFallback = true,
): MapBucket[] {
  const labelHits = new Set<string>();
  const renderedHits = includeProjectedFallback ? null : new Set<string>();
  for (let i = 0; i < features.length; i++) {
    const feature = features[i]!;
    const id = feature.properties?.bucketId;
    if (typeof id !== "string") continue;
    renderedHits?.add(id);
    const layerId = feature.layer?.id;
    if (layerId === "bucket-labels" || layerId === "bucket-detail-labels" || layerId === "bucket-stack-labels") {
      labelHits.add(id);
    }
  }
  // Use projected coordinates as the authoritative screen-space hit target. The helper
  // defaults to a 44px target for compact renderers; MapLibre's production handler
  // passes the wider 56px target needed for touch-sized office markers. Rendered-feature
  // queries can omit collision-hidden labels or crowded points, so they are only needed
  // to let a visible label itself win when it is farther from its marker.
  const matches: Array<{ bucket: MapBucket; distance: number; labelHit: boolean }> = [];
  for (let i = 0; i < buckets.length; i++) {
    const bucket = buckets[i]!;
    if (!isValidOfficeBucket(bucket)) continue;
    if (renderedHits && !renderedHits.has(bucket.id)) continue;
    const isLabelHit = labelHits.has(bucket.id);
    const projected = project(bucket);
    const dx = projected.x - pointer.x;
    const dy = projected.y - pointer.y;
    if (!isLabelHit && (Math.abs(dx) > maxDistancePx || Math.abs(dy) > maxDistancePx)) continue;
    const distance = Math.hypot(dx, dy);
    if (!isLabelHit && distance > maxDistancePx) continue;
    matches.push({ bucket, distance, labelHit: isLabelHit });
  }
  if (matches.length <= 1) return matches.length === 1 ? [matches[0]!.bucket] : [];
  return matches
    .sort((left, right) => Number(right.labelHit) - Number(left.labelHit) || left.distance - right.distance || left.bucket.label.localeCompare(right.bucket.label))
    .map(item => item.bucket);
}

const PROJECTION_GRID_CELL_PX = 64;
const GRID_COORD_OFFSET = 32768;
const GRID_COORD_STRIDE = 65536;

function encodeScreenCellKey(cx: number, cy: number): number | null {
  if (cx < -GRID_COORD_OFFSET || cx >= GRID_COORD_OFFSET || cy < -GRID_COORD_OFFSET || cy >= GRID_COORD_OFFSET) {
    return null;
  }
  return (cx + GRID_COORD_OFFSET) * GRID_COORD_STRIDE + (cy + GRID_COORD_OFFSET);
}

export interface ProjectedOfficeBucket {
  bucket: MapBucket;
  x: number;
  y: number;
}

/**
 * Camera-keyed spatial screen-grid cache for office buckets.
 * Deduplicates shared `[lng, lat]` projections once per camera pose and answers
 * `mousemove` / `click` hit-tests in O(1) via a 3×3 64px screen-cell neighborhood.
 */
export function createAtlasProjectionIndex() {
  let cachedBucketsRef: readonly MapBucket[] | null = null;
  let cachedCameraKey = "";
  const coordCache = new Map<string, { x: number; y: number }>();
  const grid = new Map<number, ProjectedOfficeBucket[]>();
  const byId = new Map<string, ProjectedOfficeBucket>();

  const ensureSynced = (
    officeBuckets: readonly MapBucket[],
    cameraKey: string,
    projectCoord: (lngLat: [number, number]) => { x: number; y: number },
  ) => {
    if (cachedBucketsRef === officeBuckets && cachedCameraKey === cameraKey) return;
    cachedBucketsRef = officeBuckets;
    cachedCameraKey = cameraKey;
    coordCache.clear();
    grid.clear();
    byId.clear();

    for (let i = 0; i < officeBuckets.length; i++) {
      const bucket = officeBuckets[i]!;
      const coordKey = `${bucket.longitude},${bucket.latitude}`;
      let projected = coordCache.get(coordKey);
      if (!projected) {
        projected = projectCoord([bucket.longitude, bucket.latitude]);
        coordCache.set(coordKey, projected);
      }
      const entry: ProjectedOfficeBucket = { bucket, x: projected.x, y: projected.y };
      byId.set(bucket.id, entry);
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue;
      const cellKey = encodeScreenCellKey(
        Math.floor(projected.x / PROJECTION_GRID_CELL_PX),
        Math.floor(projected.y / PROJECTION_GRID_CELL_PX),
      );
      if (cellKey === null) continue;
      const cell = grid.get(cellKey);
      if (cell) cell.push(entry);
      else grid.set(cellKey, [entry]);
    }
  };

  return {
    clear() {
      cachedBucketsRef = null;
      cachedCameraKey = "";
      coordCache.clear();
      grid.clear();
      byId.clear();
    },
    projectBucket(
      bucket: MapBucket,
      officeBuckets: readonly MapBucket[],
      cameraKey: string,
      projectCoord: (lngLat: [number, number]) => { x: number; y: number },
    ): { x: number; y: number } {
      ensureSynced(officeBuckets, cameraKey, projectCoord);
      const cached = byId.get(bucket.id);
      return cached ? { x: cached.x, y: cached.y } : projectCoord([bucket.longitude, bucket.latitude]);
    },
    rankHits(
      features: readonly { properties?: { bucketId?: unknown }; layer?: { id?: string } }[],
      officeBuckets: readonly MapBucket[],
      cameraKey: string,
      pointer: { x: number; y: number },
      projectCoord: (lngLat: [number, number]) => { x: number; y: number },
      maxDistancePx = 22,
    ): MapBucket[] {
      if (officeBuckets.length === 0) return [];
      ensureSynced(officeBuckets, cameraKey, projectCoord);

      let labelHits: Set<string> | null = null;
      for (let i = 0; i < features.length; i++) {
        const feature = features[i]!;
        const id = feature.properties?.bucketId;
        if (typeof id !== "string") continue;
        const layerId = feature.layer?.id;
        if (layerId === "bucket-labels" || layerId === "bucket-detail-labels" || layerId === "bucket-stack-labels") {
          if (!labelHits) labelHits = new Set<string>();
          labelHits.add(id);
        }
      }

      const matches: Array<{ bucket: MapBucket; distance: number; labelHit: boolean }> = [];
      const seenLabelHits = labelHits ? new Set<string>() : null;
      const centerCx = Math.floor(pointer.x / PROJECTION_GRID_CELL_PX);
      const centerCy = Math.floor(pointer.y / PROJECTION_GRID_CELL_PX);
      const cellSpan = Math.max(1, Math.ceil(maxDistancePx / PROJECTION_GRID_CELL_PX));

      for (let dx = -cellSpan; dx <= cellSpan; dx++) {
        for (let dy = -cellSpan; dy <= cellSpan; dy++) {
          const cellKey = encodeScreenCellKey(centerCx + dx, centerCy + dy);
          if (cellKey === null) continue;
          const cell = grid.get(cellKey);
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const entry = cell[i]!;
            const isLabelHit = labelHits?.has(entry.bucket.id) ?? false;
            const px = entry.x - pointer.x;
            const py = entry.y - pointer.y;
            if (!isLabelHit && (Math.abs(px) > maxDistancePx || Math.abs(py) > maxDistancePx)) continue;
            const distance = Math.hypot(px, py);
            if (!isLabelHit && distance > maxDistancePx) continue;
            matches.push({ bucket: entry.bucket, distance, labelHit: isLabelHit });
            if (isLabelHit) seenLabelHits?.add(entry.bucket.id);
          }
        }
      }

      if (labelHits && seenLabelHits) {
        for (const id of labelHits) {
          if (seenLabelHits.has(id)) continue;
          const entry = byId.get(id);
          if (!entry) continue;
          matches.push({
            bucket: entry.bucket,
            distance: Math.hypot(entry.x - pointer.x, entry.y - pointer.y),
            labelHit: true,
          });
        }
      }

      if (matches.length <= 1) return matches.length === 1 ? [matches[0]!.bucket] : [];
      matches.sort(
        (left, right) =>
          Number(right.labelHit) - Number(left.labelHit)
          || left.distance - right.distance
          || left.bucket.label.localeCompare(right.bucket.label),
      );
      return matches.map(item => item.bucket);
    },
  };
}

/** Keep the overlap chooser fully inside the map, including narrow/tall phone layouts. */
export function positionMapPickMenu(
  pointer: { x: number; y: number },
  viewport: { width: number; height: number },
  menu = { width: 320, height: 360, margin: 12, offset: 12 },
): { left: number; top: number } {
  const margin = Math.max(0, Math.min(menu.margin, viewport.width / 2, viewport.height / 2));
  const width = Math.max(0, Math.min(menu.width, viewport.width - margin * 2));
  const height = Math.max(0, Math.min(menu.height, viewport.height - margin * 2));
  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const right = pointer.x + menu.offset;
  const leftOf = pointer.x - menu.offset - width;
  const left = right + width <= viewport.width - margin
    ? right
    : leftOf >= margin
      ? leftOf
      : Math.max(margin, Math.min(right, maxLeft));
  const maxTop = Math.max(margin, viewport.height - height - margin);
  const top = Math.max(margin, Math.min(pointer.y - 16, maxTop));
  return { left, top };
}

/** Parent camera/UI renders do not resend unchanged geometry or selection style to MapLibre. */
export function createAtlasMapUpdates(initialBuckets: readonly MapBucket[], initialData: BucketGeoJSON, write: {
  buckets: (data: BucketGeoJSON) => void;
  bucketSelection: (id: string) => void;
  regionSelection: (id: string) => void;
}, initialSignature?: string) {
  let buckets = initialBuckets, signature = initialSignature ?? JSON.stringify(initialData), selectedBucket = "", selectedRegion = "";
  return (next: { buckets: readonly MapBucket[]; geometry?: AtlasMapGeometry; selectedBucketId?: string; selectedRegionId?: string }) => {
    if (buckets !== next.buckets || next.geometry && next.geometry.signature !== signature) {
      const data = next.geometry?.data ?? atlasBucketData(next.buckets), nextSignature = next.geometry?.signature ?? JSON.stringify(data);
      if (nextSignature !== signature) { write.buckets(data); signature = nextSignature; }
      buckets = next.buckets;
    }
    const bucket = next.selectedBucketId ?? "", region = next.selectedRegionId ?? "";
    if (bucket !== selectedBucket) { write.bucketSelection(bucket); selectedBucket = bucket; }
    if (region !== selectedRegion) { write.regionSelection(region); selectedRegion = region; }
  };
}

/** At most one hit-test per animation frame, and none while the camera is moving. */
export function createAtlasHover<T>(options: {
  requestFrame: (callback: () => void) => number;
  cancelFrame: (id: number) => void;
  moving: () => boolean;
  hit: (point: T) => void;
}) {
  let frame: number | undefined, point: T | undefined;
  const cancel = () => { if (frame !== undefined) options.cancelFrame(frame); frame = undefined; point = undefined; };
  return {
    cancel,
    queue(next: T) {
      if (options.moving()) { cancel(); return; }
      point = next;
      if (frame !== undefined) return;
      frame = options.requestFrame(() => { frame = undefined; const current = point; point = undefined; if (current !== undefined && !options.moving()) options.hit(current); });
    },
  };
}
