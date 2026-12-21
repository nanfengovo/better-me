import type { Map as MapLibreMap } from "maplibre-gl";
import { createBuildingGlState } from "./building-gl-resources";
import { streetLights } from "./street-lights";
import { streetReflections } from "./street-reflections";
import { STREET_PAVING, streetTangent, pavingFilter } from "./street-paving";
import { STREET_EDGE, STREET_NEAR_METRES, STREET_FAR_METRES } from "./street-edge";
import { STREET_MATERIAL } from "./street-material";
import { BUILDING_FRAG, linkProgram } from "./building-shaders";
import { createCityAtmosphere, VIEW_RAY } from "./city-atmosphere";
import { ARCHITECTURAL_LIGHT_PRESETS, DEG_TO_RAD, sunDirectionENU, type BuildingLayerVisualMode } from "./mercator-camera-math";
import { createCityWater } from "./city-water";
import { renderFacades } from "./render-facades";
import { streetPose, streetProjection, type StreetPose } from "./street-lens";
import type { StreetScene } from "./street-scene";

const groundFragment = /* glsl */ `#version 300 es
precision highp float;
in vec3 ray;
uniform vec3 u_eye;
uniform vec2 u_stand;
uniform sampler2D u_near;
uniform sampler2D u_far;
uniform vec3 u_fog;
uniform vec3 u_tint;
out vec4 fragColor;
float grain(vec2 p) {
  vec3 a=fract(p.xyx*vec3(.113,.104,.097));
  a+=dot(a,a.yzx+34.37);
  return fract((a.x+a.y)*a.z);
}
${STREET_PAVING}
${STREET_EDGE}
void main() {
  vec3 v=normalize(ray);
  vec2 world=u_eye.xy+v.xy*u_eye.z/max(.0001,-v.z);
  vec2 local=world-u_stand;
  vec2 axes=vec2(1.,-1.);
  vec3 close=texture(u_near,.5+local*axes/${STREET_NEAR_METRES}.).rgb;
  vec3 far=texture(u_far,.5+world*axes/${STREET_FAR_METRES}.).rgb;
  float distance=length(world-u_eye.xy);
  vec3 surface=mix(close,far,smoothstep(54.,78.,length(local)));
  float range=smoothstep(650.,2600.,distance);
  vec3 pavement=u_tint*streetPaving(surface,local,distance);
  float edge=smoothstep(1560.,${STREET_FAR_METRES / 2 - 20}.,districtReach(world));
  float fog=max(edge,max(.48*range,smoothstep(-.003,0.,v.z)));
  fragColor=vec4(mix(pavement,u_fog,fog),1.);
}`;

function upload(gl: WebGL2RenderingContext, source: HTMLCanvasElement, filter: () => void) {
  const texture = gl.createTexture();
  if (!texture) throw new Error("无法准备街道路面");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  filter();
  gl.bindTexture(gl.TEXTURE_2D, null);
  return texture;
}

/** Hand input and cancellation back to the browser between expensive steps.
 * A resolved Promise alone would keep all GL work in the worker reply task. */
async function yieldSetup(signal: AbortSignal) {
  signal.throwIfAborted();
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) await scheduler.yield();
  else await new Promise<void>(resume => setTimeout(resume, 0));
  signal.throwIfAborted();
}

export async function createStreetRenderer(map: MapLibreMap, canvas: HTMLCanvasElement, scene: StreetScene,
  redraw: () => void, lowPower: boolean, signal: AbortSignal) {
  await yieldSetup(signal);
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: !lowPower, depth: true, powerPreference: lowPower ? "default" : "high-performance" });
  if (!gl) throw new Error("当前设备无法渲染街头视角");
  const state = createBuildingGlState(BUILDING_FRAG.replace("// STREET_MATERIAL", STREET_MATERIAL), "street");
  let ground: WebGLProgram | null = null;
  try {
    if (!state.ensurePrograms(gl) || !state.buildingProgram) throw new Error("当前设备无法渲染街头视角");
    ground = linkProgram(gl, VIEW_RAY, groundFragment);
    if (!ground) throw new Error("当前设备无法绘制街道路面");
    await yieldSetup(signal);
    if (gl.isContextLost() || !state.uploadChunkIfNeeded(gl, scene.chunk)) throw new Error("街区模型加载失败，请返回地图重试");
    await yieldSetup(signal);
    if (gl.isContextLost()) throw new Error("图形资源已释放，返回地图后可重试");
    return streetRenderer(gl, state, ground, map, canvas, scene, redraw, lowPower);
  } catch (error) {
    if (gl.isContextLost()) state.resetLostContext(null);
    else {
      state.disposeGlResources();
      if (ground) gl.deleteProgram(ground);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    throw error;
  }
}

function streetRenderer(gl: WebGL2RenderingContext, state: ReturnType<typeof createBuildingGlState>, ground: WebGLProgram,
  map: MapLibreMap, canvas: HTMLCanvasElement, scene: StreetScene, redraw: () => void, lowPower: boolean) {
  const { chunk, target, stand } = scene;
  const origin = streetPose(target, stand, 1);
  const building = state.buildingProgram!;
  const tangent = streetTangent(stand);
  const uniform = (name: string) => gl.getUniformLocation(ground, "u_" + name);
  const at = { angles: uniform("angles"), fov: uniform("fov"), eye: uniform("eye"), stand: uniform("stand"), path: uniform("path"),
    tint: uniform("tint"), fog: uniform("fog"), near: uniform("near"), far: uniform("far") };
  const filter = pavingFilter(gl, lowPower);
  const near = upload(gl, scene.near, filter), far = upload(gl, scene.far, filter);
  const probe = streetReflections(gl, building, origin, redraw, lowPower);
  state.atmosphere = createCityAtmosphere(gl, map, building, () => {
    state.sunMap?.releaseChunk();
    probe.invalidate();
    redraw();
  });
  const sunMap = state.ensureSunMap(gl, { east: origin.east, north: origin.north, branches: state.atmosphere?.branches });
  const lights = streetLights(gl, state.emptyVao, scene.street, chunk, building);

  const drawView = (pose: StreetPose, mode: BuildingLayerVisualMode, heightScale: number, faceSize?: number) => {
    const width = faceSize ?? canvas.width, height = faceSize ?? canvas.height;
    const aspect = width / height;
    const matrix = streetProjection(pose, aspect, chunk.mercPerMeter);
    const preset = ARCHITECTURAL_LIGHT_PRESETS[mode];
    const sun = sunDirectionENU(preset.sunAzimuthDeg, preset.sunElevationDeg);
    const eye: [number, number, number] = [pose.east, pose.north, pose.altitude];
    const pitch = pose.pitch * DEG_TO_RAD, bearing = pose.bearing * DEG_TO_RAD;
    const half = Math.tan(pose.fov * DEG_TO_RAD / 2);
    gl.viewport(0, 0, width, height);
    gl.depthMask(true);
    gl.clearColor(...preset.fogColor, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!faceSize && heightScale === 1) sunMap?.prepare(chunk, mode, sun, heightScale, state.solidVao);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(ground);
    gl.bindVertexArray(state.emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, far);
    gl.uniform1i(at.far, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, near);
    gl.uniform1i(at.near, 1);
    gl.uniform3f(at.eye, ...eye);
    gl.uniform2f(at.path, ...tangent);
    gl.uniform2f(at.stand, origin.east, origin.north);
    gl.uniform4f(at.angles, Math.sin(pitch), Math.cos(pitch), Math.sin(bearing), Math.cos(bearing));
    gl.uniform2f(at.fov, half * aspect, half);
    gl.uniform3f(at.fog, ...preset.fogColor);
    if (mode === "dark") gl.uniform3f(at.tint, .152, .20, .32);
    else gl.uniform3f(at.tint, 1, .995, .974);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (sunMap) sunMap.drawGround(chunk, matrix, sun, preset.shadowColor, preset.dirShadowAlpha,
      sunMap.strength(chunk, mode, heightScale), state.emptyVao);
    lights?.draw(matrix, half, aspect, preset.nightEmissive, false);
    if (!faceSize && chunk.waterVertices && state.solidVao) {
      state.water ??= createCityWater(gl, true);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      state.water.draw({ chunk, vertices: chunk.waterVertices, mvp: matrix, camera: eye, solidVao: state.solidVao,
        mode, heightScale, width, height, moving: pose.altitude > 4 });
    }
    state.atmosphere?.draw(mode, state.emptyVao, { ...pose, aspect });
    renderFacades(gl, state, chunk, matrix, eye, mode, sun, heightScale, -1, false);
    lights?.draw(matrix, half, aspect, preset.nightEmissive, true);
  };
  const draw = (pose: StreetPose, mode: BuildingLayerVisualMode, heightScale: number) => {
    if (gl.isContextLost()) return;
    probe.update(mode, pose, (view, size) => drawView(view, mode, 1, size));
    drawView(pose, mode, heightScale);
  };
  const dispose = () => {
    if (gl.isContextLost()) { state.resetLostContext(null); return; }
    lights?.dispose();
    probe.dispose();
    state.disposeGlResources();
    gl.deleteTexture(near);
    gl.deleteTexture(far);
    gl.deleteProgram(ground);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  return { draw, dispose };
}
