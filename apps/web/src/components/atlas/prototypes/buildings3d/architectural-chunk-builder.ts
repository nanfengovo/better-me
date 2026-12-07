import {
  CONTACT_AO_WIDTH_M,
  DEFAULT_MAX_BUILDINGS_PER_CHUNK,
  DEG_TO_RAD,
  DETAIL_PARAPET_DISTANCE_M_SQ,
  DETAIL_PENTHOUSE_DISTANCE_M_SQ,
  MAX_BUILDING_HEIGHT_M,
  MIN_EXPOSED_HEIGHT_M,
  lngLatToMercatorXY,
  mercatorUnitsPerMeterAtLat,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
} from "./mercator-camera-math";
import {
  Float32Builder,
  computeBuildingSeed,
  dominantOrientationAngle,
  findInscribedRoofSite,
  parseOptionalHexColor,
  prepareRing,
  triangulatePolygonMeters,
  type ProjectedRing,
} from "./polygon-triangulator";

/**
 * Triangulate building footprints into three compact GPU meshes:
 * 1. Solid architectural mesh (`14 floats/vertex`: wall facades + raised parapet rim + recessed roof deck)
 * 2. Directional shadow caster volume (`4 floats/vertex`: extruded roof + sides projected along sun ray)
 * 3. Geometric outward contact AO skirt (`3 floats/vertex`: mitered border + bevel corner fans)
 */
export function buildArchitecturalChunk(
  features: readonly BuildingFeatureInput[],
  originLng: number,
  originLat: number,
  maxBuildings = DEFAULT_MAX_BUILDINGS_PER_CHUNK,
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
  for (const feature of features) {
    const props = feature.properties ?? {};
    if (props.hide_3d === true) continue;
    const rawH = props.render_height ?? props.height;
    const heightNum = typeof rawH === "number" ? rawH : Number(rawH);
    if (!Number.isFinite(heightNum) || heightNum < MIN_EXPOSED_HEIGHT_M) continue;

    const rawMinH = props.render_min_height ?? props.min_height ?? 0;
    const minHNum = typeof rawMinH === "number" ? rawMinH : Number(rawMinH);
    const safeMinH = Number.isFinite(minHNum) ? Math.max(0, minHNum) : 0;
    const tint = parseOptionalHexColor(props.colour ?? props.color);
    const geom = feature.geometry;
    if (!geom) continue;

    const pushPolyCandidate = (coords: number[][][]) => {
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
  const solid = new Float32Builder(estimatedActive * 180 * 14);
  const shadow = new Float32Builder(estimatedActive * 64 * 4);
  const ao = new Float32Builder(estimatedActive * 56 * 3);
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
    shadow.push12(ax, ay, az, 1, bx, by, bz, 1, cx, cy, cz, 1);
  };

  const pushAoTri = (
    ax: number, ay: number, at: number,
    bx: number, by: number, bt: number,
    cx: number, cy: number, ct: number,
  ) => {
    ao.push9(ax, ay, at, bx, by, bt, cx, cy, ct);
  };

  const processPolygon = (ringsCoords: number[][][], rawHeight: number, rawBase: number, tint: [number, number, number] | null) => {
    const outer = ringsCoords[0] ? prepareRing(ringsCoords[0], originX, originY, mercPerMeter, true) : null;
    if (!outer) return;

    const minH = Math.max(0, Math.min(rawBase, rawHeight - MIN_EXPOSED_HEIGHT_M));
    const maxH = Math.min(MAX_BUILDING_HEIGHT_M, rawHeight);
    if (maxH - minH < MIN_EXPOSED_HEIGHT_M) return;

    const holes: ProjectedRing[] = [];
    for (let r = 1; r < ringsCoords.length; r++) {
      const hole = prepareRing(ringsCoords[r]!, originX, originY, mercPerMeter, false);
      if (hole) holes.push(hole);
    }

    let sumMx = 0;
    let sumMy = 0;
    let minMx = Infinity;
    let maxMx = -Infinity;
    let minMy = Infinity;
    let maxMy = -Infinity;
    for (const p of outer.points) {
      sumMx += p.mx;
      sumMy += p.my;
      if (p.mx < minMx) minMx = p.mx;
      if (p.mx > maxMx) maxMx = p.mx;
      if (p.my < minMy) minMy = p.my;
      if (p.my > maxMy) maxMy = p.my;
    }
    const dedupKey = `${Math.round(minMx * 4)}:${Math.round(minMy * 4)}:${Math.round(maxMx * 4)}:${Math.round(maxMy * 4)}:${outer.points.length}:${Math.round(maxH * 10)}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    featureCount += 1;

    const cxM = sumMx / outer.points.length;
    const cyM = sumMy / outer.points.length;
    const distSqFromOrigin = cxM * cxM + cyM * cyM;
    const heightSpan = maxH - minH;
    const nearOrHero = heightSpan >= 6.5 || distSqFromOrigin <= DETAIL_PARAPET_DISTANCE_M_SQ;
    const seed = computeBuildingSeed(cxM, cyM, maxH, outer.points.length);
    const tr = tint ? tint[0] : -1;
    const tg = tint ? tint[1] : -1;
    const tb = tint ? tint[2] : -1;

    const { allPts, indices } = triangulatePolygonMeters(outer.points, holes);

    const radiusScale = Math.max(12, Math.hypot(maxMx - minMx, maxMy - minMy) * 0.5);
    for (let t = 0; t < indices.length; t += 3) {
      const ia = indices[t];
      const ib = indices[t + 1];
      const ic = indices[t + 2];
      if (ia === undefined || ib === undefined || ic === undefined) continue;
      const pa = allPts[ia];
      const pb = allPts[ib];
      const pc = allPts[ic];
      if (!pa || !pb || !pc) continue;
      const da = Math.hypot(pa.mx - cxM, pa.my - cyM) / radiusScale;
      const db = Math.hypot(pb.mx - cxM, pb.my - cyM) / radiusScale;
      const dc = Math.hypot(pc.mx - cxM, pc.my - cyM) / radiusScale;
      pushSolid(pa.dx, pa.dy, maxH, 0, 0, 1, da, 1.0, minH, maxH, seed, tr, tg, tb);
      pushSolid(pb.dx, pb.dy, maxH, 0, 0, 1, db, 1.0, minH, maxH, seed, tr, tg, tb);
      pushSolid(pc.dx, pc.dy, maxH, 0, 0, 1, dc, 1.0, minH, maxH, seed, tr, tg, tb);

      pushShadowTri(pa.dx, pa.dy, maxH, pb.dx, pb.dy, maxH, pc.dx, pc.dy, maxH);
      if (minH < 0.05) {
        pushShadowTri(pa.dx, pa.dy, 0, pb.dx, pb.dy, 0, pc.dx, pc.dy, 0);
      } else {
        pushShadowTri(pa.dx, pa.dy, minH, pb.dx, pb.dy, minH, pc.dx, pc.dy, minH);
      }
    }

    const parapetH = Math.max(0.28, Math.min(0.68, maxH * 0.025));
    const parapetTop = maxH + parapetH;
    const insetSpan = Math.max(0.38, Math.min(0.85, 0.35 + maxH * 0.008));

    const emitRingExtrusion = (ring: ProjectedRing, emitContactAo: boolean) => {
      const pts = ring.points;
      const n = pts.length;
      const edgeNormals: Array<[number, number, number]> = new Array(n);
      let uAccum = 0;

      for (let i = 0; i < n; i++) {
        const p0 = pts[i]!;
        const p1 = pts[(i + 1) % n]!;
        const ex = p1.mx - p0.mx;
        const ey = p1.my - p0.my;
        const len = Math.hypot(ex, ey);
        edgeNormals[i] = len > 1e-4 ? [ey / len, -ex / len, len] : [0, 1, 0];
      }

      for (let i = 0; i < n; i++) {
        const p0 = pts[i]!;
        const p1 = pts[(i + 1) % n]!;
        const [nx, ny, segLen] = edgeNormals[i]!;
        if (segLen < 0.05) continue;

        const u0 = uAccum;
        const u1 = uAccum + segLen;
        uAccum = u1;

        pushSolid(p0.dx, p0.dy, minH, nx, ny, 0, u0, 0.0, minH, maxH, seed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, minH, nx, ny, 0, u1, 0.0, minH, maxH, seed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, maxH, nx, ny, 0, u1, 0.0, minH, maxH, seed, tr, tg, tb);

        pushSolid(p0.dx, p0.dy, minH, nx, ny, 0, u0, 0.0, minH, maxH, seed, tr, tg, tb);
        pushSolid(p1.dx, p1.dy, maxH, nx, ny, 0, u1, 0.0, minH, maxH, seed, tr, tg, tb);
        pushSolid(p0.dx, p0.dy, maxH, nx, ny, 0, u0, 0.0, minH, maxH, seed, tr, tg, tb);

        if (nearOrHero) {
          pushSolid(p0.dx, p0.dy, maxH, nx, ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);
          pushSolid(p1.dx, p1.dy, maxH, nx, ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);
          pushSolid(p1.dx, p1.dy, parapetTop, nx, ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);

          pushSolid(p0.dx, p0.dy, maxH, nx, ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);
          pushSolid(p1.dx, p1.dy, parapetTop, nx, ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);
          pushSolid(p0.dx, p0.dy, parapetTop, nx, ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);

          if (n <= 28) {
            const maxSafeInset = Math.min(insetSpan, segLen * 0.32);
            const ix0 = p0.dx - nx * maxSafeInset * mercPerMeter;
            const iy0 = p0.dy + ny * maxSafeInset * mercPerMeter;
            const ix1 = p1.dx - nx * maxSafeInset * mercPerMeter;
            const iy1 = p1.dy + ny * maxSafeInset * mercPerMeter;

            pushSolid(p0.dx, p0.dy, parapetTop, 0, 0, 1, u0, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(p1.dx, p1.dy, parapetTop, 0, 0, 1, u1, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix1, iy1, parapetTop, 0, 0, 1, u1, 0.5, minH, maxH, seed, tr, tg, tb);

            pushSolid(p0.dx, p0.dy, parapetTop, 0, 0, 1, u0, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix1, iy1, parapetTop, 0, 0, 1, u1, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix0, iy0, parapetTop, 0, 0, 1, u0, 0.5, minH, maxH, seed, tr, tg, tb);

            pushSolid(ix0, iy0, parapetTop, -nx, -ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix1, iy1, parapetTop, -nx, -ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix1, iy1, maxH, -nx, -ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);

            pushSolid(ix0, iy0, parapetTop, -nx, -ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix1, iy1, maxH, -nx, -ny, 0, u1, 0.5, minH, maxH, seed, tr, tg, tb);
            pushSolid(ix0, iy0, maxH, -nx, -ny, 0, u0, 0.5, minH, maxH, seed, tr, tg, tb);
          }
        }

        pushShadowTri(p0.dx, p0.dy, minH, p1.dx, p1.dy, minH, p1.dx, p1.dy, maxH);
        pushShadowTri(p0.dx, p0.dy, minH, p1.dx, p1.dy, maxH, p0.dx, p0.dy, maxH);

        if (emitContactAo && minH < 0.75) {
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

    const hwOffsetX = (ux: number, vx: number, hw: number, hd: number) => ux * hw + vx * hd;
    const hwOffsetY = (uy: number, vy: number, hw: number, hd: number) => uy * hw + vy * hd;

    const emitOrientedRoofBox = (
      centerMx: number,
      centerMy: number,
      ux: number,
      uy: number,
      vx: number,
      vy: number,
      halfW: number,
      halfD: number,
      baseZ: number,
      topZ: number,
      castShadow: boolean,
    ) => {
      const c0mx = centerMx - hwOffsetX(ux, vx, halfW, halfD);
      const c0my = centerMy - hwOffsetY(uy, vy, halfW, halfD);
      const c1mx = centerMx + ux * halfW - vx * halfD;
      const c1my = centerMy + uy * halfW - vy * halfD;
      const c2mx = centerMx + ux * halfW + vx * halfD;
      const c2my = centerMy + uy * halfW + vy * halfD;
      const c3mx = centerMx - ux * halfW + vx * halfD;
      const c3my = centerMy - uy * halfW + vy * halfD;

      const corners = [
        { mx: c0mx, my: c0my, dx: c0mx * mercPerMeter, dy: -c0my * mercPerMeter },
        { mx: c1mx, my: c1my, dx: c1mx * mercPerMeter, dy: -c1my * mercPerMeter },
        { mx: c2mx, my: c2my, dx: c2mx * mercPerMeter, dy: -c2my * mercPerMeter },
        { mx: c3mx, my: c3my, dx: c3mx * mercPerMeter, dy: -c3my * mercPerMeter },
      ];

      let uAcc = 0;
      for (let i = 0; i < 4; i++) {
        const a = corners[i]!;
        const b = corners[(i + 1) % 4]!;
        const ex = b.mx - a.mx;
        const ey = b.my - a.my;
        const len = Math.hypot(ex, ey) || 1;
        const nx = ey / len;
        const ny = -ex / len;
        const uNext = uAcc + len;

        pushSolid(a.dx, a.dy, baseZ, nx, ny, 0, uAcc, 0.30, baseZ, topZ, seed, tr, tg, tb);
        pushSolid(b.dx, b.dy, baseZ, nx, ny, 0, uNext, 0.30, baseZ, topZ, seed, tr, tg, tb);
        pushSolid(b.dx, b.dy, topZ, nx, ny, 0, uNext, 0.30, baseZ, topZ, seed, tr, tg, tb);

        pushSolid(a.dx, a.dy, baseZ, nx, ny, 0, uAcc, 0.30, baseZ, topZ, seed, tr, tg, tb);
        pushSolid(b.dx, b.dy, topZ, nx, ny, 0, uNext, 0.30, baseZ, topZ, seed, tr, tg, tb);
        pushSolid(a.dx, a.dy, topZ, nx, ny, 0, uAcc, 0.30, baseZ, topZ, seed, tr, tg, tb);

        if (castShadow) {
          pushShadowTri(a.dx, a.dy, baseZ, b.dx, b.dy, baseZ, b.dx, b.dy, topZ);
          pushShadowTri(a.dx, a.dy, baseZ, b.dx, b.dy, topZ, a.dx, a.dy, topZ);
        }
        uAcc = uNext;
      }

      const ca = corners[0]!;
      const cb = corners[1]!;
      const cc = corners[2]!;
      const cd = corners[3]!;
      pushSolid(ca.dx, ca.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);
      pushSolid(cb.dx, cb.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);
      pushSolid(cc.dx, cc.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);

      pushSolid(ca.dx, ca.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);
      pushSolid(cc.dx, cc.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);
      pushSolid(cd.dx, cd.dy, topZ, 0, 0, 1, 0.25, 1.0, baseZ, topZ, seed, tr, tg, tb);

      if (castShadow) {
        pushShadowTri(ca.dx, ca.dy, topZ, cb.dx, cb.dy, topZ, cc.dx, cc.dy, topZ);
        pushShadowTri(ca.dx, ca.dy, topZ, cc.dx, cc.dy, topZ, cd.dx, cd.dy, topZ);
      }
    };

    emitRingExtrusion(outer, true);
    for (const hole of holes) emitRingExtrusion(hole, false);

    if (outer.areaM2 >= 180 && heightSpan >= 4.8 && distSqFromOrigin <= DETAIL_PENTHOUSE_DISTANCE_M_SQ) {
      const site = findInscribedRoofSite(outer, holes, minMx, maxMx, minMy, maxMy);
      if (site && site.radius >= 3.2) {
        const theta = dominantOrientationAngle(outer.points);
        const ux = Math.cos(theta);
        const uy = Math.sin(theta);
        const vx = -uy;
        const vy = ux;
        const hw = Math.min(site.radius * 0.44, 9.4);
        const hd = Math.min(site.radius * 0.32, 6.6);
        if (Math.hypot(hw, hd) < site.radius * 0.90) {
          const pentH = Math.max(1.8, Math.min(4.6, heightSpan * 0.12));
          const pentTop = maxH + pentH;
          emitOrientedRoofBox(site.mx, site.my, ux, uy, vx, vy, hw, hd, maxH, pentTop, heightSpan >= 14);

          if (site.radius >= 6.4 && hw >= 3.8) {
            const chillOffset = hd + 1.45;
            const uw = Math.min(hw * 0.44, 2.3);
            const ud = 0.95;
            if (Math.hypot(uw + 1.8, chillOffset + ud) < site.radius * 0.92) {
              const unitBase = maxH;
              const unitTop = maxH + 1.25;
              emitOrientedRoofBox(
                site.mx + vx * chillOffset - ux * (hw * 0.45),
                site.my + vy * chillOffset - uy * (hw * 0.45),
                ux, uy, vx, vy, uw, ud, unitBase, unitTop, false,
              );
              emitOrientedRoofBox(
                site.mx + vx * chillOffset + ux * (hw * 0.45),
                site.my + vy * chillOffset + uy * (hw * 0.45),
                ux, uy, vx, vy, uw, ud, unitBase, unitTop, false,
              );
            }
          }
        }
      }
    }
  };

  for (const candidate of candidates) {
    if (featureCount >= maxBuildings) break;
    processPolygon(candidate.coords, candidate.heightNum, candidate.safeMinH, candidate.tint);
  }

  return {
    originX,
    originY,
    mercPerMeter,
    featureCount,
    solidVertices: solid.finish(),
    solidVertexCount: solid.length / 14,
    shadowVertices: shadow.finish(),
    shadowVertexCount: shadow.length / 4,
    aoVertices: ao.finish(),
    aoVertexCount: ao.length / 3,
    signature: `${featureCount}:${solid.length}:${shadow.length}:${ao.length}`,
  };
}
