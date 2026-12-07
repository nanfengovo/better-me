import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";

import {
  GENIE_GRID_U,
  GENIE_GRID_V,
  GENIE_VERTEX_STRIDE,
  SLOW_MOTION_MULTIPLIER,
  createGenieIndexBuffer,
  createSpringReversal,
  evaluateBallisticFlight,
  evaluateEffectiveCornerRadius,
  evaluateGeniePoint,
  evaluateGenieRow,
  evaluateMinimizeOpacity,
  evaluateScalePoint,
  evaluateSpringReversal,
  fillGenieMeshVertices,
  genieAlpha,
  genieBeta,
  genieVenturiDerivative,
  getFlightDurationMs,
  type DockOrientation,
  type GenieMeshGeometryParams,
} from "../src/components/desktop/genieMeshMath.ts";
import {
  canCaptureWindowCanvas,
  captureWindowTexture,
  clearWindowTextureCache,
  getCachedWindowTexture,
  isCanvasSafeUrl,
} from "../src/components/desktop/captureWindowTexture.ts";
import {
  GenieMinimizeOverlay,
  VERTEX_SHADER_SRC,
  canRunGenieCanvas,
  type GenieFrameEvent,
  type GenieJob,
} from "../src/components/desktop/GenieMinimizeOverlay.tsx";

const dom = new Window({ url: "http://desktop-fixture.invalid/workspace", width: 1440, height: 900 });
const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");

const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  CustomEvent: dom.CustomEvent,
  Event: dom.Event,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};

const savedDescriptors = new Map(
  Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]),
);
for (const [k, v] of Object.entries(globals)) {
  Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
}

interface DrawCallRecord {
  op: string;
  args: unknown[];
}

function createMock2DContext(records: DrawCallRecord[] = []): CanvasRenderingContext2D {
  const noopGrad = {
    addColorStop: (...args: unknown[]) => {
      records.push({ op: "addColorStop", args });
    },
  };
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
    globalAlpha: 1,
    font: "400 13px sans-serif",
    textAlign: "left",
    textBaseline: "top",
    save: () => records.push({ op: "save", args: [] }),
    restore: () => records.push({ op: "restore", args: [] }),
    beginPath: () => records.push({ op: "beginPath", args: [] }),
    closePath: () => records.push({ op: "closePath", args: [] }),
    moveTo: (...args: unknown[]) => records.push({ op: "moveTo", args }),
    lineTo: (...args: unknown[]) => records.push({ op: "lineTo", args }),
    quadraticCurveTo: (...args: unknown[]) => records.push({ op: "quadraticCurveTo", args }),
    rect: (...args: unknown[]) => records.push({ op: "rect", args }),
    arc: (...args: unknown[]) => records.push({ op: "arc", args }),
    ellipse: (...args: unknown[]) => records.push({ op: "ellipse", args }),
    clip: () => records.push({ op: "clip", args: [] }),
    fill: (...args: unknown[]) =>
      records.push({ op: "fill", args: [...args, ctx.fillStyle, ctx.shadowColor] }),
    stroke: (...args: unknown[]) => records.push({ op: "stroke", args }),
    fillRect: (...args: unknown[]) => records.push({ op: "fillRect", args }),
    clearRect: (...args: unknown[]) => records.push({ op: "clearRect", args }),
    setTransform: (...args: unknown[]) => records.push({ op: "setTransform", args }),
    translate: (...args: unknown[]) => records.push({ op: "translate", args }),
    scale: (...args: unknown[]) => records.push({ op: "scale", args }),
    rotate: (...args: unknown[]) => records.push({ op: "rotate", args }),
    setLineDash: (...args: unknown[]) => records.push({ op: "setLineDash", args }),
    drawImage: (...args: unknown[]) => records.push({ op: "drawImage", args }),
    fillText: (...args: unknown[]) => records.push({ op: "fillText", args: [...args, ctx.font] }),
    measureText: (text: string) => ({ width: text.length * 7.5 }) as TextMetrics,
    createLinearGradient: (...args: unknown[]) => {
      records.push({ op: "createLinearGradient", args });
      return noopGrad as unknown as CanvasGradient;
    },
    createRadialGradient: (...args: unknown[]) => {
      records.push({ op: "createRadialGradient", args });
      return noopGrad as unknown as CanvasGradient;
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

afterEach(async () => {
  clearWindowTextureCache();
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
});

after(async () => {
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [k, desc] of savedDescriptors) {
    if (desc) Object.defineProperty(globalThis, k, desc);
    else Reflect.deleteProperty(globalThis, k);
  }
});

test("p = 0 Genie & Scale meshes preserve exact winRect screen coordinates and UVs across bottom, left, and right Docks", () => {
  const winRect = { left: 120, top: 64, width: 920, height: 640 };
  const targets: Record<DockOrientation, { x: number; y: number }> = {
    bottom: { x: 540, y: 868 },
    right: { x: 1408, y: 420 },
    left: { x: 32, y: 420 },
  };

  for (const dockPosition of ["bottom", "left", "right"] as const) {
    const params: GenieMeshGeometryParams = {
      winRect,
      targetX: targets[dockPosition].x,
      targetY: targets[dockPosition].y,
      dockPosition,
      dockSize: 48,
    };

    for (const effect of ["genie", "scale"] as const) {
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        for (const v of [0, 0.25, 0.5, 0.75, 1]) {
          const pt =
            effect === "genie"
              ? evaluateGeniePoint(u, v, 0, params)
              : evaluateScalePoint(u, v, 0, params);

          const expectedX = winRect.left + pt.uTex * winRect.width;
          const expectedY = winRect.top + pt.vTex * winRect.height;
          assert.ok(
            Math.abs(pt.x - expectedX) < 1e-6,
            `${dockPosition}/${effect} p=0 X mismatch at (${u},${v}): ${pt.x} vs ${expectedX}`,
          );
          assert.ok(
            Math.abs(pt.y - expectedY) < 1e-6,
            `${dockPosition}/${effect} p=0 Y mismatch at (${u},${v}): ${pt.y} vs ${expectedY}`,
          );
          assert.ok(Math.abs(pt.widthRatio - 1) < 1e-6);
        }
      }
    }
  }
});

test("p = 1 Genie spout converges cleanly onto target Dock icon center across bottom, left, right, and maximized windows", () => {
  const scenarios: Array<{ label: string; params: GenieMeshGeometryParams }> = [
    {
      label: "floating-bottom",
      params: {
        winRect: { left: 140, top: 72, width: 880, height: 600 },
        targetX: 612,
        targetY: 868,
        dockPosition: "bottom",
        dockSize: 48,
      },
    },
    {
      label: "maximized-bottom-overlapping-dock",
      params: {
        winRect: { left: 8, top: 38, width: 1424, height: 862 },
        targetX: 480,
        targetY: 872,
        dockPosition: "bottom",
        dockSize: 48,
      },
    },
    {
      label: "floating-right",
      params: {
        winRect: { left: 100, top: 60, width: 860, height: 620 },
        targetX: 1406,
        targetY: 390,
        dockPosition: "right",
        dockSize: 52,
      },
    },
    {
      label: "floating-left",
      params: {
        winRect: { left: 180, top: 80, width: 840, height: 580 },
        targetX: 34,
        targetY: 450,
        dockPosition: "left",
        dockSize: 52,
      },
    },
  ];

  for (const { label, params } of scenarios) {
    for (const v of [0, 0.5, 1]) {
      const center = evaluateGeniePoint(0.5, v, 1, params);
      const leftEdge = evaluateGeniePoint(0, v, 1, params);
      const rightEdge = evaluateGeniePoint(1, v, 1, params);

      assert.ok(
        Math.abs(center.x - params.targetX) < 1e-4,
        `${label} v=${v} center.x=${center.x} != targetX=${params.targetX}`,
      );
      assert.ok(
        Math.abs(center.y - params.targetY) < 1e-4,
        `${label} v=${v} center.y=${center.y} != targetY=${params.targetY}`,
      );

      const spoutSpan = Math.hypot(rightEdge.x - leftEdge.x, rightEdge.y - leftEdge.y);
      assert.ok(
        Math.abs(spoutSpan - 11) < 0.05,
        `${label} terminal pipette thread width should be ~11px, got ${spoutSpan}`,
      );
    }
    assert.equal(evaluateMinimizeOpacity(1, "genie"), 0);
  }
});

test("Unified C^1 / C^2 Genie curves exhibit zero derivative kinks at p = 0.14, p = 0.32, p = 0.40, and p = 0.76", () => {
  const params: GenieMeshGeometryParams = {
    winRect: { left: 120, top: 60, width: 960, height: 620 },
    targetX: 640,
    targetY: 868,
    dockPosition: "bottom",
    dockSize: 48,
  };

  // Immediate launch slope alpha'(0) = 2.6 > 0 (no ease-in lag)
  const launchSlope = (genieAlpha(1e-5) - genieAlpha(0)) / 1e-5;
  assert.ok(Math.abs(launchSlope - 2.6) < 0.01, `Expected alpha'(0)=2.6, got ${launchSlope}`);

  // Verify C^1 & C^2 continuity across critical knots (especially p=0.14 and legacy stall point p=0.40)
  const h1 = 1e-5;
  const h2 = 2e-4;
  for (const knot of [0.14, 0.32, 0.4, 0.74, 0.76, 0.88]) {
    const betaSlopeLeft = (genieBeta(knot) - genieBeta(knot - h1)) / h1;
    const betaSlopeRight = (genieBeta(knot + h1) - genieBeta(knot)) / h1;
    assert.ok(
      Math.abs(betaSlopeRight - betaSlopeLeft) < 5e-4,
      `C^1 jump in beta(p) at p=${knot}: ${betaSlopeLeft} vs ${betaSlopeRight}`,
    );

    const betaCurvLeft =
      (genieBeta(knot) - 2 * genieBeta(knot - h2) + genieBeta(knot - 2 * h2)) / (h2 * h2);
    const betaCurvRight =
      (genieBeta(knot + 2 * h2) - 2 * genieBeta(knot + h2) + genieBeta(knot)) / (h2 * h2);
    assert.ok(
      Math.abs(betaCurvRight - betaCurvLeft) < 0.08,
      `C^2 kink in beta''(p) at p=${knot}: ${betaCurvLeft} vs ${betaCurvRight}`,
    );

    for (const [u, v] of [
      [0, 0],
      [0, 0.5],
      [1, 0.85],
    ] as const) {
      const pMinus = evaluateGeniePoint(u, v, knot - h1, params);
      const pAt = evaluateGeniePoint(u, v, knot, params);
      const pPlus = evaluateGeniePoint(u, v, knot + h1, params);
      const vxLeft = (pAt.x - pMinus.x) / h1;
      const vxRight = (pPlus.x - pAt.x) / h1;
      const vyLeft = (pAt.y - pMinus.y) / h1;
      const vyRight = (pPlus.y - pAt.y) / h1;

      assert.ok(
        Math.abs(vxRight - vxLeft) < 0.25 && Math.abs(vyRight - vyLeft) < 0.25,
        `Mesh C^1 velocity jump at p=${knot}, uv=(${u},${v}): dvx=${Math.abs(vxRight - vxLeft)}, dvy=${Math.abs(vyRight - vyLeft)}`,
      );
    }
  }

  // Explicitly ensure no mid-flight stall at p = 0.40 (trailing edge must be actively descending)
  const rowBefore04 = evaluateGenieRow(0, 0.39, params);
  const rowAfter04 = evaluateGenieRow(0, 0.41, params);
  assert.ok(rowAfter04.s - rowBefore04.s > 8, "Trailing window edge must glide continuously past p=0.40");
});

test("Venturi throat elongation exceeds 1.25x upper body and opacity stays solid 1.0 through p = 0.88", () => {
  const params: GenieMeshGeometryParams = {
    winRect: { left: 100, top: 56, width: 920, height: 620 },
    targetX: 580,
    targetY: 868,
    dockPosition: "bottom",
    dockSize: 48,
  };

  for (const p of [0.35, 0.45, 0.55]) {
    const upperStretch = genieVenturiDerivative(0.08, p);
    const throatStretch = genieVenturiDerivative(0.92, p);
    const ratio = throatStretch / upperStretch;
    assert.ok(
      ratio > 1.25,
      `Expected Venturi throat/upper stretch ratio > 1.25 at p=${p}, got ${ratio.toFixed(3)}`,
    );

    const dv = 0.05;
    const upperSpan = evaluateGenieRow(0.1 + dv, p, params).s - evaluateGenieRow(0.1, p, params).s;
    const throatSpan = evaluateGenieRow(0.9, p, params).s - evaluateGenieRow(0.9 - dv, p, params).s;
    assert.ok(throatSpan / upperSpan > 1.25);
  }

  // Solid liquid opacity law: 1.0 all the way to p = 0.88 (zero mid-air ghosting)
  for (const p of [0, 0.25, 0.5, 0.75, 0.85, 0.88]) {
    assert.equal(evaluateMinimizeOpacity(p, "genie"), 1);
  }
  assert.ok(evaluateMinimizeOpacity(0.94, "genie") < 1 && evaluateMinimizeOpacity(0.94, "genie") > 0);
  assert.equal(evaluateMinimizeOpacity(1, "genie"), 0);

  // Corner radius softening for 0px maximized windows
  assert.equal(evaluateEffectiveCornerRadius(0, 0), 0);
  assert.equal(evaluateEffectiveCornerRadius(0, 0.2), 16);
  assert.equal(evaluateEffectiveCornerRadius(40, 0.2), 40);
});

test("Mid-flight critically-damped spring reversal preserves exact live position and velocity and slowMotion scales by 3.2x", () => {
  assert.equal(getFlightDurationMs("genie", "minimize", false), 470);
  assert.equal(getFlightDurationMs("genie", "restore", false), 400);
  assert.equal(getFlightDurationMs("scale", "minimize", false), 360);
  assert.equal(getFlightDurationMs("scale", "restore", false), 310);
  assert.equal(getFlightDurationMs("genie", "minimize", true), 470 * SLOW_MOTION_MULTIPLIER);

  // Sample mid-minimize ballistic flight at 105ms (p in (0.3, 0.85), velocity > 0.5)
  const midFlight = evaluateBallisticFlight(105, "genie", "minimize", false);
  assert.ok(
    midFlight.p > 0.3 && midFlight.p < 0.85,
    `Expected midFlight.p in (0.3, 0.85), got ${midFlight.p}`,
  );
  assert.ok(midFlight.velocity > 0.5);

  // User clicks Dock icon mid-minimize -> reverse to "restore" (target = 0)
  const rev = createSpringReversal(midFlight.p, midFlight.velocity, "restore", false);
  const atZero = evaluateSpringReversal(rev, 0);
  assert.ok(Math.abs(atZero.p - midFlight.p) < 1e-9, "Reversal must preserve exact live p at t=0");
  assert.ok(
    Math.abs(atZero.velocity - midFlight.velocity) < 1e-9,
    "Reversal must preserve exact forward velocity at t=0 (no brick-wall jump)",
  );

  // Because initial velocity is positive (+dp/dt), p briefly coasts forward smoothly before decelerating and returning to 0
  const at4ms = evaluateSpringReversal(rev, 4);
  assert.ok(at4ms.p > midFlight.p, "Positive momentum must smoothly carry p slightly forward before turnaround");
  assert.ok(at4ms.p < 1, "Overshoot remains bounded within [0, 1]");

  let settledAtMs = -1;
  for (let ms = 16; ms <= 1200; ms += 16) {
    const sample = evaluateSpringReversal(rev, ms);
    assert.ok(sample.p >= 0 && sample.p <= 1);
    if (sample.done) {
      assert.equal(sample.p, 0);
      assert.equal(sample.velocity, 0);
      settledAtMs = ms;
      break;
    }
  }
  assert.ok(settledAtMs > 150 && settledAtMs < 950, `Expected crisp critically-damped settle, got ${settledAtMs}ms`);

  // Slow-motion spring scales omegaN down by 3.2x
  const slowRev = createSpringReversal(midFlight.p, midFlight.velocity / SLOW_MOTION_MULTIPLIER, "restore", true);
  assert.ok(Math.abs(slowRev.omegaN - rev.omegaN / SLOW_MOTION_MULTIPLIER) < 1e-6);
});

test("Scale mode glides smoothly into Dock icon bounds and never collapses to scale(0)", () => {
  const params: GenieMeshGeometryParams = {
    winRect: { left: 100, top: 50, width: 1000, height: 700 },
    targetX: 520,
    targetY: 868,
    dockPosition: "bottom",
    dockSize: 48,
  };

  for (let step = 0; step <= 20; step++) {
    const p = step / 20;
    const left = evaluateScalePoint(0, 0.5, p, params);
    const right = evaluateScalePoint(1, 0.5, p, params);
    const top = evaluateScalePoint(0.5, 0, p, params);
    const bottom = evaluateScalePoint(0.5, 1, p, params);

    const curWidth = right.x - left.x;
    const curHeight = bottom.y - top.y;
    assert.ok(curWidth >= 28, `Scale width must stay >= 28px (never scale(0)), got ${curWidth} at p=${p}`);
    assert.ok(curHeight >= 18, `Scale height must stay >= 18px, got ${curHeight} at p=${p}`);
    assert.ok(left.widthRatio > 0.02);
  }

  const endCenter = evaluateScalePoint(0.5, 0.5, 1, params);
  assert.ok(Math.abs(endCenter.x - params.targetX) < 1e-6);
  assert.ok(Math.abs(endCenter.y - params.targetY) < 1e-6);

  // Verify 48x72 mesh buffer builder populates valid finite attributes for both Genie and Scale
  const indices = createGenieIndexBuffer();
  assert.equal(indices.length, GENIE_GRID_U * GENIE_GRID_V * 6);
  const verts = new Float32Array((GENIE_GRID_U + 1) * (GENIE_GRID_V + 1) * GENIE_VERTEX_STRIDE);
  fillGenieMeshVertices(verts, params, 0.5, 1.8, "genie");
  assert.ok(verts.every((v) => Number.isFinite(v)));
  fillGenieMeshVertices(verts, params, 0.5, 1.8, "scale");
  assert.ok(verts.every((v) => Number.isFinite(v)));

  // Verify WebGL2 vertex shader applies homogeneous wCorr = 1 / widthRatio projective trapezoid correction
  assert.match(VERTEX_SHADER_SRC, /float\s+wCorr\s*=\s*1\.0\s*\/\s*max\(\s*a_optics\.x\s*,\s*0\.04\s*\)/);
  assert.match(VERTEX_SHADER_SRC, /gl_Position\s*=\s*vec4\(\s*ndc\s*\*\s*wCorr\s*,\s*0\.0\s*,\s*wCorr\s*\)/);

  // Mathematical verification: on a pinched trapezoid (rTop=0.80, rBot=0.25), midpoint of diagonal tr(u=1,rTop)->bl(u=0,rBot)
  // lies on centerline x=0 only at barycentric t = rTop / (rTop + rBot); homogeneous interpolation recovers exact u = 0.5!
  const rTop = 0.8;
  const rBot = 0.25;
  const wTop = 1 / rTop;
  const wBot = 1 / rBot;
  const screenMidBary = rTop / (rTop + rBot); // screen-space point where diagonal crosses x = 0
  const affineU = 1 * (1 - screenMidBary) + 0 * screenMidBary; // broken affine w=1 gives 0.238 instead of 0.5!
  const projUOverW = (1 / wTop) * (1 - screenMidBary) + (0 / wBot) * screenMidBary;
  const projOneOverW = (1 / wTop) * (1 - screenMidBary) + (1 / wBot) * screenMidBary;
  const projectiveU = projUOverW / projOneOverW;
  assert.ok(Math.abs(affineU - 0.5) > 0.25, "Un-corrected w=1 exhibits >25% affine sawtooth shear");
  assert.ok(Math.abs(projectiveU - 0.5) < 1e-12, "Homogeneous wCorr=1/widthRatio recovers exact u=0.5 on diagonal");
});

test("captureWindowTexture enforces CORS taint immunity, paints real DOM primitives, and maintains a 6-slot LRU cache", () => {
  const base = "http://desktop-fixture.invalid/workspace";
  assert.equal(isCanvasSafeUrl("/brand/betterme-icon.png", null, base), true);
  assert.equal(isCanvasSafeUrl("./assets/icon-resume.png", null, base), true);
  assert.equal(isCanvasSafeUrl("data:image/png;base64,iVBORw0KGgo=", null, base), true);
  assert.equal(isCanvasSafeUrl("blob:http://desktop-fixture.invalid/1234-5678", null, base), true);
  assert.equal(isCanvasSafeUrl("https://cdn.external.example/pic.png", "anonymous", base), true);

  assert.equal(isCanvasSafeUrl("https://untrusted.external.example/pic.png", null, base), false);
  assert.equal(isCanvasSafeUrl("blob:https://untrusted.external.example/1234", null, base), false);
  assert.equal(isCanvasSafeUrl("javascript:alert(1)", null, base), false);
  assert.equal(isCanvasSafeUrl("data:text/html,<script>alert(1)</script>", null, base), false);

  // In default happy-dom without mocked 2D context, canCaptureWindowCanvas returns false cleanly
  assert.equal(canCaptureWindowCanvas(), false);

  const records: DrawCallRecord[] = [];
  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  dom.HTMLCanvasElement.prototype.getContext = function mockedGetContext(contextId: string) {
    if (contextId === "2d") return createMock2DContext(records) as unknown as ReturnType<typeof origGetContext>;
    return null;
  } as typeof origGetContext;

  try {
    assert.equal(canCaptureWindowCanvas(), true);

    const winEl = dom.document.createElement("section");
    winEl.style.borderTopLeftRadius = "16px";
    winEl.style.backgroundColor = "rgba(248, 250, 252, 0.85)";
    Object.defineProperty(winEl, "getBoundingClientRect", {
      value: () => new dom.DOMRect(40, 50, 800, 600),
    });

    // Traffic lights (.os-traffic > button)
    const traffic = dom.document.createElement("div");
    traffic.className = "os-traffic";
    Object.defineProperty(traffic, "getBoundingClientRect", {
      value: () => new dom.DOMRect(52, 60, 60, 16),
    });
    for (let i = 0; i < 3; i++) {
      const btn = dom.document.createElement("button");
      Object.defineProperty(btn, "getBoundingClientRect", {
        value: () => new dom.DOMRect(54 + i * 20, 62, 12, 12),
      });
      traffic.append(btn);
    }
    winEl.append(traffic);

    // Safe same-origin image vs cross-origin tainted image
    const safeImg = dom.document.createElement("img");
    safeImg.setAttribute("src", "/brand/betterme-icon.png");
    Object.defineProperties(safeImg, {
      complete: { value: true },
      naturalWidth: { value: 64 },
      naturalHeight: { value: 64 },
      getBoundingClientRect: { value: () => new dom.DOMRect(120, 60, 24, 24) },
    });
    winEl.append(safeImg);

    const unsafeImg = dom.document.createElement("img");
    unsafeImg.setAttribute("src", "https://tracker.evil.example/pixel.png");
    unsafeImg.setAttribute("alt", "External");
    Object.defineProperties(unsafeImg, {
      complete: { value: true },
      naturalWidth: { value: 64 },
      naturalHeight: { value: 64 },
      getBoundingClientRect: { value: () => new dom.DOMRect(160, 60, 32, 32) },
    });
    winEl.append(unsafeImg);

    // Embedded WebGL map canvas (cartographic backdrop guard)
    const mapWrap = dom.document.createElement("div");
    mapWrap.className = "atlas-map";
    Object.defineProperty(mapWrap, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 110, 400, 280),
    });
    const glCanvas = dom.document.createElement("canvas");
    glCanvas.width = 400;
    glCanvas.height = 280;
    Object.defineProperty(glCanvas, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 110, 400, 280),
    });
    mapWrap.append(glCanvas);
    winEl.append(mapWrap);

    // Form input + SVG vector icon + text paragraph
    const svg = dom.document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.innerHTML = `<defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#6366f1"/></linearGradient></defs><rect x="2" y="2" width="20" height="20" rx="5" fill="url(#g1)"/><circle cx="12" cy="12" r="4" fill="#ffffff"/>`;
    Object.defineProperty(svg, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 395, 24, 24),
    });
    winEl.append(svg);

    const input = dom.document.createElement("input");
    input.value = "AI Agent 架构师";
    Object.defineProperty(input, "getBoundingClientRect", {
      value: () => new dom.DOMRect(92, 410, 240, 32),
    });
    winEl.append(input);

    // Zoomed-out A4 resume preview container (CSS zoom: 0.75 scales 20px -> 15.00px)
    const zoomedSheet = dom.document.createElement("div");
    (zoomedSheet.style as unknown as { zoom: string }).zoom = "0.75";
    Object.defineProperty(zoomedSheet, "getBoundingClientRect", {
      value: () => new dom.DOMRect(480, 110, 340, 440),
    });
    const zoomedHeading = dom.document.createElement("h2");
    zoomedHeading.style.fontSize = "20px";
    zoomedHeading.style.color = "#0f172a";
    zoomedHeading.textContent = "Zoomed Resume Heading";
    Object.defineProperty(zoomedHeading, "getBoundingClientRect", {
      value: () => new dom.DOMRect(496, 124, 260, 22),
    });
    zoomedSheet.append(zoomedHeading);
    winEl.append(zoomedSheet);

    // Closed <details> must ONLY paint <summary>, never leaking hidden body fields
    const closedDetails = dom.document.createElement("details");
    Object.defineProperty(closedDetails, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 455, 320, 28),
    });
    const closedSummary = dom.document.createElement("summary");
    closedSummary.textContent = "展开元数据";
    Object.defineProperty(closedSummary, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 455, 120, 24),
    });
    const leakedBodySpan = dom.document.createElement("span");
    leakedBodySpan.textContent = "经历类型_HIDDEN";
    Object.defineProperty(leakedBodySpan, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 485, 120, 20),
    });
    const leakedInput = dom.document.createElement("input");
    leakedInput.value = "公司机构_HIDDEN";
    Object.defineProperty(leakedInput, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 510, 160, 26),
    });
    closedDetails.append(closedSummary, leakedBodySpan, leakedInput);
    winEl.append(closedDetails);

    // Adjacent sibling Text nodes inside a single <span> (childElementCount === 0, childNodes.length === 3)
    const multiTextSpan = dom.document.createElement("span");
    multiTextSpan.style.color = "#e2e8f0";
    multiTextSpan.append(
      dom.document.createTextNode("已导入 "),
      dom.document.createTextNode("简历样本.pdf"),
      dom.document.createTextNode(" · 12 项经历"),
    );
    Object.defineProperty(multiTextSpan, "getBoundingClientRect", {
      value: () => new dom.DOMRect(60, 548, 340, 20),
    });
    winEl.append(multiTextSpan);

    dom.document.body.append(winEl);

    const snap = captureWindowTexture(winEl as unknown as HTMLElement, { key: "atlas", theme: "dark" });
    assert.ok(snap);
    assert.equal(snap.logicalWidth, 800);
    assert.equal(snap.logicalHeight, 600);
    assert.equal(snap.cornerRadius, 16);
    assert.equal(snap.theme, "dark");

    // Verify drawImage was NEVER called with unsafeImg, while safeImg & glCanvas WERE drawn
    const drawnSources = records.filter((r) => r.op === "drawImage").map((r) => r.args[0]);
    assert.equal(drawnSources.includes(unsafeImg), false, "Cross-origin <img> must never taint offscreen canvas");
    assert.equal(drawnSources.includes(safeImg), true, "Same-origin <img> must be painted");
    assert.equal(drawnSources.includes(glCanvas), true, "Readable <canvas> must be painted over backdrop");

    // Verify placeholder glyph "E", input value "AI Agent 架构师", and zoomed heading (15.00px) were painted
    const textRecords = records.filter((r) => r.op === "fillText");
    const paintedTexts = textRecords.map((r) => String(r.args[0]));
    assert.equal(paintedTexts.includes("E"), true, "Blocked cross-origin image should render alt initial badge");
    assert.equal(paintedTexts.includes("AI Agent 架构师"), true);
    const zoomedRecord = textRecords.find((r) => r.args[0] === "Zoomed Resume Heading");
    assert.ok(zoomedRecord, "Expected zoomed right-pane heading to be captured");
    assert.match(String(zoomedRecord.args[3]), /15\.00px/, "Inherited CSS zoom=0.75 must scale 20px font to 15.00px");

    // Verify closed <details> painted summary ONLY and skipped hidden body children
    assert.equal(paintedTexts.includes("展开元数据"), true, "Closed <details> must still paint <summary>");
    assert.equal(paintedTexts.includes("经历类型_HIDDEN"), false, "Closed <details> must skip hidden body text");
    assert.equal(paintedTexts.includes("公司机构_HIDDEN"), false, "Closed <details> must skip hidden body inputs");

    // Verify adjacent sibling Text nodes in multiTextSpan advance X rather than overlapping at contentLeft
    assert.equal(multiTextSpan.childElementCount, 0);
    assert.equal(multiTextSpan.childNodes.length, 3);
    const sib0 = textRecords.find((r) => String(r.args[0]).startsWith("已导入"));
    const sib1 = textRecords.find((r) => String(r.args[0]).includes("简历样本.pdf"));
    const sib2 = textRecords.find((r) => String(r.args[0]).includes("12 项经历"));
    assert.ok(sib0 && sib1 && sib2, "All 3 sibling Text nodes must be painted");
    assert.ok(
      Number(sib0.args[1]) < Number(sib1.args[1]) && Number(sib1.args[1]) < Number(sib2.args[1]),
      `Sibling Text nodes must advance X (${sib0.args[1]}, ${sib1.args[1]}, ${sib2.args[1]}) without overlapping`,
    );

    // Cloaked root window (opacity: 0) skipped unless ignoreRootOpacity: true
    winEl.style.opacity = "0";
    assert.equal(captureWindowTexture(winEl as unknown as HTMLElement, { key: "resume", theme: "dark" }), null);
    const cloakedSnap = captureWindowTexture(winEl as unknown as HTMLElement, {
      key: "resume",
      theme: "dark",
      ignoreRootOpacity: true,
    });
    assert.ok(cloakedSnap);
    winEl.style.opacity = "1";

    // Verify 6-slot LRU cache & theme matching
    assert.equal(getCachedWindowTexture("atlas", "dark")?.canvas, snap.canvas);
    assert.equal(getCachedWindowTexture("atlas", "light"), null, "Theme mismatch must miss cache");

    const keys = ["home", "resume", "agent", "opportunities", "growth", "resources", "autopilot"] as const;
    for (const key of keys) {
      captureWindowTexture(winEl as unknown as HTMLElement, { key, theme: "light" });
    }
    // 7 distinct keys inserted after 'atlas'; oldest ('atlas' and 'home') evicted, latest 6 retained
    assert.equal(getCachedWindowTexture("atlas"), null);
    assert.equal(getCachedWindowTexture("home"), null);
    for (const key of keys.slice(1)) {
      assert.ok(getCachedWindowTexture(key, "light"), `Expected ${key} in 6-slot LRU cache`);
    }
  } finally {
    dom.HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});

test("GenieMinimizeOverlay paints Frame 0 synchronously, emits start/flight/impact/complete telemetry, and supports mid-flight reversal", async () => {
  // In default happy-dom without canvas context, GenieMinimizeOverlay completes cleanly with zero rAF hang
  assert.equal(canRunGenieCanvas(), false);
  const hostNoCanvas = dom.document.createElement("div");
  dom.document.body.append(hostNoCanvas);
  const rootNoCanvas = createRoot(hostNoCanvas);
  let completedNoCanvas: [number, string] | null = null;
  const baseJob: GenieJob = {
    id: 1,
    mode: "minimize",
    effect: "genie",
    dockPosition: "bottom",
    dockSize: 48,
    page: "resume",
    targetAppId: "resume",
    title: "简历工作室",
    winRect: { left: 80, top: 48, width: 900, height: 620 },
    targetX: 480,
    targetY: 868,
    theme: "dark",
  };

  await act(async () => {
    rootNoCanvas.render(
      h(GenieMinimizeOverlay, {
        job: baseJob,
        onComplete: (id, mode) => {
          completedNoCanvas = [id, mode];
        },
      }),
    );
  });
  assert.deepEqual(completedNoCanvas, [1, "minimize"]);
  await act(async () => {
    rootNoCanvas.unmount();
  });

  // Now mock 2D context + deterministic rAF queue to verify Frame-0 sync paint, impact at p>=0.86, and mid-flight reversal
  const records: DrawCallRecord[] = [];
  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  const origRaf = dom.requestAnimationFrame;
  const origCancelRaf = dom.cancelAnimationFrame;
  const origPerfNow = performance.now;

  let fakeNow = 1000;
  let nextRafId = 1;
  const rafCallbacks = new Map<number, FrameRequestCallback>();

  dom.HTMLCanvasElement.prototype.getContext = function mocked2d(contextId: string) {
    if (contextId === "2d") return createMock2DContext(records) as unknown as ReturnType<typeof origGetContext>;
    return null;
  } as typeof origGetContext;

  const mockRaf = ((cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafCallbacks.set(id, cb);
    return id;
  }) as unknown as typeof dom.requestAnimationFrame;
  const mockCancelRaf = ((id: number) => {
    rafCallbacks.delete(id);
  }) as unknown as typeof dom.cancelAnimationFrame;

  dom.requestAnimationFrame = mockRaf;
  dom.cancelAnimationFrame = mockCancelRaf;
  globalThis.requestAnimationFrame = mockRaf as unknown as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = mockCancelRaf as unknown as typeof globalThis.cancelAnimationFrame;
  performance.now = () => fakeNow;

  const stepRaf = async (advanceMs: number) => {
    fakeNow += advanceMs;
    const batch = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    await act(async () => {
      for (const [, cb] of batch) cb(fakeNow);
    });
  };

  const choreoEvents: GenieFrameEvent[] = [];
  const onChoreo = (e: Event) => {
    choreoEvents.push((e as CustomEvent<GenieFrameEvent>).detail);
  };
  dom.addEventListener("betterme:minimize-choreo", onChoreo as unknown as Parameters<typeof dom.addEventListener>[1]);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host);
  let completed: [number, string] | null = null;

  try {
    await act(async () => {
      root.render(
        h(GenieMinimizeOverlay, {
          job: { ...baseJob, id: 10, mode: "minimize" },
          onComplete: (id, mode) => {
            completed = [id, mode];
          },
        }),
      );
    });

    // Synchronous Frame-0 paint happened in useLayoutEffect BEFORE any rAF fired!
    assert.equal(choreoEvents.length, 1);
    assert.equal(choreoEvents[0]?.phase, "start");
    assert.equal(choreoEvents[0]?.p, 0);
    assert.ok(records.some((r) => r.op === "drawImage"), "Frame 0 must paint synchronously in useLayoutEffect");
    assert.ok(
      records.some((r) => r.op === "fill" && r.args[0] === "#040a19" && String(r.args[1]).includes("0.44")),
      "Canvas2D Pass 0 shadow must cast from an opaque off-screen silhouette at full shadowColor alpha",
    );

    // Step through minimize flight past p = 0.86 to verify exact-frame "impact" and "complete"
    while (!completed && fakeNow < 2000) {
      await stepRaf(32);
    }
    assert.deepEqual(completed, [10, "minimize"]);
    const phases = choreoEvents.map((e) => e.phase);
    assert.ok(phases.includes("flight"));
    assert.equal(phases.filter((p) => p === "impact").length, 1, "Impact must fire exactly once on minimize");
    const impactEvt = choreoEvents.find((e) => e.phase === "impact")!;
    assert.ok(impactEvt.p >= 0.86);
    assert.equal(phases[phases.length - 1], "complete");

    // Test mid-flight interruption & reversal (Minimize -> Restore while 0 < p < 1)
    choreoEvents.length = 0;
    completed = null;
    await act(async () => {
      root.render(
        h(GenieMinimizeOverlay, {
          job: { ...baseJob, id: 11, mode: "minimize" },
          onComplete: (id, mode) => {
            completed = [id, mode];
          },
        }),
      );
    });
    await stepRaf(140);
    const liveBeforeReverse = choreoEvents[choreoEvents.length - 1]!;
    assert.ok(liveBeforeReverse.p > 0.25 && liveBeforeReverse.p < 0.85);

    // Flip mode to "restore" on the same page ("resume") mid-flight!
    await act(async () => {
      root.render(
        h(GenieMinimizeOverlay, {
          job: { ...baseJob, id: 12, mode: "restore" },
          onComplete: (id, mode) => {
            completed = [id, mode];
          },
        }),
      );
    });

    const reverseStart = choreoEvents[choreoEvents.length - 1]!;
    assert.equal(reverseStart.jobId, 12);
    assert.equal(reverseStart.mode, "restore");
    assert.equal(reverseStart.phase, "start");
    assert.ok(
      Math.abs(reverseStart.p - liveBeforeReverse.p) < 1e-6,
      `Mid-flight reversal must start at live p=${liveBeforeReverse.p}, got ${reverseStart.p} (never jump to 1.0!)`,
    );

    while (!completed && fakeNow < 4000) {
      await stepRaf(24);
    }
    assert.deepEqual(completed, [12, "restore"]);
    assert.equal(choreoEvents[choreoEvents.length - 1]?.p, 0);

    // Test mid-flight abort via job=null, cross-window job switch, and reduceMotion=true ALWAYS emit "complete"
    choreoEvents.length = 0;
    await act(async () => {
      root.render(h(GenieMinimizeOverlay, { job: { ...baseJob, id: 13, mode: "minimize" } }));
    });
    await stepRaf(120);
    assert.notEqual(choreoEvents[choreoEvents.length - 1]?.phase, "complete");
    await act(async () => {
      root.render(h(GenieMinimizeOverlay, { job: null }));
    });
    assert.equal(choreoEvents[choreoEvents.length - 1]?.jobId, 13);
    assert.equal(choreoEvents[choreoEvents.length - 1]?.phase, "complete", "Clearing job mid-flight must emit complete");

    choreoEvents.length = 0;
    await act(async () => {
      root.render(h(GenieMinimizeOverlay, { job: { ...baseJob, id: 14, page: "resume", targetAppId: "resume", mode: "minimize" } }));
    });
    await stepRaf(120);
    await act(async () => {
      root.render(
        h(GenieMinimizeOverlay, {
          job: { ...baseJob, id: 15, page: "settings", targetAppId: "settings", mode: "minimize" },
        }),
      );
    });
    const abortIdx = choreoEvents.findIndex((e) => e.jobId === 14 && e.phase === "complete");
    const nextStartIdx = choreoEvents.findIndex((e) => e.jobId === 15 && e.phase === "start");
    assert.ok(abortIdx !== -1 && nextStartIdx > abortIdx, "Switching window mid-flight must complete prior flight before starting new flight");

    let reducedDone: [number, string] | null = null;
    await act(async () => {
      root.render(
        h(GenieMinimizeOverlay, {
          job: { ...baseJob, id: 15, page: "settings", targetAppId: "settings", mode: "minimize" },
          reduceMotion: true,
          onComplete: (id, mode) => {
            reducedDone = [id, mode];
          },
        }),
      );
    });
    assert.equal(choreoEvents[choreoEvents.length - 1]?.jobId, 15);
    assert.equal(choreoEvents[choreoEvents.length - 1]?.phase, "complete", "Enabling reduceMotion mid-flight must emit complete");
    assert.deepEqual(reducedDone, [15, "minimize"]);
  } finally {
    dom.removeEventListener("betterme:minimize-choreo", onChoreo as unknown as Parameters<typeof dom.removeEventListener>[1]);
    await act(async () => {
      root.unmount();
    });
    dom.HTMLCanvasElement.prototype.getContext = origGetContext;
    dom.requestAnimationFrame = origRaf;
    dom.cancelAnimationFrame = origCancelRaf;
    globalThis.requestAnimationFrame = origRaf as unknown as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame = origCancelRaf as unknown as typeof globalThis.cancelAnimationFrame;
    performance.now = origPerfNow;
  }
});

test("canRunGenieCanvas memoizes probe context and calls WEBGL_lose_context.loseContext()", () => {
  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  let webglCreations = 0;
  let loseContextCalls = 0;
  try {
    dom.HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === "webgl2") {
        webglCreations++;
        return {
          getExtension: (ext: string) =>
            ext === "WEBGL_lose_context" ? { loseContext: () => { loseContextCalls++; } } : null,
        } as unknown as RenderingContext;
      }
      return null;
    } as typeof dom.HTMLCanvasElement.prototype.getContext;

    assert.equal(canRunGenieCanvas(), true);
    assert.equal(canRunGenieCanvas(), true);
    assert.equal(canRunGenieCanvas(), true);
    assert.equal(webglCreations, 1, "canRunGenieCanvas must only create one probe WebGL2 context");
    assert.equal(loseContextCalls, 1, "canRunGenieCanvas must immediately release its probe WebGL2 context");
  } finally {
    dom.HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});
