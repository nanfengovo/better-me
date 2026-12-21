import { STREET_EDGE } from "./street-edge";
import type { ArchitecturalChunkData, BuildingLayerVisualMode } from "./mercator-camera-math";

export const BUILDING_SUN_GLSL = /* glsl */ `
uniform highp sampler2D u_sun_depth;
uniform mat4 u_enu_to_sun;
uniform vec3 u_sun_filter; // strength, metres per texel, depth per metre

uniform vec3 u_focus; // local cascade centre UV, scale (zero on the aerial map)

float sunSample(vec3 c, float slope, float metres, int row) {
  if (any(lessThanEqual(c, vec3(0.0))) || any(greaterThanEqual(c, vec3(1.0)))) return 1.0;
  int size = textureSize(u_sun_depth, 0).x;
  vec2 px = c.xy * float(size) - 0.5;
  ivec2 base = clamp(ivec2(floor(px)), ivec2(0), ivec2(size - 2));
  vec2 blend = clamp(px - vec2(base), 0.0, 1.0);
  base.y += row * size;
  float ref = c.z - u_sun_filter.z * (0.06 + min(3.0, metres) * (0.14 + 0.45 * slope));
  float a = step(ref, texelFetch(u_sun_depth, base, 0).r);
  float b = step(ref, texelFetch(u_sun_depth, base + ivec2(1,0), 0).r);
  float d = step(ref, texelFetch(u_sun_depth, base + ivec2(0,1), 0).r);
  float e = step(ref, texelFetch(u_sun_depth, base + ivec2(1,1), 0).r);
  return mix(mix(a, b, blend.x), mix(d, e, blend.x), blend.y);
}
vec3 sunCoord(vec3 position, vec3 normal, float slope, float metres) {
  vec3 receiver = position + normal * (min(1.8, metres) * (0.12 + 0.26 * slope));
  return (u_enu_to_sun * vec4(receiver, 1.0)).xyz * 0.5 + 0.5;
}
float sunVisibility(vec3 positionMeters, vec3 normalENU) {
  if (u_sun_filter.x <= 0.0) return 1.0;
  float slope = 1.0 - clamp(dot(normalENU, u_sun_dir), 0.0, 1.0);
  vec3 c = sunCoord(positionMeters, normalENU, slope, u_sun_filter.y);
  float result = sunSample(c, slope, u_sun_filter.y, 0);
  if (u_focus.z > 1.) {
    float stepM = u_sun_filter.y / u_focus.z;
    vec3 local = sunCoord(positionMeters, normalENU, slope, stepM);
    local.xy = (local.xy - u_focus.xy) * u_focus.z;
    float edge = max(abs(local.x), abs(local.y));
    if (edge < .5) {
      // A four-tap tent for the near field only. The broad city cascade
      // keeps the cheaper single bilinear depth comparison.
      local.xy += .5;
      vec3 h = vec3(vec2(.62 / float(textureSize(u_sun_depth, 0).x)), 0.);
      float close = sunSample(local+h, slope, stepM, 1) + sunSample(local-h, slope, stepM, 1)
                  + sunSample(local+vec3(h.x,-h.y,0.), slope, stepM, 1)
                  + sunSample(local+vec3(-h.x,h.y,0.), slope, stepM, 1);
      result = mix(.25*close, result, smoothstep(.36,.5,edge));
    }
  }
  return mix(1., result, u_sun_filter.x);
}`;

const DEPTH_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec3 a_position;
layout(location=2) in vec4 a_meta;
layout(location=3) in vec4 a_style;
out vec3 leaf;
uniform mat4 u_enu_to_sun;
uniform vec2 u_model_scale;
void main() {
  leaf = vec3(a_meta.x, a_style.w, a_meta.y);
  vec3 enu = vec3(a_position.x * u_model_scale.x, -a_position.y * u_model_scale.x, a_position.z * u_model_scale.y);
  gl_Position = u_enu_to_sun * vec4(enu, 1.0);
}`;

const DEPTH_FRAG = /* glsl */ `#version 300 es
precision highp float;
void main() {}`;

const LEAF_DEPTH_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_leaves;
uniform float u_coverage;
in vec3 leaf;
void main() {
  if (leaf.z > 8.5 && (u_coverage < .5 || texture(u_leaves, leaf.xy).a < .48)) discard;
}`;

const GROUND_VERT = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_ground_bounds;
uniform float u_merc_per_m;
uniform mat4 u_local_mvp;
out vec2 v_ground;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  v_ground = mix(u_ground_bounds.xy, u_ground_bounds.zw, corner);
  gl_Position = u_local_mvp * vec4(v_ground * vec2(u_merc_per_m, -u_merc_per_m), 0.0, 1.0);
}`;
const groundFragment = (street: boolean) => /* glsl */ `#version 300 es
precision highp float;
in vec2 v_ground;
uniform vec3 u_sun_dir;
uniform vec4 u_ground_ink;
out vec4 fragColor;
${BUILDING_SUN_GLSL}
${street ? STREET_EDGE : ""}
void main() {
  float alpha = (1.0 - sunVisibility(vec3(v_ground, 0.0), vec3(0.0,0.0,1.0))) * u_ground_ink.a;
  ${street ? "alpha *= 1.0 - streetEdge(v_ground);" : ""}
  fragColor = vec4(u_ground_ink.rgb * alpha, alpha);
}`;

const MAP_SIZE = 1024;
type Axis = readonly [number, number, number];
type Bounds = { west: number; south: number; east: number; north: number; height: number };

export function sunCasterBounds(chunk: ArchitecturalChunkData): Bounds | null {
  const vertices = chunk.solidVertices;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity, height = 0;
  const toMeters = 1 / chunk.mercPerMeter;
  for (let i = 0; i < vertices.length; i += 14) {
    const x = vertices[i]! * toMeters, y = -vertices[i + 1]! * toMeters;
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
    height = Math.max(height, vertices[i + 2]!);
  }
  return Number.isFinite(west + south + east + north + height) && height > 0 ? { west, south, east, north, height } : null;
}

/** A camera-independent orthographic projection of metric East-North-Up positions into light clip space. */
export function fitBuildingSun(
  bounds: Bounds, sun: Axis, heightScale: number, anchorEast = 0, anchorNorth = 0,
) {
  const [sx, sy, sz] = sun;
  const horizontal = Math.hypot(sx, sy);
  const right: Axis = horizontal > 1e-7 ? [sy / horizontal, -sx / horizontal, 0] : [1, 0, 0];
  const up: Axis = [sz * right[1], -sz * right[0], sy * right[0] - sx * right[1]];
  const depth: Axis = [-sx, -sy, -sz];
  const top = bounds.height * heightScale;
  const offsetX = -sx * top / sz, offsetY = -sy * top / sz;
  const ground = [
    bounds.west + Math.min(0, offsetX), bounds.south + Math.min(0, offsetY),
    bounds.east + Math.max(0, offsetX), bounds.north + Math.max(0, offsetY),
  ] as const;
  const cx = (bounds.west + bounds.east) / 2, cy = (bounds.south + bounds.north) / 2;
  const hx = (bounds.east - bounds.west) / 2, hy = (bounds.north - bounds.south) / 2;
  const center = (axis: Axis) => axis[0] * cx + axis[1] * cy + axis[2] * top / 2;
  const radius = (axis: Axis) => Math.abs(axis[0]) * hx + Math.abs(axis[1]) * hy + Math.abs(axis[2]) * top / 2;
  const span = Math.max(16, 2 * radius(right), 2 * radius(up)) * MAP_SIZE / (MAP_SIZE - 8);
  const texelMeters = span / MAP_SIZE;
  const near = center(depth) - radius(depth) - 4 * texelMeters;
  // Include the ground at the far end of every sun ray, even for elevated building parts.
  const far = center(depth) + radius(depth) + top / sz + 4 * texelMeters;
  const depthPerMeter = 1 / (far - near);
  const matrix = new Float32Array(16);
  const row = (i: number, axis: Axis, scale: number, mid: number) => {
    matrix[i] = axis[0] * scale;
    matrix[4 + i] = axis[1] * scale;
    matrix[8 + i] = axis[2] * scale;
    matrix[12 + i] = -mid * scale;
  };
  const snap = (axis: Axis) => {
    const phase = axis[0] * anchorEast + axis[1] * anchorNorth;
    return Math.round((center(axis) + phase) / texelMeters) * texelMeters - phase;
  };
  row(0, right, 2 / span, snap(right));
  row(1, up, 2 / span, snap(up));
  row(2, depth, 2 * depthPerMeter, (near + far) / 2);
  matrix[15] = 1;
  return { matrix, ground, texelMeters, depthPerMeter };
}

type LinkProgram = (gl: WebGL2RenderingContext, vertex: string, fragment: string) => WebGLProgram | null;

type Focus = { east: number; north: number; branches?: {
  bind: (uniforms: { sampler: WebGLUniformLocation | null; available: WebGLUniformLocation | null }) => void;
  unbind: () => void;
} };

/** Preserve the entire sun-ray depth interval (even for distant towers)
 * but dedicate a second square in the same texture to the nearest 96 m. */
export function streetShadowCrop(projection: ReturnType<typeof fitBuildingSun>, focus: Focus) {
  const m = projection.matrix;
  const crop = m.slice();
  const scale = Math.max(1, MAP_SIZE * projection.texelMeters / 96);
  const center = (i: number) => m[i]! * focus.east + m[i + 4]! * focus.north + m[8 + i]! * 4 + m[i + 12]!;
  const x = center(0), y = center(1);
  for (let i = 0; i < 16; i += 4) {
    crop[i] = scale * (m[i]! - (i === 12 ? x : 0));
    crop[i + 1] = scale * (m[i + 1]! - (i === 12 ? y : 0));
  }
  return { matrix: crop, u: .5 + x * .5, v: .5 + y * .5, scale };
}

export function createBuildingSunMap(gl: WebGL2RenderingContext, buildingProgram: WebGLProgram, link: LinkProgram, focus?: Focus) {
  // Depth-only draw/read targets and immutable depth textures are part of WebGL2.
  if (typeof gl.drawBuffers !== "function" || typeof gl.readBuffer !== "function" || typeof gl.texStorage2D !== "function") return null;
  const depthProgram = link(gl, DEPTH_VERT, focus?.branches ? LEAF_DEPTH_FRAG : DEPTH_FRAG);
  const groundProgram = link(gl, GROUND_VERT, groundFragment(!!focus));
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  const dispose = () => {
    if (depthProgram) gl.deleteProgram(depthProgram);
    if (groundProgram) gl.deleteProgram(groundProgram);
    if (texture) gl.deleteTexture(texture);
    if (framebuffer) gl.deleteFramebuffer(framebuffer);
  };
  if (!depthProgram || !groundProgram || !texture || !framebuffer) {
    dispose();
    return null;
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, MAP_SIZE, focus ? MAP_SIZE * 2 : MAP_SIZE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const previousDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousDraw);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
  if (!complete) {
    dispose();
    return null;
  }

  const receiver = (program: WebGLProgram) => ({
    depth: gl.getUniformLocation(program, "u_sun_depth"),
    matrix: gl.getUniformLocation(program, "u_enu_to_sun"),
    filter: gl.getUniformLocation(program, "u_sun_filter"),
    focus: gl.getUniformLocation(program, "u_focus"),
  });
  const facade = receiver(buildingProgram), ground = receiver(groundProgram);
  const depthMatrix = gl.getUniformLocation(depthProgram, "u_enu_to_sun");
  const depthScale = gl.getUniformLocation(depthProgram, "u_model_scale");
  const leaves = { sampler: gl.getUniformLocation(depthProgram, "u_leaves"),
    available: gl.getUniformLocation(depthProgram, "u_coverage") };
  let crop: ReturnType<typeof streetShadowCrop> | undefined;
  const groundBounds = gl.getUniformLocation(groundProgram, "u_ground_bounds");
  const groundMvp = gl.getUniformLocation(groundProgram, "u_local_mvp");
  const groundMerc = gl.getUniformLocation(groundProgram, "u_merc_per_m");
  const groundSun = gl.getUniformLocation(groundProgram, "u_sun_dir");
  const groundInk = gl.getUniformLocation(groundProgram, "u_ground_ink");

  let casterChunk: ArchitecturalChunkData | null = null;
  let bounds: Bounds | null = null;
  let bakedMode: BuildingLayerVisualMode | null = null;
  let bakedScale = 0;
  let projection: ReturnType<typeof fitBuildingSun> | null = null;

  function prepare(chunk: ArchitecturalChunkData, mode: BuildingLayerVisualMode, sun: Axis, heightScale: number, vao: WebGLVertexArrayObject | null) {
    if (!vao || sun[2] <= 0.01) return;
    if (chunk !== casterChunk) {
      casterChunk = chunk;
      bounds = sunCasterBounds(chunk);
      projection = null;
    }
    if (!bounds || (projection && mode === bakedMode && Math.abs(heightScale - bakedScale) < 0.0002)) return;
    // Snap in the map's horizontal coordinate frame so a re-centred chunk retains the texel phase.
    const next = fitBuildingSun(bounds, sun, heightScale, chunk.originX / chunk.mercPerMeter, -chunk.originY / chunk.mercPerMeter);
    const near = focus && streetShadowCrop(next, focus);
    // Discard old sampling metadata before clearing the texture. A failed
    // tree mask or second pass must leave a retryable, unlit chunk.
    projection = null;
    crop = undefined;
    // Only new geometry / lighting reaches these state reads. Panning samples the existing texture.
    const previousTarget = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    try {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, MAP_SIZE, MAP_SIZE);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.STENCIL_TEST);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.depthFunc(gl.LEQUAL);
      gl.depthRange(0, 1);
      gl.clearDepth(1);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(depthProgram);
      gl.uniformMatrix4fv(depthMatrix, false, next.matrix);
      gl.uniform2f(depthScale, 1 / chunk.mercPerMeter, heightScale);
      gl.bindVertexArray(vao);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.0, 1.0);
      try {
        focus?.branches?.bind(leaves);
        gl.drawArrays(gl.TRIANGLES, 0, chunk.solidVertexCount);
        if (near && near.scale > 1) {
          gl.viewport(0, MAP_SIZE, MAP_SIZE, MAP_SIZE);
          gl.uniformMatrix4fv(depthMatrix, false, near.matrix);
          gl.drawArrays(gl.TRIANGLES, 0, chunk.solidVertexCount);
        }
      } finally {
        focus?.branches?.unbind();
      }
    } finally {
      gl.polygonOffset(0, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousTarget);
      gl.viewport(previousViewport[0]!, previousViewport[1]!, previousViewport[2]!, previousViewport[3]!);
    }
    projection = next;
    crop = near;
    bakedMode = mode;
    bakedScale = heightScale;
  }

  function strength(chunk: ArchitecturalChunkData, mode: BuildingLayerVisualMode, heightScale: number): number {
    if (!projection || !bounds || casterChunk !== chunk || bakedMode !== mode) return 0;
    const heightError = Math.abs(heightScale - bakedScale) * bounds.height;
    return Math.max(0, 1 - heightError / Math.max(1, 3 * projection.texelMeters));
  }
  function bind(uniforms: ReturnType<typeof receiver>, amount: number) {
    if (!projection) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(uniforms.depth, 0);
    gl.uniformMatrix4fv(uniforms.matrix, false, projection.matrix);
    gl.uniform3f(uniforms.filter, amount, projection.texelMeters, projection.depthPerMeter);
    gl.uniform3f(uniforms.focus, crop?.u ?? 0, crop?.v ?? 0, crop?.scale ?? 0);
  }
  function drawGround(
    chunk: ArchitecturalChunkData, localMvp: Float32Array, sun: Axis, color: Axis, opacity: number, amount: number,
    emptyVao: WebGLVertexArrayObject | null,
  ) {
    if (!projection || !emptyVao || opacity <= 0 || amount <= 0) return;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(groundProgram);
    bind(ground, amount);
    gl.uniform3f(groundSun, sun[0], sun[1], sun[2]);
    gl.uniform4f(groundInk, color[0], color[1], color[2], opacity);
    gl.uniform4f(groundBounds, ...projection.ground);
    gl.uniformMatrix4fv(groundMvp, false, localMvp);
    gl.uniform1f(groundMerc, chunk.mercPerMeter);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  const releaseChunk = () => {
    casterChunk = null;
    bounds = null;
    projection = null;
  };
  return { prepare, strength, drawGround, bindFacade: (amount: number) => bind(facade, amount), releaseChunk, dispose };
}
