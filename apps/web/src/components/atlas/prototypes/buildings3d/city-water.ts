import { linkProgram } from "./building-shaders";
import {
  ARCHITECTURAL_LIGHT_PRESETS, EARTH_CIRCUMFERENCE_M, sunDirectionENU,
  type ArchitecturalChunkData, type BuildingLayerVisualMode,
} from "./mercator-camera-math";
import { MIRROR_FRAG, MIRROR_VERT, waterFragment, WATER_VERT } from "./water-shaders";

export type CityWaterDraw = {
  chunk: ArchitecturalChunkData; vertices: Float32Array; mvp: Float32Array; camera: [number, number, number];
  solidVao: WebGLVertexArrayObject; mode: BuildingLayerVisualMode; heightScale: number;
  moving: boolean; width: number; height: number;
};

const sunDirections = new Map(Object.entries(ARCHITECTURAL_LIGHT_PRESETS).map(([key, p]) =>
  [key, sunDirectionENU(p.sunAzimuthDeg, p.sunElevationDeg)]));
const transparent = new Float32Array([0, 0, 0, 0]), far = Float32Array.of(1);
const sameMatrix = (a: Float32Array, b: Float32Array) => a.length === 16 && a.every((v, i) => v === b[i]);

function locations(gl: WebGL2RenderingContext, program: WebGLProgram, names: string[]) {
  return Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program, "u_" + name)])) as Record<string, WebGLUniformLocation | null>;
}

/** Used inside a MapLibre 2D custom-layer render callback, above water fills and below bridge decks. */
export function createCityWater(gl: WebGL2RenderingContext, street = false) {
  let disposed = false;
  let waterFailed = typeof gl.createVertexArray !== "function";
  let mirrorFailed = typeof gl.clearBufferfv !== "function" || typeof gl.isEnabled !== "function" || gl.DRAW_FRAMEBUFFER === undefined;
  let surface: WebGLProgram | null = null, reflection: WebGLProgram | null = null;
  let surfaceU: ReturnType<typeof locations> = {}, mirrorU: ReturnType<typeof locations> = {};
  let waterVao: WebGLVertexArrayObject | null = null, waterBuffer: WebGLBuffer | null = null;
  let fallback: WebGLTexture | null = null, image: WebGLTexture | null = null;
  let target: WebGLFramebuffer | null = null, depth: WebGLRenderbuffer | null = null;
  let targetW = 0, targetH = 0;
  // The terrain controller may leave a waterfront without calling draw again.
  // Keep the GPU data cached without retaining an entire retired CPU-side city mesh.
  let uploaded: WeakRef<Float32Array> | null = null, reflectedChunk: WeakRef<ArchitecturalChunkData> | null = null;
  let reflectedMode: BuildingLayerVisualMode | null = null, reflectedHeight = NaN;
  const reflectedMvp = new Float32Array(16);

  const textureParameters = () => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };

  function initSurface() {
    if (surface || waterFailed) return Boolean(surface);
    surface = linkProgram(gl, WATER_VERT, waterFragment(street));
    waterVao = gl.createVertexArray();
    waterBuffer = gl.createBuffer();
    fallback = gl.createTexture();
    if (!surface || !waterVao || !waterBuffer || !fallback) {
      waterFailed = true;
      if (surface) gl.deleteProgram(surface);
      surface = null;
      return false;
    }
    surfaceU = locations(gl, surface, ["mvp", "inverse_unit", "wave_origin", "reflection", "reflection_texel",
      "has_reflection", "night", "opacity", "camera", "sun_dir", "sun_color", "horizon", "zenith", "fog"]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fallback);
    textureParameters();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.bindTexture(gl.TEXTURE_2D, null);
    const previousBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    gl.bindVertexArray(waterVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, waterBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, previousBuffer);
    return true;
  }

  function releaseMirror() {
    if (image) gl.deleteTexture(image);
    if (target) gl.deleteFramebuffer(target);
    if (depth) gl.deleteRenderbuffer(depth);
    if (reflection) gl.deleteProgram(reflection);
    image = null; target = null; depth = null; reflection = null;
    reflectedChunk = null; targetW = targetH = 0;
  }

  function ensureTarget(width: number, height: number) {
    if (!reflection) {
      reflection = linkProgram(gl, MIRROR_VERT, MIRROR_FRAG);
      image = gl.createTexture(); target = gl.createFramebuffer(); depth = gl.createRenderbuffer();
      if (!reflection || !image || !target || !depth) return false;
      mirrorU = locations(gl, reflection, ["mvp", "height", "sun_dir", "sun_color", "horizon", "night"]);
    }
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
    if (targetW === width && targetH === height) return true;
    gl.bindTexture(gl.TEXTURE_2D, image);
    textureParameters();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, width, height);
    gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false;
    targetW = width; targetH = height;
    return true;
  }

  function mirror(args: CityWaterDraw) {
    if (args.moving || mirrorFailed || !args.solidVao || !args.chunk.solidVertexCount ||
        args.chunk.solidVertexCount > 750_000 || args.heightScale <= 0.015) return false;
    const scale = Math.min(0.42, 640 / Math.max(args.width, args.height));
    const w = Math.max(2, Math.round(args.width * scale)), h = Math.max(2, Math.round(args.height * scale));
    if (reflectedChunk?.deref() === args.chunk && reflectedMode === args.mode && reflectedHeight === args.heightScale &&
        targetW === w && targetH === h && sameMatrix(args.mvp, reflectedMvp)) return true;

    // Only a new, settled reflected view reaches these state reads. The normal water draw uses
    // the host's current 2D depth/blend state, including its layer-specific depth range.
    const framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const renderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING) as WebGLRenderbuffer | null;
    const viewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const range = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
    const writeDepth = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean;
    const compare = gl.getParameter(gl.DEPTH_FUNC) as number;
    const colors = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    const toggles = [gl.SCISSOR_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.BLEND, gl.POLYGON_OFFSET_FILL, gl.DEPTH_TEST];
    const wasEnabled = toggles.map(cap => gl.isEnabled(cap));
    try {
      if (!ensureTarget(w, h)) { mirrorFailed = true; releaseMirror(); return false; }
      gl.viewport(0, 0, w, h);
      for (const cap of toggles) gl.disable(cap);
      gl.enable(gl.DEPTH_TEST);
      gl.depthRange(0, 1);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.colorMask(true, true, true, true);
      // clearBuffer* leaves the host's clear colour/depth unchanged and never clears its framebuffer.
      gl.clearBufferfv(gl.COLOR, 0, transparent);
      gl.clearBufferfv(gl.DEPTH, 0, far);
      const light = ARCHITECTURAL_LIGHT_PRESETS[args.mode], sun = sunDirections.get(args.mode)!;
      gl.useProgram(reflection);
      gl.uniformMatrix4fv(mirrorU.mvp!, false, args.mvp);
      gl.uniform1f(mirrorU.height!, args.heightScale);
      gl.uniform3f(mirrorU.sun_dir!, ...sun);
      gl.uniform3f(mirrorU.sun_color!, ...light.sunColor);
      gl.uniform3f(mirrorU.horizon!, ...light.skyHorizonColor);
      gl.uniform1f(mirrorU.night!, args.mode === "dark" ? 1 : args.mode === "evening" ? 0.28 : 0);
      gl.bindVertexArray(args.solidVao);
      gl.drawArrays(gl.TRIANGLES, 0, args.chunk.solidVertexCount);
      reflectedChunk = new WeakRef(args.chunk); reflectedMode = args.mode; reflectedHeight = args.heightScale;
      reflectedMvp.set(args.mvp);
      return true;
    } finally {
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
      gl.viewport(viewport[0]!,viewport[1]!,viewport[2]!,viewport[3]!);
      gl.depthRange(range[0]!,range[1]!);
      gl.depthFunc(compare); gl.depthMask(writeDepth);
      gl.colorMask(colors[0]!,colors[1]!,colors[2]!,colors[3]!);
      toggles.forEach((cap, i) => { if (wasEnabled[i]) gl.enable(cap); else gl.disable(cap); });
    }
  }

  function draw(args: CityWaterDraw) {
    const { chunk, vertices, mvp, camera, mode, width, height } = args;
    if (disposed || waterFailed || vertices.length < 6 || vertices.length % 6 || width < 2 || height < 2 ||
        mvp.length !== 16 || !Number.isFinite(width + height + chunk.mercPerMeter + args.heightScale + camera[0] + camera[1] + camera[2]) || chunk.mercPerMeter <= 0 ||
        gl.isContextLost?.() || (args.moving && !surface) || !initSurface()) return;
    if (vertices !== uploaded?.deref()) {
      if (args.moving) return; // Keep the native water until the newly arrived shoreline can upload at rest.
      const previous = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
      gl.bindBuffer(gl.ARRAY_BUFFER, waterBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, previous);
      uploaded = new WeakRef(vertices);
    }
    const reflected = mirror(args);
    const light = ARCHITECTURAL_LIGHT_PRESETS[mode], sun = sunDirections.get(mode)!;
    gl.useProgram(surface);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, reflected ? image : fallback);
    gl.uniform1i(surfaceU.reflection!, 0);
    gl.uniform2f(surfaceU.reflection_texel!, 1 / Math.max(1,targetW), 1 / Math.max(1,targetH));
    gl.uniform1f(surfaceU.has_reflection!, reflected ? 1 : 0);
    gl.uniformMatrix4fv(surfaceU.mvp!, false, mvp);
    gl.uniform1f(surfaceU.inverse_unit!, 1 / chunk.mercPerMeter);
    gl.uniform2f(surfaceU.wave_origin!, (chunk.originX * EARTH_CIRCUMFERENCE_M) % 1024,
      (-chunk.originY * EARTH_CIRCUMFERENCE_M) % 1024);
    gl.uniform3f(surfaceU.camera!, ...camera);
    gl.uniform3f(surfaceU.sun_dir!, ...sun);
    gl.uniform3f(surfaceU.sun_color!, ...light.sunColor);
    gl.uniform3f(surfaceU.horizon!, ...light.skyHorizonColor);
    gl.uniform3f(surfaceU.zenith!, ...light.skyZenithColor);
    gl.uniform3f(surfaceU.fog!, ...light.fogColor);
    gl.uniform1f(surfaceU.night!, mode === "dark" ? 1 : mode === "evening" ? 0.28 : 0);
    gl.uniform1f(surfaceU.opacity!, (mode === "satellite" ? 0.28 : 0.94) * Math.min(1, Math.max(0, args.heightScale * 2)));
    gl.bindVertexArray(waterVao);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 2);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    // drawCustom marks the shared program/texture state dirty before drawing MapLibre's next layer.
  }
  function dispose(lost: boolean) {
    if (disposed) return;
    disposed = true;
    if (!lost && !gl.isContextLost?.()) {
      releaseMirror();
      if (surface) gl.deleteProgram(surface);
      if (waterVao) gl.deleteVertexArray(waterVao);
      if (waterBuffer) gl.deleteBuffer(waterBuffer);
      if (fallback) gl.deleteTexture(fallback);
    }
    uploaded = null; reflectedChunk = null;
    surface = reflection = null; fallback = image = null;
    waterVao = null; waterBuffer = null; target = null; depth = null;
  }
  return { draw, dispose };
}
