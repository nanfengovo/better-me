import {
  CONTACT_AO_WIDTH_M,
  DEFAULT_MAX_BUILDINGS_PER_CHUNK,
  DEG_TO_RAD,
  buildingElevations,
  lngLatToMercatorXY,
  mercatorUnitsPerMeterAtLat,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
} from "./mercator-camera-math";
import {
  Float32Builder,
  computeBuildingSeed,
  parseOptionalHexColor,
  prepareRing,
  triangulatePolygonMeters,
  type ProjectedRing,
} from "./polygon-triangulator";
import { landmarkForPolygon, landmarkMaterialSeed, type CityLandmark } from "./city-landmarks";
import type { StreetProp } from "./street-planting";
import type { StaticModels } from "./landmark-mesh";
import { appendModel, type CanopyPlacement } from "./place-model";

const STREET_HEIGHTS: Record<StreetProp["model"], number> = { PlaneTree: 9.97, StreetLamp: 7.33, Bench: .95 };

/** Measure a footprint in its own coordinate frame. Its short span and wall orientation
 * drive the cladding pattern without asserting an occupancy or changing the geometry. */
function footprintFrame(points: ProjectedRing["points"], metersScale: number) {
  let ux = 1, uy = 0, longest = 0;
  let prev = points.at(-1)!;
  for (const point of points) {
    let x = point.mx - prev.mx, y = point.my - prev.my;
    prev = point;
    const length = Math.hypot(x, y) * metersScale;
    if (length < .05) continue;
    if (x < 0 || (x === 0 && y < 0)) { x = -x; y = -y; }
    const unit = metersScale / length;
    x *= unit; y *= unit;
    if (length > longest + .005 || (Math.abs(length - longest) <= .005 && x > ux)) {
      longest = length; ux = x; uy = y;
    }
  }
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  const origin = points[0]!;
  for (const point of points) {
    const x = (point.mx - origin.mx) * metersScale, y = (point.my - origin.my) * metersScale;
    const u = x * ux + y * uy, v = x * uy - y * ux;
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  const along = u1 - u0, across = v1 - v0;
  return {
    width: Math.min(along, across), length: Math.max(along, across),
    axisX: along >= across ? ux : uy, axisY: along >= across ? uy : -ux,
    roofUV(point: ProjectedRing["points"][number], seed: number) {
      const x = (point.mx - origin.mx) * metersScale, y = (point.my - origin.my) * metersScale;
      return [(seed >= .5 ? .75 : .25) + (x * ux + y * uy - (u0 + u1) / 2) / 72,
        (seed % .5 >= .25 ? .75 : .25) + (x * uy - y * ux - (v0 + v1) / 2) / 72] as const;
    },
  };
}

/**
 * Triangulate building footprints into three compact GPU meshes:
 * 1. Solid architectural mesh (`14 floats/vertex`: walls and roof at source elevations)
 * 2. Directional shadow caster volume (`4 floats/vertex`: extruded roof + sides projected along sun ray)
 * 3. Geometric outward contact AO skirt (`3 floats/vertex`: mitered border + bevel corner fans)
 */
export function buildArchitecturalChunk(
  features: readonly BuildingFeatureInput[],
  originLng: number,
  originLat: number,
  maxBuildings = DEFAULT_MAX_BUILDINGS_PER_CHUNK,
  models?: StaticModels,
  trees: readonly CanopyPlacement[] = [],
  street: readonly StreetProp[] = [],
  view: "map" | "street" = "map",
): ArchitecturalChunkData {
  const [originX, originY] = lngLatToMercatorXY(originLng, originLat);
  const mercPerMeter = mercatorUnitsPerMeterAtLat(originLat);
  const metersPerDegLng = 111320 * Math.max(0.15, Math.cos(originLat * DEG_TO_RAD));

  interface CandidatePoly {
    coords: number[][][];
    heightNum: number;
    safeMinH: number;
    tint: [number, number, number] | null;
    score: number;
  }

  const candidates: CandidatePoly[] = [];
  const landmarks = new Set<CityLandmark>();
  for (const feature of features) {
    const props = feature.properties ?? {};
    const elevations = buildingElevations(props);
    if (!elevations) continue;
    const { top: heightNum, bottom: safeMinH } = elevations;
    const tint = parseOptionalHexColor(props.colour ?? props.color);
    const geom = feature.geometry;
    if (!geom) continue;

    const pushPolyCandidate = (coords: number[][][]) => {
      const asset = models?.size && landmarkForPolygon(feature.id, coords[0]);
      if (asset && models?.get(asset.name)?.length) {
        landmarks.add(asset);
        return;
      }
      const sample = coords[0]?.[0];
      let score = heightNum * 22;
      if (sample) {
        const dx = (sample[0]! - originLng) * metersPerDegLng;
        const dy = (sample[1]! - originLat) * 110574;
        score -= Math.hypot(dx, dy) * 0.14;
      }
      candidates.push({ coords, heightNum, safeMinH, tint, score });
    };

    if (geom.type === "Polygon") {
      pushPolyCandidate(geom.coordinates);
    } else if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates) {
        pushPolyCandidate(poly);
      }
    }
  }

  if (candidates.length > maxBuildings) {
    candidates.sort((a, b) => b.score - a.score);
  }

  const estimatedActive = Math.min(candidates.length, maxBuildings);
  const canopy = models?.get("Canopy");
  const vertices = (name: string) => models?.get(name)?.reduce((size, part) => size + part.indices.length, 0) ?? 0;
  const furnishing = street.reduce((size, prop) => size + vertices(prop.model), 0);
  const modelVertices = [...landmarks].reduce((size, site) => size + vertices(site.name), vertices("Canopy") * trees.length + furnishing);
  const solid = new Float32Builder((estimatedActive * 48 + modelVertices) * 14);
  // Street sunlight reads the solid mesh directly and contact shade is
  // painted on the pavement. Only the overhead map draws projected volumes.
  const shadow = view === "map" ? new Float32Builder((estimatedActive * 64 + modelVertices) * 4) : null;
  const ao = view === "map" ? new Float32Builder(estimatedActive * 56 * 3) : null;
  const seen = new Set<string>();
  let featureCount = 0;

  const pushSolid = (
    dx: number, dy: number, z: number,
    nx: number, ny: number, nz: number,
    wallU: number, role: number, baseH: number, topH: number,
    seed: number, tr: number, tg: number, tb: number,
  ) => {
    solid.push14(dx, dy, z, nx, ny, nz, wallU, role, baseH, topH, seed, tr, tg, tb);
  };

  const pushShadowTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
  ) => {
    shadow?.push12(ax, ay, az, 1, bx, by, bz, 1, cx, cy, cz, 1);
  };

  const pushAoTri = (
    ax: number, ay: number, at: number,
    bx: number, by: number, bt: number,
    cx: number, cy: number, ct: number,
  ) => {
    ao?.push9(ax, ay, at, bx, by, bt, cx, cy, ct);
  };

  const processPolygon = (ringsCoords: number[][][], maxH: number, minH: number, tint: [number, number, number] | null) => {
    const outer = ringsCoords[0] ? prepareRing(ringsCoords[0], originX, originY, mercPerMeter, true) : null;
    if (!outer) return;

    const holes: ProjectedRing[] = [];
    for (let r = 1; r < ringsCoords.length; r++) {
      const hole = prepareRing(ringsCoords[r]!, originX, originY, mercPerMeter, false);
      if (hole) holes.push(hole);
    }

    // Source tiles can repeat a footprint. Distinct courtyards or stacked parts may share a bounding box.
    const dedupKey = `${minH}:${maxH}:${JSON.stringify(ringsCoords)}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    featureCount += 1;

    const heightSpan = maxH - minH;
    // Anchor material variation to the source footprint across camera-centred chunk rebuilds.
    const footprint = ringsCoords[0]!;
    const anchor = footprint.reduce((a, b) => b[0]! < a[0]! || (b[0] === a[0] && b[1]! < a[1]!) ? b : a);
    // Higher-detail tiles may refine the source height or add collinear vertices.
    // Keep the finish tied to the footprint's anchor in both cases.
    const seed = Math.min(.99999, computeBuildingSeed(anchor[0]!, anchor[1]!, 0, 0));
    const metersScale = mercPerMeter / mercatorUnitsPerMeterAtLat(anchor[1]!);
    const frame = footprintFrame(outer.points, metersScale);
    const narrow = frame.width < 26 && frame.length > frame.width * 1.5;
    const masonry = (maxH <= 96 && narrow) || (maxH <= 44 && frame.width < 26);
    const wideDeck = maxH <= 58 && heightSpan <= Math.max(15, frame.width * .9);
    const baseForm = masonry ? 1 : wideDeck ? 3 : 0;
    // Eight disjoint ranges retain the surveyed color, roof UVs and 14-float stride.
    // Landmark materials occupy separate seeds >= 2 and bypass this encoding.
    const roofSeed = (baseForm + seed) / 8;
    const tr = tint ? tint[0] : -1;
    const tg = tint ? tint[1] : -1;
    const tb = tint ? tint[2] : -1;

    const { allPts, indices } = triangulatePolygonMeters(outer.points, holes);
    // Untinted roofs have two unused attributes. Keep the original 14-float
    // format and preserve all three components when the source supplies colour.
    const roofUV = tint ? null : allPts.map(point => frame.roofUV(point, seed));

    // A roof edge used by one triangle belongs to the real outline or a courtyard.
    // Reuse the wall-U slot for a three-bit boundary mask and the triangle corner.
    const edgeKey = (a: number, b: number) => Math.min(a, b) * allPts.length + Math.max(a, b);
    const boundary = new Set<number>();
    for (let i = 0; i < indices.length; i++) {
      const next = i % 3 === 2 ? i - 2 : i + 1;
      const edge = edgeKey(indices[i]!, indices[next]!);
      if (!boundary.delete(edge)) boundary.add(edge);
    }
    for (let t = 0; t < indices.length; t += 3) {
      const ia = indices[t];
      const ib = indices[t + 1];
      const ic = indices[t + 2];
      if (ia === undefined || ib === undefined || ic === undefined) continue;
      const pa = allPts[ia];
      const pb = allPts[ib];
      const pc = allPts[ic];
      if (!pa || !pb || !pc) continue;
      const edgeMask = Number(boundary.has(edgeKey(ib, ic)))
        | (Number(boundary.has(edgeKey(ic, ia))) << 1)
        | (Number(boundary.has(edgeKey(ia, ib))) << 2);
      pushSolid(pa.dx, pa.dy, maxH, 0, 0, 1, edgeMask * 4, 1.0, minH, maxH, roofSeed, tr, roofUV?.[ia]?.[0] ?? tg, roofUV?.[ia]?.[1] ?? tb);
      pushSolid(pb.dx, pb.dy, maxH, 0, 0, 1, edgeMask * 4 + 1, 1.0, minH, maxH, roofSeed, tr, roofUV?.[ib]?.[0] ?? tg, roofUV?.[ib]?.[1] ?? tb);
      pushSolid(pc.dx, pc.dy, maxH, 0, 0, 1, edgeMask * 4 + 2, 1.0, minH, maxH, roofSeed, tr, roofUV?.[ic]?.[0] ?? tg, roofUV?.[ic]?.[1] ?? tb);

      pushShadowTri(pa.dx, pa.dy, maxH, pb.dx, pb.dy, maxH, pc.dx, pc.dy, maxH);
      pushShadowTri(pa.dx, pa.dy, minH, pb.dx, pb.dy, minH, pc.dx, pc.dy, minH);
    }

    const emitRingExtrusion = (ring: ProjectedRing) => {
      const pts = ring.points;
      const n = pts.length;
      const edgeNormals: Array<[number, number, number]> = new Array(n);
      let uAccum = 0;
      let first = 0;

      for (let i = 0; i < n; i++) {
        const p0 = pts[i]!;
        const p1 = pts[(i + 1) % n]!;
        const anchor = pts[first]!;
        if (p0.mx < anchor.mx || (p0.mx === anchor.mx && p0.my < anchor.my)) first = i;
        const ex = p1.mx - p0.mx;
        const ey = p1.my - p0.my;
        const len = Math.hypot(ex, ey);
        edgeNormals[i] = len > 1e-4 ? [ey / len, -ex / len, len] : [0, 1, 0];
      }

      for (let edge = 0; edge < n; edge++) {
        const i = (first + edge) % n;
        const p0 = pts[i]!;
        const p1 = pts[(i + 1) % n]!;
        const [nx, ny, segLen] = edgeNormals[i]!;
        if (segLen < 0.05) continue;

        const u0 = uAccum;
        const u1 = uAccum + segLen * metersScale;
        const endWall = masonry && narrow && Math.abs(nx * frame.axisX + ny * frame.axisY) > .78;
        const wallSeed = ((endWall ? 2 : baseForm) + seed) / 8;
        uAccum = u1;

        pushSolid(p0.dx, p0.dy, minH, nx, ny, 0, u0, 0.0, minH, maxH, wallSeed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, minH, nx, ny, 0, u1, 0.0, minH, maxH, wallSeed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, maxH, nx, ny, 0, u1, 0.0, minH, maxH, wallSeed, tr, tg, tb);

        pushSolid(p0.dx, p0.dy, minH, nx, ny, 0, u0, 0.0, minH, maxH, wallSeed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, maxH, nx, ny, 0, u1, 0.0, minH, maxH, wallSeed, tr, tg, tb);
        pushSolid(p0.dx, p0.dy, maxH, nx, ny, 0, u0, 0.0, minH, maxH, wallSeed, tr, tg, tb);

        pushShadowTri(p0.dx, p0.dy, minH, p1.dx, p1.dy, minH, p1.dx, p1.dy, maxH);
        pushShadowTri(p0.dx, p0.dy, minH, p1.dx, p1.dy, maxH, p0.dx, p0.dy, maxH);

        if (ao && minH < 0.75) {
          const aoWidthM = Math.max(1.3, Math.min(CONTACT_AO_WIDTH_M, 1.0 + heightSpan * 0.11));
          const aoBaseT = heightSpan < 10 ? 0.28 : heightSpan < 22 ? 0.12 : 0.0;
          const aoMercX = nx * aoWidthM * mercPerMeter;
          const aoMercY = -ny * aoWidthM * mercPerMeter;
          pushAoTri(p0.dx, p0.dy, aoBaseT, p1.dx, p1.dy, aoBaseT, p1.dx + aoMercX, p1.dy + aoMercY, 1.0);
          pushAoTri(p0.dx, p0.dy, aoBaseT, p1.dx + aoMercX, p1.dy + aoMercY, 1.0, p0.dx + aoMercX, p0.dy + aoMercY, 1.0);

          const [nxPrev, nyPrev, prevLen] = edgeNormals[(i - 1 + n) % n]!;
          if (prevLen >= 0.05) {
            const cross = nxPrev * ny - nyPrev * nx;
            if (cross > 0.05) {
              const prevX = p0.dx + nxPrev * aoWidthM * mercPerMeter;
              const prevY = p0.dy - nyPrev * aoWidthM * mercPerMeter;
              const midNx = nxPrev + nx;
              const midNy = nyPrev + ny;
              const midLen = Math.hypot(midNx, midNy) || 1;
              const midX = p0.dx + (midNx / midLen) * aoWidthM * mercPerMeter;
              const midY = p0.dy - (midNy / midLen) * aoWidthM * mercPerMeter;
              const curX = p0.dx + aoMercX;
              const curY = p0.dy + aoMercY;
              pushAoTri(p0.dx, p0.dy, aoBaseT, prevX, prevY, 1.0, midX, midY, 1.0);
              pushAoTri(p0.dx, p0.dy, aoBaseT, midX, midY, 1.0, curX, curY, 1.0);
            }
          }
        }
      }
    };

    emitRingExtrusion(outer);
    for (const hole of holes) emitRingExtrusion(hole);
  };

  for (const candidate of candidates) {
    if (featureCount >= maxBuildings) break;
    processPolygon(candidate.coords, candidate.heightNum, candidate.safeMinH, candidate.tint);
  }

  for (const site of landmarks) {
    appendModel(solid, shadow, models!.get(site.name)!, originX, originY, site.longitude, site.latitude,
      landmarkMaterialSeed(site), site.height);
    featureCount++;
  }
  if (canopy) for (const tree of trees) {
    appendModel(solid, shadow, canopy, originX, originY, tree.longitude, tree.latitude,
      computeBuildingSeed(tree.longitude, tree.latitude, 8, 6), 8.65 * tree.scale, tree.angle, tree.scale);
  }

  for (const prop of street) {
    const mesh = models?.get(prop.model);
    if (mesh) appendModel(solid, shadow, mesh, originX, originY, prop.longitude, prop.latitude,
      computeBuildingSeed(prop.longitude, prop.latitude, 10, 7),
      STREET_HEIGHTS[prop.model] * prop.scale, prop.angle, prop.scale);
  }

  const shadowVertices = shadow?.finish() ?? new Float32Array();
  const aoVertices = ao?.finish() ?? new Float32Array();
  return {
    originX,
    originY,
    mercPerMeter,
    featureCount,
    landmarkSeeds: [...landmarks].map(landmarkMaterialSeed),
    streetModels: street.length ? [...new Set(street.map(item => item.model).filter(id => models?.has(id)))] : undefined,
    treeCount: canopy ? trees.length : 0,
    solidVertices: solid.finish(),
    solidVertexCount: solid.length / 14,
    shadowVertices,
    shadowVertexCount: shadowVertices.length / 4,
    aoVertices,
    aoVertexCount: aoVertices.length / 3,
    signature: `${featureCount}:${solid.length}:${shadowVertices.length}:${aoVertices.length}`,
  };
}
