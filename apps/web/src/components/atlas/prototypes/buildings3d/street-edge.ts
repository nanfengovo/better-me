/** Keep the original texture sizes. Extend the far ground well beyond the
 * last model so a high, tilted approach has streets in front of the tower. */
export const STREET_NEAR_METRES = 158;
export const STREET_FAR_METRES = 5400;

/** Fade the finite mesh, projected shadows and water reflections together.
 * The underlying painted ground and river continue into the distance. */
export const STREET_EDGE = /* glsl */ `
float districtReach(vec2 p) {
  vec2 v=abs(p);
  return mix(max(v.x,v.y),length(v),.62);
}
float streetEdge(vec2 p) {
  return smoothstep(1080.,1710.,districtReach(p));
}
`;
