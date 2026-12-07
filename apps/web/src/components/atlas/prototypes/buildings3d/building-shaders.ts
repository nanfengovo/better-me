export const SHADOW_CASTER_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_shadow_pos;
uniform mat4 u_local_mvp;
uniform vec2 u_shadow_proj_per_m;
uniform float u_height_scale;
void main() {
  float h = a_shadow_pos.z * u_height_scale;
  vec2 shifted = a_shadow_pos.xy + u_shadow_proj_per_m * h;
  gl_Position = u_local_mvp * vec4(shifted, 0.0, 1.0);
}`;

export const SHADOW_CASTER_FRAG = /* glsl */ `#version 300 es
precision mediump float;
out vec4 fragColor;
void main() {
  fragColor = vec4(1.0, 0.0, 0.0, 1.0);
}`;

export const CONTACT_AO_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_ao_pos;
uniform mat4 u_local_mvp;
out float v_ao_t;
void main() {
  v_ao_t = a_ao_pos.z;
  gl_Position = u_local_mvp * vec4(a_ao_pos.xy, 0.0, 1.0);
}`;

export const CONTACT_AO_FRAG = /* glsl */ `#version 300 es
precision mediump float;
in float v_ao_t;
out vec4 fragColor;
void main() {
  float falloff = pow(clamp(1.0 - v_ao_t, 0.0, 1.0), 2.15);
  fragColor = vec4(0.0, falloff, 0.0, 1.0);
}`;

export const SHADOW_COMPOSITE_VERT = /* glsl */ `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}`;

export const SHADOW_COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_shadow_tex;
uniform vec2 u_texel_size;
uniform vec3 u_shadow_color;
uniform float u_dir_shadow_alpha;
uniform float u_ao_alpha;
uniform float u_fade_opacity;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  vec2 center = texture(u_shadow_tex, v_uv).rg;
  vec2 k = u_texel_size * 1.15;
  float dirShadow = center.r * 0.36
    + (texture(u_shadow_tex, v_uv + vec2( k.x,  k.y)).r
     + texture(u_shadow_tex, v_uv + vec2(-k.x,  k.y)).r
     + texture(u_shadow_tex, v_uv + vec2( k.x, -k.y)).r
     + texture(u_shadow_tex, v_uv + vec2(-k.x, -k.y)).r) * 0.16;
  float ao = center.g;
  float occ = 1.0 - (1.0 - clamp(dirShadow, 0.0, 1.0) * u_dir_shadow_alpha) * (1.0 - ao * u_ao_alpha);
  occ *= u_fade_opacity;
  if (occ < 0.004) discard;
  fragColor = vec4(u_shadow_color * occ, occ);
}`;

export const BUILDING_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec4 a_meta;
layout(location = 3) in vec4 a_style;

uniform mat4 u_local_mvp;
uniform float u_height_scale;
uniform float u_inv_merc_per_meter;

out vec3 v_world_pos_m;
out vec3 v_normal_enu;
out float v_wall_u;
out float v_surface_role;
out float v_z_above_base;
out float v_building_height;
out float v_seed;
out vec3 v_custom_tint;

void main() {
  float scaledZ = mix(a_meta.z, a_pos.z, u_height_scale);
  gl_Position = u_local_mvp * vec4(a_pos.xy, scaledZ, 1.0);
  v_world_pos_m = vec3(a_pos.x * u_inv_merc_per_meter, -a_pos.y * u_inv_merc_per_meter, scaledZ);
  v_normal_enu = a_normal;
  v_wall_u = a_meta.x;
  v_surface_role = a_meta.y;
  v_z_above_base = max(0.0, scaledZ - a_meta.z);
  v_building_height = max(1.0, a_meta.w - a_meta.z);
  v_seed = a_style.x;
  v_custom_tint = a_style.yzw;
}`;

export const BUILDING_FRAG = /* glsl */ `#version 300 es
precision highp float;

uniform vec3 u_camera_pos_m;
uniform vec3 u_sun_dir;
uniform vec3 u_sun_color;
uniform float u_sun_intensity;
uniform vec3 u_sky_zenith;
uniform vec3 u_sky_horizon;
uniform vec3 u_ground_bounce;
uniform vec3 u_fog_color;
uniform float u_night_emissive;
uniform float u_glass_boost;
uniform float u_opacity;
uniform float u_is_street_mode;
uniform float u_motion_lod;

in vec3 v_world_pos_m;
in vec3 v_normal_enu;
in float v_wall_u;
in float v_surface_role;
in float v_z_above_base;
in float v_building_height;
in float v_seed;
in vec3 v_custom_tint;

out vec4 fragColor;

float hash1(float n) {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
}

float hash2(vec2 p, float s) {
  return fract(sin(dot(p, vec2(127.1, 311.7)) + s * 74.7) * 43758.5453123);
}

vec3 sampleEnvironment(vec3 R) {
  float elev = R.z;
  vec3 upperSky = mix(u_sky_horizon, u_sky_zenith, pow(clamp(elev * 1.4, 0.0, 1.0), 0.72));
  vec3 streetDark = u_ground_bounce * mix(0.45, 0.85, clamp(1.0 + elev * 1.5, 0.0, 1.0));
  float horizonMask = smoothstep(-0.07, 0.14, elev);
  vec3 env = mix(streetDark, upperSky, horizonMask);
  float rimBand = exp(-abs(elev - 0.03) * 14.0) * 0.28 * u_glass_boost;
  return env + u_sky_horizon * rimBand;
}

void main() {
  vec3 N = normalize(v_normal_enu);
  vec3 toCam = u_camera_pos_m - v_world_pos_m;
  float camDist = max(1.0, length(toCam));
  vec3 V = toCam / camDist;
  vec3 H = normalize(u_sun_dir + V);

  float ndl = max(dot(N, u_sun_dir), 0.0);
  float halfLambert = dot(N, u_sun_dir) * 0.5 + 0.5;
  float ndv = max(dot(N, V), 0.001);
  float skyFill = clamp(0.45 + 0.55 * N.z, 0.0, 1.0);
  float groundBounce = clamp(-N.z * 0.3 + (1.0 - abs(N.z)) * 0.32, 0.0, 1.0);

  float baseAo = mix(mix(0.62, 0.80, u_is_street_mode), 1.0, smoothstep(0.0, 5.2, v_z_above_base));
  float eavesAo = mix(mix(0.76, 0.86, u_is_street_mode), 1.0, smoothstep(0.0, 1.35, max(0.0, v_building_height - v_z_above_base)));
  float towerFactor = smoothstep(18.0, 52.0, v_building_height);
  float archetype = hash1(v_seed * 11.3);
  float glassStyle = clamp(mix(0.26, 0.88, archetype) + towerFactor * 0.28, 0.24, 0.96);

  vec3 streetWallPalette = mix(vec3(0.68, 0.64, 0.58), vec3(0.45, 0.53, 0.64), hash1(v_seed * 5.7));
  vec3 darkWallPalette = mix(vec3(0.036, 0.072, 0.138), vec3(0.072, 0.132, 0.232), hash1(v_seed * 5.7));
  vec3 stoneBase = mix(darkWallPalette, streetWallPalette, u_is_street_mode);
  if (v_custom_tint.r >= 0.0) {
    vec3 linearTint = pow(clamp(v_custom_tint, 0.0, 1.0), vec3(2.2));
    stoneBase = mix(stoneBase, linearTint, u_is_street_mode > 0.5 ? 0.36 : 0.24);
  }

  vec3 glassAlbedo = mix(vec3(0.015, 0.048, 0.105), vec3(0.085, 0.185, 0.320), u_is_street_mode);
  vec3 litColor;
  bool fastPath = u_motion_lod > 0.5 || camDist > 1100.0;

  if (v_surface_role < 0.25) {
    if (fastPath) {
      float windowMix = clamp(glassStyle * 0.68, 0.22, 0.72);
      vec3 R = reflect(-V, N);
      vec3 envRefl = sampleEnvironment(R);
      float fresnel = mix(0.14, 0.86, pow(1.0 - ndv, 3.0));
      float sunSpec = pow(max(dot(N, H), 0.0), 42.0) * 0.65 * u_glass_boost * windowMix * smoothstep(0.0, 0.14, u_sun_dir.z);
      vec3 surfaceBase = mix(stoneBase, glassAlbedo, windowMix);
      vec3 diffuseLight = u_sun_color * (ndl * u_sun_intensity * 0.80 + halfLambert * 0.16)
                        + u_sky_horizon * (skyFill * 0.46)
                        + u_ground_bounce * (groundBounce * 0.26);
      float reflWeight = fresnel * windowMix;
      litColor = surfaceBase * diffuseLight * (1.0 - 0.42 * reflWeight)
               + envRefl * reflWeight * (0.82 + 0.24 * u_glass_boost)
               + u_sun_color * sunSpec;
      if (u_night_emissive > 0.01) {
        float warmGlow = smoothstep(0.55, 0.92, archetype) * step(5.8, v_building_height) * 0.22;
        litColor += vec3(1.0, 0.78, 0.44) * warmGlow * u_night_emissive;
      }
      litColor *= baseAo * eavesAo;
    } else {
      float floorH = mix(3.45, 4.10, hash1(v_seed * 19.7));
      float bayW = mix(2.45, 3.30, hash1(v_seed * 23.1));
      float podiumH = clamp(floorH * 1.42, 4.0, 5.8);
      float inPodium = (1.0 - smoothstep(podiumH - 0.25, podiumH + 0.25, v_z_above_base)) * step(5.2, v_building_height);

      vec2 uv = vec2(v_wall_u / bayW, max(0.0, v_z_above_base) / floorH);
      vec2 fw = max(fwidth(uv), vec2(0.0015));

      float mullionHalf = mix(0.16, 0.085, glassStyle);
      float spandrelHalf = mix(0.24, 0.16, glassStyle);
      spandrelHalf = mix(spandrelHalf, 0.095, inPodium);

      vec2 cellFrac = fract(uv);
      vec2 cellId = floor(uv);

      float winU = smoothstep(mullionHalf - fw.x, mullionHalf + fw.x, cellFrac.x)
                 * (1.0 - smoothstep(1.0 - mullionHalf - fw.x, 1.0 - mullionHalf + fw.x, cellFrac.x));
      float winV = smoothstep(spandrelHalf - fw.y, spandrelHalf + fw.y, cellFrac.y)
                 * (1.0 - smoothstep(1.0 - spandrelHalf - fw.y, 1.0 - spandrelHalf + fw.y, cellFrac.y));

      float detailFadeX = 1.0 - smoothstep(0.32, 0.78, fw.x);
      float detailFadeY = 1.0 - smoothstep(0.40, 0.90, fw.y);
      float detailFade = detailFadeX * detailFadeY;

      float filteredU = mix(max(0.28, 1.0 - 2.0 * mullionHalf), winU, detailFadeX);
      float filteredV = mix(max(0.28, 1.0 - 2.0 * spandrelHalf), winV, detailFadeY);
      float windowMask = clamp(filteredU * filteredV, 0.0, 1.0);

      float headShadow = mix(1.0, mix(0.70, 1.0, smoothstep(0.10, 0.42, 1.0 - spandrelHalf - cellFrac.y)), winV * detailFadeY);

      float paneHash = hash2(cellId, v_seed);
      vec3 tangentENU = normalize(cross(vec3(0.0, 0.0, 1.0), N) + vec3(1e-4, 0.0, 0.0));
      vec3 paneTilt = (tangentENU * ((paneHash - 0.5) * 0.068) + vec3(0.0, 0.0, (fract(paneHash * 7.3) - 0.5) * 0.048)) * detailFadeY * windowMask;
      vec3 surfN = normalize(N + paneTilt);

      vec3 R = reflect(-V, surfN);
      vec3 envRefl = sampleEnvironment(R);
      float fresnel = mix(0.12, 0.96, pow(1.0 - max(dot(surfN, V), 0.0), 3.2));
      float specPow = mix(18.0, 92.0, windowMask * mix(0.45, 1.0, glassStyle));
      float sunSpec = pow(max(dot(surfN, H), 0.0), specPow) * mix(0.10, 1.38 * u_glass_boost, windowMask) * smoothstep(0.0, 0.14, u_sun_dir.z);

      vec3 frameColor = mix(stoneBase, stoneBase * 0.74, inPodium);
      float interiorDepth = mix(0.76, 1.26, fract(paneHash * 5.3) * 0.52 + (1.0 - cellFrac.y) * 0.48);
      vec3 surfaceBase = mix(frameColor, glassAlbedo * mix(1.0, interiorDepth, detailFade) * headShadow, windowMask);

      vec3 diffuseLight = u_sun_color * (ndl * u_sun_intensity * 0.80 + halfLambert * 0.16)
                        + u_sky_horizon * (skyFill * 0.46)
                        + u_ground_bounce * (groundBounce * 0.26);

      float reflWeight = fresnel * mix(0.07, 0.94, windowMask * mix(0.58, 1.0, glassStyle));
      litColor = surfaceBase * diffuseLight * (1.0 - 0.48 * reflWeight)
               + envRefl * reflWeight * (0.88 + 0.30 * u_glass_boost)
               + u_sun_color * sunSpec;

      if (u_night_emissive > 0.01 && detailFade > 0.02) {
        vec2 suiteId = vec2(floor(cellId.x / 2.2), cellId.y);
        float suiteRand = hash2(suiteId, v_seed * 17.9);
        float paneDim = 0.72 + 0.28 * paneHash;
        float multiStoryGate = step(5.8, v_building_height);
        float officeLit = smoothstep(0.68, 0.80, suiteRand) * multiStoryGate;
        float lobbyLit = smoothstep(0.42, 0.58, suiteRand) * inPodium * multiStoryGate;
        float roomGlow = max(officeLit, lobbyLit) * windowMask * mix(0.45, 1.0, detailFadeY) * mix(0.65, paneDim, detailFadeX);
        float ceilingShade = mix(0.62, 1.15, smoothstep(0.14, 0.86, cellFrac.y));
        vec3 warmDesk = mix(vec3(1.0, 0.74, 0.36), vec3(0.54, 0.86, 1.0), step(0.76, fract(suiteRand * 19.3)));
        litColor += warmDesk * roomGlow * ceilingShade * 0.90 * u_night_emissive;
      }

      float crownHighlight = smoothstep(max(0.0, v_building_height - 1.25), v_building_height, v_z_above_base);
      litColor += u_sky_horizon * crownHighlight * (u_is_street_mode > 0.5 ? 0.10 : 0.20);
      litColor *= baseAo * eavesAo;
    }
  } else if (v_surface_role < 0.45) {
    vec3 metalAlbedo = mix(vec3(0.045, 0.085, 0.155), vec3(0.34, 0.38, 0.44), u_is_street_mode);
    if (!fastPath) {
      float louv = v_z_above_base * 3.8;
      float lfw = max(fwidth(louv), 0.02);
      float louverBand = mix(0.78, 1.06, smoothstep(0.35 - lfw, 0.65 + lfw, fract(louv)));
      float louverFade = 1.0 - smoothstep(0.35, 0.78, lfw);
      metalAlbedo *= mix(1.0, louverBand, louverFade);
    }
    vec3 metalLight = u_sun_color * (ndl * u_sun_intensity * 0.86 + halfLambert * 0.16)
                    + u_sky_horizon * (skyFill * 0.54);
    float specMetal = pow(max(dot(N, H), 0.0), 26.0) * 0.32;
    litColor = metalAlbedo * metalLight + u_sun_color * specMetal;
    litColor *= mix(0.72, 1.0, smoothstep(0.0, 0.75, v_z_above_base));
  } else if (v_surface_role < 0.75) {
    vec3 rimAlbedo = mix(stoneBase * 1.38 + vec3(0.025, 0.042, 0.072), stoneBase * 1.16 + vec3(0.08, 0.08, 0.07), u_is_street_mode);
    vec3 rimLight = u_sun_color * (ndl * u_sun_intensity * 0.90 + 0.16)
                  + u_sky_zenith * (skyFill * 0.58);
    float fresnelRim = pow(1.0 - ndv, 3.0) * (u_is_street_mode > 0.5 ? 0.22 : 0.38);
    litColor = rimAlbedo * rimLight + u_sky_horizon * fresnelRim;
  } else {
    vec3 roofBase = mix(stoneBase * 0.82, mix(vec3(0.62, 0.60, 0.56), vec3(0.46, 0.52, 0.59), archetype), u_is_street_mode);
    vec3 capTint = roofBase;
    if (!fastPath) {
      vec2 roofUv = v_world_pos_m.xy / 6.0;
      vec2 rfw = max(fwidth(roofUv), vec2(0.002));
      float gridX = abs(fract(roofUv.x) - 0.5);
      float gridY = abs(fract(roofUv.y) - 0.5);
      float seam = (1.0 - smoothstep(0.44 - rfw.x, 0.48 + rfw.x, gridX)) * (1.0 - smoothstep(0.44 - rfw.y, 0.48 + rfw.y, gridY));
      float seamFade = 1.0 - smoothstep(0.3, 0.75, max(rfw.x, rfw.y));
      roofBase *= mix(1.0, 0.92 + 0.08 * seam, seamFade);

      float skylightHash = hash2(floor(roofUv * 0.5), v_seed * 3.1);
      float isPenthouseCap = step(v_wall_u, 0.28) * step(0.22, v_wall_u);
      capTint = mix(roofBase, mix(vec3(0.14, 0.24, 0.38), vec3(0.76, 0.79, 0.83), u_is_street_mode), isPenthouseCap * 0.85);
      if (isPenthouseCap < 0.5 && skylightHash > 0.84) {
        capTint = mix(capTint, u_sky_zenith * 0.56, 0.36 * seamFade);
      }
    }

    float rimShade = smoothstep(0.75, 1.0, v_wall_u);
    float roofAo = mix(1.0, 0.82, rimShade * 0.62);
    vec3 roofLight = u_sun_color * (ndl * u_sun_intensity * 0.86 + 0.14) + u_sky_zenith * 0.52;
    litColor = capTint * roofLight * roofAo;
  }

  float fogAmount = clamp(1.0 - exp(-max(0.0, camDist - 420.0) * 0.00052), 0.0, 0.54);
  vec3 finalRgb = mix(litColor, u_fog_color, fogAmount);

  finalRgb = (finalRgb * (2.51 * finalRgb + 0.03)) / (finalRgb * (2.43 * finalRgb + 0.59) + 0.14);
  finalRgb = pow(clamp(finalRgb, 0.0, 1.0), vec3(1.0 / 2.2));
  fragColor = vec4(finalRgb * u_opacity, u_opacity);
}`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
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

export function linkProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return null;
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}
