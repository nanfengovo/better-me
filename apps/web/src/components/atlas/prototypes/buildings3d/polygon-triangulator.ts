import { lngLatToMercatorXY } from "./mercator-camera-math";

export function parseOptionalHexColor(raw: unknown): [number, number, number] | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (short) {
    const h = short[1]!;
    return [parseInt(h[0]! + h[0]!, 16) / 255, parseInt(h[1]! + h[1]!, 16) / 255, parseInt(h[2]! + h[2]!, 16) / 255];
  }
  const full = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (!full) return null;
  const h = full[1]!;
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

export interface ProjectedRing {
  points: Array<{ dx: number; dy: number; mx: number; my: number }>;
  areaM2: number;
}

function signedAreaMeters(pts: Array<{ mx: number; my: number }>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area += a.mx * b.my - b.mx * a.my;
  }
  return area * 0.5;
}

export function prepareRing(
  coords: number[][],
  originX: number,
  originY: number,
  mercPerMeter: number,
  wantPositiveMetersArea: boolean,
): ProjectedRing | null {
  if (coords.length < 3) return null;
  const end =
    coords.length > 3
    && coords[0]![0] === coords[coords.length - 1]![0]
    && coords[0]![1] === coords[coords.length - 1]![1]
      ? coords.length - 1
      : coords.length;
  const points: ProjectedRing["points"] = [];
  for (let i = 0; i < end; i++) {
    const pair = coords[i]!;
    const [vx, vy] = lngLatToMercatorXY(pair[0]!, pair[1]!);
    const dx = vx - originX;
    const dy = vy - originY;
    const mx = dx / mercPerMeter;
    const my = -dy / mercPerMeter;
    const prev = points[points.length - 1];
    if (!prev || Math.hypot(mx - prev.mx, my - prev.my) > 0.08) {
      points.push({ dx, dy, mx, my });
    }
  }
  if (points.length >= 2 && Math.hypot(points[0]!.mx - points[points.length - 1]!.mx, points[0]!.my - points[points.length - 1]!.my) <= 0.08) {
    points.pop();
  }
  if (points.length < 3) return null;
  let area = signedAreaMeters(points);
  if (Math.abs(area) < 1.2) return null;
  if ((wantPositiveMetersArea && area < 0) || (!wantPositiveMetersArea && area > 0)) {
    points.reverse();
    area = -area;
  }
  return { points, areaM2: area };
}

export function computeBuildingSeed(mx: number, my: number, height: number, count: number): number {
  const raw = Math.sin(mx * 0.137 + my * 0.293 + height * 1.71 + count * 0.53) * 43758.5453;
  return raw - Math.floor(raw);
}

function pointInRingMeters(px: number, py: number, pts: ProjectedRing["points"]): boolean {
  let inside = false;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (!a || !b) continue;
    const intersects = (a.my > py) !== (b.my > py)
      && px < ((b.mx - a.mx) * (py - a.my)) / ((b.my - a.my) || 1e-12) + a.mx;
    if (intersects) inside = !inside;
  }
  return inside;
}

function minDistToRingEdgesMeters(px: number, py: number, pts: ProjectedRing["points"]): number {
  let minSq = Infinity;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (!a || !b) continue;
    const vx = b.mx - a.mx;
    const vy = b.my - a.my;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, ((px - a.mx) * vx + (py - a.my) * vy) / lenSq)) : 0;
    const dx = px - (a.mx + vx * t);
    const dy = py - (a.my + vy * t);
    const dSq = dx * dx + dy * dy;
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

export function findInscribedRoofSite(
  outer: ProjectedRing,
  holes: ProjectedRing[],
  minMx: number,
  maxMx: number,
  minMy: number,
  maxMy: number,
): { mx: number; my: number; radius: number } | null {
  const spanX = maxMx - minMx;
  const spanY = maxMy - minMy;
  if (spanX < 8 || spanY < 8) return null;

  const isInside = (x: number, y: number): boolean => {
    if (!pointInRingMeters(x, y, outer.points)) return false;
    for (const h of holes) {
      if (pointInRingMeters(x, y, h.points)) return false;
    }
    return true;
  };

  const clearanceAt = (x: number, y: number): number => {
    let minD = minDistToRingEdgesMeters(x, y, outer.points);
    for (const h of holes) {
      const hd = minDistToRingEdgesMeters(x, y, h.points);
      if (hd < minD) minD = hd;
    }
    return minD;
  };

  let bestX = (minMx + maxMx) * 0.5;
  let bestY = (minMy + maxMy) * 0.5;
  let bestR = isInside(bestX, bestY) ? clearanceAt(bestX, bestY) : -1;

  const steps = 5;
  for (let gx = 1; gx <= steps; gx++) {
    const x = minMx + (spanX * gx) / (steps + 1);
    for (let gy = 1; gy <= steps; gy++) {
      const y = minMy + (spanY * gy) / (steps + 1);
      if (!isInside(x, y)) continue;
      const r = clearanceAt(x, y);
      if (r > bestR) {
        bestR = r;
        bestX = x;
        bestY = y;
      }
    }
  }
  if (bestR <= 0) return null;

  const fineStep = Math.min(spanX, spanY) / (steps * 2.5);
  for (const dx of [-fineStep, 0, fineStep]) {
    for (const dy of [-fineStep, 0, fineStep]) {
      if (dx === 0 && dy === 0) continue;
      const cx = bestX + dx;
      const cy = bestY + dy;
      if (!isInside(cx, cy)) continue;
      const r = clearanceAt(cx, cy);
      if (r > bestR) {
        bestR = r;
        bestX = cx;
        bestY = cy;
      }
    }
  }
  return { mx: bestX, my: bestY, radius: bestR };
}

export function dominantOrientationAngle(pts: ProjectedRing["points"]): number {
  let maxLenSq = 0;
  let angle = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (!a || !b) continue;
    const ex = b.mx - a.mx;
    const ey = b.my - a.my;
    const lenSq = ex * ex + ey * ey;
    if (lenSq > maxLenSq) {
      maxLenSq = lenSq;
      angle = Math.atan2(ey, ex);
    }
  }
  return angle;
}

export class Float32Builder {
  private buf: Float32Array;
  public length = 0;

  constructor(initialFloats: number) {
    this.buf = new Float32Array(Math.max(256, initialFloats));
  }

  private ensure(extra: number) {
    const needed = this.length + extra;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < needed) nextLen *= 2;
    const next = new Float32Array(nextLen);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }

  push14(
    a0: number, a1: number, a2: number, a3: number, a4: number, a5: number, a6: number,
    a7: number, a8: number, a9: number, a10: number, a11: number, a12: number, a13: number,
  ) {
    this.ensure(14);
    const b = this.buf;
    let i = this.length;
    b[i++] = a0; b[i++] = a1; b[i++] = a2; b[i++] = a3;
    b[i++] = a4; b[i++] = a5; b[i++] = a6; b[i++] = a7;
    b[i++] = a8; b[i++] = a9; b[i++] = a10; b[i++] = a11;
    b[i++] = a12; b[i++] = a13;
    this.length = i;
  }

  push12(
    a0: number, a1: number, a2: number, a3: number,
    a4: number, a5: number, a6: number, a7: number,
    a8: number, a9: number, a10: number, a11: number,
  ) {
    this.ensure(12);
    const b = this.buf;
    let i = this.length;
    b[i++] = a0; b[i++] = a1; b[i++] = a2; b[i++] = a3;
    b[i++] = a4; b[i++] = a5; b[i++] = a6; b[i++] = a7;
    b[i++] = a8; b[i++] = a9; b[i++] = a10; b[i++] = a11;
    this.length = i;
  }

  push9(
    a0: number, a1: number, a2: number,
    a3: number, a4: number, a5: number,
    a6: number, a7: number, a8: number,
  ) {
    this.ensure(9);
    const b = this.buf;
    let i = this.length;
    b[i++] = a0; b[i++] = a1; b[i++] = a2;
    b[i++] = a3; b[i++] = a4; b[i++] = a5;
    b[i++] = a6; b[i++] = a7; b[i++] = a8;
    this.length = i;
  }

  finish(): Float32Array {
    return this.length === this.buf.length ? this.buf : this.buf.slice(0, this.length);
  }
}

export type RingPt = ProjectedRing["points"][number];

function cross2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointInTriStrict(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number, px: number, py: number,
): boolean {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  if (c1 < -1e-9) return false;
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  if (c2 < -1e-9) return false;
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c3 >= -1e-9;
}

/** Fast zero-dep 2D polygon triangulation supporting convex quads and rings with courtyard holes. */
export function triangulatePolygonMeters(
  outerPts: RingPt[],
  holes: ProjectedRing[],
): { allPts: RingPt[]; indices: number[] } {
  const outerLen = outerPts.length;
  if (holes.length === 0) {
    if (outerLen === 3) {
      return { allPts: outerPts, indices: [0, 1, 2] };
    }
    if (outerLen === 4) {
      const p0 = outerPts[0]!, p1 = outerPts[1]!, p2 = outerPts[2]!, p3 = outerPts[3]!;
      const c0 = cross2D(p3.mx, p3.my, p0.mx, p0.my, p1.mx, p1.my);
      const c1 = cross2D(p0.mx, p0.my, p1.mx, p1.my, p2.mx, p2.my);
      const c2 = cross2D(p1.mx, p1.my, p2.mx, p2.my, p3.mx, p3.my);
      const c3 = cross2D(p2.mx, p2.my, p3.mx, p3.my, p0.mx, p0.my);
      if (c0 > -1e-6 && c1 > -1e-6 && c2 > -1e-6 && c3 > -1e-6) {
        return { allPts: outerPts, indices: [0, 1, 2, 0, 2, 3] };
      }
    }
  }

  const allPts: RingPt[] = outerPts.slice();
  const poly: number[] = new Array(outerLen);
  for (let i = 0; i < outerLen; i++) poly[i] = i;

  if (holes.length > 0) {
    const holeEntries = holes.map((hole) => {
      const start = allPts.length;
      const hPts = hole.points;
      let maxOffset = 0;
      let maxX = -Infinity;
      for (let i = 0; i < hPts.length; i++) {
        const pt = hPts[i]!;
        allPts.push(pt);
        if (pt.mx > maxX) {
          maxX = pt.mx;
          maxOffset = i;
        }
      }
      return { start, len: hPts.length, maxIdx: start + maxOffset, maxX };
    });
    holeEntries.sort((a, b) => b.maxX - a.maxX);

    for (const hole of holeEntries) {
      const m = allPts[hole.maxIdx]!;
      let bestRayX = Infinity;
      let bestEdgeVertexPolyPos = -1;

      for (let i = 0; i < poly.length; i++) {
        const ai = poly[i]!;
        const bi = poly[(i + 1) % poly.length]!;
        const a = allPts[ai]!;
        const b = allPts[bi]!;
        if (a.my > m.my && b.my > m.my) continue;
        if (a.my < m.my && b.my < m.my) continue;
        const dy = b.my - a.my;
        let xInt: number;
        if (Math.abs(dy) < 1e-12) {
          if (a.mx < m.mx - 1e-9 && b.mx < m.mx - 1e-9) continue;
          xInt = Math.max(m.mx, Math.min(a.mx, b.mx));
        } else {
          xInt = a.mx + ((m.my - a.my) * (b.mx - a.mx)) / dy;
          if (xInt < m.mx - 1e-9) continue;
        }
        if (xInt < bestRayX) {
          bestRayX = xInt;
          bestEdgeVertexPolyPos = a.mx >= b.mx ? i : (i + 1) % poly.length;
        }
      }

      if (bestEdgeVertexPolyPos < 0) continue;
      let visiblePos = bestEdgeVertexPolyPos;
      const pEnd = allPts[poly[visiblePos]!]!;
      let minSlope = Math.abs(pEnd.my - m.my) / Math.max(1e-9, pEnd.mx - m.mx);

      for (let i = 0; i < poly.length; i++) {
        if (i === bestEdgeVertexPolyPos) continue;
        const r = allPts[poly[i]!]!;
        if (r.mx < m.mx - 1e-9) continue;
        const insideRayTri = pEnd.my >= m.my
          ? pointInTriStrict(m.mx, m.my, bestRayX, m.my, pEnd.mx, pEnd.my, r.mx, r.my)
          : pointInTriStrict(m.mx, m.my, pEnd.mx, pEnd.my, bestRayX, m.my, r.mx, r.my);
        if (!insideRayTri) continue;
        if (r.mx === pEnd.mx && r.my === pEnd.my) continue;
        const slope = Math.abs(r.my - m.my) / Math.max(1e-9, r.mx - m.mx);
        if (slope < minSlope) {
          minSlope = slope;
          visiblePos = i;
        }
      }

      const vIdx = poly[visiblePos]!;
      const localMax = hole.maxIdx - hole.start;
      const bridge: number[] = [];
      for (let k = 0; k <= hole.len; k++) {
        bridge.push(hole.start + ((localMax + k) % hole.len));
      }
      bridge.push(vIdx);
      poly.splice(visiblePos + 1, 0, ...bridge);
    }
  }

  const indices: number[] = [];
  let guard = 0;
  const maxSteps = Math.max(32, poly.length * poly.length + 16);
  let i = 0;
  while (poly.length >= 3 && guard < maxSteps) {
    guard++;
    const n = poly.length;
    i = i % n;
    const prevPos = (i - 1 + n) % n;
    const nextPos = (i + 1) % n;
    const ia = poly[prevPos]!;
    const ib = poly[i]!;
    const ic = poly[nextPos]!;
    if (ia === ic) {
      poly.splice(Math.max(i, nextPos), 1);
      poly.splice(Math.min(i, nextPos), 1);
      i = Math.max(0, prevPos);
      continue;
    }
    const pa = allPts[ia]!;
    const pb = allPts[ib]!;
    const pc = allPts[ic]!;
    const area2 = cross2D(pa.mx, pa.my, pb.mx, pb.my, pc.mx, pc.my);
    if (area2 < 1e-8) {
      if (area2 > -1e-8 && n > 3) {
        poly.splice(i, 1);
        i = prevPos % (n - 1);
        continue;
      }
      i++;
      continue;
    }

    let containsPoint = false;
    for (let j = 0; j < n; j++) {
      if (j === prevPos || j === i || j === nextPos) continue;
      const idx = poly[j]!;
      if (idx === ia || idx === ib || idx === ic) continue;
      const pt = allPts[idx]!;
      if (pointInTriStrict(pa.mx, pa.my, pb.mx, pb.my, pc.mx, pc.my, pt.mx, pt.my)) {
        containsPoint = true;
        break;
      }
    }
    if (!containsPoint) {
      indices.push(ia, ib, ic);
      poly.splice(i, 1);
      i = prevPos % (n - 1);
    } else {
      i++;
    }
  }
  return { allPts, indices };
}
