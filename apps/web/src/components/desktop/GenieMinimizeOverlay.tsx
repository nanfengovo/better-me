import { useLayoutEffect, useRef, type JSX } from "react";
import type { DesktopPage } from "./DesktopDock";
import {
  captureWindowTexture,
  getCachedWindowTexture,
  type WindowCaptureKey,
  type WindowTextureSnapshot,
} from "./captureWindowTexture";
import {
  GENIE_GRID_U,
  GENIE_GRID_V,
  GENIE_VERTEX_STRIDE,
  MINIMIZE_IMPACT_PROGRESS,
  clamp,
  createCanonicalBasis,
  createGenieIndexBuffer,
  createSpringReversal,
  evaluateBallisticFlight,
  evaluateEffectiveCornerRadius,
  evaluateGeniePoint,
  evaluateGenieRowWithBasis,
  evaluateMinimizeOpacity,
  evaluateScalePoint,
  evaluateSpringReversal,
  fillGenieMeshVertices,
  mix,
  smoothstep,
  type DockOrientation,
  type GenieMeshGeometryParams,
  type MinimizeEffectMode,
  type SpringReversalSpec,
} from "./genieMeshMath";

export interface GenieJob {
  id: number;
  mode: "minimize" | "restore";
  effect?: "genie" | "scale";
  dockPosition?: "bottom" | "left" | "right";
  dockSize?: number;
  slowMotion?: boolean;
  page?: DesktopPage | "settings" | "iphone";
  targetAppId?: string;
  title: string;
  winRect: { left: number; top: number; width: number; height: number };
  targetX: number;
  targetY: number;
  neckWidth?: number;
  theme?: "light" | "dark";
  snapshot?: WindowTextureSnapshot | null;
}

export interface GenieFrameEvent {
  jobId: number;
  mode: "minimize" | "restore";
  effect: "genie" | "scale";
  targetAppId: string;
  p: number;
  velocity: number;
  phase: "start" | "flight" | "impact" | "complete";
}

const MINIMIZE_CHOREO_EVENT = "betterme:minimize-choreo";
const FALLBACK_SLICES = 160;
const VERTEX_COUNT = (GENIE_GRID_U + 1) * (GENIE_GRID_V + 1);

export const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;
layout(location = 2) in vec3 a_optics;

uniform vec2 u_viewport;
uniform vec2 u_shadowOffset;
uniform float u_shadowSpread;
uniform int u_pass;

out vec2 v_uv;
out vec3 v_optics;

void main() {
  vec2 pos = a_pos;
  if (u_pass == 0) {
    vec2 centered = (a_uv - 0.5) * 2.0;
    pos += centered * u_shadowSpread + u_shadowOffset;
  }
  vec2 ndc = vec2(
    (pos.x / u_viewport.x) * 2.0 - 1.0,
    1.0 - (pos.y / u_viewport.y) * 2.0
  );
  float wCorr = 1.0 / max(a_optics.x, 0.04);
  gl_Position = vec4(ndc * wCorr, 0.0, wCorr);
  v_uv = a_uv;
  v_optics = a_optics;
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec3 v_optics;

uniform sampler2D u_tex;
uniform vec2 u_winSize;
uniform vec2 u_flowUvDir;
uniform float u_shadowSpread;
uniform float u_cornerRadius;
uniform float u_opacity;
uniform float u_p;
uniform float u_isDark;
uniform int u_pass;

out vec4 fragColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

vec4 sampleFiltered(vec2 uv, float compRatio, float speed) {
  vec2 texel = 1.0 / vec2(textureSize(u_tex, 0));
  float hSpread = clamp((1.0 / max(compRatio, 0.14) - 1.0) * 0.42, 0.0, 2.2);
  vec2 perpDir = vec2(abs(u_flowUvDir.y), abs(u_flowUvDir.x));
  vec2 blurStep = perpDir * texel * hSpread + u_flowUvDir * texel * (speed * 1.65);

  vec4 c0 = texture(u_tex, clamp(uv, 0.001, 0.999));
  if (hSpread < 0.05 && speed < 0.05) return c0;

  vec4 c1 = texture(u_tex, clamp(uv - blurStep * 0.65, 0.001, 0.999));
  vec4 c2 = texture(u_tex, clamp(uv + blurStep * 0.65, 0.001, 0.999));
  vec4 c3 = texture(u_tex, clamp(uv - blurStep * 1.35, 0.001, 0.999));
  vec4 c4 = texture(u_tex, clamp(uv + blurStep * 1.35, 0.001, 0.999));
  return c0 * 0.36 + (c1 + c2) * 0.22 + (c3 + c4) * 0.10;
}

void main() {
  vec2 halfSize = u_winSize * 0.5;
  float r = min(u_cornerRadius, min(halfSize.x, halfSize.y));

  if (u_pass == 0) {
    vec2 shadowLocalPx = (v_uv - 0.5) * (u_winSize + vec2(u_shadowSpread * 2.0));
    float shadowDist = sdRoundBox(shadowLocalPx, halfSize, r);
    float softIn = mix(22.0, 7.0, u_p);
    float softOut = max(u_shadowSpread * 0.92, 1.0);
    float shadowMask = 1.0 - smoothstep(-softIn, softOut, shadowDist);
    float shadowAlpha = shadowMask * (u_isDark > 0.5 ? 0.44 : 0.26) * (1.0 - smoothstep(0.68, 0.98, u_p)) * u_opacity;
    if (shadowAlpha <= 0.001) discard;
    vec3 shadowRgb = vec3(0.016, 0.039, 0.098);
    fragColor = vec4(shadowRgb * shadowAlpha, shadowAlpha);
    return;
  }

  vec2 localPx = (v_uv - 0.5) * u_winSize;
  float dist = sdRoundBox(localPx, halfSize, r);

  float aa = max(length(vec2(dFdx(dist), dFdy(dist))), 0.75);
  float edgeAlpha = 1.0 - smoothstep(-aa * 0.6, aa * 0.6, dist);
  if (edgeAlpha <= 0.001) discard;

  float compRatio = v_optics.x;
  float pinchCrease = v_optics.y;
  float speed = v_optics.z;

  vec4 texSample = sampleFiltered(v_uv, compRatio, speed);
  float srcA = max(texSample.a, 0.0001);
  vec3 rgb = texSample.rgb / srcA;

  vec2 perpDir = vec2(abs(u_flowUvDir.y), abs(u_flowUvDir.x));
  float transverseU = dot(v_uv, perpDir);
  float centerWeight = sin(clamp(transverseU, 0.0, 1.0) * 3.14159265);
  float warpEnvelope = sin(clamp(u_p, 0.0, 1.0) * 3.14159265);
  float waistShade = clamp(pinchCrease * 0.14, 0.0, 0.13) * centerWeight * warpEnvelope;
  float shoulderSheen = clamp(-pinchCrease * 0.09, 0.0, 0.07) * warpEnvelope;
  rgb = rgb * (1.0 - waistShade) + vec3(0.88, 0.95, 1.0) * shoulderSheen;

  float rimBand = (1.0 - smoothstep(0.0, aa * 2.1, abs(dist + aa * 0.8))) * smoothstep(0.02, 0.22, u_p);
  float lightFacing = mix(0.85, 0.35, clamp((v_uv.x + v_uv.y) * 0.5, 0.0, 1.0));
  vec3 rimColor = mix(vec3(1.0, 1.0, 1.0), vec3(0.56, 0.85, 0.99), 0.38);
  rgb = mix(rgb, rimColor, rimBand * lightFacing * (u_isDark > 0.5 ? 0.52 : 0.62));

  float outA = clamp(texSample.a * edgeAlpha * u_opacity, 0.0, 1.0);
  fragColor = vec4(rgb * outA, outA);
}
`;

interface WebGL2RendererState {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  texture: WebGLTexture;
  indexCount: number;
  vertexScratch: Float32Array;
  uploadedSource: HTMLCanvasElement | null;
  lost: boolean;
  detachContextListeners: () => void;
  uniforms: {
    viewport: WebGLUniformLocation | null;
    shadowOffset: WebGLUniformLocation | null;
    shadowSpread: WebGLUniformLocation | null;
    pass: WebGLUniformLocation | null;
    tex: WebGLUniformLocation | null;
    winSize: WebGLUniformLocation | null;
    flowUvDir: WebGLUniformLocation | null;
    cornerRadius: WebGLUniformLocation | null;
    opacity: WebGLUniformLocation | null;
    p: WebGLUniformLocation | null;
    isDark: WebGLUniformLocation | null;
  };
}

interface ActiveFlightState {
  active: boolean;
  jobId: number;
  pageKey: string;
  targetAppId: string;
  mode: "minimize" | "restore";
  effect: MinimizeEffectMode;
  dockPosition: DockOrientation;
  dockSize: number;
  slowMotion: boolean;
  winRect: { left: number; top: number; width: number; height: number };
  neckWidth?: number;
  theme: "light" | "dark";
  cornerRadius: number;
  sourceCanvas: HTMLCanvasElement;
  startAt: number;
  lastFrameAt: number;
  p: number;
  velocity: number;
  liveTargetX: number;
  liveTargetY: number;
  impactFired: boolean;
  reversal: SpringReversalSpec | null;
  reversalStartAt: number;
}

let webgl2ShaderBroken = false;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

let cachedGenieCanvasProbe: {
  createElRef: unknown;
  getContextRef: unknown;
  supported: boolean;
} | null = null;

export function canRunGenieCanvas(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const createElRef = document.createElement;
  const getContextRef = (
    window as unknown as { HTMLCanvasElement?: { prototype?: { getContext?: unknown } } }
  ).HTMLCanvasElement?.prototype?.getContext;
  if (
    cachedGenieCanvasProbe &&
    cachedGenieCanvasProbe.createElRef === createElRef &&
    cachedGenieCanvasProbe.getContextRef === getContextRef
  ) {
    return cachedGenieCanvasProbe.supported;
  }
  let supported: boolean;
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const gl2 = probe.getContext("webgl2");
    if (gl2) {
      supported = true;
      try {
        (gl2 as WebGL2RenderingContext).getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        /* Ignore synthetic WebGL mock missing getExtension. */
      }
    } else {
      const ctx2d = probe.getContext("2d");
      supported = Boolean(ctx2d && typeof ctx2d.drawImage === "function");
    }
    probe.width = 0;
    probe.height = 0;
  } catch {
    supported = false;
  }
  cachedGenieCanvasProbe = { createElRef, getContextRef, supported };
  return supported;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initWebGL2Renderer(canvas: HTMLCanvasElement): WebGL2RendererState | null {
  if (webgl2ShaderBroken) return null;
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    }) as WebGL2RenderingContext | null;
  } catch {
    gl = null;
  }
  if (!gl || gl.isContextLost()) return null;

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    webgl2ShaderBroken = true;
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    webgl2ShaderBroken = true;
    return null;
  }

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  const ibo = gl.createBuffer();
  const texture = gl.createTexture();
  if (!vao || !vbo || !ibo || !texture) {
    if (vao) gl.deleteVertexArray(vao);
    if (vbo) gl.deleteBuffer(vbo);
    if (ibo) gl.deleteBuffer(ibo);
    if (texture) gl.deleteTexture(texture);
    gl.deleteProgram(program);
    return null;
  }

  const indices = createGenieIndexBuffer(GENIE_GRID_U, GENIE_GRID_V);
  const vertexScratch = new Float32Array(VERTEX_COUNT * GENIE_VERTEX_STRIDE);
  const strideBytes = GENIE_VERTEX_STRIDE * 4;

  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, vertexScratch.byteLength, gl.DYNAMIC_DRAW);

  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, strideBytes, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 8);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, strideBytes, 16);

  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  const state: WebGL2RendererState = {
    canvas,
    gl,
    program,
    vao,
    vbo,
    ibo,
    texture,
    indexCount: indices.length,
    vertexScratch,
    uploadedSource: null,
    lost: false,
    detachContextListeners: () => {},
    uniforms: {
      viewport: gl.getUniformLocation(program, "u_viewport"),
      shadowOffset: gl.getUniformLocation(program, "u_shadowOffset"),
      shadowSpread: gl.getUniformLocation(program, "u_shadowSpread"),
      pass: gl.getUniformLocation(program, "u_pass"),
      tex: gl.getUniformLocation(program, "u_tex"),
      winSize: gl.getUniformLocation(program, "u_winSize"),
      flowUvDir: gl.getUniformLocation(program, "u_flowUvDir"),
      cornerRadius: gl.getUniformLocation(program, "u_cornerRadius"),
      opacity: gl.getUniformLocation(program, "u_opacity"),
      p: gl.getUniformLocation(program, "u_p"),
      isDark: gl.getUniformLocation(program, "u_isDark"),
    },
  };

  const onLost = (event: Event) => {
    event.preventDefault();
    state.lost = true;
  };
  canvas.addEventListener("webglcontextlost", onLost);
  state.detachContextListeners = () => {
    canvas.removeEventListener("webglcontextlost", onLost);
  };

  return state;
}

function disposeWebGL2Renderer(state: WebGL2RendererState | null): void {
  if (!state) return;
  state.detachContextListeners();
  if (!state.lost && !state.gl.isContextLost()) {
    const { gl } = state;
    gl.deleteTexture(state.texture);
    gl.deleteBuffer(state.vbo);
    gl.deleteBuffer(state.ibo);
    gl.deleteVertexArray(state.vao);
    gl.deleteProgram(state.program);
    try {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      /* Ignore synthetic WebGL contexts without WEBGL_lose_context. */
    }
  }
  state.lost = true;
  state.uploadedSource = null;
  state.canvas.width = 0;
  state.canvas.height = 0;
}

function uploadSnapshotTexture(state: WebGL2RendererState, sourceCanvas: HTMLCanvasElement): boolean {
  if (state.lost || state.gl.isContextLost()) return false;
  if (state.uploadedSource === sourceCanvas) return true;
  const { gl } = state;
  gl.bindTexture(gl.TEXTURE_2D, state.texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    state.uploadedSource = sourceCanvas;
    return true;
  } catch {
    return false;
  }
}

function renderWebGL2Frame(
  state: WebGL2RendererState,
  flight: ActiveFlightState,
  vw: number,
  vh: number,
  dpr: number,
): boolean {
  if (state.lost || state.gl.isContextLost()) return false;
  const pixelW = Math.max(1, Math.round(vw * dpr));
  const pixelH = Math.max(1, Math.round(vh * dpr));
  if (state.canvas.width !== pixelW || state.canvas.height !== pixelH) {
    state.canvas.width = pixelW;
    state.canvas.height = pixelH;
  }

  if (!uploadSnapshotTexture(state, flight.sourceCanvas)) return false;

  const geomParams: GenieMeshGeometryParams = {
    winRect: flight.winRect,
    targetX: flight.liveTargetX,
    targetY: flight.liveTargetY,
    dockPosition: flight.dockPosition,
    dockSize: flight.dockSize,
    neckWidth: flight.neckWidth,
  };
  const basis = createCanonicalBasis(geomParams);
  fillGenieMeshVertices(
    state.vertexScratch,
    geomParams,
    flight.p,
    flight.velocity,
    flight.effect,
    GENIE_GRID_U,
    GENIE_GRID_V,
  );

  const opacity = evaluateMinimizeOpacity(flight.p, flight.effect);
  const effectiveRadius = evaluateEffectiveCornerRadius(flight.cornerRadius, flight.p);
  const shadowSpread = mix(28, 10, flight.p);
  const shadowOffsetY = mix(18, 4, flight.p);
  const isDark = flight.theme === "dark" || flight.pageKey === "iphone" ? 1 : 0;

  const { gl, uniforms } = state;
  gl.viewport(0, 0, pixelW, pixelH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  if (opacity <= 0.001) return true;

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  gl.useProgram(state.program);
  gl.bindVertexArray(state.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, state.vbo);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, state.vertexScratch);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, state.texture);

  gl.uniform2f(uniforms.viewport, vw, vh);
  gl.uniform2f(uniforms.shadowOffset, 0, shadowOffsetY);
  gl.uniform1f(uniforms.shadowSpread, shadowSpread);
  gl.uniform1i(uniforms.tex, 0);
  gl.uniform2f(uniforms.winSize, Math.max(1, flight.winRect.width), Math.max(1, flight.winRect.height));
  gl.uniform2f(uniforms.flowUvDir, basis.flowUvDir[0], basis.flowUvDir[1]);
  gl.uniform1f(uniforms.cornerRadius, effectiveRadius);
  gl.uniform1f(uniforms.opacity, opacity);
  gl.uniform1f(uniforms.p, flight.p);
  gl.uniform1f(uniforms.isDark, isDark);

  // Pass 0: Soft contracting desktop drop shadow
  gl.uniform1i(uniforms.pass, 0);
  gl.drawElements(gl.TRIANGLES, state.indexCount, gl.UNSIGNED_SHORT, 0);

  // Pass 1: Curved liquid-glass textured window mesh
  gl.uniform1i(uniforms.pass, 1);
  gl.drawElements(gl.TRIANGLES, state.indexCount, gl.UNSIGNED_SHORT, 0);

  gl.bindVertexArray(null);
  return true;
}

function renderCanvas2DFallbackFrame(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  flight: ActiveFlightState,
  vw: number,
  vh: number,
  dpr: number,
): void {
  const pixelW = Math.max(1, Math.round(vw * dpr));
  const pixelH = Math.max(1, Math.round(vh * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, vw, vh);

  const opacity = evaluateMinimizeOpacity(flight.p, flight.effect);
  if (opacity <= 0.001) return;

  const geomParams: GenieMeshGeometryParams = {
    winRect: flight.winRect,
    targetX: flight.liveTargetX,
    targetY: flight.liveTargetY,
    dockPosition: flight.dockPosition,
    dockSize: flight.dockSize,
    neckWidth: flight.neckWidth,
  };

  const src = flight.sourceCanvas;
  const srcW = Math.max(1, src.width);
  const srcH = Math.max(1, src.height);
  const isDark = flight.theme === "dark" || flight.pageKey === "iphone";

  const pointAt = (u: number, v: number) =>
    flight.effect === "scale"
      ? evaluateScalePoint(u, v, flight.p, geomParams)
      : evaluateGeniePoint(u, v, flight.p, geomParams);

  ctx.save();

  const traceFunnelOutline = (offsetX: number) => {
    ctx.beginPath();
    for (let i = 0; i <= FALLBACK_SLICES; i++) {
      const pt = pointAt(0, i / FALLBACK_SLICES);
      if (i === 0) ctx.moveTo(pt.x + offsetX, pt.y);
      else ctx.lineTo(pt.x + offsetX, pt.y);
    }
    for (let i = FALLBACK_SLICES; i >= 0; i--) {
      const pt = pointAt(1, i / FALLBACK_SLICES);
      ctx.lineTo(pt.x + offsetX, pt.y);
    }
    ctx.closePath();
  };

  // Soft contracting ambient drop shadow cast from an off-screen solid silhouette (exact shadowColor alpha)
  const shadowFade = (1 - smoothstep(0.68, 0.98, flight.p)) * opacity;
  if (shadowFade > 0.01) {
    const offscreenShift = vw + 2048;
    ctx.save();
    traceFunnelOutline(-offscreenShift);
    ctx.shadowColor = isDark
      ? `rgba(4, 10, 25, ${(0.44 * shadowFade).toFixed(3)})`
      : `rgba(15, 23, 42, ${(0.26 * shadowFade).toFixed(3)})`;
    ctx.shadowBlur = mix(24, 8, flight.p) * dpr;
    ctx.shadowOffsetX = offscreenShift * dpr;
    ctx.shadowOffsetY = mix(18, 4, flight.p) * dpr;
    ctx.fillStyle = "#040a19";
    ctx.fill();
    ctx.restore();
  }

  // Build smooth 160-slice curved silhouette path on-screen
  traceFunnelOutline(0);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.clip();

  if (flight.dockPosition === "bottom") {
    const basis = createCanonicalBasis(geomParams);
    const sliceSrcH = srcH / FALLBACK_SLICES;
    for (let i = 0; i < FALLBACK_SLICES; i++) {
      const v0 = i / FALLBACK_SLICES;
      const v1 = (i + 1) / FALLBACK_SLICES;
      if (flight.effect === "scale") {
        const tl = evaluateScalePoint(0, v0, flight.p, geomParams);
        const tr = evaluateScalePoint(1, v0, flight.p, geomParams);
        const bl = evaluateScalePoint(0, v1, flight.p, geomParams);
        const dh = Math.max(1, bl.y - tl.y + 0.85);
        ctx.drawImage(
          src,
          0,
          v0 * srcH,
          srcW,
          sliceSrcH,
          tl.x - 0.5,
          tl.y,
          Math.max(2, tr.x - tl.x + 1),
          dh,
        );
      } else {
        const r0 = evaluateGenieRowWithBasis(v0, flight.p, basis);
        const r1 = evaluateGenieRowWithBasis(v1, flight.p, basis);
        const y0 = basis.y0 + r0.s;
        const y1 = basis.y0 + r1.s;
        const dh = Math.max(1, Math.abs(y1 - y0) + 0.85);
        ctx.drawImage(
          src,
          0,
          v0 * srcH,
          srcW,
          sliceSrcH,
          r0.qLeft - 0.75,
          Math.min(y0, y1),
          Math.max(2, r0.width + 1.5),
          dh,
        );
      }
    }
  } else {
    const sliceSrcW = srcW / FALLBACK_SLICES;
    for (let i = 0; i < FALLBACK_SLICES; i++) {
      const v0 = i / FALLBACK_SLICES;
      const v1 = (i + 1) / FALLBACK_SLICES;
      const top0 = pointAt(0, v0);
      const bot0 = pointAt(1, v0);
      const top1 = pointAt(0, v1);
      const uTexMin = Math.min(top0.uTex, top1.uTex);
      const dx = Math.min(top0.x, top1.x);
      const dw = Math.max(1, Math.abs(top1.x - top0.x) + 0.85);
      const dh = Math.max(2, bot0.y - top0.y + 1.5);
      ctx.drawImage(
        src,
        clamp(uTexMin * srcW, 0, Math.max(0, srcW - sliceSrcW)),
        0,
        sliceSrcW,
        srcH,
        dx,
        top0.y - 0.75,
        dw,
        dh,
      );
    }
  }

  ctx.restore();

  // 135-deg liquid-glass specular rim along the curved walls
  const rimIntensity = smoothstep(0.02, 0.22, flight.p) * opacity;
  if (rimIntensity > 0.01) {
    const rimGrad = ctx.createLinearGradient(
      flight.winRect.left,
      flight.winRect.top,
      flight.winRect.left + flight.winRect.width,
      flight.winRect.top + flight.winRect.height,
    );
    rimGrad.addColorStop(0, `rgba(255, 255, 255, ${(0.62 * rimIntensity).toFixed(3)})`);
    rimGrad.addColorStop(0.5, `rgba(143, 217, 252, ${(0.34 * rimIntensity).toFixed(3)})`);
    rimGrad.addColorStop(1, `rgba(255, 255, 255, ${(0.24 * rimIntensity).toFixed(3)})`);
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  ctx.restore();
}

function createEmergencyBackingCanvas(
  job: GenieJob,
  theme: "light" | "dark",
): { canvas: HTMLCanvasElement; cornerRadius: number } {
  const c = document.createElement("canvas");
  const w = Math.max(1, Math.round(job.winRect.width));
  const h = Math.max(1, Math.round(job.winRect.height));
  c.width = Math.min(1024, w);
  c.height = Math.min(1024, h);
  const ctx = c.getContext("2d");
  const radius = job.page === "iphone" ? 40 : 16;
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
    if (theme === "dark" || job.page === "iphone") {
      grad.addColorStop(0, "#1b2333");
      grad.addColorStop(1, "#111723");
    } else {
      grad.addColorStop(0, "#f4f8ff");
      grad.addColorStop(1, "#e6effb");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  return { canvas: c, cornerRadius: radius };
}

function resolveSnapshotSource(
  job: GenieJob,
  theme: "light" | "dark",
): { canvas: HTMLCanvasElement; cornerRadius: number } {
  if (job.snapshot?.canvas) {
    return {
      canvas: job.snapshot.canvas,
      cornerRadius: job.snapshot.cornerRadius,
    };
  }

  const key: WindowCaptureKey = job.page ?? "home";
  const cached = getCachedWindowTexture(key, theme);
  if (cached?.canvas) {
    return {
      canvas: cached.canvas,
      cornerRadius: cached.cornerRadius,
    };
  }

  if (typeof document !== "undefined") {
    const selector =
      key === "settings"
        ? ".os-settings-window"
        : key === "iphone"
          ? ".os-iphone-mirror"
          : ".os-business-window";
    const liveEl = document.querySelector<HTMLElement>(selector);
    if (liveEl) {
      const captured = captureWindowTexture(liveEl, {
        key,
        theme,
        ignoreRootOpacity: true,
      });
      if (captured?.canvas) {
        return {
          canvas: captured.canvas,
          cornerRadius: captured.cornerRadius,
        };
      }
    }
  }

  return createEmergencyBackingCanvas(job, theme);
}

function dispatchChoreoEvent(
  detail: GenieFrameEvent,
  onFrame: ((event: GenieFrameEvent) => void) | undefined,
): void {
  if (typeof window !== "undefined") {
    try {
      const Ctor = window.CustomEvent ?? CustomEvent;
      window.dispatchEvent(new Ctor(MINIMIZE_CHOREO_EVENT, { detail }));
    } catch {
      /* Guard custom event dispatch in restricted environments. */
    }
  }
  onFrame?.(detail);
}

function abortActiveFlight(
  prev: ActiveFlightState | null,
  onFrame: ((event: GenieFrameEvent) => void) | undefined,
): void {
  if (!prev || !prev.active) return;
  prev.active = false;
  dispatchChoreoEvent(
    {
      jobId: prev.jobId,
      mode: prev.mode,
      effect: prev.effect,
      targetAppId: prev.targetAppId,
      p: prev.p,
      velocity: 0,
      phase: "complete",
    },
    onFrame,
  );
}

export function GenieMinimizeOverlay({
  job,
  reduceMotion = false,
  onFrame,
  onComplete,
}: {
  job: GenieJob | null;
  reduceMotion?: boolean;
  onFrame?: (event: GenieFrameEvent) => void;
  onComplete?: (id: number, finalMode: "minimize" | "restore") => void;
}): JSX.Element | null {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glStateRef = useRef<WebGL2RendererState | null>(null);
  const ctx2dRef = useRef<CanvasRenderingContext2D | null>(null);
  const flightRef = useRef<ActiveFlightState | null>(null);

  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useLayoutEffect(() => {
    return () => {
      abortActiveFlight(flightRef.current, onFrameRef.current);
      disposeWebGL2Renderer(glStateRef.current);
      glStateRef.current = null;
      ctx2dRef.current = null;
      flightRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!job) {
      abortActiveFlight(flightRef.current, onFrameRef.current);
      disposeWebGL2Renderer(glStateRef.current);
      glStateRef.current = null;
      ctx2dRef.current = null;
      flightRef.current = null;
      return;
    }

    if (reduceMotion || !canRunGenieCanvas()) {
      abortActiveFlight(flightRef.current, onFrameRef.current);
      flightRef.current = null;
      onCompleteRef.current?.(job.id, job.mode);
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      abortActiveFlight(flightRef.current, onFrameRef.current);
      flightRef.current = null;
      onCompleteRef.current?.(job.id, job.mode);
      return;
    }

    // Acquire persistent WebGL2 pipeline on this canvas, or fallback cleanly to 160-slice Canvas2D
    if (glStateRef.current && glStateRef.current.canvas !== canvas) {
      disposeWebGL2Renderer(glStateRef.current);
      glStateRef.current = null;
      ctx2dRef.current = null;
    }

    if (!glStateRef.current && !ctx2dRef.current) {
      glStateRef.current = initWebGL2Renderer(canvas);
      if (!glStateRef.current) {
        try {
          ctx2dRef.current = canvas.getContext("2d");
        } catch {
          ctx2dRef.current = null;
        }
      }
    }

    if (!glStateRef.current && !ctx2dRef.current) {
      abortActiveFlight(flightRef.current, onFrameRef.current);
      flightRef.current = null;
      onCompleteRef.current?.(job.id, job.mode);
      return;
    }

    const effect: MinimizeEffectMode = job.effect ?? "genie";
    const dockPosition: DockOrientation = job.dockPosition ?? "bottom";
    const dockSize = job.dockSize ?? 48;
    const slowMotion = Boolean(job.slowMotion);
    const theme: "light" | "dark" = job.theme ?? job.snapshot?.theme ?? "light";
    const pageKey = String(job.page ?? job.targetAppId ?? "home");
    const targetAppId =
      job.targetAppId ?? (job.page === "iphone" ? "home" : String(job.page ?? "home"));

    const startTime = nowMs();
    const prev = flightRef.current;
    const canReverseInPlace =
      prev !== null &&
      prev.active &&
      prev.pageKey === pageKey &&
      prev.mode !== job.mode &&
      prev.p > 0.002 &&
      prev.p < 0.998;

    let activeState: ActiveFlightState;
    if (canReverseInPlace && prev) {
      const reversal = createSpringReversal(prev.p, prev.velocity, job.mode, slowMotion);
      activeState = {
        ...prev,
        active: true,
        jobId: job.id,
        targetAppId,
        mode: job.mode,
        effect,
        dockPosition,
        dockSize,
        slowMotion,
        winRect: job.winRect,
        neckWidth: job.neckWidth ?? prev.neckWidth,
        theme,
        lastFrameAt: startTime,
        liveTargetX: job.targetX,
        liveTargetY: job.targetY,
        impactFired: job.mode === "minimize" ? prev.p >= MINIMIZE_IMPACT_PROGRESS : false,
        reversal,
        reversalStartAt: startTime,
      };
      if (job.snapshot?.canvas && job.snapshot.canvas !== prev.sourceCanvas) {
        activeState.sourceCanvas = job.snapshot.canvas;
        activeState.cornerRadius = job.snapshot.cornerRadius;
      }
    } else {
      abortActiveFlight(prev, onFrameRef.current);
      const resolved = resolveSnapshotSource(job, theme);
      const initialSample = evaluateBallisticFlight(0, effect, job.mode, slowMotion);
      activeState = {
        active: true,
        jobId: job.id,
        pageKey,
        targetAppId,
        mode: job.mode,
        effect,
        dockPosition,
        dockSize,
        slowMotion,
        winRect: job.winRect,
        neckWidth: job.neckWidth,
        theme,
        cornerRadius: resolved.cornerRadius,
        sourceCanvas: resolved.canvas,
        startAt: startTime,
        lastFrameAt: startTime,
        p: job.mode === "minimize" ? 0 : 1,
        velocity: initialSample.velocity,
        liveTargetX: job.targetX,
        liveTargetY: job.targetY,
        impactFired: false,
        reversal: null,
        reversalStartAt: 0,
      };
    }

    flightRef.current = activeState;

    const emitChoreo = (
      phase: GenieFrameEvent["phase"],
      p: number,
      velocity: number,
    ): void => {
      dispatchChoreoEvent(
        {
          jobId: activeState.jobId,
          mode: activeState.mode,
          effect: activeState.effect,
          targetAppId: activeState.targetAppId,
          p,
          velocity,
          phase,
        },
        onFrameRef.current,
      );
    };

    const paintCurrentFrame = (): void => {
      const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      const vw = Math.max(1, window.innerWidth || 1280);
      const vh = Math.max(1, window.innerHeight || 800);

      if (glStateRef.current && !glStateRef.current.lost) {
        const ok = renderWebGL2Frame(glStateRef.current, activeState, vw, vh, dpr);
        if (ok) return;
      }
      if (ctx2dRef.current) {
        renderCanvas2DFallbackFrame(ctx2dRef.current, canvas, activeState, vw, vh, dpr);
      }
    };

    let dockSystemEl =
      typeof document !== "undefined" ? document.querySelector<HTMLElement>(".os-dock-system") : null;
    let dockBtnEl =
      typeof document !== "undefined"
        ? document.querySelector<HTMLElement>(`[data-dock-app="${activeState.targetAppId}"]`)
        : null;
    let cachedDockTarget: { x: number; y: number } | null = null;

    const resolveCachedDockTarget = (): void => {
      if (typeof document === "undefined" || typeof window === "undefined") return;
      if (!dockSystemEl || !dockSystemEl.isConnected) {
        dockSystemEl = document.querySelector<HTMLElement>(".os-dock-system");
      }
      if (!dockBtnEl || !dockBtnEl.isConnected) {
        dockBtnEl = document.querySelector<HTMLElement>(
          `[data-dock-app="${activeState.targetAppId}"]`,
        );
      }
      if (!dockBtnEl) {
        cachedDockTarget = null;
        return;
      }
      const rect = dockBtnEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        cachedDockTarget = null;
        return;
      }
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) {
        cachedDockTarget = null;
        return;
      }
      cachedDockTarget = {
        x: rect.left + rect.width * 0.5,
        y: rect.top + rect.height * 0.5,
      };
    };

    resolveCachedDockTarget();
    const onResize = () => resolveCachedDockTarget();
    if (typeof window !== "undefined") {
      window.addEventListener("resize", onResize, { passive: true });
    }

    const updateLiveDockSpout = (dt: number, elapsedMs: number): void => {
      if (!cachedDockTarget) return;
      if (dockSystemEl) {
        const autoHide = dockSystemEl.dataset.autoHide === "true";
        const isVisible = dockSystemEl.dataset.visible === "true";
        if (autoHide && (!isVisible || elapsedMs < 280)) return;
      }
      const alpha = 1 - Math.exp(-28 * dt);
      activeState.liveTargetX += (cachedDockTarget.x - activeState.liveTargetX) * alpha;
      activeState.liveTargetY += (cachedDockTarget.y - activeState.liveTargetY) * alpha;
    };

    // Synchronous Frame-0 paint BEFORE browser paint (zero-flash handoff)
    paintCurrentFrame();
    emitChoreo("start", activeState.p, activeState.velocity);

    let rafId = 0;
    const tick = (rawNow: number) => {
      if (flightRef.current !== activeState || !activeState.active) return;

      const frameNow =
        Number.isFinite(rawNow) && rawNow >= activeState.lastFrameAt ? rawNow : nowMs();
      const dt = clamp((frameNow - activeState.lastFrameAt) / 1000 || 1 / 60, 0.001, 0.05);
      activeState.lastFrameAt = frameNow;

      const totalElapsed = Math.max(0, frameNow - activeState.startAt);
      updateLiveDockSpout(dt, totalElapsed);

      const prevP = activeState.p;
      const sample = activeState.reversal
        ? evaluateSpringReversal(
            activeState.reversal,
            Math.max(0, frameNow - activeState.reversalStartAt),
          )
        : evaluateBallisticFlight(
            totalElapsed,
            activeState.effect,
            activeState.mode,
            activeState.slowMotion,
          );

      activeState.p = sample.p;
      activeState.velocity = sample.velocity;

      paintCurrentFrame();

      if (
        activeState.mode === "minimize" &&
        !activeState.impactFired &&
        prevP < MINIMIZE_IMPACT_PROGRESS &&
        sample.p >= MINIMIZE_IMPACT_PROGRESS &&
        sample.velocity >= 0
      ) {
        activeState.impactFired = true;
        emitChoreo("impact", sample.p, sample.velocity);
      } else if (!sample.done) {
        emitChoreo("flight", sample.p, sample.velocity);
      }

      if (!sample.done) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      // Ensure impact fires if a large frame step jumped straight across 0.86 -> 1.0 on minimize
      if (activeState.mode === "minimize" && !activeState.impactFired) {
        activeState.impactFired = true;
        emitChoreo("impact", MINIMIZE_IMPACT_PROGRESS, 0);
      }

      activeState.active = false;
      if (activeState.mode === "minimize") {
        if (glStateRef.current && !glStateRef.current.lost && !glStateRef.current.gl.isContextLost()) {
          glStateRef.current.gl.clearColor(0, 0, 0, 0);
          glStateRef.current.gl.clear(glStateRef.current.gl.COLOR_BUFFER_BIT);
        } else if (ctx2dRef.current) {
          ctx2dRef.current.setTransform(1, 0, 0, 1, 0, 0);
          ctx2dRef.current.clearRect(0, 0, canvas.width, canvas.height);
        }
      }

      emitChoreo("complete", activeState.p, 0);
      onCompleteRef.current?.(activeState.jobId, activeState.mode);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", onResize);
      }
    };
  }, [job, reduceMotion]);

  if (!job || reduceMotion) return null;

  return <canvas ref={canvasRef} className="os-genie-canvas no-print" aria-hidden="true" />;
}
