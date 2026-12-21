import type { CustomLayerInterface, Map as AtlasMap } from "maplibre-gl";
import { returnTextures, type PreviewLease } from "./flight-return";
import { flightPreview, tileReveal } from "./flight-preview";
import { composeLocalMvpFloat32 } from "../buildings3d/mercator-camera-math";
import { linkProgram } from "../buildings3d/building-shaders";
import { REGIONAL_COLOR, regionalTexture } from "./regional-ground";
import type { MapLayerMode } from "../maplibre-styles";

const vertex = `#version 300 es
uniform mat4 local;
uniform float side;
uniform mat4 sphere;
uniform vec4 horizon;
uniform vec2 origin;
uniform float curve;
uniform int cells;
out vec2 uv;
void main() {
  // A coarse tile covers hundreds of kilometres. A single flat quad
  // would slide against the coastline during the globe transition.
  int cell = gl_VertexID / 6, vertex = gl_VertexID % 6;
  vec2 corner = vec2(vertex == 1 || vertex == 4 || vertex == 5,
                     vertex == 2 || vertex == 3 || vertex == 5);
  uv = (vec2(cell % cells, cell / cells) + corner) / float(cells);
  vec4 flatClip = local * vec4(uv * side, 0., 1.);
  if (curve <= .001) { gl_Position = flatClip; return; }
  vec2 world = origin + uv * side;
  float lon = (world.x - .5) * 6.283185307;
  float m = (.5 - world.y) * 6.283185307;
  vec3 n = vec3(sin(lon), sinh(m), cos(lon)) / cosh(m);
  vec4 roundClip = sphere * vec4(n,1.);
  gl_Position = mix(flatClip, roundClip, curve);
  gl_Position.z = (1. - dot(horizon,vec4(n,1.))) * gl_Position.w * smoothstep(.2,1.,curve);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform vec4 edge;
uniform float blend;
uniform vec4 coverage;
uniform sampler2D surface;
out vec4 color;
${REGIONAL_COLOR}
void main() {
  vec4 distanceToEdge = vec4(uv,1.-uv) + edge;
  bool isRegion=regional.x>=.0;
  vec4 feather = 1. - smoothstep(vec4(.0),vec4(isRegion?.15:.24),distanceToEdge);
  float a = blend * (1. - min(1.,length(feather)));
  // Reduce preview opacity only over the feathered region itself. A
  // visible corner of the patch must not dim the rest of a coastal city.
  if (!isRegion && coverage.w>0.) {
    vec2 p=coverage.xy+uv*coverage.z;
    vec2 interior=smoothstep(vec2(0.),vec2(.15),min(p,1.-p));
    a*=1.-coverage.w*interior.x*interior.y;
  }
  vec3 sampleColor=texture(surface,uv).rgb;
  color = vec4((isRegion ? terrainTint(sampleColor) : sampleColor) * a, a);
}`;
type Patch = { z: number; x: number; y: number; bitmap?: ImageBitmap; texture?: WebGLTexture; ready: number; lease?: PreviewLease };
const unit = (x: number) => Math.max(0, Math.min(1, x));

/** Transient ground beneath the provider. The native roads, volume pass and
 * user overlays always have priority. No copy of a raster tile leaves memory. */
export function createFlightSurface(map: AtlasMap, before: string, mode: () => MapLayerMode, signal: AbortSignal,
  stage: (center: [number, number]) => (() => void) | undefined, spatial = () => true) {
  let worker: Worker | undefined, context: WebGL2RenderingContext | undefined;
  let program: WebGLProgram | null = null;
  let matrix: WebGLUniformLocation | null, side: WebGLUniformLocation | null;
  let blend: WebGLUniformLocation | null, edge: WebGLUniformLocation | null;
  let sphere: WebGLUniformLocation | null, horizon: WebGLUniformLocation | null, curve: WebGLUniformLocation | null;
  let origin: WebGLUniformLocation | null, cells: WebGLUniformLocation | null;
  let stageTimer: ReturnType<typeof setTimeout> | undefined, leave: (() => void) | undefined;
  let ground: ReturnType<typeof regionalTexture> | undefined;
  let regional: WebGLUniformLocation | null, coverage: WebGLUniformLocation | null;
  const bounds = () => map.getBounds();
  let fadeAt = Infinity, timer: ReturnType<typeof setTimeout> | undefined;
  const patches: Patch[] = [];
  const parents = returnTextures(texture => context?.deleteTexture(texture));
  let palette: MapLayerMode | undefined;
  let detail: ReturnType<typeof flightPreview> | undefined;
  const mvp = new Float32Array(16);
  const stopStaging = () => {
    clearTimeout(stageTimer);
    leave?.();
    leave = undefined;
  };
  const reset = () => {
    stopStaging();
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    const arrived = !signal.aborted && fadeAt !== Infinity && palette !== undefined && palette === mode();
    for (const patch of patches) {
      patch.bitmap?.close();
      if (arrived && patch.lease && patch.texture && parents.keep(patch.lease, patch.texture, palette!)) continue;
      if (patch.texture) context?.deleteTexture(patch.texture);
    }
    patches.length = 0;
    palette = undefined;
    detail = undefined;
    fadeAt = Infinity;
  };
  // All patches and in-flight rasterizations share the palette captured
  // on departure. Drop the whole preview when the native style takes over.
  const expired = () => {
    if (palette === undefined || mode() === palette) return false;
    reset();
    return true;
  };
  signal.addEventListener("abort", () => { reset(); parents.clear(); }, { once: true });
  const layer: CustomLayerInterface = {
    id: "atlas-approach", type: "custom", renderingMode: "2d",
    onAdd(_, gl) {
      context = gl;
      program = linkProgram(gl, vertex, fragment);
      if (!program) return;
      matrix = gl.getUniformLocation(program, "local");
      side = gl.getUniformLocation(program, "side");
      sphere = gl.getUniformLocation(program, "sphere");
      horizon = gl.getUniformLocation(program, "horizon");
      origin = gl.getUniformLocation(program, "origin");
      cells = gl.getUniformLocation(program, "cells");
      curve = gl.getUniformLocation(program, "curve");
      blend = gl.getUniformLocation(program, "blend");
      edge = gl.getUniformLocation(program, "edge");
      regional = gl.getUniformLocation(program, "regional");
      coverage = gl.getUniformLocation(program, "coverage");
      ground = regionalTexture(gl, () => { if (!signal.aborted) map.triggerRepaint(); });
    },
    onRemove(_, gl) {
      reset();
      parents.clear();
      ground?.dispose();
      ground = undefined;
      gl.deleteProgram(program);
      program = null;
      context = undefined;
    },
    render(gl, { defaultProjectionData: projection }) {
      if (!program || signal.aborted) return;
      expired();
      const paletteMode = mode();
      parents.check(paletteMode);
      const now = performance.now(), zoom = map.getZoom();
      if (paletteMode === "satellite") { ground?.dispose(); return; }
      const flying = Boolean(worker) && spatial();
      if (!flying && !patches.length && (zoom <= 3.8 || zoom >= 10.5 || !spatial())) { ground?.dispose(); return; }
      const { lng, lat } = map.getCenter();
      const base = ground?.visible(lng, lat, spatial() ? zoom : 0, bounds, flying);
      if (!patches.length && !base) return;
      if (fadeAt !== Infinity && map.isSourceLoaded("basemap:openmaptiles")) fadeAt = Math.min(now, fadeAt);
      const opacity = unit(1 - (now - fadeAt) / 220);
      if (opacity === 0) { reset(); if (!base) return; }
      if (fadeAt <= now) map.triggerRepaint();
      if (zoom < 5.05 && !base) return;
      const center = (lng + 180) / 360;
      const transform = projection.projectionTransition > 0 ? projection.fallbackMatrix : projection.mainMatrix;
      gl.useProgram(program);
      gl.uniform1f(curve, projection.projectionTransition);
      if (projection.projectionTransition > 0) {
        mvp.set(projection.mainMatrix);
        gl.uniformMatrix4fv(sphere, false, mvp);
        gl.uniform4f(horizon, ...projection.clippingPlane);
      }
      gl.activeTexture(gl.TEXTURE0);
      function locate(x: number, y: number, scale: number, divisions: number, alpha: number) {
        const wrap = Math.round(center - x - scale * .5);
        composeLocalMvpFloat32(transform, wrap + x, y, 1, undefined, mvp);
        gl.uniformMatrix4fv(matrix, false, mvp);
        gl.uniform1i(cells, divisions);
        gl.uniform2f(origin, x, y);
        gl.uniform1f(side, scale);
        gl.uniform1f(blend, alpha);
      }
      if (base) {
        const divisions = projection.projectionTransition > 0 ? 48 : 1;
        base.texture.bind({ sampler: null, available: null });
        locate(base.x, base.y, base.size, divisions, base.alpha);
        // Keep the coast in colour until the first city image is available.
        // Otherwise a late preview washes out as the camera approaches z8.
        const tint = flying && detail ? detail.tint(zoom, now) : 1;
        gl.uniform2f(regional, unit((zoom - 5.) / 3.6) * tint, paletteMode === "dark" ? 1 : 0);
        gl.uniform4f(edge, 0, 0, 0, 0);
        gl.drawArrays(gl.TRIANGLES, 0, divisions * divisions * 6);
      }
      gl.uniform2f(regional, -1, 0);
      for (const tile of patches) {
        const { z, x, y, bitmap } = tile;
        const reveal = tileReveal(z, zoom);
        const alpha = reveal * unit((now - tile.ready) / 130) * opacity;
        if (!alpha) continue;
        if (!tile.texture && bitmap) {
          tile.texture = gl.createTexture() ?? undefined;
          if (!tile.texture) continue;
          gl.bindTexture(gl.TEXTURE_2D, tile.texture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
          bitmap.close();
          tile.bitmap = undefined;
        } else if (tile.texture) gl.bindTexture(gl.TEXTURE_2D, tile.texture);
        else continue;
        const count = 2 ** z;
        if (base && z <= 7) {
          const dx = x / count - base.x;
          gl.uniform4f(coverage, (dx - Math.round(dx)) / base.size, (y / count - base.y) / base.size,
            1 / (count * base.size), base.alpha * (z === 5 ? .85 : .56 * unit(9 - zoom)));
        } else gl.uniform4f(coverage, 0, 0, 0, 0);
        const adjacent = (a: number, b: number) => +patches.some(p => p.z === z && p.x === (a + count) % count && p.y === b);
        const divisions = projection.projectionTransition > 0 ? (z <= 5 ? 24 : z <= 7 ? 8 : 2) : 1;
        locate(x / count, y / count, 1 / count, divisions, alpha);
        gl.uniform4f(edge, adjacent(x - 1, y), adjacent(x, y - 1), adjacent(x + 1, y), adjacent(x, y + 1));
        gl.drawArrays(gl.TRIANGLES, 0, divisions * divisions * 6);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
  };

  // Manual wheel and pinch gestures need the same coastline as a direct
  // flight. Mount only on this map's own OpenFreeMap style, under native layers.
  const install = () => {
    if (!signal.aborted && !map.getLayer(layer.id)) map.addLayer(layer, before);
  };
  const onLoad = () => {
    try { install(); } catch { /* Keep the native style on unsupported contexts. */ }
  };
  map.once?.("load", onLoad);
  signal.addEventListener("abort", () => { map.off?.("load", onLoad); ground?.dispose(); }, { once: true });
  return (center: [number, number], cells: readonly string[] = [], departing = false) => {
    reset();
    if (!departing) parents.clear();
    if (mode() === "satellite" || signal.aborted || typeof Worker !== "function" || typeof OffscreenCanvas !== "function") return;
    try {
      install();
      if (!program) return;
      worker = new Worker(new URL("./flight-surface-worker.ts", import.meta.url), { type: "module" });
    } catch { return; }
    const current = worker;
    const { lng, lat } = map.getCenter(), initial = map.getZoom();
    const focus: [number, number] = departing ? [lng, lat] : center;
    const preview = flightPreview(focus, cells, departing, initial);
    detail = preview;
    if (spatial() && (departing || initial < 10.5)) ground?.prime(...focus);
    palette = mode();
    const reuse = new Map<string, PreviewLease>();
    function add(cell: string, source: Pick<Patch, "bitmap" | "texture">) {
      const [z, x, y] = cell.split("/").map(Number) as [number, number, number];
      const ready = performance.now() - (source.texture ? 130 : 0);
      preview.accept(cell, ready);
      patches.push({ z, x, y, ...source, ready, lease: reuse.get(cell) });
      patches.sort((a, b) => a.z - b.z);
      map.triggerRepaint();
    }
    current.onmessage = ({ data }: MessageEvent<{ cell: string; image: ImageBitmap }>) => {
      if (current !== worker || signal.aborted || expired()) { data.image.close(); return; }
      add(data.cell, { bitmap: data.image });
    };
    return {
      pace: () => current === worker && spatial() && (departing || initial < 10) ? preview.pace(map.getZoom()) : 1,
      draw(cell: string, source: ArrayBuffer, lease?: PreviewLease) {
        if (worker !== current || expired()) return;
        if (lease && departing) {
          const texture = parents.take(lease, mode());
          if (texture) { add(cell, { texture }); return; }
        } else if (lease && preview.isCentre(cell)) reuse.set(cell, lease);
        if (cell.startsWith("14/") && !leave) {
          clearTimeout(stageTimer);
          stageTimer = setTimeout(() => { if (current === worker && !expired()) leave = stage(center); }, 75);
        }
        const bytes = source.slice(0);
        current.postMessage({ cell, bytes, dark: palette === "dark" }, [bytes]);
      },
      finish() {
        if (!worker || worker !== current) return;
        stopStaging();
        parents.clear();
        worker.terminate();
        worker = undefined;
        fadeAt = performance.now() + 2000;
        timer = setTimeout(() => {
          reset();
          if (!signal.aborted) map.triggerRepaint();
        }, 2250);
        map.triggerRepaint();
      },
    };
  };
}
