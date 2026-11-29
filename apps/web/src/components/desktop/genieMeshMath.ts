export type DockOrientation = "bottom" | "left" | "right";
export type MinimizeEffectMode = "genie" | "scale";
export type MinimizeFlightDirection = "minimize" | "restore";

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GenieMeshGeometryParams {
  winRect: RectLike;
  targetX: number;
  targetY: number;
  dockPosition?: DockOrientation;
  dockSize?: number;
  neckWidth?: number;
}

export interface GenieCanonicalBasis {
  dockPosition: DockOrientation;
  x0: number;
  y0: number;
  w0: number;
  h0: number;
  L0: number;
  W0: number;
  q0: number;
  q1: number;
  sDock: number;
  qDock: number;
  wBase: number;
  flowUvDir: readonly [number, number];
}

export interface GenieRowSample {
  v: number;
  s: number;
  qLeft: number;
  qRight: number;
  width: number;
  widthRatio: number;
  venturiStretch: number;
}

export interface ScreenMeshVertex {
  x: number;
  y: number;
  uTex: number;
  vTex: number;
  widthRatio: number;
  pinchCrease: number;
  localSpeed: number;
}

export interface SpringReversalSpec {
  p0: number;
  v0: number;
  pTarget: number;
  omegaN: number;
  targetMode: MinimizeFlightDirection;
}

export interface FlightSample {
  p: number;
  velocity: number;
  done: boolean;
}

export const GENIE_GRID_U = 48;
export const GENIE_GRID_V = 72;
export const GENIE_VERTEX_STRIDE = 7;
export const SLOW_MOTION_MULTIPLIER = 3.2;
export const MINIMIZE_IMPACT_PROGRESS = 0.86;

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Quintic smootherstep S5(x) = x^3 * (10 - 15x + 6x^2)
 * Strictly C^2-continuous across clamped boundaries: S5'(0)=S5''(0)=S5'(1)=S5''(1)=0.
 */
export function smootherstep5(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

/**
 * C^2-continuous hybrid Hermite S-curve wall profile:
 * psi(0)=0, psi'(0)=0, psi''(0)=2.70 (gentle shoulder curvature matching 0.45*S3 + 0.55*S5),
 * psi(1)=1, psi'(1)=0, psi''(1)=0 (strictly C^2 junction into vertical pipette stem).
 */
export function hermiteWallProfile(etaTilde: number): number {
  const x = clamp(etaTilde, 0, 1);
  const u = 1 - x;
  return 1 - u * u * u * (8.65 - 12.3 * u + 4.65 * u * u);
}

/**
 * Immediate-launch pinch & spout reach: alpha(p) = 1 - (1 - p)^2.6
 * alpha(0) = 0, alpha'(0) = 2.6 > 0, alpha(1) = 1.
 */
export function genieAlpha(p: number): number {
  const cp = clamp(p, 0, 1);
  return 1 - Math.pow(1 - cp, 2.6);
}

/**
 * Continuous fluid ingestion slide:
 * beta(p) = 0.04 * alpha(p) + 0.96 * S5(clamp((p - 0.14) / 0.86, 0, 1))
 * Strictly C^2 everywhere on [0, 1] with zero piecewise kinks.
 */
export function genieBeta(p: number): number {
  const cp = clamp(p, 0, 1);
  return 0.04 * genieAlpha(cp) + 0.96 * smootherstep5((cp - 0.14) / 0.86);
}

/**
 * Venturi fluid-continuity stretch map phi(v, p) = (1 - c(p))*v + c(p)*v^2
 */
export function genieVenturiFactor(p: number): number {
  const a = genieAlpha(p);
  const b = genieBeta(p);
  return 0.38 * a * (1 - 0.55 * b);
}

export function genieVenturiPhi(v: number, p: number): number {
  const cv = clamp(v, 0, 1);
  const c = genieVenturiFactor(p);
  return (1 - c) * cv + c * cv * cv;
}

export function genieVenturiDerivative(v: number, p: number): number {
  const cv = clamp(v, 0, 1);
  const c = genieVenturiFactor(p);
  return 1 - c + 2 * c * cv;
}

/**
 * Solid liquid opacity law: remains 1.0 until p = 0.88 for Genie (0.78 for Scale),
 * dissolving only when the liquid stem is physically inside the Dock icon.
 */
export function evaluateMinimizeOpacity(p: number, effect: MinimizeEffectMode = "genie"): number {
  const cp = clamp(p, 0, 1);
  if (effect === "scale") {
    return 1 - smootherstep5((cp - 0.78) / 0.22);
  }
  return 1 - smootherstep5((cp - 0.88) / 0.12);
}

/**
 * Softens 0px maximized corners into 16px rounded liquid-glass corners within the first 14% of detachment.
 */
export function evaluateEffectiveCornerRadius(baseRadius: number, p: number): number {
  const safeBase = Math.max(0, baseRadius);
  const targetDetached = Math.max(safeBase, 16);
  return mix(safeBase, targetDetached, smoothstep(0, 0.14, p));
}

export function createCanonicalBasis(params: GenieMeshGeometryParams): GenieCanonicalBasis {
  const dockPosition = params.dockPosition ?? "bottom";
  const dockSize = params.dockSize ?? 48;
  const x0 = params.winRect.left;
  const y0 = params.winRect.top;
  const w0 = Math.max(1, params.winRect.width);
  const h0 = Math.max(1, params.winRect.height);
  const wBase =
    params.neckWidth !== undefined
      ? clamp(params.neckWidth, 16, 44)
      : clamp(dockSize * 0.56, 20, 38);

  if (dockPosition === "right") {
    const rawSpan = params.targetX - x0;
    return {
      dockPosition,
      x0,
      y0,
      w0,
      h0,
      L0: w0,
      W0: h0,
      q0: y0,
      q1: y0 + h0,
      sDock: rawSpan >= 12 ? rawSpan : 48,
      qDock: params.targetY,
      wBase,
      flowUvDir: [1, 0],
    };
  }

  if (dockPosition === "left") {
    const rawSpan = x0 + w0 - params.targetX;
    return {
      dockPosition,
      x0,
      y0,
      w0,
      h0,
      L0: w0,
      W0: h0,
      q0: y0,
      q1: y0 + h0,
      sDock: rawSpan >= 12 ? rawSpan : 48,
      qDock: params.targetY,
      wBase,
      flowUvDir: [-1, 0],
    };
  }

  const rawSpan = params.targetY - y0;
  return {
    dockPosition: "bottom",
    x0,
    y0,
    w0,
    h0,
    L0: h0,
    W0: w0,
    q0: x0,
    q1: x0 + w0,
    sDock: rawSpan >= 12 ? rawSpan : 48,
    qDock: params.targetX,
    wBase,
    flowUvDir: [0, 1],
  };
}

export function canonicalToScreen(
  basis: GenieCanonicalBasis,
  s: number,
  q: number,
): { x: number; y: number } {
  if (basis.dockPosition === "right") {
    return { x: basis.x0 + s, y: q };
  }
  if (basis.dockPosition === "left") {
    return { x: basis.x0 + basis.w0 - s, y: q };
  }
  return { x: q, y: basis.y0 + s };
}

export function canonicalToUv(
  basis: GenieCanonicalBasis,
  u: number,
  v: number,
): { uTex: number; vTex: number } {
  if (basis.dockPosition === "right") {
    return { uTex: v, vTex: u };
  }
  if (basis.dockPosition === "left") {
    return { uTex: 1 - v, vTex: u };
  }
  return { uTex: u, vTex: v };
}

function smoothLeadCoordinate(sTrail: number, rawLead: number, p: number): number {
  if (p <= 0 || p >= 1) return rawLead;
  const minLead = sTrail + 2 * Math.pow(1 - p, 3);
  const diff = rawLead - minLead;
  const eps = 0.2 * p * (1 - p);
  return 0.5 * (rawLead + minLead + Math.hypot(diff, eps));
}

export function evaluateGenieRowWithBasis(
  v: number,
  p: number,
  basis: GenieCanonicalBasis,
): GenieRowSample {
  const cv = clamp(v, 0, 1);
  const cp = clamp(p, 0, 1);

  const alpha = genieAlpha(cp);
  const beta = genieBeta(cp);

  const sTrail = basis.sDock * beta;
  const rawLead = basis.L0 + (basis.sDock - basis.L0) * alpha;
  const sLead = smoothLeadCoordinate(sTrail, rawLead, cp);

  const phi = genieVenturiPhi(cv, cp);
  const venturiStretch = genieVenturiDerivative(cv, cp);
  const s = sTrail + (sLead - sTrail) * phi;

  const wSpout =
    basis.wBase - (basis.wBase - 11) * smootherstep5((cp - 0.76) / 0.24);

  const sSpan = Math.max(sLead, basis.sDock, 1);
  const eta = clamp(s / sSpan, 0, 1);

  const stemRoom = clamp((basis.sDock - 0.52 * basis.L0) / 220, 0, 1);
  const sigmaStem = stemRoom * smootherstep5((cp - 0.32) / 0.42);
  const etaTilde = clamp(eta / (1 - 0.16 * sigmaStem), 0, 1);

  const psi = hermiteWallProfile(etaTilde);
  const bLeft = basis.q0 + (basis.qDock - 0.5 * wSpout - basis.q0) * psi;
  const bRight = basis.q1 + (basis.qDock + 0.5 * wSpout - basis.q1) * psi;

  const wv = 0.3 + 0.7 * Math.pow(cv, 0.85);
  const m = clamp(alpha * wv + beta * (1 - wv), 0, 1);

  const qLeft = basis.q0 + (bLeft - basis.q0) * m;
  const qRight = basis.q1 + (bRight - basis.q1) * m;
  const width = Math.max(2, qRight - qLeft);
  const widthRatio = clamp(width / Math.max(1, basis.W0), 0.01, 1);

  return {
    v: cv,
    s,
    qLeft,
    qRight,
    width,
    widthRatio,
    venturiStretch,
  };
}

export function evaluateGenieRow(
  v: number,
  p: number,
  params: GenieMeshGeometryParams,
): GenieRowSample {
  return evaluateGenieRowWithBasis(v, p, createCanonicalBasis(params));
}

export function evaluateGeniePoint(
  u: number,
  v: number,
  p: number,
  params: GenieMeshGeometryParams,
): { x: number; y: number; uTex: number; vTex: number; widthRatio: number } {
  const cu = clamp(u, 0, 1);
  const basis = createCanonicalBasis(params);
  const row = evaluateGenieRowWithBasis(v, p, basis);
  const q = row.qLeft + cu * row.width;
  const pos = canonicalToScreen(basis, row.s, q);
  const uv = canonicalToUv(basis, cu, row.v);
  return {
    x: pos.x,
    y: pos.y,
    uTex: uv.uTex,
    vTex: uv.vTex,
    widthRatio: row.widthRatio,
  };
}

/**
 * Optional macOS Scale (缩放效果) 3D perspective glide evaluator.
 * Preserves exact p=0 winRect identity and converges to a crisp icon-sized miniature at (targetX, targetY)
 * without ever collapsing to scale(0).
 */
export function evaluateScalePoint(
  u: number,
  v: number,
  p: number,
  params: GenieMeshGeometryParams,
): { x: number; y: number; uTex: number; vTex: number; widthRatio: number; pinchCrease: number } {
  const cu = clamp(u, 0, 1);
  const cv = clamp(v, 0, 1);
  const cp = clamp(p, 0, 1);
  const basis = createCanonicalBasis(params);
  const dockSize = params.dockSize ?? 48;

  const wEnd = Math.max(28, dockSize * 0.72);
  const aspect = clamp(basis.h0 / Math.max(1, basis.w0), 0.65, 1.35);
  const hEnd = wEnd * aspect;

  const mu = 0.55 * (1 - Math.pow(1 - cp, 2.2)) + 0.45 * smootherstep5(cp);
  const curW = mix(basis.w0, wEnd, mu);
  const curH = mix(basis.h0, hEnd, mu);

  const cx0 = basis.x0 + basis.w0 * 0.5;
  const cy0 = basis.y0 + basis.h0 * 0.5;
  const arc = 14 * Math.sin(Math.PI * mu);

  let cx = mix(cx0, params.targetX, mu);
  let cy = mix(cy0, params.targetY, mu);
  if (basis.dockPosition === "bottom") {
    cy += arc;
  } else if (basis.dockPosition === "right") {
    cx += arc;
  } else {
    cx -= arc;
  }

  // Subtle 3D perspective pitch foreshortening toward the Dock axis (exact 0 at p=0 and p=1)
  const tilt = 0.09 * Math.sin(Math.PI * Math.pow(cp, 0.9));
  const foreshorten = 1 - tilt * cv;

  const uv = canonicalToUv(basis, cu, cv);
  let x: number;
  let y: number;
  if (basis.dockPosition === "bottom") {
    x = cx + (cu - 0.5) * curW * foreshorten;
    y = cy + (cv - 0.5) * curH;
  } else if (basis.dockPosition === "right") {
    x = cx + (cv - 0.5) * curW;
    y = cy + (cu - 0.5) * curH * foreshorten;
  } else {
    x = cx + (0.5 - cv) * curW;
    y = cy + (cu - 0.5) * curH * foreshorten;
  }

  const widthRatio =
    basis.dockPosition === "bottom"
      ? clamp((curW * foreshorten) / basis.w0, 0.02, 1)
      : clamp((curH * foreshorten) / basis.h0, 0.02, 1);

  return {
    x,
    y,
    uTex: uv.uTex,
    vTex: uv.vTex,
    widthRatio,
    pinchCrease: tilt * 0.6,
  };
}

export function createGenieIndexBuffer(
  gridU: number = GENIE_GRID_U,
  gridV: number = GENIE_GRID_V,
): Uint16Array {
  const cols = gridU + 1;
  const indices = new Uint16Array(gridU * gridV * 6);
  let ptr = 0;
  for (let j = 0; j < gridV; j++) {
    const row0 = j * cols;
    const row1 = (j + 1) * cols;
    for (let i = 0; i < gridU; i++) {
      const tl = row0 + i;
      const tr = tl + 1;
      const bl = row1 + i;
      const br = bl + 1;
      indices[ptr++] = tl;
      indices[ptr++] = bl;
      indices[ptr++] = tr;
      indices[ptr++] = tr;
      indices[ptr++] = bl;
      indices[ptr++] = br;
    }
  }
  return indices;
}

export function fillGenieMeshVertices(
  out: Float32Array,
  params: GenieMeshGeometryParams,
  p: number,
  velocity: number,
  effect: MinimizeEffectMode = "genie",
  gridU: number = GENIE_GRID_U,
  gridV: number = GENIE_GRID_V,
): void {
  const cols = gridU + 1;
  const rows = gridV + 1;
  const absVel = Math.abs(velocity);

  if (effect === "scale") {
    const cp = clamp(p, 0, 1);
    const basis = createCanonicalBasis(params);
    const dockSize = params.dockSize ?? 48;
    const wEnd = Math.max(28, dockSize * 0.72);
    const aspect = clamp(basis.h0 / Math.max(1, basis.w0), 0.65, 1.35);
    const hEnd = wEnd * aspect;
    const mu = 0.55 * (1 - Math.pow(1 - cp, 2.2)) + 0.45 * smootherstep5(cp);
    const curW = mix(basis.w0, wEnd, mu);
    const curH = mix(basis.h0, hEnd, mu);
    const arc = 14 * Math.sin(Math.PI * mu);
    let cx = mix(basis.x0 + basis.w0 * 0.5, params.targetX, mu);
    let cy = mix(basis.y0 + basis.h0 * 0.5, params.targetY, mu);
    if (basis.dockPosition === "bottom") cy += arc;
    else if (basis.dockPosition === "right") cx += arc;
    else cx -= arc;

    const tilt = 0.09 * Math.sin(Math.PI * Math.pow(cp, 0.9));
    const pinchCrease = tilt * 0.6;

    let ptr = 0;
    for (let j = 0; j < rows; j++) {
      const v = j / gridV;
      const foreshorten = 1 - tilt * v;
      const widthRatio =
        basis.dockPosition === "bottom"
          ? clamp((curW * foreshorten) / basis.w0, 0.02, 1)
          : clamp((curH * foreshorten) / basis.h0, 0.02, 1);
      const localSpeed = clamp(absVel * (1 - widthRatio) * 0.65, 0, 2.5);

      for (let i = 0; i < cols; i++) {
        const u = i / gridU;
        const uv = canonicalToUv(basis, u, v);
        let x: number;
        let y: number;
        if (basis.dockPosition === "bottom") {
          x = cx + (u - 0.5) * curW * foreshorten;
          y = cy + (v - 0.5) * curH;
        } else if (basis.dockPosition === "right") {
          x = cx + (v - 0.5) * curW;
          y = cy + (u - 0.5) * curH * foreshorten;
        } else {
          x = cx + (0.5 - v) * curW;
          y = cy + (u - 0.5) * curH * foreshorten;
        }
        out[ptr++] = x;
        out[ptr++] = y;
        out[ptr++] = uv.uTex;
        out[ptr++] = uv.vTex;
        out[ptr++] = widthRatio;
        out[ptr++] = pinchCrease;
        out[ptr++] = localSpeed;
      }
    }
    return;
  }

  const basis = createCanonicalBasis(params);
  const rowSamples: GenieRowSample[] = new Array(rows);
  for (let j = 0; j < rows; j++) {
    rowSamples[j] = evaluateGenieRowWithBasis(j / gridV, p, basis);
  }

  const invDv = gridV;
  let ptr = 0;
  for (let j = 0; j < rows; j++) {
    const row = rowSamples[j]!;
    const prevRatio = rowSamples[Math.max(0, j - 1)]!.widthRatio;
    const nextRatio = rowSamples[Math.min(rows - 1, j + 1)]!.widthRatio;
    const stepCount = j === 0 || j === rows - 1 ? 1 : 2;
    const dRatioDv = ((nextRatio - prevRatio) * invDv) / stepCount;
    const pinchCrease = clamp(-dRatioDv, -1, 2);
    const localSpeed = clamp(absVel * (1 - row.widthRatio), 0, 2.5);

    for (let i = 0; i < cols; i++) {
      const u = i / gridU;
      const q = row.qLeft + u * row.width;
      const pos = canonicalToScreen(basis, row.s, q);
      const uv = canonicalToUv(basis, u, row.v);
      out[ptr++] = pos.x;
      out[ptr++] = pos.y;
      out[ptr++] = uv.uTex;
      out[ptr++] = uv.vTex;
      out[ptr++] = row.widthRatio;
      out[ptr++] = pinchCrease;
      out[ptr++] = localSpeed;
    }
  }
}

function sampleCurve(a1: number, a2: number, t: number): number {
  return (((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t + 3 * a1) * t;
}

function sampleCurveDerivative(a1: number, a2: number, t: number): number {
  return (3 * (1 - 3 * a2 + 3 * a1) * t + 2 * (3 * a2 - 6 * a1)) * t + 3 * a1;
}

export function solveCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number,
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  let t = x;
  for (let i = 0; i < 8; i++) {
    const currentX = sampleCurve(x1, x2, t) - x;
    if (Math.abs(currentX) < 1e-7) {
      return sampleCurve(y1, y2, t);
    }
    const dx = sampleCurveDerivative(x1, x2, t);
    if (Math.abs(dx) < 1e-6) break;
    t = clamp(t - currentX / dx, 0, 1);
  }

  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 14; i++) {
    const currentX = sampleCurve(x1, x2, t);
    if (Math.abs(currentX - x) < 1e-7) break;
    if (x > currentX) lo = t;
    else hi = t;
    t = (lo + hi) * 0.5;
  }
  return sampleCurve(y1, y2, t);
}

export function getFlightDurationMs(
  effect: MinimizeEffectMode,
  mode: MinimizeFlightDirection,
  slowMotion = false,
): number {
  const base =
    effect === "scale"
      ? mode === "minimize"
        ? 360
        : 310
      : mode === "minimize"
        ? 470
        : 400;
  return slowMotion ? base * SLOW_MOTION_MULTIPLIER : base;
}

function evalRawCurve(
  effect: MinimizeEffectMode,
  mode: MinimizeFlightDirection,
  tau: number,
): number {
  if (effect === "scale") {
    return mode === "minimize"
      ? solveCubicBezier(0.22, 0.84, 0.26, 1.0, tau)
      : 1 - solveCubicBezier(0.23, 1.0, 0.32, 1.0, tau);
  }
  return mode === "minimize"
    ? solveCubicBezier(0.2, 0.78, 0.28, 1.0, tau)
    : 1 - solveCubicBezier(0.22, 0.88, 0.26, 1.0, tau);
}

export function evaluateBallisticFlight(
  elapsedMs: number,
  effect: MinimizeEffectMode,
  mode: MinimizeFlightDirection,
  slowMotion = false,
): FlightSample {
  const durationMs = getFlightDurationMs(effect, mode, slowMotion);
  const clampedMs = clamp(elapsedMs, 0, durationMs);
  const tau = clampedMs / durationMs;
  if (elapsedMs >= durationMs) {
    return {
      p: mode === "minimize" ? 1 : 0,
      velocity: 0,
      done: true,
    };
  }

  const p = evalRawCurve(effect, mode, tau);
  const eps = 1e-4;
  const tauLo = Math.max(0, tau - eps);
  const tauHi = Math.min(1, tau + eps);
  const dpDtau = (evalRawCurve(effect, mode, tauHi) - evalRawCurve(effect, mode, tauLo)) / Math.max(1e-7, tauHi - tauLo);
  const velocity = dpDtau * (1000 / durationMs);

  return {
    p: clamp(p, 0, 1),
    velocity,
    done: false,
  };
}

/**
 * Analytical critically-damped spring (zeta = 1.0) turnaround solver for mid-flight interruption:
 * p(t) = p_target + (Delta0 + (v0 + omegaN * Delta0) * t) * exp(-omegaN * t)
 * Preserves exact live position p0 AND instantaneous velocity v0 at t = 0.
 */
export function createSpringReversal(
  p0: number,
  v0: number,
  targetMode: MinimizeFlightDirection,
  slowMotion = false,
): SpringReversalSpec {
  const pTarget = targetMode === "minimize" ? 1 : 0;
  const omegaN = 12.0 / (slowMotion ? SLOW_MOTION_MULTIPLIER : 1.0);
  return {
    p0: clamp(p0, 0, 1),
    v0,
    pTarget,
    omegaN,
    targetMode,
  };
}

export function evaluateSpringReversal(
  spec: SpringReversalSpec,
  elapsedMs: number,
): FlightSample {
  const t = Math.max(0, elapsedMs) / 1000;
  const delta0 = spec.p0 - spec.pTarget;
  const expTerm = Math.exp(-spec.omegaN * t);
  const b = spec.v0 + spec.omegaN * delta0;

  const rawP = spec.pTarget + (delta0 + b * t) * expTerm;
  const rawV = (spec.v0 - spec.omegaN * b * t) * expTerm;

  if (t > 0 && Math.abs(rawP - spec.pTarget) < 0.0015 && Math.abs(rawV) < 0.025) {
    return {
      p: spec.pTarget,
      velocity: 0,
      done: true,
    };
  }

  return {
    p: clamp(rawP, 0, 1),
    velocity: rawV,
    done: false,
  };
}
