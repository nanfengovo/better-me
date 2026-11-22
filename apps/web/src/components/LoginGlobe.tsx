import { useEffect, useRef, useState } from "react";

function shouldUseAnimatedGlobe(reducedMotion: MediaQueryList): boolean {
  if (reducedMotion.matches || navigator.webdriver || /HeadlessChrome|Playwright/i.test(navigator.userAgent)) return false;
  if ("connection" in navigator && (navigator.connection as { saveData?: boolean }).saveData) return false;
  const probe = document.createElement("canvas");
  const gl = probe.getContext("webgl2") || probe.getContext("webgl");
  if (!gl) return false;
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return Boolean(renderer) && !/swiftshader|llvmpipe|software rasterizer/i.test(renderer);
}

const GLOBAL_CAREER_MARKERS: {
  location: [number, number];
  size: number;
  color: [number, number, number];
}[] = [
  { location: [31.2304, 121.4737], size: 0.068, color: [0.52, 1.0, 0.86] }, // Shanghai
  { location: [39.9042, 116.4074], size: 0.052, color: [0.46, 0.96, 0.84] }, // Beijing
  { location: [22.5431, 114.0579], size: 0.056, color: [1.0, 0.84, 0.46] }, // Shenzhen
  { location: [35.6762, 139.6503], size: 0.058, color: [0.52, 1.0, 0.86] }, // Tokyo
  { location: [37.5665, 126.978], size: 0.046, color: [0.46, 0.96, 0.84] }, // Seoul
  { location: [1.3521, 103.8198], size: 0.058, color: [1.0, 0.84, 0.46] }, // Singapore
  { location: [-33.8688, 151.2093], size: 0.05, color: [0.46, 0.96, 0.84] }, // Sydney
  { location: [37.7749, -122.4194], size: 0.064, color: [0.52, 1.0, 0.86] }, // San Francisco
  { location: [47.6062, -122.3321], size: 0.048, color: [0.46, 0.96, 0.84] }, // Seattle
  { location: [40.7128, -74.006], size: 0.062, color: [1.0, 0.84, 0.46] }, // New York
  { location: [43.6532, -79.3832], size: 0.046, color: [0.46, 0.96, 0.84] }, // Toronto
  { location: [51.5072, -0.1276], size: 0.062, color: [0.52, 1.0, 0.86] }, // London
  { location: [47.3769, 8.5417], size: 0.05, color: [1.0, 0.84, 0.46] }, // Zurich
  { location: [52.52, 13.405], size: 0.05, color: [0.46, 0.96, 0.84] }, // Berlin
  { location: [59.3293, 18.0686], size: 0.045, color: [0.46, 0.96, 0.84] }, // Stockholm
];

const GLOBAL_CAREER_ARCS: {
  from: [number, number];
  to: [number, number];
  color: [number, number, number];
}[] = [
  { from: [31.2304, 121.4737], to: [37.7749, -122.4194], color: [0.46, 0.98, 0.86] }, // Shanghai -> SF
  { from: [31.2304, 121.4737], to: [51.5072, -0.1276], color: [0.42, 0.94, 0.84] }, // Shanghai -> London
  { from: [31.2304, 121.4737], to: [35.6762, 139.6503], color: [0.98, 0.82, 0.48] }, // Shanghai -> Tokyo
  { from: [22.5431, 114.0579], to: [1.3521, 103.8198], color: [0.46, 0.98, 0.86] }, // Shenzhen -> Singapore
  { from: [1.3521, 103.8198], to: [-33.8688, 151.2093], color: [0.42, 0.94, 0.84] }, // Singapore -> Sydney
  { from: [1.3521, 103.8198], to: [47.3769, 8.5417], color: [0.98, 0.82, 0.48] }, // Singapore -> Zurich
  { from: [35.6762, 139.6503], to: [47.6062, -122.3321], color: [0.46, 0.98, 0.86] }, // Tokyo -> Seattle
  { from: [37.7749, -122.4194], to: [40.7128, -74.006], color: [0.98, 0.82, 0.48] }, // SF -> New York
  { from: [40.7128, -74.006], to: [51.5072, -0.1276], color: [0.46, 0.98, 0.86] }, // New York -> London
  { from: [51.5072, -0.1276], to: [52.52, 13.405], color: [0.42, 0.94, 0.84] }, // London -> Berlin
  { from: [39.9042, 116.4074], to: [59.3293, 18.0686], color: [0.42, 0.94, 0.84] }, // Beijing -> Stockholm
];

export function LoginGlobe({ paused }: { paused: boolean }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const element = canvas.current;
    const stage = stageRef.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!element || typeof ResizeObserver === "undefined" || !shouldUseAnimatedGlobe(reduced)) {
      setFallback(true);
      return;
    }

    let active = true;
    let globe: ReturnType<(typeof import("cobe"))["default"]> | undefined;
    let observer: ResizeObserver | undefined;
    let resizeFrame: number | null = null;
    let animationFrame: number | null = null;

    // Interactive pointer parallax targets
    let targetPhiOffset = 0;
    let currentPhiOffset = 0;
    let targetThetaOffset = 0;
    let currentThetaOffset = 0;

    const showcase = stage?.closest(".login-showcase") as HTMLElement | null;
    const handlePointerMove = (e: PointerEvent) => {
      if (pausedRef.current || reduced.matches || !showcase) return;
      const rect = showcase.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
      targetPhiOffset = nx * 0.32;
      targetThetaOffset = ny * 0.14;
      stage?.style.setProperty("--globe-tilt-x", `${(nx * 7).toFixed(2)}px`);
      stage?.style.setProperty("--globe-tilt-y", `${(ny * 7).toFixed(2)}px`);
    };

    const handlePointerLeave = () => {
      targetPhiOffset = 0;
      targetThetaOffset = 0;
      stage?.style.setProperty("--globe-tilt-x", "0px");
      stage?.style.setProperty("--globe-tilt-y", "0px");
    };

    showcase?.addEventListener("pointermove", handlePointerMove, { passive: true });
    showcase?.addEventListener("pointerleave", handlePointerLeave, { passive: true });

    const size = () => Math.max(1, Math.min(element.clientWidth, 720));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const start = async () => {
      try {
        const createGlobe = (await import("cobe")).default;
        if (!active) return;
        let basePhi = 2.45;
        const baseTheta = 0.24;

        globe = createGlobe(element, {
          width: size() * dpr,
          height: size() * dpr,
          devicePixelRatio: dpr,
          phi: basePhi,
          theta: baseTheta,
          // Keep 28% spherical curvature shading on the ocean hemisphere so the planet has true 3D volume
          dark: 0.72,
          diffuse: 2.35,
          mapSamples: 16000,
          mapBrightness: 7.8,
          mapBaseBrightness: 0.085,
          baseColor: [0.16, 0.42, 0.48],
          markerColor: [0.55, 1.0, 0.86],
          glowColor: [0.14, 0.5, 0.52],
          arcColor: [0.46, 0.98, 0.86],
          arcWidth: 0.72,
          arcHeight: 0.25,
          markerElevation: 0.035,
          markers: GLOBAL_CAREER_MARKERS,
          arcs: GLOBAL_CAREER_ARCS,
          opacity: 0.96,
        });

        let lastFrame = performance.now();
        let lastUpdate = 0;
        const animate = (now: number) => {
          if (now - lastUpdate >= 24) {
            const delta = Math.min((now - lastFrame) / 1000, 0.1);
            lastFrame = now;
            lastUpdate = now;
            const focused = document.activeElement?.closest(".login-form-panel input");
            if (!pausedRef.current && !reduced.matches && !document.hidden && !focused) {
              basePhi += delta * 0.15;
              currentPhiOffset += (targetPhiOffset - currentPhiOffset) * 0.08;
              currentThetaOffset += (targetThetaOffset - currentThetaOffset) * 0.08;
              globe?.update({
                phi: basePhi + currentPhiOffset,
                theta: baseTheta + currentThetaOffset,
              });
            }
          }
          animationFrame = requestAnimationFrame(animate);
        };
        animationFrame = requestAnimationFrame(animate);

        let appliedSize = size();
        observer = new ResizeObserver(() => {
          if (resizeFrame !== null) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = null;
            const next = size();
            if (next === appliedSize || !globe) return;
            appliedSize = next;
            globe.update({ width: next * dpr, height: next * dpr });
          });
        });
        observer.observe(element);
      } catch {
        if (active) setFallback(true);
      }
    };

    const timerHandle = globalThis.setTimeout(() => {
      void start();
    }, 60);

    return () => {
      active = false;
      clearTimeout(timerHandle);
      showcase?.removeEventListener("pointermove", handlePointerMove);
      showcase?.removeEventListener("pointerleave", handlePointerLeave);
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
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
            <stop offset="0%" stopColor="#6ee7b7" stopOpacity="0.28" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#6ee7b7" stopOpacity="0.28" />
          </linearGradient>
          <linearGradient id="bm-orbit-back-b" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.22" />
            <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.04" />
            <stop offset="100%" stopColor="#fbbf24" stopOpacity="0.22" />
          </linearGradient>
        </defs>
        <g transform="rotate(-22 300 300)">
          <path
            d="M 34 300 A 266 86 0 0 1 566 300"
            stroke="url(#bm-orbit-back-a)"
            strokeWidth="1.25"
            strokeDasharray="4 6"
          />
        </g>
        <g transform="rotate(34 300 300)">
          <path
            d="M 48 300 A 252 72 0 0 1 552 300"
            stroke="url(#bm-orbit-back-b)"
            strokeWidth="1.1"
            strokeDasharray="2 7"
          />
        </g>
      </svg>

      <div className="login-globe-halo" />

      {/* Core 3D sphere substrate & latitude/longitude perspective graticule behind WebGL canvas */}
      <div className="login-globe-core">
        <svg className="login-globe-graticule" viewBox="0 0 400 400" fill="none">
          <circle cx="200" cy="200" r="198" stroke="rgba(125, 243, 220, 0.22)" strokeWidth="1" />
          {/* 3D Orthographic latitude parallels */}
          <ellipse cx="200" cy="132" rx="184" ry="26" stroke="rgba(125, 243, 220, 0.08)" strokeWidth="0.8" strokeDasharray="3 5" />
          <ellipse cx="200" cy="200" rx="198" ry="34" stroke="rgba(125, 243, 220, 0.12)" strokeWidth="0.9" />
          <ellipse cx="200" cy="268" rx="184" ry="26" stroke="rgba(125, 243, 220, 0.08)" strokeWidth="0.8" strokeDasharray="3 5" />
          {/* 3D Orthographic longitude meridians */}
          <ellipse cx="200" cy="200" rx="68" ry="198" stroke="rgba(125, 243, 220, 0.08)" strokeWidth="0.8" transform="rotate(-14 200 200)" />
          <ellipse cx="200" cy="200" rx="138" ry="198" stroke="rgba(125, 243, 220, 0.09)" strokeWidth="0.8" transform="rotate(-14 200 200)" />
        </svg>
      </div>

      <canvas ref={canvas} className="login-globe-canvas" hidden={fallback} />
      {fallback && <div className="login-globe-fallback" />}

      {/* 3D Volumetric Sunlight Specular, Fresnel Rim & Day/Night Terminator Shadow */}
      <div className="login-globe-lighting" />

      {/* Front 3D orbital hemisphere (wrapping in front of the 3D planet body for binocular depth occlusion) */}
      <svg className="login-globe-orbit login-globe-orbit--front" viewBox="0 0 600 600" fill="none">
        <defs>
          <linearGradient id="bm-orbit-front-a" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#6ee7b7" stopOpacity="0.18" />
            <stop offset="32%" stopColor="#99f6e4" stopOpacity="0.72" />
            <stop offset="68%" stopColor="#38bdf8" stopOpacity="0.58" />
            <stop offset="100%" stopColor="#6ee7b7" stopOpacity="0.18" />
          </linearGradient>
          <linearGradient id="bm-orbit-front-b" x1="0%" y1="50%" x2="100%" y2="50%">
            <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.12" />
            <stop offset="48%" stopColor="#fde68a" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.14" />
          </linearGradient>
        </defs>
        <g transform="rotate(-22 300 300)">
          <path
            d="M 566 300 A 266 86 0 0 1 34 300"
            stroke="url(#bm-orbit-front-a)"
            strokeWidth="1.65"
          />
          <circle cx="178" cy="376" r="3.6" fill="#a7f3d0" />
          <circle cx="178" cy="376" r="8" fill="#6ee7b7" fillOpacity="0.28" />
          <circle cx="446" cy="371" r="2.6" fill="#7dd3fc" />
        </g>
        <g transform="rotate(34 300 300)">
          <path
            d="M 552 300 A 252 72 0 0 1 48 300"
            stroke="url(#bm-orbit-front-b)"
            strokeWidth="1.25"
            strokeDasharray="10 5"
          />
          <circle cx="384" cy="367" r="3.1" fill="#fde68a" />
          <circle cx="384" cy="367" r="7" fill="#fbbf24" fillOpacity="0.25" />
        </g>
      </svg>
    </div>
  );
}
