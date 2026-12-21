import { STREET_EDGE } from "./street-edge";
import { MAX_LIGHTS } from "./street-lights";

// Keep the close-range material and its extra sampler out of the live map
// pipeline. The independent street canvas owns the cube texture.
export const STREET_MATERIAL = /* glsl */ `
#define STREET_DETAIL 1
${STREET_EDGE}
uniform highp samplerCube u_district;
uniform float u_has_district;
uniform vec3 u_diode[${MAX_LIGHTS}];
uniform int u_diode_count;

// Downward LED spill on bark and the underside of branch sprays. Restrict
// the expensive part to the nearest pools and bypass it entirely by day.
vec3 lampLight(vec3 normal) {
  if (u_night_emissive<=.0) return vec3(.0);
  float energy=.0;
  for (int i=0;i<u_diode_count;i++) {
    vec3 delta=u_diode[i]-v_world_pos_m;
    float r2=dot(delta,delta);
    if (r2>256.) continue;
    vec3 L=delta*inversesqrt(max(.01,r2));
    float facing=.31+.69*abs(dot(L,normal));
    float cone=.17+.83*smoothstep(-.21,.59,L.z);
    energy+=facing*cone*(1.-smoothstep(90.,256.,r2))*21./(6.+r2);
  }
  return vec3(1.,.65,.31)*u_night_emissive*energy;
}

vec3 streetReflection(vec3 farSky, vec3 ray, vec2 uv, float distanceM) {
  if (u_has_district < .5 || distanceM >= 355.) return farSky;
  // Vary the glass normal very slightly across the pressure-bent panes.
  vec2 bend=sin(6.2831853*uv)*.005;
  vec3 R=vec3(ray.x,-ray.z,ray.y);
  vec3 local=textureLod(u_district,R + vec3(bend.xy,bend.x-bend.y),.12).rgb;
  vec3 linearColor=pow(local,vec3(2.2));
  float weight=(1.-smoothstep(46.,355.,distanceM))*(1.-smoothstep(20.,190.,v_world_pos_m.z));
  return mix(farSky,linearColor*1.23,.89*weight);
}

// One ray into a three-bay suite. A ceiling strip, fins and the back wall
// are at different depths, so the view through a pane changes with the eye.
vec3 interior(vec3 V, vec3 N, vec2 uv, vec2 fp, vec2 bay, float suite, float podium, vec3 light) {
  vec2 size=bay*vec2(3.,1.);
  vec2 window=fract(uv/vec2(3.,1.))*size;
  vec2 slope=-vec2(dot(V.xy,vec2(-N.y,N.x)),V.z)/max(.035,abs(dot(V,N)));
  vec2 hit=(mix(window,size-window,step(vec2(0.),slope)))/max(abs(slope),vec2(.001));
  float end=mix(3.4,6.8,suite);
  float depth=min(end,min(hit.x,hit.y));
  vec2 behind=clamp((window+slope*depth)/size,.0,1.);
  float top=step(hit.y,min(end,hit.x))*step(.0,slope.y);
  float back=step(end,depth);
  float stripe=1.-smoothstep(.031,.04+fp.x,abs(fract(behind.x*3.)-.5));
  float fixture=top*stripe*(.35+.65*step(.12,fract(depth*.67)));
  float partitions=step(.64,fract(behind.x*3.))*back;
  float shade=mix(.29,.57,back)+.31*top;
  shade*=.74+.26*smoothstep(.0,.32,behind.y);
  shade*=1.-.42*partitions-.27*step(.82,behind.y)*back;
  float warm=u_evening*.44+u_night_emissive;
  vec3 room=mix(vec3(.14,.133,.116),light,.40+.42*warm);
  // The lobby has a continuous cove light just below the ceiling.
  float cove=back*podium*(1.-smoothstep(.02,.04+fp.y,abs(behind.y-.79)));
  return room*((.024+.36*warm)*shade+(fixture+.77*cove)*(.32+1.15*warm))*(.72+.71*podium);
}
`;
