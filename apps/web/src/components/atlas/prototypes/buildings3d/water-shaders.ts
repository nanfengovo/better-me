import { STREET_EDGE } from "./street-edge";

export const WATER_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec2 a_xy;
uniform mat4 u_mvp;
uniform float u_inverse_unit;
uniform vec2 u_wave_origin;
out vec2 v_water_m;
out vec2 v_wave_m;
out vec3 v_clip;
void main() {
  v_water_m = a_xy * vec2(u_inverse_unit, -u_inverse_unit);
  // A wrapped EPSG:3857 coordinate keeps the waves still when the chunk origin changes.
  v_wave_m = u_wave_origin + a_xy * vec2(40075016.69, -40075016.69);
  gl_Position = u_mvp * vec4(a_xy, 0.0, 1.0);
  v_clip = vec3(gl_Position.xy, gl_Position.w);
}`;

export const waterFragment = (street: boolean) => /* glsl */ `#version 300 es
precision highp float;
in vec2 v_water_m;
in vec2 v_wave_m;
in vec3 v_clip;
uniform sampler2D u_reflection;
uniform vec2 u_reflection_texel;
uniform float u_has_reflection;
uniform float u_night;
uniform float u_opacity;
uniform vec3 u_camera;
uniform vec3 u_sun_dir;
uniform vec3 u_sun_color;
uniform vec3 u_horizon;
uniform vec3 u_zenith;
uniform vec3 u_fog;
out vec4 fragColor;

${street ? STREET_EDGE : ""}
float wave(vec2 cycles, float phase) {
  // The spatial frequencies are integer cycles per 1024-metre repeating patch.
  float t = dot(v_wave_m, cycles) * 0.006135923 + phase;
  return sin(t) * (1.0 - smoothstep(1.1, 3.1, fwidth(t)));
}
void main() {
  vec3 V = normalize(u_camera - vec3(v_water_m, 0.0) + vec3(0.0,0.0,0.001));
  vec2 slopes = vec2(0.046,0.017) * wave(vec2(131.0,41.0), 0.9)
              + vec2(-0.021,0.039) * wave(vec2(-78.0,117.0), 1.6)
              + vec2(0.019,-0.011) * wave(vec2(260.0,-76.0), 0.4);
  vec3 N = normalize(vec3(slopes, 1.0));
  vec3 R = reflect(-V, N);
  float grazing = 1.0 - clamp(dot(V,N), 0.0, 1.0);
  vec3 sky = mix(u_horizon, u_zenith, smoothstep(0.0, 0.92, max(R.z,0.0)));
  vec3 deep = mix(vec3(0.105,0.263,0.272), vec3(0.023,0.074,0.105), u_night);
  vec3 reflected = sky;
  if (u_has_reflection > 0.0) {
    vec2 uv = v_clip.xy / v_clip.z * 0.5 + 0.5;
    vec2 sampleUv = uv + slopes * u_reflection_texel * (5.0 + 17.0 * grazing);
    vec4 object = texture(u_reflection, sampleUv);
    float edge = smoothstep(0.0, 0.025, min(min(sampleUv.x,sampleUv.y),min(1.0-sampleUv.x,1.0-sampleUv.y)));
    // Empty texels are transparent black; linear filtering gives premultiplied coverage at model edges.
    reflected += (object.rgb - sky * object.a) * edge;
  }
  float fresnel = 0.052 + 0.90 * pow(grazing, 3.1);
  vec3 water = mix(deep, reflected, clamp(0.12 + fresnel + 0.20 * grazing, 0.0, 0.92));
  float glint = max(dot(R, u_sun_dir), 0.0);
  water += u_sun_color * (0.24 * pow(glint, 32.0) + 0.48 * pow(glint, 150.0)) * (1.0 - u_night);
  float haze = 0.23 * smoothstep(750.0, 3650.0, length(u_camera.xy - v_water_m));
  water = mix(water, u_fog, haze);
  float alpha = u_opacity * (1.0 - smoothstep(1750.0, 2280.0, length(v_water_m)));
  ${street ? "alpha *= 1.0 - streetEdge(v_water_m);" : ""}
  fragColor = vec4(clamp(water,0.0,1.0) * alpha, alpha);
}`;

export const MIRROR_VERT = /* glsl */ `#version 300 es
precision highp float;
layout(location=0) in vec3 a_position;
layout(location=1) in vec3 a_normal;
layout(location=2) in vec4 a_meta;
layout(location=3) in vec4 a_style;
uniform mat4 u_mvp;
uniform float u_height;
uniform vec3 u_sun_dir;
uniform vec3 u_sun_color;
uniform vec3 u_horizon;
uniform float u_night;
out vec3 v_tone;
out vec2 v_facade;
flat out float v_emissive;
void main() {
  gl_Position = u_mvp * vec4(a_position.xy, -max(0.0, a_position.z) * u_height, 1.0);
  float role = a_meta.y;
  // The opaque crown already represents foliage at this reflection resolution.
  if (role == 9.0) gl_Position = vec4(2.0,2.0,2.0,1.0);
  float seed = fract(sin(a_style.x * 91.2 + 4.1) * 6832.37);
  vec3 base = mix(vec3(0.52,0.51,0.48), vec3(0.46,0.55,0.60), seed);
  if (a_style.y >= 0.0) base = mix(base, sqrt(clamp(a_style.yzw,0.0,1.0)), role >= 2.0 ? 0.86 : 0.4);
  vec3 N = normalize(a_normal);
  float direct = max(dot(N, u_sun_dir), 0.0);
  vec3 day = base * (0.36 + 0.55 * direct * u_sun_color) + u_horizon * (0.17 + 0.08 * max(N.z,0.0));
  vec3 night = base * vec3(0.13,0.18,0.26) + u_horizon * 0.18;
  v_tone = mix(day, night, u_night);
  v_facade = vec2(a_meta.x * 0.33, a_position.z * 0.255);
  v_emissive = role == 6.0 ? 1.0 : (role == 0.0 || role == 2.0 ? 0.48 + 0.4 * seed : 0.0);
}`;
export const MIRROR_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec3 v_tone;
in vec2 v_facade;
flat in float v_emissive;
uniform float u_night;
out vec4 fragColor;
void main() {
  vec3 color = v_tone;
  if (u_night > 0.0 && v_emissive > 0.0) {
    vec2 fw = max(fwidth(v_facade), vec2(0.03));
    vec2 band = 1.0 - smoothstep(vec2(0.16)-fw, vec2(0.16)+fw, abs(fract(v_facade)-0.5));
    float pattern = mix(band.x*band.y, 0.16, smoothstep(0.22,0.82,max(fw.x,fw.y)));
    color += u_night * v_emissive * (0.07 + pattern * 0.8) * vec3(0.84,0.64,0.38);
  }
  fragColor = vec4(color,1.0);
}`;
