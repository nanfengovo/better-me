import type { CustomLayerInterface, Map as MapLibreMap } from "maplibre-gl";
import { rememberGroundFrame } from "./ground-pick";
import { cityTexture } from "../buildings3d/city-texture";
import { linkProgram } from "../buildings3d/building-shaders";

// MapLibre projects a unit sphere. Unproject a screen triangle using the same
// camera as the basemap so the limb follows pan, tilt, zoom and panel resizing.
const vertex = `#version 300 es
uniform mat4 worldToClip;
out vec4 nearPoint;
out vec4 farPoint;
flat out vec3 keyLight;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  mat4 clipToWorld = inverse(worldToClip);
  nearPoint = clipToWorld * vec4(p, -1., 1.);
  farPoint = clipToWorld * vec4(p, 1., 1.);
  mat4 axes = transpose(worldToClip);
  keyLight = normalize(-.68 * normalize(axes[0].xyz) + .58 * normalize(axes[1].xyz)
                       - .53 * normalize(axes[3].xyz));
  gl_Position = vec4(p, 0., 1.);
}`;

const fragment = `#version 300 es
precision highp float;
in vec4 nearPoint;
in vec4 farPoint;
flat in vec3 keyLight;
uniform float opacity;
uniform sampler2D albedo;
uniform sampler2D weather;
uniform float haveEarth;
uniform float haveSky;
out vec4 color;

// MapLibre globe axes are sin(lng)*cos(lat), sin(lat), cos(lng)*cos(lat).
// Unwrap the longitudinal derivative so the date line has no mipmap seam.
vec3 orbital(sampler2D source, vec3 n) {
  vec2 uv=vec2(.5+atan(n.x,n.z)*.159154943, .5-asin(clamp(n.y,-1.,1.))*.318309886);
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  dx.x-=round(dx.x);
  dy.x-=round(dy.x);
  return textureGrad(source,uv,dx,dy).rgb;
}

vec3 terrain(vec3 n, vec3 ray, float light) {
  float day=smoothstep(-.28,.47,light);
  float limb=1.-max(0.,dot(n,-ray));
  vec3 ground=orbital(albedo,n);
  float ocean=smoothstep(.03,.075,ground.b-ground.r)*(1.-smoothstep(.07,.24,ground.r));
  vec3 water=vec3(.022,.109,.256)+ground*vec3(.40,.74,.57);
  vec3 sunlit=mix(ground*vec3(1.16,1.18,1.075),water,ocean);
  float glint=max(0.,dot(reflect(ray,n),keyLight));
  sunlit+=ocean*(.18*pow(glint,16.)+.36*pow(glint,88.))*vec3(.86,.97,1.);
  vec3 coast=.12*ground+vec3(.008,.026,.071);
  vec3 surface=mix(coast,sunlit*(.57+.57*max(0.,light)),day);
  // A separate shell at a small positive altitude gives the clouds parallax
  // at the limb. Cloud cover and historic night radiance are illustrative.
  if(haveSky>.5) {
    vec3 layer=orbital(weather,n);
    vec3 above=normalize(n-ray*(.0025/max(.18,1.-limb)));
    float cover=orbital(weather,above).g;
    float shade=orbital(weather,normalize(n+.004*keyLight)).g;
    float cloud=smoothstep(.03,.97,cover)*.58*smoothstep(.36,.98,opacity);
    float lights=smoothstep(.09,.94,layer.r)*(1.-day);
    surface*=1.-.22*shade*day;
    surface+=lights*vec3(1.,.59,.23);
    vec3 vapor=mix(vec3(.035,.079,.149),vec3(.965,.988,1.),day);
    surface=mix(surface,vapor*(.61+.39*max(0.,light)),cloud);
  }
  vec3 scatter=mix(vec3(.035,.153,.381),vec3(.36,.684,.98),day);
  return mix(surface,scatter,.067+.33*limb+.38*pow(limb,4.));
}
void main() {
  vec3 origin = nearPoint.xyz / nearPoint.w;
  vec3 ray = normalize(farPoint.xyz / farPoint.w - origin);
  vec3 closest = origin - dot(origin, ray) * ray;
  float d = 1. - dot(closest, closest);
  float pixel = max(fwidth(d), .0001);
  if (d < -.42) discard;
  float inside = smoothstep(-pixel, pixel, d);
  vec3 normal = closest - ray * sqrt(max(0., d));
  float light = dot(normal, keyLight);
  float shadow = .68 * (1. - smoothstep(-.53, .74, light)) * inside;
  float sun = .14 * smoothstep(.58, 1., light) * inside;
  float rim = (.38 + .62 * smoothstep(-.7, .8, light))
            * (.38 * exp(-abs(d) * 16.) + .43 * exp(-abs(d) * 125.));
  vec4 shade = vec4(vec3(.009, .033, .086) * shadow + vec3(.55, .86, 1.) * sun, shadow + sun);
  if (haveEarth > .5) {
    vec3 surface=terrain(normalize(normal),ray,light);
    // Keep a little of the vector base visible below the relief, and use
    // the original transparent lighting pass if either dataset is absent.
    shade=mix(shade,vec4(surface*.916,.916),inside);
  }
  color = opacity * mix(shade, vec4(.30, .72, 1., 1.), rim);
}`;

export const GLOBE_LIGHT_ID = "atlas-globe-light";

/** One premultiplied pass beneath the interactive marks. No animation loop.
 * Earth textures are lazy so opening an address never requests orbital data. */
export function globeLightLayer(map: MapLibreMap): CustomLayerInterface {
  const matrix = new Float32Array(16);
  let program: WebGLProgram | null = null;
  let earth: ReturnType<typeof cityTexture> | undefined, atmosphere: ReturnType<typeof cityTexture> | undefined;
  type Sampler = { sampler: WebGLUniformLocation | null; available: WebGLUniformLocation | null };
  let relief: Sampler, clouds: Sampler;
  let transform: WebGLUniformLocation | null, opacity: WebGLUniformLocation | null;
  return {
    id: GLOBE_LIGHT_ID,
    type: "custom",
    renderingMode: "2d",
    onAdd(_, gl) {
      program = linkProgram(gl, vertex, fragment);
      if (!program) return;
      transform = gl.getUniformLocation(program, "worldToClip");
      opacity = gl.getUniformLocation(program, "opacity");
      relief = { sampler: gl.getUniformLocation(program, "albedo"), available: gl.getUniformLocation(program, "haveEarth") };
      clouds = { sampler: gl.getUniformLocation(program, "weather"), available: gl.getUniformLocation(program, "haveSky") };
    },
    render(gl, { defaultProjectionData }) {
      rememberGroundFrame(map, defaultProjectionData);
      const zoom = map.getZoom();
      if (!program || zoom >= 7.75 || defaultProjectionData.projectionTransition <= 0) return;
      // Blend a textured globe into the regional map over the coast. Without
      // textures, the simple atmosphere ends before the first vector labels.
      const orbit = typeof Image !== "undefined";
      if (!orbit && zoom >= 4.6) return;
      const descent = Math.max(0, Math.min(1, (7.75 - zoom) / 3.30));
      const fade = (orbit ? descent * descent * (3 - 2 * descent) : Math.min(1, (4.6 - zoom) / 1.2))
        * defaultProjectionData.projectionTransition;
      matrix.set(defaultProjectionData.mainMatrix);
      gl.useProgram(program);
      gl.uniformMatrix4fv(transform, false, matrix);
      gl.uniform1f(opacity, fade);
      if (orbit) {
        const satellite = map.getLayer?.("basemap:satellite-layer") && map.getLayoutProperty("basemap:satellite-layer", "visibility") === "visible";
        if (satellite) gl.uniform1f(relief.available, 0);
        else {
          earth ??= cityTexture(gl, () => map.triggerRepaint(), new URL("./orbital-surface.webp", import.meta.url), 1, true);
          atmosphere ??= cityTexture(gl, () => map.triggerRepaint(), new URL("./orbital-atmosphere.webp", import.meta.url), 2, true);
          earth.bind(relief);
          atmosphere.bind(clouds);
        }
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      earth?.unbind();
      atmosphere?.unbind();
    },
    onRemove(_, gl) {
      rememberGroundFrame(map);
      earth?.dispose(false);
      atmosphere?.dispose(false);
      earth = atmosphere = undefined;
      gl.deleteProgram(program);
      program = null;
    },
  };
}
