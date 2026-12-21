import { Earcut } from "three/src/extras/Earcut.js";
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

export function computeBuildingSeed(longitude: number, latitude: number, height: number, count: number): number {
  const raw = Math.sin(Math.round(longitude * 1e6) * 0.137 + Math.round(latitude * 1e6) * 0.293 + height * 1.71 + count * 0.53) * 43758.5453;
  return raw - Math.floor(raw);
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

/** Keep the common triangle and convex-quad paths allocation-free. Earcut preserves concavities and courtyard holes. */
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

  const allPts = outerPts.slice();
  const offsets: number[] = [];
  for (const hole of holes) {
    offsets.push(allPts.length);
    for (const pt of hole.points) allPts.push(pt);
  }
  const coords: number[] = [];
  for (const pt of allPts) coords.push(pt.mx, pt.my);
  return { allPts, indices: Earcut.triangulate(coords, offsets) };
}
