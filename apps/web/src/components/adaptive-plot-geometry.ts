import { preparePlotFormula } from "@better-me/agent-contracts";
export type Point = { t: number; x: number; y: number };
export type ScaleMode = "equal" | "fit";

export function plotLabel({ label, unit }: { label: string; unit: string }) {
  const suffix = /\s*[（(]([^()（）]+)[）)]\s*$/u.exec(label);
  const normalized = (name: string) => name.trim().replace(/^度$/u, "°").replace(/^秒$/u, "s").replace(/^米$/u, "m");
  if (!suffix || normalized(suffix[1]!) !== normalized(unit)) return label;
  return label.slice(0, suffix.index).trim() || label;
}

// Snap round-off only relative to the amplitude of this axis. A curve
// measured entirely in very small units must still have a meaningful scale.
export function nearZero(value: number, amplitude: number) {
  return Math.abs(value) <= 64 * Number.EPSILON * amplitude ? 0 : value;
}

export function fmt(value: number, digits = 5) {
  const rounded = Number(value.toPrecision(digits));
  const plain = String(rounded);
  const short = rounded.toExponential().replace("e+", "e");
  return plain.length > 7 && short.length < plain.length ? short : plain;
}

// Round the domain outwards. Constant axes, negative coordinates and curve
// reversals are all valid. Include the initial extent to compare adjustments.
function axis(values: number[], intervals: number) {
  let low = Math.min(...values);
  let high = Math.max(...values);
  const scale = Math.max(Math.abs(low), Math.abs(high));
  low = nearZero(low, scale);
  high = nearZero(high, scale);
  if (low === high || high - low < scale * 1e-3) {
    const pad = scale * (low === high ? 0.1 : 1e-3) || 1;
    low -= pad;
    high += pad;
  }
  const gap = Math.max((high - low) / intervals, Number.MIN_VALUE);
  const unit = 10 ** Math.floor(Math.log10(gap)) || gap;
  const step = ([1, 2, 2.5, 5, 10].find(n => n * unit >= gap) ?? 10) * unit;
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const ticks = Array.from({ length: Math.min(10, Math.round((max - min) / step) + 1) }, (_, i) => {
    const n = min + i * step;
    return Math.abs(n) < step * 1e-8 ? 0 : Number(n.toPrecision(15));
  });
  const chars = Math.max(...ticks.map(n => fmt(n, 7).length));
  return { min, max, ticks, chars };
}

// Give very narrow domains enough room for ticks without distorting the
// curve. Keep a zero baseline in place when the data lie on one side.
function expandAxis(domain: ReturnType<typeof axis>, span: number) {
  if (domain.max - domain.min >= span) return domain;
  const min = domain.min === 0 ? 0 : domain.max === 0 ? -span : (domain.min + domain.max - span) / 2;
  const max = min + span;
  const expanded = axis([min, max], 4);
  return { ...expanded, min, max, ticks: expanded.ticks.filter(n => n >= min && n <= max) };
}

export function geometry(points: Point[], baseline: Point[], width: number, mode: ScaleMode) {
  const height = Math.max(173, Math.min(272, Math.round(width * 0.53)));
  const all = points.concat(baseline);
  let y = axis(all.map(p => p.y), 4);
  let left = Math.min(width * 0.36, Math.max(35, 13 + y.chars * 7));
  const xValues = all.map(p => p.x);
  let x = axis(xValues, Math.max(2, Math.min(7, Math.floor((width - left) / 60))));
  let right = width - Math.min(width * 0.22, Math.max(24, x.chars * 3.5 + 4));
  let top = 32, bottom = height - 27;
  if (mode === "equal") {
    const perPixel = Math.max((x.max - x.min) / (right - left), (y.max - y.min) / (bottom - top), Number.MIN_VALUE);
    x = expandAxis(x, Math.min(136, right - left) * perPixel);
    y = expandAxis(y, Math.min(112, bottom - top) * perPixel);
    const padX = (right - left - (x.max - x.min) / perPixel) / 2;
    const padY = (bottom - top - (y.max - y.min) / perPixel) / 2;
    left += padX;
    right -= padX;
    top += padY;
    bottom -= padY;
  }
  const px = (n: number) => left + (n - x.min) / (x.max - x.min) * (right - left);
  const py = (n: number) => bottom - (n - y.min) / (y.max - y.min) * (bottom - top);
  const project = (p: Point) => ({ x: px(p.x), y: py(p.y) });
  const screen = points.map(project);
  const path = (samples: Vec[]) => samples.map((p, i) =>
    (i ? "L" : "M") + p.x.toFixed(3) + " " + p.y.toFixed(3)).join(" ");
  return { height, left, right, top, bottom, x, y, px, py,
    width, screen, path: path(screen), initial: points === baseline ? "" : path(baseline.map(project)) };
}

type Vec = { x: number; y: number };
export type Geometry = ReturnType<typeof geometry>;

export function closestFraction(samples: Vec[], pointer: Vec, current: number) {
  let fraction = current;
  let best = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!, b = samples[i]!;
    const vx = b.x - a.x, vy = b.y - a.y;
    const norm = vx ** 2 + vy ** 2;
    if (!norm) continue;
    const u = Math.max(0, Math.min(1, ((pointer.x - a.x) * vx + (pointer.y - a.y) * vy) / norm));
    const distance = (a.x + u * vx - pointer.x) ** 2 + (a.y + u * vy - pointer.y) ** 2;
    const next = (i - 1 + u) / (samples.length - 1);
    // When a curve crosses itself, stay on the branch nearest the current parameter.
    if (distance < best - 1e-8 || (Math.abs(distance - best) <= 1e-8 && Math.abs(next - current) < Math.abs(fraction - current))) {
      best = distance;
      fraction = next;
    }
  }
  return fraction;
}

export function durationMs(end: number, unit: string) {
  const seconds = /^(s|sec|seconds?|秒)$/iu.test(unit);
  const millis = /^(ms|milliseconds?|毫秒)$/iu.test(unit);
  if (millis || seconds) return end * (millis ? 1 : 1000);
  // An arbitrary parameter has no specified wall-clock duration.
  return 5000;
}

export type CurveSource = { x:string; y:string; values:Readonly<Record<string,number>> };

// For rapidly changing curves the display mesh may be too coarse for a
// derivative. Use two close samples around the cursor, never outside [0,end].
function fineSlope(source: CurveSource, end:number, h:number) {
  const x=preparePlotFormula(source.x), y=preparePlotFormula(source.y);
  if (!x || !y || !h) return;
  const vars = {...source.values, pi:Math.PI, t:0};
  return (t:number) => {
    const forward=t<h, backward=t>end-h;
    const a=forward || backward ? t : t-h;
    const b=backward ? t-h : t+h;
    const c=backward ? t-2*h : t+2*h;
    const diff = (fn:NonNullable<typeof x>) => {
      vars.t=a;
      const first=fn(vars);
      vars.t=b;
      const second=fn(vars);
      if(first===null || second===null)return NaN;
      if(!forward && !backward)return (second-first)/(2*h);
      vars.t=c;
      const third=fn(vars);
      if(third===null)return NaN;
      return (4*(second-first)-(third-first))/(backward ? -2*h : 2*h);
    };
    return {dx:diff(x),dy:diff(y)};
  };
}

// Central differences in parameter space, with second-order one-sided
// estimates at each end. All overlays use the same samples as the path.
export function trace(points: Point[], graph: Geometry, source?:CurveSource) {
  const count = points.length - 1;
  const end = points[count]!.t;
  const step = end / count;
  const slope = source && count>160 ? fineSlope(source,end,step/128) : undefined;
  const sx = (graph.right - graph.left) / (graph.x.max - graph.x.min);
  const sy = (graph.bottom - graph.top) / (graph.y.max - graph.y.min);
  const derivative = (i: number, key: keyof Vec) => {
    if (!step) return 0;
    const p = points[i]![key];
    const diff = i === 0 ? 4 * (points[1]![key] - p) - (points[2]![key] - p)
      : i === count ? 4 * (p - points[i - 1]![key]) - (p - points[i - 2]![key])
      : points[i + 1]![key] - points[i - 1]![key];
    return diff / (2 * step);
  };
  const samples = points.map((p, i) => ({ ...p, dx: derivative(i, "x"), dy: derivative(i, "y") }));
  const amplitude = (key: "x" | "y" | "dx" | "dy") => Math.max(...samples.map(s => Math.abs(s[key])));
  const max = { x: amplitude("x"), y: amplitude("y"), dx: amplitude("dx"), dy: amplitude("dy") };
  const largest = Math.max(...samples.map(s => Math.hypot(s.dx * sx, s.dy * sy)));
  const factor = largest && Number.isFinite(largest) ? Math.min(68, graph.width * 0.15) / largest : 0;

  const at = (fraction: number) => {
    const i = fraction * count;
    const a = samples[Math.floor(i)]!, b = samples[Math.ceil(i)]!;
    const read = (key: keyof typeof max) => nearZero(a[key] + (b[key] - a[key]) * (i % 1), max[key]);
    const x = read("x"), y = read("y");
    const {dx,dy} = slope?.(end*fraction) ?? {dx:read("dx"),dy:read("dy")};
    return { x, y, dx, dy, t: end * fraction, cx: graph.px(x), cy: graph.py(y) };
  };
  const tangent = ({ cx, cy, dx, dy }: ReturnType<typeof at>) => {
    const vx = dx * sx * factor, vy = -dy * sy * factor;
    const length = Math.hypot(vx, vy);
    if (!Number.isFinite(length) || length < 1) return;
    // Slide the arrow along the tangent, preserving direction at boundaries.
    const limit = (p: number, v: number, lo: number, hi: number) =>
      v > 0 ? (hi - p) / v : v < 0 ? (lo - p) / v : Infinity;
    const room = (sign: number) => Math.max(0, Math.min(1,
      limit(cx, sign * vx, graph.left - 2, graph.right + 2),
      limit(cy, sign * vy, graph.top - 10, graph.bottom + 3)));
    const front = room(1), back = Math.min(1 - front, room(-1));
    if ((front + back) * length < 7) return;
    return { x1: cx - back * vx, y1: cy - back * vy, x2: cx + front * vx, y2: cy + front * vy };
  };
  return { at, tangent };
}

export type Trace = ReturnType<typeof trace>;
