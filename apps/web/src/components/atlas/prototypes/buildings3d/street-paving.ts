import { roadAtStand } from "./street-track";
import type { StreetStand } from "./street-view-plan";

export function streetTangent(stand: StreetStand): [number, number] {
  return roadAtStand(stand).tangent;
}

/** At pedestrian height, a pixel can span metres along the road but only
 * centimetres across it. An isotropic mip level washes out lane edges and
 * contact shadows. Query once per street context, outside the draw loop. */
export function pavingFilter(gl: WebGL2RenderingContext, lowPower: boolean) {
  const ext = gl.getExtension("EXT_texture_filter_anisotropic");
  const limit = ext && gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
  if (!ext || !Number.isFinite(limit) || limit < 2) return () => {};
  const samples = Math.min(lowPower ? 2 : 8, limit);
  return () => gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, samples);
}

export const STREET_PAVING = /* glsl */ `
uniform vec2 u_path;
vec3 streetPaving(vec3 surface, vec2 local, float metres) {
  // A 1.20 x 0.60 m running bond, kept in world space. Differentiate
  // before the stagger so a row boundary doesn't create a blurry stripe.
  vec2 point=vec2(dot(local,u_path), dot(local,vec2(-u_path.y,u_path.x)));
  vec2 tile=vec2(1.20,.60);
  vec2 unit=point/tile;
  vec2 footprint=max(fwidth(point), vec2(.001));
  unit.x+=.5*mod(floor(unit.y),2.);
  vec2 edge=(.5-abs(fract(unit)-.5))*tile;
  vec2 width=.56*footprint;
  vec2 joint=(1.-smoothstep(.006-width,.006+width,edge))*min(vec2(1.),.021/footprint);
  float seam=max(joint.x,joint.y);
  // Catch a small highlight on the chamfer just inside the dark joint.
  vec2 lip=(1.-smoothstep(width,.022+width,abs(edge-.020)))*min(vec2(1.),.026/footprint);
  float bevel=max(lip.x,lip.y)*(1.-seam);
  float tone=grain(floor(unit)+vec2(21.,75.))-.5;
  float stone=smoothstep(.026,.057,surface.r-surface.b)*smoothstep(.53,.68,surface.r);
  float lawn=smoothstep(.038,.105,surface.g-surface.r)*step(surface.b,surface.r);
  float close=1.-smoothstep(.08,.46,max(footprint.x,footprint.y));
  float grainFine=(grain(floor(point*55.))-.5)*(1.-smoothstep(.018,.091,max(footprint.x,footprint.y)));
  float fleck=grain(floor(point*8.))-.5;
  vec3 grass=vec3(.19,.14,.065)*fleck+vec3(.26,.22,.12)*grainFine;
  vec3 aggregate=vec3(.092*grainFine+.034*fleck);
  vec3 layer=mix(aggregate+stone*(.071*tone-.185*seam+.064*bevel),grass,lawn);
  return surface+layer*close*(1.-smoothstep(16.,40.,metres));
}`;
