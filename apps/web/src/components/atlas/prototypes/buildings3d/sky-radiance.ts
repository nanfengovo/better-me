/** Shared panorama for the backdrop and reflective finishes. The horizontal
 * origin and solar elevation come from the two Blender latitude-longitude bakes.
 * Lift the cloud band at shallow angles, preserving the evening sun's direction. */
export const SKY_RADIANCE = /* glsl */ `
uniform sampler2D u_environment;
uniform float u_has_environment;
uniform float u_evening;
vec3 panorama(vec3 ray, float roughness) {
  float azimuth = atan(ray.x,ray.y);
  float elevation = atan(max(.0,ray.z)*mix(3.45,1.,u_evening),max(.0001,length(ray.xy)));
  float angle = mix(.612793+.655556, .595703+.794444, u_evening);
  vec2 uv = vec2(angle-azimuth*.15915494,1.-elevation*.63661977);
  vec3 color = textureLod(u_environment,uv,roughness).rgb;
  if (u_evening>.5) {
    float horizon=1.-smoothstep(.02,.52,elevation);
    float d=dot(normalize(ray),vec3(-.9471,.2716,.1709));
    vec3 amber=color*vec3(1.1,.73,.57)+vec3(.125,.017,.029);
    color=mix(color*vec3(.83,.72,.96),amber,.94*horizon);
    color+=vec3(.31,.25,.095)*pow(max(.0,d),32.)+vec3(.48,.7,.71)*pow(max(.0,d),950.);
  }
  return color;
}
`;
