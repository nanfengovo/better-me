import type { Map as MapLibreMap } from "maplibre-gl";
import { linkProgram } from "./building-shaders";
import { cityTexture } from "./city-texture";
import { SKY_RADIANCE } from "./sky-radiance";
import { DEG_TO_RAD, mercatorUnitsPerMeterAtLat, type BuildingLayerVisualMode } from "./mercator-camera-math";

export const VIEW_RAY = /* glsl */ `#version 300 es
out vec3 ray;
uniform vec4 u_angles; // sin/cos pitch and bearing
uniform vec2 u_fov;
void main() {
  vec2 screen=vec2(gl_VertexID==1 ? 3. : -1., gl_VertexID==2 ? 3. : -1.);
  vec2 offset=screen*u_fov;
  vec2 forward=u_angles.zw;
  vec2 right=vec2(forward.y,-forward.x);
  ray = vec3(forward*(u_angles.x+offset.y*u_angles.y)+right*offset.x,
             -u_angles.y+offset.y*u_angles.x);
  gl_Position=vec4(screen,0.,1.);
}`;

const fragment = /* glsl */ `#version 300 es
precision highp float;
in vec3 ray;
uniform vec3 u_air; // eye height, daylight, strength
out vec4 fragColor;
${SKY_RADIANCE}
void main() {
  vec3 v=normalize(ray);
  float day=u_air.y;
  vec3 haze=mix(vec3(.146,.202,.312),vec3(.75,.842,.904),day);
  haze=mix(haze,vec3(.928,.675,.528),u_evening);
  float reach=length(v.xy) * u_air.x / max(.0001,-v.z);
  float fog=smoothstep(660.,8400.,reach);
  // Match the distant basemap to the sky before the renderer starts
  // substituting lower-resolution tiles near the horizon.
  float altitude=smoothstep(4.,280.,u_air.x);
  fog=max(fog,smoothstep(mix(-.003,-.145,altitude),mix(0.,-.024,altitude),v.z));
  float sky=smoothstep(mix(-.001,-.027,altitude),.045,v.z);
  float alpha=u_air.z*max(fog,sky);
  float amber = u_evening*u_air.z*(1.-alpha);
  if (alpha+amber<.003) discard;
  vec3 skyColor=mix(haze,mix(vec3(.027,.058,.137),vec3(.33,.58,.81),day),smoothstep(.0,.15,v.z));
  if (u_has_environment>.5 && sky>.0) {
    vec3 clouds=panorama(v,.3);
    float mid=dot(clouds,vec3(.26,.65,.09));
    vec3 daylight=mix(vec3(mid),clouds,1.49)*mix(vec3(1.09,1.08,1.1),vec3(.87,.99,1.09),smoothstep(.008,.098,v.z));
    // City light scatters under the cloud deck, strongest at the horizon.
    float low=exp(-4.6*max(0.,v.z));
    vec3 night=vec3(.021,.050,.124)+low*vec3(.085,.121,.154);
    night+=smoothstep(.39,.96,mid)*mix(vec3(.04,.063,.097),vec3(.168,.112,.108),low);
    skyColor=mix(mix(night,daylight,day),clouds,u_evening);
  }
  vec3 dusk = mix(vec3(.186,.116,.166), vec3(.74,.39,.24), .26+dot(normalize(v.xy),vec2(-.961,.276))*.18);
  fragColor=vec4(alpha*mix(haze,skyColor,sky)+amber*.42*dusk,alpha+amber*.42);
}`;

type Lens = { pitch: number; bearing: number; fov: number; altitude: number; aspect?: number };
export function createCityAtmosphere(gl: WebGL2RenderingContext, map: MapLibreMap, facade: WebGLProgram, redraw = () => map.triggerRepaint()) {
  const program = linkProgram(gl, VIEW_RAY, fragment);
  const locations = (p: WebGLProgram) => ({
    sampler: gl.getUniformLocation(p, "u_environment"),
    available: gl.getUniformLocation(p, "u_has_environment"),
    evening: gl.getUniformLocation(p, "u_evening"),
  });
  const facadeLights = locations(facade);
  const sky = program && {
    ...locations(program),
    angles: gl.getUniformLocation(program, "u_angles"),
    fov: gl.getUniformLocation(program, "u_fov"),
    air: gl.getUniformLocation(program, "u_air"),
  };
  const daylight = cityTexture(gl, redraw, new URL("./sky-daylight.webp", import.meta.url), 1, true);
  const sunsetTexture = () => cityTexture(gl, redraw, new URL("./sky-evening.webp", import.meta.url), 1, true);
  let sunset: ReturnType<typeof cityTexture> | undefined;
  const bindSky = (mode: BuildingLayerVisualMode, uniforms: typeof facadeLights) => {
    const atSunset = mode === "evening";
    if (atSunset) sunset ??= sunsetTexture();
    (atSunset ? sunset! : daylight).bind(uniforms);
    gl.uniform1f(uniforms.evening, atSunset ? 1 : 0);
  };
  const unbindSky = () => { daylight.unbind(); sunset?.unbind(); };
  const roof = cityTexture(gl, redraw, new URL("./roof-services.webp", import.meta.url), 2);
  const branches = cityTexture(gl, redraw, new URL("./branch.webp", import.meta.url), 3);
  const foliage = {
    sampler: gl.getUniformLocation(facade, "u_branches"),
    available: gl.getUniformLocation(facade, "u_has_foliage"),
  };
  const rooftop = {
    sampler: gl.getUniformLocation(facade, "u_roof_services"),
    available: gl.getUniformLocation(facade, "u_has_roof"),
  };
  function draw(mode: BuildingLayerVisualMode, vao: WebGLVertexArrayObject | null, lens?: Lens) {
    const pitch = lens?.pitch ?? map.getPitch();
    if (!program || !sky || (pitch < 49 && mode !== "evening") || !vao) return;
    const angle = pitch * DEG_TO_RAD, bearing = (lens?.bearing ?? map.getBearing()) * DEG_TO_RAD;
    const halfFov = Math.tan((lens?.fov ?? map.getVerticalFieldOfView()) * DEG_TO_RAD * .5);
    const eye = lens?.altitude ?? Math.cos(angle) * map.getCanvas().clientHeight /
      (2 * halfFov * 512 * 2 ** map.getZoom() * mercatorUnitsPerMeterAtLat(map.getCenter().lat));
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    bindSky(mode, sky);
    gl.uniform4f(sky.angles, Math.sin(angle), Math.cos(angle), Math.sin(bearing), Math.cos(bearing));
    gl.uniform2f(sky.fov, halfFov * (lens?.aspect ?? gl.drawingBufferWidth / gl.drawingBufferHeight), halfFov);
    gl.uniform3f(sky.air, eye, mode === "dark" ? 0 : 1, lens ? 1 : mode === "evening" ? Math.min(1, Math.max(0, (map.getZoom() - 12.5) / 1.5)) : Math.min(1, (pitch - 49) / 20));
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    unbindSky();
  }
  function dispose(lost: boolean) {
    daylight.dispose(lost);
    sunset?.dispose(lost);
    roof.dispose(lost);
    branches.dispose(lost);
    if (!lost && program) gl.deleteProgram(program);
  }
  return {
    draw, dispose, branches,
    bindFacade(mode: BuildingLayerVisualMode) { bindSky(mode, facadeLights); roof.bind(rooftop); branches.bind(foliage); },
    unbind() { unbindSky(); roof.unbind(); branches.unbind(); },
  };
}
