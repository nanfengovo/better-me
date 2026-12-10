import { useEffect, useRef, useState } from "react";

function shouldUseAnimatedGlobe(reducedMotion: MediaQueryList): boolean {
  if (reducedMotion.matches || /HeadlessChrome/i.test(navigator.userAgent)) return false;
  if ("connection" in navigator && (navigator.connection as { saveData?: boolean }).saveData) return false;
  const probe = document.createElement("canvas");
  const gl = probe.getContext("webgl2") || probe.getContext("webgl");
  if (!gl) return false;
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "hardware";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return !/swiftshader|llvmpipe|software rasterizer/i.test(renderer);
}

interface GlobalHub {
  id: string;
  label: string;
  tag: string;
  location: [number, number]; // [lat, lng]
  size: number;
  color: [number, number, number];
  hex: string;
  primary?: boolean;
}

const GLOBAL_HUBS: GlobalHub[] = [
  { id: "shanghai", label: "SHANGHAI", tag: "98% MATCH", location: [31.2304, 121.4737], size: 0.072, color: [0.48, 1.0, 0.86], hex: "#6ee7b7", primary: true },
  { id: "beijing", label: "BEIJING", tag: "AI CORE", location: [39.9042, 116.4074], size: 0.052, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
  { id: "shenzhen", label: "SHENZHEN", tag: "ROBOTICS", location: [22.5431, 114.0579], size: 0.058, color: [1.0, 0.84, 0.46], hex: "#fbbf24", primary: true },
  { id: "tokyo", label: "TOKYO", tag: "AUTOMATION", location: [35.6762, 139.6503], size: 0.06, color: [0.52, 1.0, 0.86], hex: "#6ee7b7", primary: true },
  { id: "seoul", label: "SEOUL", tag: "R&D", location: [37.5665, 126.978], size: 0.046, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
  { id: "singapore", label: "SINGAPORE", tag: "APAC HUB", location: [1.3521, 103.8198], size: 0.06, color: [1.0, 0.84, 0.46], hex: "#fbbf24", primary: true },
  { id: "sydney", label: "SYDNEY", tag: "CLOUD", location: [-33.8688, 151.2093], size: 0.052, color: [0.46, 0.96, 0.84], hex: "#5eead4", primary: true },
  { id: "sf", label: "SAN FRANCISCO", tag: "AGENT OS", location: [37.7749, -122.4194], size: 0.068, color: [0.52, 1.0, 0.86], hex: "#6ee7b7", primary: true },
  { id: "seattle", label: "SEATTLE", tag: "INFRA", location: [47.6062, -122.3321], size: 0.05, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
  { id: "ny", label: "NEW YORK", tag: "QUANT", location: [40.7128, -74.006], size: 0.064, color: [1.0, 0.84, 0.46], hex: "#fbbf24", primary: true },
  { id: "toronto", label: "TORONTO", tag: "DEEP TECH", location: [43.6532, -79.3832], size: 0.046, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
  { id: "london", label: "LONDON", tag: "EMEA HUB", location: [51.5072, -0.1276], size: 0.064, color: [0.52, 1.0, 0.86], hex: "#6ee7b7", primary: true },
  { id: "zurich", label: "ZURICH", tag: "ETH LABS", location: [47.3769, 8.5417], size: 0.054, color: [1.0, 0.84, 0.46], hex: "#fbbf24", primary: true },
  { id: "berlin", label: "BERLIN", tag: "INDUSTRY 4.0", location: [52.52, 13.405], size: 0.052, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
  { id: "stockholm", label: "STOCKHOLM", tag: "SYSTEMS", location: [59.3293, 18.0686], size: 0.045, color: [0.46, 0.96, 0.84], hex: "#5eead4" },
];

const GLOBAL_CAREER_ARCS: {
  from: [number, number];
  to: [number, number];
  color: [number, number, number];
  hex: string;
  speed: number;
  phase: number;
  height: number;
}[] = [
  { from: [31.2304, 121.4737], to: [37.7749, -122.4194], color: [0.46, 0.98, 0.86], hex: "#6ee7b7", speed: 0.28, phase: 0.0, height: 0.27 },
  { from: [31.2304, 121.4737], to: [51.5072, -0.1276], color: [0.42, 0.94, 0.84], hex: "#38bdf8", speed: 0.24, phase: 0.35, height: 0.26 },
  { from: [31.2304, 121.4737], to: [35.6762, 139.6503], color: [0.98, 0.82, 0.48], hex: "#fbbf24", speed: 0.42, phase: 0.15, height: 0.16 },
  { from: [22.5431, 114.0579], to: [1.3521, 103.8198], color: [0.46, 0.98, 0.86], hex: "#6ee7b7", speed: 0.38, phase: 0.55, height: 0.18 },
  { from: [1.3521, 103.8198], to: [-33.8688, 151.2093], color: [0.42, 0.94, 0.84], hex: "#38bdf8", speed: 0.31, phase: 0.72, height: 0.22 },
  { from: [1.3521, 103.8198], to: [47.3769, 8.5417], color: [0.98, 0.82, 0.48], hex: "#fbbf24", speed: 0.25, phase: 0.88, height: 0.26 },
  { from: [35.6762, 139.6503], to: [47.6062, -122.3321], color: [0.46, 0.98, 0.86], hex: "#6ee7b7", speed: 0.29, phase: 0.42, height: 0.25 },
  { from: [37.7749, -122.4194], to: [40.7128, -74.006], color: [0.98, 0.82, 0.48], hex: "#fbbf24", speed: 0.36, phase: 0.22, height: 0.19 },
  { from: [40.7128, -74.006], to: [51.5072, -0.1276], color: [0.46, 0.98, 0.86], hex: "#6ee7b7", speed: 0.32, phase: 0.64, height: 0.23 },
  { from: [51.5072, -0.1276], to: [52.52, 13.405], color: [0.42, 0.94, 0.84], hex: "#38bdf8", speed: 0.46, phase: 0.1, height: 0.14 },
  { from: [39.9042, 116.4074], to: [59.3293, 18.0686], color: [0.42, 0.94, 0.84], hex: "#5eead4", speed: 0.27, phase: 0.48, height: 0.24 },
];

type Vec3 = [number, number, number];

/** Matches cobe's exact lat/lng -> 3D unit sphere mapping */
function latLngToVec3([lat, lng]: [number, number]): Vec3 {
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180 - Math.PI;
  const cosLat = Math.cos(latRad);
  return [-cosLat * Math.cos(lngRad), Math.sin(latRad), cosLat * Math.sin(lngRad)];
}

/** Projects a 3D world point (on or above sphere of radius 0.8) to 2D canvas coordinates + depth z */
function project3D(
  p: Vec3,
  phi: number,
  theta: number,
  width: number,
  height: number,
): { x: number; y: number; z: number; r2: number } {
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const cosP = Math.cos(phi);
  const sinP = Math.sin(phi);

  const cx = cosP * p[0] + sinP * p[2];
  const cy = sinP * sinT * p[0] + cosT * p[1] - cosP * sinT * p[2];
  const cz = -sinP * cosT * p[0] + sinT * p[1] + cosP * cosT * p[2];

  const aspect = width / Math.max(1, height);
  const sx = ((cx / aspect + 1) * 0.5) * width;
  const sy = ((-cy + 1) * 0.5) * height;
  return { x: sx, y: sy, z: cz, r2: cx * cx + cy * cy };
}

/** Quadratic 3D Bezier interpolation matching cobe's arc shader */
function evalArcPoint(fromVec: Vec3, toVec: Vec3, altitude: number, t: number): Vec3 {
  const baseRadius = 0.835;
  const d: Vec3 = [fromVec[0] * baseRadius, fromVec[1] * baseRadius, fromVec[2] * baseRadius];
  const e: Vec3 = [toVec[0] * baseRadius, toVec[1] * baseRadius, toVec[2] * baseRadius];
  const sum: Vec3 = [d[0] + e[0], d[1] + e[1], d[2] + e[2]];
  const len = Math.hypot(sum[0], sum[1], sum[2]);
  const midDir: Vec3 = len > 1e-3 ? [sum[0] / len, sum[1] / len, sum[2] / len] : [0, 1, 0];
  const apexRadius = 0.835 + altitude;
  const o: Vec3 = [midDir[0] * apexRadius, midDir[1] * apexRadius, midDir[2] * apexRadius];
  const u = 1 - t;
  return [
    u * u * d[0] + 2 * u * t * o[0] + t * t * e[0],
    u * u * d[1] + 2 * u * t * o[1] + t * t * e[1],
    u * u * d[2] + 2 * u * t * o[2] + t * t * e[2],
  ];
}

export interface GlobeClipBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Computes a clamped canvas callout pill rectangle, flipping left near the visible right edge. */
export function computeGlobeCalloutRect(
  projX: number,
  projY: number,
  boxW: number,
  boxH: number,
  width: number,
  height: number,
  margin = 8,
  clipBounds?: GlobeClipBounds,
): { labelX: number; labelY: number; flipLeft: boolean } {
  const leftBound = Math.max(0, clipBounds?.minX ?? 0) + margin;
  const rightBound = Math.min(width, clipBounds?.maxX ?? width) - margin;
  const topBound = Math.max(0, clipBounds?.minY ?? 0) + margin;
  const bottomBound = Math.min(height, clipBounds?.maxY ?? height) - margin;
  const flipLeft = projX + 10 + boxW > rightBound - 4;
  const rawX = flipLeft ? projX - 10 - boxW : projX + 10;
  const maxX = Math.max(leftBound, rightBound - boxW);
  const labelX = Math.max(leftBound, Math.min(maxX, rawX));
  const minY = topBound + boxH * 0.55;
  const maxY = Math.max(minY, bottomBound - boxH * 0.45);
  const labelY = Math.max(minY, Math.min(maxY, projY - 8));
  return { labelX, labelY, flipLeft };
}

export function LoginGlobe({ paused }: { paused: boolean }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fxCanvas = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);
  const wakeRef = useRef<(() => void) | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused) wakeRef.current?.();
  }, [paused]);

  useEffect(() => {
    const element = canvas.current;
    const fxElement = fxCanvas.current;
    const stage = stageRef.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!element || typeof ResizeObserver === "undefined") {
      setFallback(true);
      return;
    }

    let active = true;
    let globe: ReturnType<(typeof import("cobe"))["default"]> | undefined;
    let observer: ResizeObserver | undefined;
    let resizeFrame: number | null = null;
    let animationFrame: number | null = null;
    let wakeGlobe: (() => void) | null = null;
    let resizeCleanup: (() => void) | null = null;
    let listenersCleanup: (() => void) | null = null;
    let initRaf1: number | null = null;
    let initRaf2: number | null = null;
    let initTimer: ReturnType<typeof setTimeout> | null = null;

    const init = () => {
      if (!active) return;
      if (!shouldUseAnimatedGlobe(reduced)) {
        setFallback(true);
        return;
      }

    const handleActivityChange = () => {
      if (pausedRef.current || reduced.matches || document.hidden) {
        if (animationFrame !== null) {
          cancelAnimationFrame(animationFrame);
          animationFrame = null;
        }
      } else {
        wakeGlobe?.();
      }
    };
    document.addEventListener("visibilitychange", handleActivityChange);
    reduced.addEventListener("change", handleActivityChange);

    let targetPhiOffset = 0;
    let currentPhiOffset = 0;
    let targetThetaOffset = 0;
    let currentThetaOffset = 0;
    let isPointerDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragPhiAccumulator = 0;

    const showcase = stage?.closest(".login-showcase") as HTMLElement | null;
    let cachedShowcaseRect: DOMRect | null = null;
    const refreshShowcaseRect = () => {
      cachedShowcaseRect = showcase ? showcase.getBoundingClientRect() : null;
    };
    refreshShowcaseRect();
    const handlePointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest("button, a, input, select")) return;
      refreshShowcaseRect();
      isPointerDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
    };
    const handlePointerUp = () => {
      isPointerDragging = false;
    };
    const handlePointerMove = (e: PointerEvent) => {
      if (pausedRef.current || reduced.matches || !showcase) return;
      const rect = cachedShowcaseRect ?? (cachedShowcaseRect = showcase.getBoundingClientRect());
      if (!rect.width || !rect.height) return;
      if (isPointerDragging) {
        const dx = e.clientX - dragStartX;
        const dy = e.clientY - dragStartY;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragPhiAccumulator += dx * 0.0055;
        targetThetaOffset = Math.max(-0.35, Math.min(0.35, targetThetaOffset + dy * 0.003));
      } else {
        const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
        const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
        targetPhiOffset = nx * 0.38;
        targetThetaOffset = ny * 0.16;
        stage?.style.setProperty("--globe-tilt-x", `${(nx * 9).toFixed(2)}px`);
        stage?.style.setProperty("--globe-tilt-y", `${(ny * 9).toFixed(2)}px`);
      }
    };

    const handlePointerLeave = () => {
      isPointerDragging = false;
      targetPhiOffset = 0;
      targetThetaOffset = 0;
      stage?.style.setProperty("--globe-tilt-x", "0px");
      stage?.style.setProperty("--globe-tilt-y", "0px");
    };

    showcase?.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    showcase?.addEventListener("pointermove", handlePointerMove, { passive: true });
    showcase?.addEventListener("pointerleave", handlePointerLeave, { passive: true });
    listenersCleanup = () => {
      document.removeEventListener("visibilitychange", handleActivityChange);
      reduced.removeEventListener("change", handleActivityChange);
      showcase?.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      showcase?.removeEventListener("pointermove", handlePointerMove);
      showcase?.removeEventListener("pointerleave", handlePointerLeave);
    };

    const size = () => Math.max(1, Math.min(element.clientWidth || 640, 760));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let visibleClip: GlobeClipBounds | undefined;
    const measureVisibleClip = (pxSize: number) => {
      refreshShowcaseRect();
      if (!fxElement || !showcase) {
        visibleClip = undefined;
        return;
      }
      const canvasRect = fxElement.getBoundingClientRect();
      const showcaseRect = cachedShowcaseRect ?? showcase.getBoundingClientRect();
      if (!canvasRect.width || !canvasRect.height || !showcaseRect.width || !showcaseRect.height) {
        visibleClip = undefined;
        return;
      }
      const scaleX = pxSize / canvasRect.width;
      const scaleY = pxSize / canvasRect.height;
      const minX = Math.max(0, (showcaseRect.left - canvasRect.left) * scaleX);
      const maxX = Math.min(pxSize, (showcaseRect.right - canvasRect.left) * scaleX);
      const minY = Math.max(0, (showcaseRect.top - canvasRect.top) * scaleY);
      const maxY = Math.min(pxSize, (showcaseRect.bottom - canvasRect.top) * scaleY);
      visibleClip = maxX > minX + 40 && maxY > minY + 40 ? { minX, maxX, minY, maxY } : undefined;
    };

    // Precompute 3D unit vectors for hubs and arcs
    const hubVectors = GLOBAL_HUBS.map((h) => ({ ...h, vec: latLngToVec3(h.location) }));
    const arcVectors = GLOBAL_CAREER_ARCS.map((a) => ({
      ...a,
      fromVec: latLngToVec3(a.from),
      toVec: latLngToVec3(a.to),
    }));

    const renderFxLayer = (phi: number, theta: number, rawElapsedSec: number, pxSize: number) => {
      if (!fxElement) return;
      const ctx = fxElement.getContext("2d");
      if (!ctx) return;
      const elapsedSec = Math.max(0, rawElapsedSec);
      const w = pxSize;
      const h = pxSize;
      if (fxElement.width !== w * dpr || fxElement.height !== h * dpr) {
        fxElement.width = w * dpr;
        fxElement.height = h * dpr;
      }
      ctx.save();
      try {
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

      const cx = w * 0.5;
      const cy = h * 0.5;
      const globeRadiusPx = w * 0.4; // matches cobe's 0.8 clip-space radius

      // 1. Draw 3D Tilted Orbital Rings & 60fps Orbiting Satellites (with true 3D front/back occlusion)
      const orbits = [
        { rx: globeRadiusPx * 1.18, ry: globeRadiusPx * 0.36, tiltDeg: -22, speed: 0.45, color: "#6ee7b7", glow: "rgba(110,231,183,0.45)", satCount: 2 },
        { rx: globeRadiusPx * 1.12, ry: globeRadiusPx * 0.29, tiltDeg: 34, speed: -0.34, color: "#fbbf24", glow: "rgba(251,191,36,0.4)", satCount: 1 },
        { rx: globeRadiusPx * 1.25, ry: globeRadiusPx * 0.22, tiltDeg: -8, speed: 0.26, color: "#38bdf8", glow: "rgba(56,189,248,0.38)", satCount: 1 },
      ];

      for (const orb of orbits) {
        const tilt = (orb.tiltDeg * Math.PI) / 180 + (theta - 0.24) * 0.25;
        ctx.save();
        try {
          ctx.translate(cx, cy);
          ctx.rotate(tilt);

          // Front half of orbital track (0..PI in screen space wraps across the front of the globe)
          ctx.beginPath();
          ctx.ellipse(0, 0, orb.rx, orb.ry, 0, 0, Math.PI, false);
          ctx.strokeStyle = orb.glow;
          ctx.lineWidth = 1.35;
          ctx.stroke();

          // Orbiting satellites with glowing comet tails
          for (let s = 0; s < orb.satCount; s++) {
            const baseAngle = elapsedSec * orb.speed + (s * Math.PI * 2) / orb.satCount;
            const sinA = Math.sin(baseAngle);
            // sinA > 0 means front hemisphere; if behind the planet disc, occlude it!
            const sx = Math.cos(baseAngle) * orb.rx;
            const sy = sinA * orb.ry;
            const distFromCenter = Math.hypot(sx, sy);
            const isBehindGlobe = sinA < 0 && distFromCenter < globeRadiusPx * 0.98;
            if (isBehindGlobe) continue;

            // Draw tapered orbital plasma trail
            const tailSteps = 18;
            for (let k = 0; k < tailSteps; k++) {
              const t0 = baseAngle - (k / tailSteps) * 0.42 * Math.sign(orb.speed);
              const t1 = baseAngle - ((k + 1) / tailSteps) * 0.42 * Math.sign(orb.speed);
              if (Math.sin(t0) < 0 && Math.hypot(Math.cos(t0) * orb.rx, Math.sin(t0) * orb.ry) < globeRadiusPx * 0.98) {
                continue;
              }
              ctx.beginPath();
              ctx.moveTo(Math.cos(t0) * orb.rx, Math.sin(t0) * orb.ry);
              ctx.lineTo(Math.cos(t1) * orb.rx, Math.sin(t1) * orb.ry);
              const alpha = (1 - k / tailSteps) * (sinA >= 0 ? 0.85 : 0.35);
              ctx.strokeStyle = orb.color;
              ctx.globalAlpha = alpha;
              ctx.lineWidth = 2.4 * (1 - k / tailSteps);
              ctx.stroke();
            }

            ctx.globalAlpha = sinA >= 0 ? 1 : 0.45;
            const grad = ctx.createRadialGradient(sx, sy, 0, sx, sy, 9);
            grad.addColorStop(0, "#ffffff");
            grad.addColorStop(0.35, orb.color);
            grad.addColorStop(1, "rgba(0,0,0,0)");
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(sx, sy, 9, 0, Math.PI * 2);
            ctx.fill();
          }
        } finally {
          ctx.restore();
        }
      }

      // 2. Draw 3D Travelling Great-Circle Flight Comets (synchronized with cobe's 3D rotation!)
      for (const arc of arcVectors) {
        const headT = (((elapsedSec * arc.speed + arc.phase) % 1) + 1) % 1;
        const tailLen = 0.24;
        const segments = 20;

        for (let i = 0; i < segments; i++) {
          const f0 = i / segments;
          const f1 = (i + 1) / segments;
          const t0 = headT - f0 * tailLen;
          const t1 = headT - f1 * tailLen;
          if (t0 < 0 || t1 < 0) continue;

          const p0 = project3D(evalArcPoint(arc.fromVec, arc.toVec, arc.height, t0), phi, theta, w, h);
          const p1 = project3D(evalArcPoint(arc.fromVec, arc.toVec, arc.height, t1), phi, theta, w, h);

          // Occlude segments behind the 3D sphere horizon (Matches cobe shader: s < 0 && t < 0.8)
          if (p0.z < 0 && p0.r2 < 0.64) continue;
          if (p1.z < 0 && p1.r2 < 0.64) continue;

          const alpha = Math.pow(1 - f0, 1.5) * 0.92;
          ctx.save();
          try {
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = arc.hex;
            ctx.globalAlpha = alpha;
            ctx.lineWidth = (1 - f0) * 3.1 + 0.6;
            ctx.lineCap = "round";
            ctx.stroke();
          } finally {
            ctx.restore();
          }
        }

        // Glowing 3D Comet Head
        const headPos = project3D(evalArcPoint(arc.fromVec, arc.toVec, arc.height, headT), phi, theta, w, h);
        if (headPos.z >= 0 || headPos.r2 >= 0.64) {
          ctx.save();
          try {
            const headGlow = ctx.createRadialGradient(headPos.x, headPos.y, 0, headPos.x, headPos.y, 10);
            headGlow.addColorStop(0, "#ffffff");
            headGlow.addColorStop(0.35, arc.hex);
            headGlow.addColorStop(1, "rgba(0,0,0,0)");
            ctx.fillStyle = headGlow;
            ctx.beginPath();
            ctx.arc(headPos.x, headPos.y, 10, 0, Math.PI * 2);
            ctx.fill();
          } finally {
            ctx.restore();
          }
        }
      }

      // 3. Draw 3D Perspective City Pulse Rings & Floating 3D Coordinate Callout Labels
      for (let idx = 0; idx < hubVectors.length; idx++) {
        const hub = hubVectors[idx]!;
        const surfaceVec: Vec3 = [hub.vec[0] * 0.835, hub.vec[1] * 0.835, hub.vec[2] * 0.835];
        const proj = project3D(surfaceVec, phi, theta, w, h);
        if (proj.z <= 0.08) continue; // Only visible on front hemisphere

        const visibility = Math.min(1, (proj.z - 0.08) / 0.38);
        const pulsePhase = (((elapsedSec * 0.85 + idx * 0.37) % 1) + 1) % 1;
        const ringRadius = 4 + pulsePhase * 18 * visibility;

        ctx.save();
        try {
          ctx.beginPath();
          ctx.arc(proj.x, proj.y, ringRadius, 0, Math.PI * 2);
          ctx.strokeStyle = hub.hex;
          ctx.globalAlpha = (1 - pulsePhase) * 0.72 * visibility;
          ctx.lineWidth = 1.4;
          ctx.stroke();

          // Core city beacon dot
          ctx.globalAlpha = visibility;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(proj.x, proj.y, hub.primary ? 2.8 : 2.0, 0, Math.PI * 2);
          ctx.fill();

          // Floating 3D city telemetry pill on primary hubs facing the viewer
          const clipMinX = visibleClip?.minX ?? 0;
          const clipMaxX = visibleClip?.maxX ?? w;
          const clipMinY = visibleClip?.minY ?? 0;
          const clipMaxY = visibleClip?.maxY ?? h;
          const beaconVisible = proj.x >= clipMinX + 6 && proj.x <= clipMaxX - 6
            && proj.y >= clipMinY + 6 && proj.y <= clipMaxY - 6;
          if (hub.primary && proj.z > 0.36 && beaconVisible) {
            const pillAlpha = Math.min(0.92, (proj.z - 0.36) / 0.25);
            ctx.globalAlpha = pillAlpha;

            ctx.font = '600 9.5px "SF Pro Display", "Inter", system-ui, sans-serif';
            const text = `${hub.label} · ${hub.tag}`;
            const textWidth = ctx.measureText(text).width;
            const padX = 6;
            const boxW = textWidth + padX * 2 + 8;
            const boxH = 17;
            const { labelX, labelY, flipLeft } = computeGlobeCalloutRect(proj.x, proj.y, boxW, boxH, w, h, 14, visibleClip);

            ctx.beginPath();
            ctx.moveTo(flipLeft ? proj.x - 2.5 : proj.x + 2.5, proj.y - 2);
            ctx.lineTo(flipLeft ? labelX + boxW + 2 : labelX - 2, labelY);
            ctx.strokeStyle = hub.hex;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.fillStyle = "rgba(8, 22, 32, 0.78)";
            ctx.strokeStyle = "rgba(110, 231, 183, 0.32)";
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.roundRect(labelX, labelY - boxH * 0.55, boxW, boxH, 5);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = hub.hex;
            ctx.beginPath();
            ctx.arc(labelX + 6, labelY - boxH * 0.55 + boxH * 0.5, 2.2, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = "#e6f8f3";
            ctx.fillText(text, labelX + 12, labelY + 3);
          }
        } finally {
          ctx.restore();
        }
      }

      } finally {
        ctx.restore();
      }
    };

    const start = async () => {
      try {
        const createGlobe = (await import("cobe")).default;
        if (!active) return;
        let basePhi = 2.55;
        const baseTheta = 0.22;

        globe = createGlobe(element, {
          width: size() * dpr,
          height: size() * dpr,
          devicePixelRatio: dpr,
          phi: basePhi,
          theta: baseTheta,
          dark: 0.68,
          diffuse: 2.45,
          mapSamples: 20000,
          mapBrightness: 8.4,
          mapBaseBrightness: 0.1,
          baseColor: [0.16, 0.46, 0.54],
          markerColor: [0.55, 1.0, 0.86],
          glowColor: [0.14, 0.54, 0.58],
          arcColor: [0.46, 0.98, 0.86],
          arcWidth: 0.65,
          arcHeight: 0.25,
          markerElevation: 0.035,
          markers: GLOBAL_HUBS.map(({ location, size: s, color }) => ({ location, size: s, color })),
          arcs: GLOBAL_CAREER_ARCS.map(({ from, to, color }) => ({ from, to, color })),
          opacity: 0.96,
        });

        let lastFrame = performance.now();
        let elapsedSec = 0;
        let appliedSize = size();
        const isFrozen = () => !active || pausedRef.current || reduced.matches || document.hidden;

        // Render initial frame immediately
        renderFxLayer(basePhi, baseTheta, 0, appliedSize);

        const animate = (now: number) => {
          animationFrame = null;
          if (isFrozen()) return;
          const delta = Math.max(0, Math.min((now - lastFrame) / 1000, 0.1));
          lastFrame = now;
          elapsedSec += delta;

          basePhi += delta * 0.22;
          currentPhiOffset += (targetPhiOffset - currentPhiOffset) * 0.08;
          currentThetaOffset += (targetThetaOffset - currentThetaOffset) * 0.08;
          const livePhi = basePhi + currentPhiOffset + dragPhiAccumulator;
          const liveTheta = baseTheta + Math.sin(elapsedSec * 0.65) * 0.045 + currentThetaOffset;
          globe?.update({
            phi: livePhi,
            theta: liveTheta,
          });
          try {
            renderFxLayer(livePhi, liveTheta, elapsedSec, appliedSize);
          } catch {
            // Keep the rAF loop alive if a transient 2D canvas draw throws.
          }
          animationFrame = requestAnimationFrame(animate);
        };

        const scheduleWake = () => {
          if (animationFrame !== null || isFrozen()) return;
          lastFrame = performance.now();
          animationFrame = requestAnimationFrame(animate);
        };
        wakeGlobe = scheduleWake;
        wakeRef.current = scheduleWake;
        measureVisibleClip(appliedSize);
        scheduleWake();

        const syncLayout = () => {
          if (resizeFrame !== null) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            const next = size();
            measureVisibleClip(next);
            if (!globe) return;
            const resizePhi = basePhi + currentPhiOffset + dragPhiAccumulator;
            const resizeTheta = baseTheta + currentThetaOffset;
            if (next !== appliedSize) {
              appliedSize = next;
              globe.update({ width: next * dpr, height: next * dpr, phi: resizePhi, theta: resizeTheta });
            }
            try {
              renderFxLayer(resizePhi, resizeTheta, elapsedSec, appliedSize);
            } catch {
              // Keep resize handler non-fatal on transient 2D draw glitches.
            }
          });
        };
        observer = new ResizeObserver(syncLayout);
        observer.observe(element);
        if (showcase) observer.observe(showcase);
        window.addEventListener("resize", syncLayout, { passive: true });
        resizeCleanup = () => window.removeEventListener("resize", syncLayout);
      } catch {
        if (active) setFallback(true);
      }
    };

    void start();
    };

    initRaf1 = requestAnimationFrame(() => {
      initRaf1 = null;
      if (!active) return;
      initRaf2 = requestAnimationFrame(() => {
        initRaf2 = null;
        if (!active) return;
        initTimer = setTimeout(() => {
          initTimer = null;
          init();
        }, 80);
      });
    });

    return () => {
      active = false;
      if (initRaf1 !== null) cancelAnimationFrame(initRaf1);
      if (initRaf2 !== null) cancelAnimationFrame(initRaf2);
      if (initTimer !== null) clearTimeout(initTimer);
      wakeGlobe = null;
      wakeRef.current = null;
      listenersCleanup?.();
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      resizeCleanup?.();
      observer?.disconnect();
      globe?.destroy();
    };
  }, []);

  return (
    <div ref={stageRef} className="login-globe-stage" aria-hidden="true">
      {/* Rear 3D orbital hemisphere (occluded behind the 3D planet body) */}
      <svg className="login-globe-orbit login-globe-orbit--back" viewBox="0 0 600 600" fill="none">
        <defs>
          <linearGradient id="bm-orbit-back-a" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#6ee7b7" stopOpacity="0.32" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#6ee7b7" stopOpacity="0.32" />
          </linearGradient>
          <linearGradient id="bm-orbit-back-b" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.26" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.05" />
            <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.26" />
          </linearGradient>
        </defs>
        <g transform="rotate(-22 300 300)">
          <path
            d="M 18 300 A 282 86 0 0 1 582 300"
            stroke="url(#bm-orbit-back-a)"
            strokeWidth="1.35"
            strokeDasharray="4 6"
          />
        </g>
        <g transform="rotate(34 300 300)">
          <path
            d="M 32 300 A 268 70 0 0 1 568 300"
            stroke="url(#bm-orbit-back-b)"
            strokeWidth="1.15"
            strokeDasharray="2 7"
          />
        </g>
      </svg>

      <div className="login-globe-halo" />

      {/* Core 3D oceanic sphere substrate, rotating atmospheric cloud veil & graticule */}
      <div className="login-globe-core">
        <div className="login-globe-atmosphere-clouds" />
        <svg className="login-globe-graticule" viewBox="0 0 400 400" fill="none">
          <circle cx="200" cy="200" r="198" stroke="rgba(125, 243, 220, 0.25)" strokeWidth="1.1" />
          <ellipse cx="200" cy="132" rx="184" ry="26" stroke="rgba(125, 243, 220, 0.09)" strokeWidth="0.8" strokeDasharray="3 5" />
          <ellipse cx="200" cy="200" rx="198" ry="34" stroke="rgba(125, 243, 220, 0.14)" strokeWidth="0.9" />
          <ellipse cx="200" cy="268" rx="184" ry="26" stroke="rgba(125, 243, 220, 0.09)" strokeWidth="0.8" strokeDasharray="3 5" />
          <ellipse cx="200" cy="200" rx="68" ry="198" stroke="rgba(125, 243, 220, 0.09)" strokeWidth="0.8" transform="rotate(-14 200 200)" />
          <ellipse cx="200" cy="200" rx="138" ry="198" stroke="rgba(125, 243, 220, 0.1)" strokeWidth="0.8" transform="rotate(-14 200 200)" />
        </svg>
      </div>

      <canvas ref={canvas} className="login-globe-canvas" hidden={fallback} />
      {fallback && <div className="login-globe-fallback" />}

      {/* 3D Volumetric Sunlight Specular, Atmospheric Rayleigh Rim & Day/Night Terminator */}
      <div className="login-globe-lighting" />

      {/* Real-time 60fps 3D Spherical Projection FX Canvas (Comets, Satellites, City Ripples & Callouts) */}
      <canvas ref={fxCanvas} className="login-globe-fx-canvas" hidden={fallback} />
    </div>
  );
}
