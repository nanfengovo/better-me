import { SKY_RADIANCE } from "./sky-radiance";
import { BUILDING_SUN_GLSL } from "./building-sun-map";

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
flat out float v_surface_role;
out float v_z_above_base;
flat out float v_building_height;
flat out float v_base_height;
flat out vec4 v_material;
out vec3 v_custom_tint;
out vec3 v_roof_edges;

void main() {
  float scaledZ = a_pos.z * u_height_scale;
  gl_Position = u_local_mvp * vec4(a_pos.xy, scaledZ, 1.0);
  v_world_pos_m = vec3(a_pos.x * u_inv_merc_per_meter, -a_pos.y * u_inv_merc_per_meter, scaledZ);
  v_normal_enu = a_normal;
  v_wall_u = a_meta.x;
  v_surface_role = a_meta.y;
  v_z_above_base = max(0.0, a_pos.z - a_meta.z);
  v_building_height = max(1.0, a_meta.w - a_meta.z);
  v_base_height = a_meta.z;
  // Per-footprint choices stay identical on every fragment, including grazing faces.
  float seed = a_meta.y < 1.5 ? fract(a_style.x * 8.0) : a_style.x;
  vec3 variation = fract(sin(seed * vec3(31.7, 59.3, 89.1) + vec3(0.7, 2.4, 4.1)) * 43758.5453);
  v_material = vec4(a_style.x, variation.x, mix(3.45, 4.10, variation.y), mix(2.45, 3.30, variation.z));
  v_custom_tint = a_style.yzw;
  v_roof_edges = vec3(1.0);
  if (a_meta.y == 1.0) {
    int packedEdge = int(a_meta.x);
    int edgeMask = packedEdge >> 2;
    int corner = packedEdge & 3;
    v_roof_edges = vec3(
      (edgeMask & 1) == 0 || corner == 0 ? 1.0 : 0.0,
      (edgeMask & 2) == 0 || corner == 1 ? 1.0 : 0.0,
      (edgeMask & 4) == 0 || corner == 2 ? 1.0 : 0.0
    );
  }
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
uniform float u_office_seed;
uniform sampler2D u_roof_services;
uniform float u_has_roof;
uniform sampler2D u_branches;
uniform float u_has_foliage;

in vec3 v_world_pos_m;
in vec3 v_normal_enu;
in float v_wall_u;
flat in float v_surface_role;
in float v_z_above_base;
flat in float v_building_height;
flat in float v_base_height;
flat in vec4 v_material;
in vec3 v_custom_tint;
in vec3 v_roof_edges;

out vec4 fragColor;

float hash2(vec2 p, float seed) {
  return fract(sin(dot(p, vec2(127.1, 311.7)) + seed * 74.7) * 43758.5453);
}


${BUILDING_SUN_GLSL}
${SKY_RADIANCE}
// STREET_MATERIAL

vec3 reflectedEnvironment(vec3 ray, float altitude) {
  // A view-dependent, azimuth-locked horizon. Broad neighbourhood shapes below
  // the horizon break up the glass without attaching noise to screen pixels.
  vec2 dir = ray.xy / max(0.01, length(ray.xy));
  float edge = ray.z + 0.19 * altitude;
  float phase = dir.x * 19.0 + dir.y * 37.0;
  float profile = sin(floor(phase) * 127.1) * 0.08 + sin(phase * 0.45) * 0.07;
  float openSky = smoothstep(-.28,.12,edge + profile);
  vec3 ground = mix(u_ground_bounce * 0.10, u_sky_horizon * 0.32, altitude)
             * (0.76 + 0.18 * sin(phase * 2.0) + 0.12 * sin(phase * 6.2));
  vec3 sky = mix(u_sky_horizon, u_sky_zenith, smoothstep(0.0, 0.68, edge));
  if (u_has_environment > .5) {
    // Reflect the same sky around the skyline, softened on brushed panels.
    vec3 dirWorld = normalize(vec3(ray.xy,max(.025,.22*altitude+.54*ray.z)));
    vec3 environment = panorama(dirWorld,1.8);
    vec3 incoming = environment * environment;
    sky = mix(sky,incoming,.85*u_is_street_mode);
    ground += incoming * (.08+.49*altitude) * u_is_street_mode;
  }
  float glow = max(dot(ray, u_sun_dir), 0.0);
  return mix(ground, sky * (0.77 + 0.1 * sin(phase + 16.0 * ray.z)), openSky)
       + u_sun_color * (0.18 * pow(glow, 8.0) + 0.42 * pow(glow, 72.0));
}

float band(float x, float width, float footprint) {
  float f = abs(fract(x + .5) - .5);
  float resolved = 1.0 - smoothstep(.32, .86, footprint);
  return mix(width*2.0, 1.0-smoothstep(width-.5*footprint, width+.5*footprint, f), resolved);
}

// Regular masonry bays and continuous podium glazing use the surveyed span. At
// distance, band() integrates coverage rather than leaving a one-pixel grille.
vec3 blockFacade(vec3 N, vec3 V, vec3 stone, vec3 daylight, float sun, float altitude, float spec, float form) {
  bool plinth = form == 3.;
  bool endWall = form == 2.;
  float pick = v_material.y;
  float nominal = plinth ? 4.15 : mix(2.86,3.21,pick);
  float rows = max(1.,floor(v_building_height/nominal + .5));
  float floorH = v_building_height / rows;
  float bay = plinth ? mix(3.65,4.55,pick) : mix(2.85,3.54,pick);
  vec2 uv = vec2(v_wall_u/bay,v_z_above_base/floorH + .09);
  vec2 fp = max(fwidth(uv),vec2(.001));
  float detail = 1.-smoothstep(.23,.74,max(fp.x,fp.y));
  float jamb = endWall ? .305 : plinth ? .070 : .163;
  float spandrel = plinth ? .183 : .218;
  float opening = (1.-band(uv.x,jamb,fp.x))*(1.-band(uv.y,spandrel,fp.y));
  float pier = band(uv.x/4.+.125,endWall ? .14 : plinth ? .038 : .093,fp.x/4.);
  opening *= (1.-pier)*smoothstep(1.45,2.8,v_building_height);

  vec3 mineral = mix(vec3(.60,.56,.47),vec3(.51,.53,.52),pick);
  if (pick>.76) mineral = mix(mineral,vec3(.50,.345,.25),.58);
  mineral = mix(mineral,stone,plinth ? .39 : .17);
  if (v_custom_tint.r>=0.) mineral = stone;
  vec3 wall = mineral*daylight;
  float room = .52;
  if (detail>.001) room = mix(room,hash2(floor(uv*vec2(.5,1.)),pick+2.1),detail);
  float facing = clamp(abs(dot(N,V)),0.,1.);
  vec3 skyGlass = mix(u_ground_bounce*.16,u_sky_horizon*.48,.26+.54*altitude);
  vec3 glass = mix(vec3(.074,.122,.137)*daylight,skyGlass,(plinth ? .31 : .18)+.25*(1.-facing));
  glass *= .77+.43*room;
  glass += u_sun_color*spec*(plinth ? .14 : .065);
  float litRoom = mix(.038,.30*smoothstep(.72,.92,room),detail);
  glass += vec3(1.,.71,.42)*u_night_emissive*litRoom;
#ifdef STREET_DETAIL
  float distanceM = length(u_camera_pos_m-v_world_pos_m);
  float close = detail*(1.-smoothstep(46.,155.,distanceM));
  if (close>.001 && !endWall) {
    vec3 localReflection = streetReflection(skyGlass,reflect(-V,N),uv,distanceM);
    float lobby = plinth ? 1.-smoothstep(3.2,5.2,v_z_above_base+v_base_height) : 0.;
    vec3 roomColor = interior(V,N,uv,fp,vec2(bay,floorH),room,lobby,vec3(1.,.74,.49));
    glass = mix(glass,roomColor*.48+localReflection*(.22+.19*(1.-facing)),close*(plinth ? .68 : .37));
  }
#endif

  // Shallow reveals and a projecting sill read as thickness at close scale.
  // Their highlight follows the incident light and disappears into the mean at distance.
  float reveal = band(uv.y+spandrel+.046,.045,fp.y);
  float side = sign(dot(u_sun_dir.xy,vec2(-N.y,N.x)));
  reveal += band(uv.x+side*(jamb+.03),.027,fp.x);
  glass *= 1.-detail*.28*min(1.,reveal);
  float sash = band(uv.x-.5,.014,fp.x);
  glass = mix(glass,mineral*daylight*.72,sash*detail*.70);
  float sill = band(uv.y-spandrel+.025,.025,fp.y);
  wall *= 1.+.19*sill*sun-(plinth ? .18 : .065)*band(uv.y-.04,.047,fp.y);
  vec3 surface = mix(wall,glass,opening);
  float ground = 1.-smoothstep(0.,4.4,v_z_above_base+v_base_height);
  float eave = 1.-smoothstep(0.,.72,v_building_height-v_z_above_base);
  return surface*(1.-.17*ground-.18*eave);
}

vec3 facade(vec3 N, vec3 V, vec3 stone, vec3 daylight, float sun, float altitude, float spec) {
  float height = v_building_height + v_base_height;
  float seed = v_material.x;
  float pick = v_material.y;
  float tower = smoothstep(14.0, 62.0, height);
  bool authored = v_surface_role > 1.5;
  float form = floor(v_material.x*8.);
  if (!authored && form>.5) return blockFacade(N,V,stone,daylight,sun,altitude,spec,form);
  bool fullyGlazed = authored || (height > 48.0 && pick < .68);
  float floorH = authored ? 4.15 : v_material.z;
  float bay = authored ? 2.16 : v_material.w;
  float podium = 1.0-smoothstep(4.8,6.2,v_z_above_base + v_base_height);
  float vertical = smoothstep(0.35,0.58,pick);
  vec2 uv = vec2(v_wall_u / bay, (v_z_above_base+v_base_height) / floorH);
  vec2 fp = max(fwidth(uv),vec2(.0003));
  float a = mix(.125,.029,tower);
  float b = mix(.184,.083,tower);
  vec2 frameWidth = fullyGlazed ? vec2(.022,.035) : vec2(a+vertical*.046,b-vertical*.029);
  frameWidth *= 1.0-podium*.4;
  float mullion = band(uv.x,frameWidth.x,fp.x);
  float slab = band(uv.y,frameWidth.y,fp.y);
  float frame = max(mullion,slab);
  float fin = band(uv.x/4.,mix(.008,.019,vertical),fp.x/4.);
  float belt = band(uv.y/12.,.017,fp.y/12.)*tower;
  float lintel = band(uv.y+.18,.048,fp.y);
  float clarity = 1.0-smoothstep(.24,1.05,max(fp.x,fp.y));
  vec2 room = floor(uv);
  float roomValue = .50, suite = .53, level = .58;
  if (clarity > .001) {
    roomValue = hash2(room,seed);
    suite = hash2(vec2(floor(room.x/3.),room.y),seed+.37);
    level = hash2(vec2(1.,room.y),seed+1.);
  }
  float blinds = smoothstep(.27,.88,suite) * (1.0-smoothstep(.07,.35,abs(fract(uv.y)-.69)));
  float reveal = band(uv.y + frameWidth.y + .049,.057,fp.y);
  vec3 ink = mix(vec3(.032,.069,.106),vec3(.114,.164,.179),pick);
  // A handful of coherent material families, repeated by footprint rather
  // than per window. Separate brushed bronze and pale porcelain from blue glass.
  vec3 coating = mix(vec3(.31,.66,1.03),vec3(.62,.93,1.02),pick);
  if (pick < .16) {
    ink = vec3(.144,.128,.112);
    coating = vec3(.85,.78,.68);
  } else if (pick < .30) {
    ink = vec3(.07,.154,.176);
    coating = vec3(.46,.80,.82);
  } else if (pick > .68) {
    ink = vec3(.076,.083,.086);
    coating = vec3(.82,.87,.96);
  }
  if (authored) {
    ink = v_custom_tint;
    coating = mix(vec3(.47,.79,1.12),vec3(1.08,.93,.79),clamp(ink.r*2.,0.,1.));
  }
  vec3 pane = mix(ink * daylight, vec3(.006,.015,.035), .76*u_night_emissive);
  vec3 R = reflect(-V,N);
  float fresnel = pow(1.0-clamp(abs(dot(N,V)),.0,1.),3.);
  vec3 reflected = reflectedEnvironment(R, altitude);
#ifdef STREET_DETAIL
  float distanceM=length(u_camera_pos_m-v_world_pos_m);
  reflected=streetReflection(reflected,R,uv,distanceM);
#endif
  float gloss = (fullyGlazed ? .44 : .21) + .35*fresnel;
  pane = mix(pane, reflected*coating,
             min(.9, gloss*u_glass_boost));
  float along = mix(.93,1.07,hash2(vec2(floor(uv.x/4.),.0),seed));
  float unit = mix(.72,1.17,roomValue*.32+suite*.47+level*.21);
  float striation = mix(1.,along,1.-smoothstep(.46,1.32,fp.x/4.));
  pane *= striation * mix(1.,unit*(1.-blinds*.23-reveal*.15),clarity);
  pane *= 1.0 - .21*lintel - .29*belt;
  pane += spec*u_sun_color*(.30+.64*fresnel);
  vec3 frameTone = fullyGlazed ? mix(vec3(.22,.28,.32),vec3(.60,.63,.60),pick) : stone;
  if (!authored && pick < .16) frameTone=vec3(.57,.41,.28);
  vec3 opaque = frameTone * daylight * (1.0-.22*slab);
  vec3 led = mix(vec3(1.,.52,.19),vec3(1.,.88,.62),level);
  if (suite>.9) led=mix(led,vec3(.45,.79,1.),.70);
  float occupied = smoothstep(.62-podium*.28,.72-podium*.28,suite) * smoothstep(.16,.32,level);
  float glow = mix(.035,occupied*mix(.16,1.18,roomValue)*(1.-.63*blinds),clarity);
  pane += led*glow*u_night_emissive*mix(.67,1.,step(5.8,v_building_height));
#ifdef STREET_DETAIL
  float detail=1.-smoothstep(76.,186.,distanceM);
  if (detail>0.) {
    float activeSuite=clamp(occupied+podium*.83,.0,1.);
    vec3 roomLight=interior(V,N,uv,fp,vec2(bay,floorH),suite,podium,led);
    float coatingWeight=clamp(.33+fresnel*.46+.10*podium-.29*u_night_emissive,.0,.88);
    vec3 glazing=roomLight*mix(.05,1.,activeSuite)+coating*reflected*coatingWeight;
    vec3 bayColor=glazing*(1.-blinds*.29-reveal*.24)+ink*daylight*.33;
    pane=mix(pane,bayColor,detail*.86);
    // Make the edge thickness independent of bay size. Recess the glass
    // behind the stone, a slim aluminium rebate and the top transom.
    vec2 size=vec2(bay,floorH);
    vec2 edge=(min(fract(uv),1.-fract(uv))-frameWidth)*size;
    float inset=min(edge.x,edge.y);
    float blur=max(.003,.55*max(fp.x*bay,fp.y*floorH));
    float resolved=detail*(1.-smoothstep(.046,.20,blur));
    float rim=1.-smoothstep(.048-blur,.048+blur,inset);
    float bevel=1.-smoothstep(.014-blur,.014+blur,abs(inset-.013));
    float divider=band(uv.x-.5,.019/bay,fp.x);
    float transom=band(uv.y-.684,.023/floorH,fp.y);
    float metal=max(rim,max(divider,transom*max(podium,.41)));
    float occlusion=1.-smoothstep(.035,.235+blur,inset);
    vec3 alloy=mix(vec3(.042,.058,.070),frameTone*.33,.34)
               *daylight + .060*reflected;
    pane*=1.-resolved*.37*occlusion;
    pane=mix(pane,alloy+daylight*.20*bevel,resolved*metal);
    float seam=max(band(uv.x,.005/bay,fp.x),band(uv.y*2.,.014/floorH,fp.y));
    float panel=hash2(floor(uv*vec2(1.,2.)),seed+4.5);
    float shadow=1.-smoothstep(.008-blur,.073+blur,abs(inset));
    opaque*=1.+resolved*(.08*(panel-.5)-.42*seam-.28*shadow);
    opaque+=resolved*daylight*.13*bevel;
  }
#endif
  // Once individual window bays are subpixel, conserve the cladding
  // contribution instead of reducing every tower to a dark glass block.
  float unresolved = smoothstep(.31,.91,max(fp.x,fp.y));
  float coverage = 1. - (1. - 2.*frameWidth.x)*(1. - 2.*frameWidth.y);
  vec3 surface = mix(pane,opaque,mix(frame,coverage,unresolved));
  surface = mix(surface,daylight*frameTone*(1.0+.15*spec),fin*mix(.17,.74,vertical));
  float nearGround = 1.-smoothstep(0.,7.,v_z_above_base+v_base_height);
  float underRoof = 1.-smoothstep(.0,1.1,v_building_height-v_z_above_base);
  surface *= (1.0-.26*nearGround-.13*underRoof) * (.82+.18*sun);
  return surface;
}

void main() {
  vec3 N = normalize(v_normal_enu);
  vec3 toCam = u_camera_pos_m - v_world_pos_m;
  vec3 V = toCam / max(.01,length(toCam));
  float day = u_is_street_mode;
  float sun = sunVisibility(v_world_pos_m,N);
  float ndl = max(dot(N,u_sun_dir),.0);
  float sky = smoothstep(-.35,1.,N.z);
  float top = v_z_above_base+v_base_height;
  float altitude = smoothstep(0.,175.,top);
  float pick = v_material.y;
  vec3 fill = mix(u_ground_bounce,u_sky_horizon,.48+.42*sky) * (.28+.098*sky+.063*altitude);
  vec3 direct = u_sun_color * ndl * u_sun_intensity * sun;
  vec3 daylight = fill + direct;
  vec3 halfVector=u_sun_dir+V;
  vec3 H=halfVector*inversesqrt(max(dot(halfVector,halfVector),.00001));
  float spec=pow(max(0.,dot(N,H)),58.)*sun*ndl;
  vec3 stone=mix(vec3(.65,.50,.36),vec3(.37,.42,.46),pick);
  stone = mix(stone,vec3(.73,.65,.51),smoothstep(.60,.80,pick));
  if (pick>.91) stone=vec3(.51,.299,.182);
  if (pick>.26 && pick<.49) stone=vec3(.70,.71,.68);
  if (v_custom_tint.r>=0. && v_surface_role<1.5) {
    stone=mix(stone,pow(clamp(v_custom_tint,.0,1.),vec3(2.2)),.59);
  }
  vec3 rgb;
#ifdef STREET_DETAIL
  vec3 spillColor=v_custom_tint;
#endif
  if(v_surface_role<.5 || v_surface_role==2.) {
    rgb = facade(N,V,stone,daylight,sun,altitude,spec);
  } else if(v_surface_role<1.5) {
    vec3 edgePx = v_roof_edges / max(fwidth(v_roof_edges),vec3(.00001));
    float edgeDistance = min(edgePx.x,min(edgePx.y,edgePx.z));
    float metres = max(length(dFdx(v_world_pos_m.xy)), length(dFdy(v_world_pos_m.xy)));
    float rim = min(2.,.53/max(.01,metres));
    float trim = (1.-smoothstep(max(.0,rim-.55),rim+.5,edgeDistance))*min(1.,rim);
    float well = 1.-smoothstep(0.,min(13.,2.4/max(.01,metres)),edgeDistance);
    vec3 zinc = mix(vec3(.135,.18,.20),vec3(.36,.35,.32),pick);
    vec3 roof = mix(stone*.78,zinc,.50+.32*smoothstep(18.,64.,v_building_height));
    float form = floor(v_material.x*8.);
    bool narrow = form == 1.;
    if (narrow) {
      // A quieter weathered mineral or coated-metal finish for short spans.
      vec3 finish = mix(vec3(.234,.263,.268),vec3(.40,.351,.286),pick);
      if (pick>.72) finish = mix(finish,vec3(.37,.24,.181),.54);
      roof = mix(roof,finish,v_custom_tint.r<0. ? .76 : .21);
    }
    if (v_custom_tint.r<0.) {
      vec2 local = v_custom_tint.gb*72.;
      vec2 metersPerPixel = max(fwidth(local),vec2(.001));
      float join = band(local.y/(narrow ? 1.15 : 4.8),.026,metersPerPixel.y/(narrow ? 1.15 : 4.8));
      float crossJoint = band(local.x/(narrow ? 8.4 : 5.8),.012,metersPerPixel.x/(narrow ? 8.4 : 5.8));
      roof *= 1.-.18*join-.075*crossJoint;
      // Wide decks can show the existing atlas; narrow rows retain their own
      // roof finish instead of repeating the same bank of plant on every house.
      vec2 du = dFdx(v_custom_tint.gb), dv = dFdy(v_custom_tint.gb);
      float relief = (1.-smoothstep(1.45,4.0,metres))*(1.-.75*well);
      if (!narrow && u_has_roof>.5 && relief>.005) {
        vec3 equipment=textureGrad(u_roof_services,v_custom_tint.gb,du,dv).rgb;
        roof *= mix(vec3(1.),clamp(equipment/.565,vec3(.48),vec3(1.42)),relief*(form==3. ? .45 : .74));
      }
    }
    rgb = roof * daylight * (1.-.29*well) + u_sky_horizon*trim*.19;
  } else if (v_surface_role == 3.) {
    float fresnel = pow(1.-clamp(abs(dot(V,N)),0.,1.),2.);
    rgb = v_custom_tint*(daylight*.61 + reflectedEnvironment(reflect(-V,N),altitude)*(.53+.36*fresnel));
    rgb += u_sun_color*spec*.66;
  } else if (v_surface_role == 6.) {
    rgb = v_custom_tint * (daylight + .10 + 1.1*u_night_emissive);
  } else if (v_surface_role == 9.) {
    // The upper canopy is built of overlapping, curved branch sprays.
    // Use coverage, rather than alpha blending in arbitrary triangle order.
    vec4 leaves=texture(u_branches,vec2(v_wall_u,v_custom_tint.b));
    if (u_has_foliage < .5 || leaves.a < .48) discard;
    float back=max(.0,dot(-V,u_sun_dir));
    float light=.48+.45*abs(dot(N,u_sun_dir))+.31*back;
    vec3 color=pow(leaves.rgb,vec3(2.2))*mix(vec3(.72,1.03,.89),vec3(1.31,1.09,.72),pick);
#ifdef STREET_DETAIL
    spillColor=color;
#endif
    rgb=color*(fill*1.02+u_sun_color*light*(.26+.74*sun)*u_sun_intensity)*(.48+.63*smoothstep(min(2.,v_building_height*.45),v_building_height,top));
  } else if (v_surface_role == 8.) {
    float grain=.36*hash2(floor(vec2(v_wall_u*32.,top*6.)),pick)+.64*hash2(floor(vec2(v_wall_u*11.,top*1.5)),pick);
    rgb=v_custom_tint*(fill+direct)*(.60+grain*.68)*(.62+.38*smoothstep(.0,.62,top));
  } else if (v_surface_role == 7.) {
    vec3 leaf = v_custom_tint*mix(vec3(.52,.84,.7),vec3(1.16,1.12,.7),pick);
    float transmittance = max(.0,dot(-N,u_sun_dir));
    rgb = leaf*(fill*.91 + direct + u_sun_color*transmittance*.24*sun)*(.48+.54*smoothstep(0.,v_building_height,top));
  } else {
    rgb = v_custom_tint*daylight;
  }
  if (v_surface_role==7. || v_surface_role==9.) {
    rgb*=mix(vec3(.55,.42,.67),vec3(1.),day);
  }
  if (v_surface_role>=2. && v_surface_role<=4. && v_building_height>150.) {
    float crown=smoothstep(.88,.991,top/v_building_height);
    vec3 wash=mix(vec3(.17,.52,1.),vec3(1.,.54,.21),smoothstep(.54,.77,pick));
    float rib = v_surface_role==3. ? .127 : .0;
    rgb+=wash*u_night_emissive*(rib+(.26+rib)*crown*crown);
  }
#ifdef STREET_DETAIL
  if (v_surface_role>=7. && v_surface_role<=9.) {
    rgb+=lampLight(N)*spillColor;
  }
#endif
  // Selection accents the glazed surface and lights the plinth. No opaque
  // duplicate of the unmodelled footprint can fill an open lattice or arch.
  if (u_office_seed>1.5 && abs(v_material.x-u_office_seed)<.01) {
    float rim = pow(1.-clamp(abs(dot(N,V)),0.,1.),2.);
    float light = 1.-smoothstep(1.,18.,top);
    rgb += vec3(.002,.15,.13)*(.11+.44*rim+light*.74);
  }
  // Tone-map once in linear space. Horizon haze acts on the displayed colour.
  rgb = max(vec3(0.),rgb*mix(.63,.84,day));
  rgb = (rgb*(2.51*rgb+.03))/(rgb*(2.43*rgb+.59)+.14);
  rgb = pow(clamp(rgb,0.,1.),vec3(1./2.2));
  float range = max(.0,length(toCam.xy)-max(230.,u_camera_pos_m.z*.85));
  float fog = 1.-exp(-range*.000107);
  vec3 finalRgb=mix(rgb,u_fog_color,min(.96,fog*(1.+u_evening*.52)));
  float opacity=u_opacity;
#ifdef STREET_DETAIL
  // Fade to the atmosphere already drawn behind the district. This also
  // reveals the actual sky colour above a roof at the limits of the mesh.
  float edge=streetEdge(v_world_pos_m.xy);
  if (edge>=1.) discard;
  finalRgb=mix(finalRgb,u_fog_color,.76*edge);
  opacity*=1.-edge;
#endif
  fragColor=vec4(finalRgb*opacity,opacity);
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
