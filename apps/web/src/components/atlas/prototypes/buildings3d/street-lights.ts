import { linkProgram } from "./building-shaders";
import { lngLatToMercatorXY, mercatorUnitsPerMeterAtLat, type ArchitecturalChunkData } from "./mercator-camera-math";
import type { StreetProp } from "./street-planting";

export const MAX_LIGHTS = 16;
// Match the diffuser inside scripts/atlas-blender/plants.py. Place its small
// bloom just below the cover so the pole and overhanging branches occlude it.
export function diffuserCenters(street: StreetProp[], chunk: Pick<ArchitecturalChunkData, "originX" | "originY">) {
  const points: number[] = [];
  for (const item of street) {
    if (item.model !== "StreetLamp") continue;
    const [x, y] = lngLatToMercatorXY(item.longitude, item.latitude);
    const offset = 1.7 * item.scale * mercatorUnitsPerMeterAtLat(item.latitude);
    const east = x - chunk.originX;
    points.push(east - Math.round(east) + Math.cos(item.angle) * offset,
      y - chunk.originY - Math.sin(item.angle) * offset, 7.105 * item.scale);
    if (points.length >= MAX_LIGHTS * 3) break;
  }
  return new Float32Array(points);
}

const vertex = /* glsl */ `#version 300 es
uniform mat4 u_view;
uniform vec3 u_lights[${MAX_LIGHTS}];
uniform vec3 u_lens;
uniform bool u_halo;
out vec2 v_uv;
void main() {
  v_uv=vec2((gl_VertexID & 1)==0?-1.:1.,gl_VertexID<2?-1.:1.);
  vec3 pos=u_lights[gl_InstanceID];
  if (u_halo) {
    vec4 clip=u_view*vec4(pos,1.);
    clip.xy+=u_lens.xy*v_uv*1.58;
    gl_Position=clip;
  } else {
    gl_Position=u_view*vec4(pos.xy+v_uv*pos.z*1.48*u_lens.z,.02,1.);
  }
}`;
const fragment = /* glsl */ `#version 300 es
precision highp float;
uniform bool u_halo;
uniform float u_strength;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  float radius=length(v_uv);
  float gain=u_halo?(.25*exp(-radius*3.7)+1.42*exp(-radius*16.5)):.365*exp(-radius*radius*3.);
  fragColor=vec4(gain*u_strength*(1.-smoothstep(.62,1.,radius))*vec3(1.,.783,.495),0.);
}`;

/** Two instanced draws, at most 16 lamps. The pools are drawn before water
 * and buildings. Bloom is depth-tested against the completed scene. */
export function streetLights(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject | null, street: StreetProp[], chunk: ArchitecturalChunkData, facade: WebGLProgram) {
  const points = diffuserCenters(street, chunk);
  const program = points.length && vao ? linkProgram(gl, vertex, fragment) : null;
  if (!program) return;
  const uniform = (key: string) => gl.getUniformLocation(program, "u_" + key);
  const at = { lights: uniform("lights[0]"), view: uniform("view"), lens: uniform("lens"), halo: uniform("halo"), strength: uniform("strength") };
  // Reuse the same physical luminaires for the curb, canopy and lamp halos.
  // v_world_pos_m uses local east/north metres; the view matrix uses Mercator XY.
  const metres = points.map((v, i) => i % 3 === 2 ? v : (i % 3 === 1 ? -v : v) / chunk.mercPerMeter);
  gl.useProgram(facade);
  gl.uniform3fv(gl.getUniformLocation(facade, "u_diode[0]"), metres);
  gl.uniform1i(gl.getUniformLocation(facade, "u_diode_count"), points.length / 3);
  gl.useProgram(program);
  gl.uniform3fv(at.lights, points);
  function draw(matrix: Float32Array, half: number, aspect: number, strength: number, halo: boolean) {
    if (!program || !strength) return;
    gl.useProgram(program);
    if (halo) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniformMatrix4fv(at.view, false, matrix);
    gl.uniform3f(at.lens, 1 / (half * aspect), 1 / half, chunk.mercPerMeter);
    gl.uniform1i(at.halo, halo ? 1 : 0);
    gl.uniform1f(at.strength, strength);
    gl.bindVertexArray(vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, points.length / 3);
    gl.bindVertexArray(null);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  return { draw, dispose() { gl.deleteProgram(program); } };
}
