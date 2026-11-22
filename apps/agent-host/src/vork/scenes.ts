import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type VorkMaterialStyle = "gold" | "titanium" | "crystal" | "obsidian";

export interface VorkSceneCustomization {
  title?: string;
  subtitle?: string;
  materialStyle?: VorkMaterialStyle;
}

export interface VorkPresetDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  thumb: string;
  defaultResolution: [number, number];
  supportsCustomization?: boolean;
  buildScene: (resolution: [number, number], customization?: VorkSceneCustomization) => Record<string, unknown>;
}

type Vec3 = [number, number, number];

export function resolveVorkExamplesDir(): string | null {
  const candidates = [
    process.env.VORK_EXAMPLES_DIR,
    process.env.VORK_BIN ? path.resolve(path.dirname(process.env.VORK_BIN), "../lib/vork/examples") : undefined,
    path.join(os.homedir(), ".local/lib/vork/examples"),
    "/usr/local/lib/vork/examples",
    "/opt/homebrew/lib/vork/examples",
  ].filter(Boolean) as string[];

  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return null;
}

function hasCorinthGlTf(): boolean {
  const dir = resolveVorkExamplesDir();
  return Boolean(dir && existsSync(path.join(dir, "black-hole", "assets", "corinth", "scene.gltf")));
}

function hasForestHdr(): boolean {
  const dir = resolveVorkExamplesDir();
  return Boolean(dir && existsSync(path.join(dir, "assets", "forest_slope_1k.hdr")));
}

/**
 * Multi-stage Karis Bloom Pyramid (ported from voyager-so/vork examples/compositor_graph.py)
 * plus optional radial chromatic lens dispersion (examples/compositor-effects/chromatic-dispersion.slang).
 */
function buildKarisBloomCompositor(
  resolution: [number, number],
  options?: { threshold?: number; strength?: number; radius?: number; dispersion?: number },
): Record<string, unknown>[] {
  const threshold = options?.threshold ?? 1.0;
  const strength = options?.strength ?? 0.055;
  const radius = options?.radius ?? 0.32;
  const dispersion = options?.dispersion ?? 0;

  const divisor = 2;
  const size: [number, number] = [Math.ceil(resolution[0] / divisor), Math.ceil(resolution[1] / divisor)];
  const levels = Math.max(2, Math.min(7, Math.floor(Math.log2(Math.max(2, Math.min(size[0], size[1]) * radius)))));

  const graph: Record<string, unknown>[] = [
    {
      name: "bloom.original",
      material: {
        program: {
          source:
            "import vork; struct Inputs { Image source; }; float4 composite(CompositeContext c, Inputs i) { return compositor_load(i.source,int2(c.uv*c.size)); }",
        },
        inputs: { source: { channel: "color" } },
      },
    },
    {
      name: "bloom.0",
      resolution: size,
      material: {
        program: "std/bloom",
        inputs: {
          stage: "prepare",
          divisor,
          threshold,
          original: { node: "bloom.original" },
          source: { node: "bloom.original" },
        },
      },
    },
  ];

  let prevName = "bloom.0";
  for (let level = 1; level < levels; level++) {
    const stepSize: [number, number] = [Math.max(1, size[0] >> level), Math.max(1, size[1] >> level)];
    const name = `bloom.${level}`;
    graph.push({
      name,
      resolution: stepSize,
      material: {
        program: "std/bloom",
        inputs: {
          stage: "downsample",
          karis: level === 1,
          source: { node: prevName },
        },
      },
    });
    prevName = name;
  }

  for (let level = levels - 2; level >= 0; level--) {
    const stepSize: [number, number] = [Math.max(1, size[0] >> level), Math.max(1, size[1] >> level)];
    const name = `bloom.up.${level}`;
    graph.push({
      name,
      resolution: stepSize,
      material: {
        program: "std/bloom",
        inputs: {
          stage: "upsample",
          fine: { node: `bloom.${level}` },
          source: { node: prevName },
        },
      },
    });
    prevName = name;
  }

  graph.push({
    name: "bloom.combined",
    resolution: 1,
    material: {
      program: "std/bloom",
      inputs: {
        stage: "combine",
        original: { node: "bloom.original" },
        source: { node: prevName },
        levels,
        strength,
      },
    },
  });

  if (dispersion > 0) {
    graph.push({
      material: {
        program: {
          source: `import vork;
public struct Inputs { float dispersion = ${dispersion.toFixed(4)}; };
public float4 composite(CompositeContext ctx, Inputs inputs) {
  float2 uv = ctx.uv;
  float4 center = compositor_sample(uv);
  if (inputs.dispersion <= 0.) return center;
  float2 p = (uv - .5) * 2.;
  float radius2 = dot(p, p);
  float amount = clamp(inputs.dispersion, 0., 1.);
  float red_scale = 1. / (1. + sqrt(max(1. - amount * radius2, 0.)));
  float blue_scale = 1. / (1. + sqrt(1. + amount * radius2));
  float4 red = compositor_sample(.5 + p * red_scale);
  float4 blue = compositor_sample(.5 + p * blue_scale);
  float r = red.a > 0. ? red.r / red.a : 0.;
  float b = blue.a > 0. ? blue.b / blue.a : 0.;
  return float4(r * center.a, center.g, b * center.a, center.a);
}`,
        },
      },
    });
  }

  return graph;
}

/* ============================================================================
 * INLINE SLANG SHADERS (from voyager-so/vork official open-source examples)
 * ========================================================================== */

/** Schwarzschild curved-spacetime optical metric (voyager-so/vork examples/black-hole/propagation.slang) */
const SLANG_SCHWARZSCHILD_PROPAGATION = `import vork;
struct Inputs {};
float3 gradient(float3 p) {
    let r=max(length(p),.6);let a=.5;let u=a/r;
    let n=pow(1.+u,3.)/(1.-u);
    let g=-3.*a/(r*(r+a))-a/(r*(r-a));
    let t=saturate((r-500.)/500.);let taper=1.-t*t*(3.-2.*t);
    let derivative=-6.*t*(1.-t)/500.;
    return (n*g*taper+(n-1.)*derivative)/(1.+(n-1.)*taper)*p/r;
}
float redshift(float3 p) {
    let r=max(length(p),.6);let u=.5/r;
    let t=saturate((r-500.)/500.);let taper=1.-t*t*(3.-2.*t);
    return 1.+(pow((1.+u)/(1.-u),4.)-1.)*taper;
}
PropagationStep propagation(PropagationContext ctx,Inputs inputs) {
    PropagationStep s;s.absorbed=length(ctx.position)<=.601;
    let r=length(ctx.position);
    s.distance=min(.02*r,max(r-.6,.0001)*.25);
    let g=gradient(ctx.position);
    var tangent=ctx.direction;
    for(uint j=0u;j<3u;j++) tangent=normalize(ctx.direction+.5*ctx.previous_distance*(g-tangent*dot(g,tangent)));
    s.direction=normalize(ctx.direction+.5*(ctx.previous_distance+s.distance)*(g-tangent*dot(g,tangent)));
    s.radiance=float3(redshift(ctx.position)/redshift(ctx.position+s.direction*s.distance));
    return s;
}`;

/** Planck Blackbody CIE 1931 + Relativistic Doppler Accretion Disk (examples/black-hole/disk.slang) */
const SLANG_BLACKHOLE_DISK = `import vork;
struct Inputs {
    float energy=3.15;float temperature_scale=13800.;float outer_radius=24.;float gravitational_time=.02;
};
uint hash(uint x) {x^=x>>16;x*=0x7feb352du;x^=x>>15;x*=0x846ca68bu;return x^(x>>16);}
float random(uint x) {return float(hash(x)&0xffffffu)/16777216.;}
float gaussian(float wavelength,float centre,float left,float right) {
    let x=(wavelength-centre)*(wavelength<centre ? left : right);
    return exp(-.5*x*x);
}
float3 blackbody(float temperature) {
    var xyz=float3(0.);
    for(uint i=0u;i<21u;i++) {
        let w=380.+20.*float(i);
        let x=1.056*gaussian(w,599.8,.0264,.0323)+.362*gaussian(w,442.,.0624,.0374)-.065*gaussian(w,501.1,.049,.0382);
        let y=.821*gaussian(w,568.8,.0213,.0247)+.286*gaussian(w,530.9,.0613,.0322);
        let z=1.217*gaussian(w,437.,.0845,.0278)+.681*gaussian(w,459.,.0385,.0725);
        let planck=pow(550./w,5.)*(exp(14387769./(550.*6000.))-1.)/
            (exp(min(14387769./(w*max(temperature,100.)),80.))-1.);
        xyz+=float3(x,y,z)*planck*(20./106.8569);
    }
    return max(float3(dot(float3(3.2406,-1.5372,-.4986),xyz),
        dot(float3(-.9689,1.8758,.0415),xyz),dot(float3(.0557,-.204,1.057),xyz)),0.);
}
float disk_flux(float r,float outer) {
    if(r<=6. || r>=outer) return 0.;
    return pow(6./r,3.)*(1.-sqrt(6./r))*(1.-smoothstep(outer-2.,outer,r));
}
float noise(float3 p) {
    let cell=int3(floor(p));let f=frac(p);let w=f*f*(3.-2.*f);
    var value=0.;
    for(int k=0;k<2;k++) for(int j=0;j<2;j++) for(int i=0;i<2;i++) {
        let c=cell+int3(i,j,k);
        let id=hash(uint(c.x))^hash(uint(c.y)+0x1234567u)^hash(uint(c.z)+0x7654321u);
        let weight=lerp(1.-w.x,w.x,float(i))*lerp(1.-w.y,w.y,float(j))*lerp(1.-w.z,w.z,float(k));
        value+=weight*random(id);
    }
    return value;
}
float orbital_phase(float r,float azimuth,float time,float gravitational_time) {
    return azimuth-time/(gravitational_time*pow(r,1.5));
}
float turbulent_field(float r,float phase,float seed) {
    let p=float3(3.*cos(phase),3.*sin(phase),2.*log(r/6.))+seed*float3(71.3,17.7,31.2);
    let fine=float3(14.*cos(phase),14.*sin(phase),8.*log(r/6.))+seed*31.2;
    return .30*noise(p)+.25*noise(fine)+.25*noise(fine*2.13)+.20*noise(fine*4.61);
}
float structure(float r,float azimuth,float time,float gravitational_time) {
    let lifetime=100.*gravitational_time;
    let epoch=floor(time/lifetime);let age=time-epoch*lifetime;
    let old=turbulent_field(r,orbital_phase(r,azimuth,age+lifetime,gravitational_time),epoch-1.);
    let fresh=turbulent_field(r,orbital_phase(r,azimuth,age,gravitational_time),epoch);
    return exp(2.8*(lerp(old,fresh,smoothstep(0.,lifetime,age))-.5));
}
float3 disk_radiance(float3 point,float3 outgoing,float time,Inputs inputs) {
    let rho=length(point);let r=rho*pow(1.+.5/rho,2.);
    let flux=disk_flux(r,inputs.outer_radius);if(flux<=0.) return float3(0.);
    let density=structure(r,atan2(point.z,point.x),time+6.0,inputs.gravitational_time);
    let velocity=normalize(float3(-point.z,0.,point.x));let speed=rsqrt(r-2.);
    let doppler=sqrt(1.-speed*speed)/(1.-speed*dot(outgoing,velocity));
    let temperature=inputs.temperature_scale*pow(flux*density,.25);
    return inputs.energy*blackbody(temperature*doppler);
}
Closure surface(ShadingContext ctx,Inputs inputs) {
    let rho=length(ctx.POSITION);let r=rho*pow(1.+.5/rho,2.);
    let density=structure(r,atan2(ctx.POSITION.z,ctx.POSITION.x),ctx.time+6.0,inputs.gravitational_time);
    let tau=12.*pow(6./r,3.)*density*(1.-smoothstep(inputs.outer_radius-2.,inputs.outer_radius,r));
    Closure c=Closure();c.base_weight=0.;c.specular_weight=0.;c.geometry_thin_walled=true;
    c.geometry_opacity=1.-exp(-tau/max(abs(ctx.incoming.y),.03));
    c.emission_color=disk_radiance(ctx.POSITION,ctx.incoming,ctx.time,inputs);c.emission_luminance=1.;
    return c;
}`;

/** Deep-space Milky Way galactic band & procedural stars (examples/black-hole/environment.slang) */
const SLANG_BLACKHOLE_ENVIRONMENT = `import vork;
struct Inputs {float star_energy=.085;};
uint hash(uint x) {x^=x>>16;x*=0x7feb352du;x^=x>>15;x*=0x846ca68bu;return x^(x>>16);}
float random(uint x) {return float(hash(x)&0xffffffu)/16777216.;}
float3 environment(EnvironmentContext ctx,Inputs inputs) {
    let d=normalize(ctx.direction);let cell=int3(floor(d*128.));
    var value=float3(.000015,.000022,.000045);
    let band=exp(-pow((d.y+.23*d.x-.12*d.z)/.055,2.));
    value+=band*float3(.00016,.00014,.00020);
    for(int k=-1;k<=1;k++) for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++) {
        let c=cell+int3(i,j,k);
        let id=hash(uint(c.x))^hash(uint(c.y)+0x1234567u)^hash(uint(c.z)+0x7654321u);
        if(random(id)>.15) continue;
        let candidate=(float3(c)+float3(random(id+1u),random(id+2u),random(id+3u)))/128.;
        if(abs(length(candidate)-1.)>1./256.) continue;
        let star=normalize(candidate);let distance=length(d-star);let radius=.00055;
        value+=exp(-distance*distance/(2.*radius*radius))*lerp(float3(.5,.65,1.),float3(1.,.65,.3),random(id+999u))*(.8+8.*pow(random(id+117u),6.));
    }
    return value*inputs.star_energy;
}`;

/** Procedural basalt mare & airglow moon lensed into Einstein ring (examples/black-hole/moon.slang) */
const SLANG_BLACKHOLE_MOON = `import vork;
struct Inputs {};
uint hash(uint x) {x^=x>>16;x*=0x7feb352du;x^=x>>15;x*=0x846ca68bu;return x^(x>>16);}
float random(uint x) {return float(hash(x)&0xffffffu)/16777216.;}
float noise(float3 p) {
    let cell=int3(floor(p));let f=frac(p);let w=f*f*(3.-2.*f);
    var value=0.;
    for(int k=0;k<2;k++) for(int j=0;j<2;j++) for(int i=0;i<2;i++) {
        let c=cell+int3(i,j,k);
        let id=hash(uint(c.x))^hash(uint(c.y)+0x1234567u)^hash(uint(c.z)+0x7654321u);
        let weight=lerp(1.-w.x,w.x,float(i))*lerp(1.-w.y,w.y,float(j))*lerp(1.-w.z,w.z,float(k));
        value+=weight*random(id);
    }
    return value;
}
Closure surface(ShadingContext ctx,Inputs inputs) {
    let p=normalize(world_to_object(ctx,ctx.POSITION));
    let mare=noise(p*3.5)+.32*noise(p*9.);
    let dust=noise(p*65.);
    Closure c=Closure();c.base_color=lerp(float3(.085,.075,.068),float3(.72,.75,.78),smoothstep(.38,.85,mare))*(.75+.5*dust);
    c.specular_roughness=.38;c.specular_weight=.65;
    c.emission_color=c.base_color*float3(.12,.65,1.);c.emission_luminance=2.1;
    return c;
}`;

/** Procedural rain-wet stone/obsidian floor with travelling micro-ripples (examples/vfx-neon/wet.slang) */
const SLANG_WET_OBSIDIAN_FLOOR = `import vork;
struct Inputs {
    float3 tint = float3(.012, .016, .024);
    float wetness = 1.0;
};
Closure surface(ShadingContext ctx, Inputs i) {
    Closure c = {};
    float2 p = ctx.POSITION.xz;
    float patch = sin(p.x * 1.45 + sin(p.y * .65)) * sin(p.y * 1.85);
    float puddle = smoothstep(-.22, .62, patch) * i.wetness;
    c.base_color = lerp(i.tint * 1.35, i.tint * .65, puddle);
    c.base_metalness = .28;
    c.specular_roughness = lerp(.11, .016, puddle);
    c.specular_weight = 1.;
    c.coat_weight = lerp(.35, .95, puddle);
    c.coat_ior = 1.333;
    c.coat_roughness = lerp(.045, .008, puddle);
    float a = p.x * 46. + p.y * 29. + 1.8;
    float b = p.x * 89. - p.y * 67. - 2.4;
    float ripple = .0038 * puddle;
    c.geometry_normal = normalize(float3(-ripple * cos(a) - .5 * ripple * cos(b), 1., -.5 * ripple * cos(a) + .35 * ripple * cos(b)));
    return c;
}`;

/** Procedural Damascus Carbon-Titanium wave grain shader using std.procedurals */
const SLANG_DAMASCUS_TITANIUM = `import vork;
import std.procedurals;
struct Inputs {
    float3 base_a = float3(.034, .042, .058);
    float3 base_b = float3(.085, .105, .142);
    float metalness = .95;
};
Closure surface(ShadingContext ctx, Inputs i) {
    Closure c = {};
    float3 p = ctx.POSITION * float3(.65, 2.2, 1.4);
    float warp = noise(p * 1.35, 4., 2.1);
    float band = .5 + .5 * sin((p.x * 4.5 + p.y * 3.6 + warp * 4.2) * 3.14159);
    float fine = noise(p * 6.0, 3., 2.);
    float mixFactor = smoothstep(.2, .8, band * .8 + fine * .2);
    c.base_color = lerp(i.base_a, i.base_b, mixFactor);
    c.base_metalness = i.metalness;
    c.specular_roughness = lerp(.12, .22, 1. - mixFactor);
    c.specular_roughness_anisotropy = .62;
    c.coat_weight = .48;
    c.coat_roughness = .035;
    c.thin_film_weight = .24;
    c.thin_film_thickness = .44 + .08 * mixFactor;
    c.thin_film_ior = 1.48;
    return c;
}`;

/** Procedural glazed celadon ceramic mosaic basin shader (examples/water/ceramic.slang) */
const SLANG_GLAZED_CERAMIC = `import vork;
struct Inputs {};
Closure surface(ShadingContext c, Inputs i) {
    Closure m = {};
    float3 p = c.POSITION * 1.25;
    float2 q = p.xz / .145;
    float2 f = frac(q);
    float edge = min(min(f.x, 1. - f.x), min(f.y, 1. - f.y));
    float grout = 1. - smoothstep(.022, .042, edge);
    float checker = fmod(abs(floor(q.x) + floor(q.y)), 2.);
    float3 tile = lerp(float3(.54, .64, .58), float3(.26, .42, .44), checker);
    float floorMask = (1. - smoothstep(.24, .32, p.y)) * (1. - smoothstep(1.22, 1.28, length(p.xz)));
    m.base_color = lerp(float3(.52, .61, .55), lerp(tile, float3(.16, .18, .16), grout), floorMask);
    m.specular_roughness = .14;
    m.coat_weight = .78;
    m.coat_roughness = .025;
    m.coat_ior = 1.52;
    return m;
}`;

/** Procedural walnut wood plank table with wet lacquer finish (examples/water/table.slang) */
const SLANG_WALNUT_TABLE = `import vork;
import std.procedurals;
struct Inputs {};
Closure surface(ShadingContext c, Inputs i) {
    Closure m = {};
    float3 p = c.POSITION * .45;
    float grain = noise(p * float3(.35, 3., 18.), 8., 3.);
    float longgrain = noise(p * float3(.15, 1., 7.), 4., 3.);
    float board = floor((p.z + 10.) / .42);
    float tint = .86 + .14 * sin(board * 7.13);
    float seam = smoothstep(.008, .016, min(frac((p.z + 10.) / .42), 1. - frac((p.z + 10.) / .42)) * .42);
    m.base_color = lerp(float3(.042, .015, .006), float3(.25, .11, .036), .6 * grain + .4 * longgrain) * tint;
    m.base_color *= lerp(.22, 1., seam);
    float centerWet = 1. - smoothstep(.65, 2.4, length(c.POSITION.xz));
    m.base_color *= lerp(1., .62, centerWet);
    m.specular_roughness = lerp(.24 + .14 * grain, .045, centerWet);
    m.coat_weight = lerp(.25, .92, centerWet);
    m.coat_ior = 1.38;
    m.coat_roughness = .018;
    return m;
}`;

/* ============================================================================
 * PARAMETRIC & PROCEDURAL MESH BUILDERS (from voyager-so/vork Python recipes)
 * ========================================================================== */

function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vecScale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vecNorm(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / len, a[1] / len, a[2] / len];
}

function roundVec(v: Vec3): Vec3 {
  return [+v[0].toFixed(4), +v[1].toFixed(4), +v[2].toFixed(4)];
}

/**
 * Builds a smooth swept-tube mesh along a list of 3D polyline curves
 * (ported from voyager-so/vork examples/vfx-neon/beacon.py).
 */
function buildSweptTubeMesh(
  namePrefix: string,
  curves: { points: Vec3[]; radius: number }[],
  sides = 10,
): { buffers: Record<string, unknown>; geometry: Record<string, unknown> } {
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const indices: number[] = [];

  for (const { points, radius } of curves) {
    if (points.length < 2) continue;
    const base = positions.length;
    for (let k = 0; k < points.length; k++) {
      const prev = points[Math.max(0, k - 1)]!;
      const next = points[Math.min(points.length - 1, k + 1)]!;
      const tangent = vecNorm(vecSub(next, prev));
      const ref: Vec3 = Math.abs(tangent[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
      const u = vecNorm(vecCross(tangent, ref));
      const v = vecNorm(vecCross(tangent, u));
      const p = points[k]!;

      for (let j = 0; j < sides; j++) {
        const angle = (j / sides) * Math.PI * 2;
        const cosA = Math.cos(angle);
        const sinA = Math.sin(angle);
        const n: Vec3 = [
          u[0] * cosA + v[0] * sinA,
          u[1] * cosA + v[1] * sinA,
          u[2] * cosA + v[2] * sinA,
        ];
        positions.push(roundVec(vecAdd(p, vecScale(n, radius))));
        normals.push(roundVec(n));
      }
    }
    for (let k = 0; k < points.length - 1; k++) {
      for (let j = 0; j < sides; j++) {
        const a = base + k * sides + j;
        const b = base + k * sides + ((j + 1) % sides);
        const c = a + sides;
        const d = b + sides;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  return {
    buffers: {
      [`${namePrefix}_pos`]: { type: "vec3", data: positions },
      [`${namePrefix}_norm`]: { type: "vec3", data: normals },
      [`${namePrefix}_idx`]: { type: "u32", data: indices },
    },
    geometry: {
      [namePrefix]: {
        attributes: {
          POSITION: `${namePrefix}_pos`,
          NORMAL: `${namePrefix}_norm`,
        },
        indices: `${namePrefix}_idx`,
      },
    },
  };
}

/**
 * Builds the 6-petal twisted lenticular split-seed lotus sculpture
 * (ported from voyager-so/vork examples/vfx-artifact/build.py).
 */
function buildTwistedLotusPetals(
  centerBase: Vec3,
  scaleFactor = 1.0,
): {
  buffers: Record<string, unknown>;
  geometry: Record<string, unknown>;
  nodes: Record<string, unknown>[];
} {
  const buffers: Record<string, unknown> = {};
  const geometry: Record<string, unknown> = {};
  const nodes: Record<string, unknown>[] = [];

  const rings = 36;
  const sides = 14;

  for (let petal = 0; petal < 6; petal++) {
    const positions: Vec3[] = [];
    const vertexNormals: Vec3[] = [];
    const indices: number[] = [];

    const angle0 = (petal * Math.PI * 2) / 6 + 0.11 * Math.sin(petal * 3);
    const height = 2.15 * (1 + 0.11 * Math.sin(petal * 2.1)) * scaleFactor;

    for (let j = 0; j <= rings; j++) {
      const t = j / rings;
      const a = angle0 + 0.78 * t;
      const profileSin = Math.max(Math.sin(Math.PI * t), 0.08);
      const radius = (0.36 + 0.34 * profileSin + 0.14 * t * t) * scaleFactor;
      const width = 0.25 * Math.pow(profileSin, 0.7) * scaleFactor;
      const thickness = 0.068 * Math.pow(profileSin, 0.6) * scaleFactor;
      const center: Vec3 = [
        centerBase[0] + radius * Math.cos(a),
        centerBase[1] + 0.12 * scaleFactor + height * t,
        centerBase[2] + radius * Math.sin(a),
      ];

      for (let k = 0; k < sides; k++) {
        const b = (k * Math.PI * 2) / sides;
        const cosB = Math.cos(b);
        const sinB = Math.sin(b);
        const offset: Vec3 = [
          -Math.sin(a) * width * cosB + Math.cos(a) * thickness * sinB,
          0.04 * scaleFactor * sinB,
          Math.cos(a) * width * cosB + Math.sin(a) * thickness * sinB,
        ];
        positions.push(roundVec(vecAdd(center, offset)));
        vertexNormals.push([0, 1, 0]);

        if (j < rings) {
          const q = j * sides + k;
          const z = j * sides + ((k + 1) % sides);
          indices.push(q, q + sides, z, z, q + sides, z + sides);
        }
      }
    }

    // Area-weighted face normal accumulation (matches voyager-so/vork examples/vfx-artifact/build.py)
    const accumNormals: Vec3[] = positions.map(() => [0, 0, 0]);
    for (let tIdx = 0; tIdx < indices.length; tIdx += 3) {
      const i0 = indices[tIdx]!;
      const i1 = indices[tIdx + 1]!;
      const i2 = indices[tIdx + 2]!;
      const fn = vecCross(vecSub(positions[i1]!, positions[i0]!), vecSub(positions[i2]!, positions[i0]!));
      for (const vIdx of [i0, i1, i2]) {
        accumNormals[vIdx]![0] += fn[0];
        accumNormals[vIdx]![1] += fn[1];
        accumNormals[vIdx]![2] += fn[2];
      }
    }
    for (let vIdx = 0; vIdx < positions.length; vIdx++) {
      vertexNormals[vIdx] = roundVec(vecNorm(accumNormals[vIdx]!));
    }

    const name = `lotus_petal_${petal}`;
    buffers[`${name}_pos`] = { type: "vec3", data: positions };
    buffers[`${name}_norm`] = { type: "vec3", data: vertexNormals };
    buffers[`${name}_idx`] = { type: "u32", data: indices };
    geometry[name] = {
      attributes: { POSITION: `${name}_pos`, NORMAL: `${name}_norm` },
      indices: `${name}_idx`,
    };
    // Open lenticular shells use opaque metallic & glazed ceramic materials (per vork help materials --all)
    const mat = petal % 3 === 0 ? "lotus_bronze" : petal % 3 === 1 ? "lotus_celadon" : "lotus_champagne";
    nodes.push({
      type: "mesh",
      name,
      geometry: name,
      materials: [mat],
    });
  }

  return { buffers, geometry, nodes };
}

/**
 * Builds the Schwarzschild black-hole tapered photosphere annulus mesh and space debris
 * (ported from voyager-so/vork examples/black-hole/generate.py).
 */
function buildBlackHoleMeshes(): {
  buffers: Record<string, unknown>;
  geometry: Record<string, unknown>;
} {
  const arealToIsotropic = (r: number) => (r - 1 + Math.sqrt(r * (r - 2))) / 2;
  const inner = arealToIsotropic(6);
  const outer = arealToIsotropic(24);
  const rings = 12;
  const sectors = 144;

  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const indices: number[] = [];

  const addTri = (a: Vec3, b: Vec3, c: Vec3) => {
    const n = roundVec(vecNorm(vecCross(vecSub(b, a), vecSub(c, a))));
    const start = positions.length;
    positions.push(roundVec(a), roundVec(b), roundVec(c));
    normals.push(n, n, n);
    indices.push(start, start + 1, start + 2);
  };

  for (let j = 0; j < rings; j++) {
    const r0 = inner * Math.pow(outer / inner, j / rings);
    const r1 = inner * Math.pow(outer / inner, (j + 1) / rings);
    for (let k = 0; k < sectors; k++) {
      const t0 = (2 * Math.PI * k) / sectors;
      const t1 = (2 * Math.PI * (k + 1)) / sectors;
      const y0 = 1.2 * Math.sin((Math.PI * (r0 - inner)) / (outer - inner));
      const y1 = 1.2 * Math.sin((Math.PI * (r1 - inner)) / (outer - inner));

      const a: Vec3 = [r0 * Math.cos(t0), y0, r0 * Math.sin(t0)];
      const b: Vec3 = [r1 * Math.cos(t0), y1, r1 * Math.sin(t0)];
      const c: Vec3 = [r1 * Math.cos(t1), y1, r1 * Math.sin(t1)];
      const d: Vec3 = [r0 * Math.cos(t1), y0, r0 * Math.sin(t1)];
      addTri(a, c, b);
      addTri(a, d, c);

      const aBot: Vec3 = [a[0], -a[1], a[2]];
      const bBot: Vec3 = [b[0], -b[1], b[2]];
      const cBot: Vec3 = [c[0], -c[1], c[2]];
      const dBot: Vec3 = [d[0], -d[1], d[2]];
      addTri(aBot, bBot, cBot);
      addTri(aBot, cBot, dBot);
    }
  }

  return {
    buffers: {
      annulus_pos: { type: "vec3", data: positions },
      annulus_norm: { type: "vec3", data: normals },
      annulus_idx: { type: "u32", data: indices },
    },
    geometry: {
      annulus: {
        attributes: { POSITION: "annulus_pos", NORMAL: "annulus_norm" },
        indices: "annulus_idx",
      },
    },
  };
}

function roundedRectPts(cx: number, cy: number, width: number, height: number, radius: number, cornerSteps = 8): [number, number][] {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(radius, hw * 0.9, hh * 0.9);
  const corners: { x: number; y: number; startAngle: number }[] = [
    { x: cx + hw - r, y: cy + hh - r, startAngle: 0 },
    { x: cx - hw + r, y: cy + hh - r, startAngle: Math.PI / 2 },
    { x: cx - hw + r, y: cy - hh + r, startAngle: Math.PI },
    { x: cx + hw - r, y: cy - hh + r, startAngle: (3 * Math.PI) / 2 },
  ];
  const pts: [number, number][] = [];
  for (const c of corners) {
    for (let i = 0; i <= cornerSteps; i++) {
      const a = c.startAngle + (i / cornerSteps) * (Math.PI / 2);
      pts.push([+(c.x + Math.cos(a) * r).toFixed(4), +(c.y + Math.sin(a) * r).toFixed(4)]);
    }
  }
  return pts;
}

function polygonPts(r: number, n = 6): [number, number][] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return [+(Math.cos(a) * r).toFixed(4), +(Math.sin(a) * r).toFixed(4)];
  });
}

function resolveDisplayFont(text: string, variant: "title" | "subtitle"): string {
  const hasNonAscii = /[^\u0020-\u007e]/.test(text);
  const candidates = hasNonAscii
    ? [
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
      ]
    : variant === "title"
      ? [
          "/System/Library/Fonts/Supplemental/Arial Black.ttf",
          "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
          "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
      : [
          "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
          "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
          "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0]!;
}

/* ============================================================================
 * 1. SCHWARZSCHILD BLACK HOLE & CORINTH STARSHIP (quantum_prism)
 *    Ported from voyager-so/vork official examples/black-hole
 * ========================================================================== */
export function buildQuantumPrismScene(resolution: [number, number]): Record<string, unknown> {
  const bhMesh = buildBlackHoleMeshes();
  const useCorinth = hasCorinthGlTf();

  const shipNode: Record<string, unknown> = useCorinth
    ? {
        type: "node",
        name: "corinth_carrier",
        translation: [-14.2, 5.1, 14.2],
        rotation: [0.4763908, -0.3276711, -0.6605189, 0.4789555],
        children: [
          {
            type: "asset",
            name: "cargo_ship",
            file: "assets/corinth/scene.gltf",
            translation: [0, -1.9985, 12.6141],
            scale: [0.23836, 0.23836, 0.23836],
          },
        ],
      }
    : {
        type: "mesh",
        name: "probe_craft",
        translation: [-13.5, 4.8, 16.0],
        rotation: { euler: [0.35, 0.72, -0.24] },
        geometry: { std: "extrude", outline: polygonPts(1.4, 6), depth: 0.65, bevel_depth: 0.14, bevel_resolution: 6 },
        materials: ["rock"],
      };

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    propagation: {
      program: "propagation",
      bounds: [
        [-1000, -1000, -1000],
        [1000, 1000, 1000],
      ],
    },
    programs: {
      propagation: { source: SLANG_SCHWARZSCHILD_PROPAGATION },
      disk: { source: SLANG_BLACKHOLE_DISK },
      environment: { source: SLANG_BLACKHOLE_ENVIRONMENT },
      moon: { source: SLANG_BLACKHOLE_MOON },
    },
    materials: {
      disk: { program: "disk" },
      world: { program: "environment" },
      moon: { program: "moon" },
      rock: {
        program: "std/openpbr",
        inputs: {
          base_color: [0.52, 0.34, 0.16],
          specular_roughness: 0.28,
          emission_color: [1.0, 0.38, 0.1],
          emission_luminance: 0.24,
        },
      },
      camera_optics: {
        program: "std/camera",
        inputs: {
          lens: 36.5,
          clip_end: 4000,
        },
      },
    },
    buffers: bhMesh.buffers,
    geometry: {
      ...bhMesh.geometry,
      moon: { std: "sphere", radius: 3.5, segments: 64, rings: 32 },
    },
    nodes: [
      { type: "mesh", name: "annulus", geometry: "annulus", materials: ["disk"] },
      { type: "light", name: "stars", shape: "environment", material: "world", energy: 1 },
      { type: "mesh", name: "moon", translation: [-4.05, -19.36, -89.91], geometry: "moon", materials: ["moon"] },
      shipNode,
      {
        type: "camera",
        name: "camera",
        translation: [2.5191, 12.05, 55.9433],
        rotation: [-0.1057484, 0.0223719, 0.0023797, 0.9941384],
        material: "camera_optics",
      },
    ],
    render: {
      resolution,
      duration: 1,
      background: "environment",
      display: { program: "std/agx" },
      compositor: buildKarisBloomCompositor(resolution, { threshold: 1.0, strength: 0.048, radius: 0.28 }),
    },
  };
}

/* ============================================================================
 * 2. AFTER-RAIN HELICAL NEON SCULPTURE & WET RIPPLED ALLEY (cyber_neon)
 *    Ported from voyager-so/vork official examples/vfx-neon/beacon.py + wet.slang
 * ========================================================================== */
export function buildCyberNeonScene(resolution: [number, number]): Record<string, unknown> {
  // 1. 9 intertwined 3D helical swept tubes (from examples/vfx-neon/beacon.py)
  const orbitCurves: { points: Vec3[]; radius: number }[] = [];
  for (let j = 0; j < 9; j++) {
    const pts: Vec3[] = [];
    const steps = 72;
    for (let s = 0; s <= steps; s++) {
      const t = (s / steps) * Math.PI;
      const a = (j * Math.PI * 2) / 9 + t * 1.18;
      const rad = 1.38 * Math.sin(t);
      pts.push([rad * Math.cos(a), 2.15 + 1.65 * Math.cos(t), rad * Math.sin(a)]);
    }
    orbitCurves.push({ points: pts, radius: 0.021 });
  }
  const orbitMesh = buildSweptTubeMesh("neon_orbit", orbitCurves, 10);

  // 2. 3 Lissajous harmonic core loops (from examples/vfx-neon/beacon.py)
  const amberCurves: { points: Vec3[]; radius: number }[] = [];
  for (let k = 0; k < 3; k++) {
    const pts: Vec3[] = [];
    const steps = 90;
    for (let s = 0; s <= steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      pts.push([0.48 * Math.cos(a), 2.15 + 0.68 * Math.sin(a), 0.32 * Math.sin(a * 2 + k * 1.1)]);
    }
    amberCurves.push({ points: pts, radius: 0.026 });
  }
  const amberMesh = buildSweptTubeMesh("neon_lissajous", amberCurves, 10);

  // 3. Architectural rain-alley dark Damascus columns & portal blades
  const alleyNodes: Record<string, unknown>[] = [];
  for (let i = 0; i < 6; i++) {
    const z = 1.0 - i * 1.9;
    for (const side of [-1, 1]) {
      alleyNodes.push({
        type: "mesh",
        name: `col_${i}_${side > 0 ? "r" : "l"}`,
        translation: [side * 3.15, 2.8, z],
        rotation: { euler: [0, side * -0.15, 0] },
        geometry: { std: "rounded_box", size: [0.42, 5.6, 0.72], radius: 0.04, segments: 6 },
        materials: ["damascus_pillar"],
      });
      if (i % 2 === 1) {
        alleyNodes.push({
          type: "mesh",
          name: `alley_blade_${i}_${side > 0 ? "r" : "l"}`,
          translation: [side * 2.78, 2.65, z - 0.52],
          geometry: { std: "box", size: [0.036, 4.5, 0.036] },
          materials: [i === 3 ? "neon_amber" : "neon_cyan"],
        });
      }
    }
  }

  const isSquare = resolution[0] / resolution[1] < 1.2;

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    programs: {
      wet_floor: { source: SLANG_WET_OBSIDIAN_FLOOR },
      damascus: { source: SLANG_DAMASCUS_TITANIUM },
    },
    materials: {
      wet_alley_floor: {
        program: "wet_floor",
        inputs: { tint: [0.011, 0.015, 0.024], wetness: 1.0 },
      },
      damascus_pillar: {
        program: "damascus",
        inputs: {
          base_a: [0.026, 0.034, 0.048],
          base_b: [0.075, 0.095, 0.132],
          metalness: 0.94,
        },
      },
      neon_cyan: {
        inputs: {
          base_color: [0.18, 0.92, 1.0],
          emission_color: [0.12, 0.86, 1.0],
          emission_luminance: 18.0,
        },
      },
      neon_amber: {
        inputs: {
          base_color: [1.0, 0.56, 0.2],
          emission_color: [1.0, 0.45, 0.12],
          emission_luminance: 24.0,
        },
      },
      dispersive_core: {
        inputs: {
          base_color: [0.98, 0.99, 1.0],
          specular_roughness: 0.014,
          specular_ior: 1.65,
          transmission_weight: 0.98,
          transmission_color: [0.9, 0.97, 1.0],
          transmission_depth: 1.2,
          transmission_dispersion_scale: 1.0,
          transmission_dispersion_abbe_number: 14,
          thin_film_weight: 0.52,
          thin_film_thickness: 0.48,
          coat_weight: 0.5,
          coat_roughness: 0.01,
        },
      },
      dark_wall: {
        inputs: {
          base_color: [0.008, 0.011, 0.018],
          base_metalness: 0.45,
          specular_roughness: 0.42,
        },
      },
    },
    buffers: {
      ...orbitMesh.buffers,
      ...amberMesh.buffers,
    },
    geometry: {
      ...orbitMesh.geometry,
      ...amberMesh.geometry,
    },
    nodes: [
      { type: "mesh", name: "floor", geometry: { std: "grid", size: [140, 140] }, materials: ["wet_alley_floor"] },
      { type: "mesh", name: "far_backdrop", translation: [0, 3.0, -11.5], geometry: { std: "box", size: [14, 7, 0.4] }, materials: ["dark_wall"] },
      ...alleyNodes,
      { type: "mesh", name: "pedestal_ring", translation: [0, 0.08, 0], geometry: { std: "cylinder", radius: 1.45, height: 0.16, segments: 96 }, materials: ["damascus_pillar"] },
      { type: "mesh", name: "pedestal_neon_rim", translation: [0, 0.165, 0], geometry: { std: "torus", radius: 1.44, tube: 0.014, segments: 128, rings: 16 }, materials: ["neon_cyan"] },
      { type: "mesh", name: "neon_orbit_mesh", geometry: "neon_orbit", materials: ["neon_cyan"] },
      { type: "mesh", name: "neon_lissajous_mesh", geometry: "neon_lissajous", materials: ["neon_amber"] },
      {
        type: "mesh",
        name: "prism_seed_core",
        translation: [0, 2.15, 0],
        rotation: { euler: [0.42, 0.65, 0.28] },
        geometry: { std: "extrude", outline: polygonPts(0.36, 6), depth: 0.72, bevel_depth: 0.09, bevel_resolution: 6 },
        materials: ["dispersive_core"],
      },
      {
        type: "mesh",
        name: "outer_halo_ring",
        translation: [0, 2.15, -1.8],
        rotation: { euler: [Math.PI / 2, 0, 0] },
        geometry: { std: "torus", radius: 2.05, tube: 0.024, segments: 128, rings: 20 },
        materials: ["damascus_pillar"],
      },
      {
        type: "light",
        name: "alley_top_soft",
        shape: "rectangle",
        visible_camera: false,
        translation: [0, 6.2, 1.5],
        target: [0, 2.1, 0],
        size: 3.2,
        size_y: 5.0,
        energy: 520,
        color: [0.72, 0.88, 1.0],
      },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.32, 1.68, isSquare ? 6.6 : 7.4],
        target: [0, 1.98, 0],
        focus_object: "prism_seed_core",
        material: {
          program: "std/camera",
          inputs: { lens: 38, use_dof: true, aperture_fstop: 2.8, aperture_blades: 7 },
        },
      },
    ],
    render: {
      resolution,
      duration: 1,
      background: [0.004, 0.006, 0.011],
      display: { program: "std/agx" },
      compositor: buildKarisBloomCompositor(resolution, {
        threshold: 0.95,
        strength: 0.068,
        radius: 0.36,
        dispersion: 0.014,
      }),
    },
  };
}

/* ============================================================================
 * 3. BIOLUMINESCENT LOTUS ARTIFACT, CERAMIC BASIN & FOREST HDR (sunset_solitude)
 *    Ported from voyager-so/vork official examples/vfx-artifact/build.py
 *    + examples/water (ceramic.slang, table.slang, revolve basin)
 *    + examples/assets/forest_slope_1k.hdr
 * ========================================================================== */
export function buildSunsetSolitudeScene(resolution: [number, number]): Record<string, unknown> {
  const lotus = buildTwistedLotusPetals([0, 0.32, 0], 1.15);
  const useHdr = hasForestHdr();
  const isSquare = resolution[0] / resolution[1] < 1.2;

  // Lathe-revolved ceramic basin cross-section (ported from examples/water/make_scene.py BOWL_PROFILE)
  const bowlProfile: [number, number][] = [
    [0, 0.02],
    [1.62, 0.02],
    [1.68, 0.06],
    [1.72, 0.56],
    [1.67, 0.61],
    [1.58, 0.61],
    [1.54, 0.56],
    [1.5, 0.14],
    [0, 0.14],
  ];

  const images: Record<string, unknown> = useHdr
    ? { forest_env: { file: "forest_slope_1k.hdr" } }
    : {};

  const envMaterial: Record<string, unknown> = useHdr
    ? {
        program: "std/environment_image",
        inputs: { image: { image: "forest_env" } },
      }
    : {
        program: "std/sky",
        inputs: {
          aerosol_density: 2.1,
          air_density: 1.2,
          altitude: 120.0,
          ozone_density: 1.6,
          sun_elevation: 0.14,
          sun_rotation: 0.42,
        },
      };

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    images,
    programs: {
      ceramic_tile: { source: SLANG_GLAZED_CERAMIC },
      walnut_wood: { source: SLANG_WALNUT_TABLE },
    },
    materials: {
      env_light: envMaterial,
      walnut_table: { program: "walnut_wood" },
      ceramic_basin: { program: "ceramic_tile" },
      basin_water: {
        inputs: {
          base_weight: 0,
          transmission_weight: 1,
          specular_ior: 1.333,
          specular_roughness: 0.006,
          transmission_color: [0.76, 0.94, 0.96],
          transmission_depth: 0.85,
        },
      },
      lotus_celadon: {
        inputs: {
          base_color: [0.36, 0.46, 0.41],
          base_metalness: 0.25,
          specular_roughness: 0.22,
          coat_weight: 0.82,
          coat_roughness: 0.04,
          coat_ior: 1.54,
        },
      },
      lotus_bronze: {
        inputs: {
          base_color: [0.88, 0.64, 0.34],
          base_metalness: 0.96,
          specular_roughness: 0.18,
          coat_weight: 0.35,
          coat_roughness: 0.06,
        },
      },
      lotus_champagne: {
        inputs: {
          base_color: [0.94, 0.88, 0.78],
          base_metalness: 0.72,
          specular_roughness: 0.15,
          coat_weight: 0.88,
          coat_roughness: 0.03,
          thin_film_weight: 0.35,
          thin_film_thickness: 0.46,
        },
      },
      lotus_crystal: {
        inputs: {
          base_color: [0.98, 0.99, 1.0],
          specular_roughness: 0.015,
          specular_ior: 1.62,
          transmission_weight: 0.97,
          transmission_color: [0.88, 0.98, 0.95],
          transmission_depth: 1.1,
          transmission_dispersion_scale: 1.0,
          transmission_dispersion_abbe_number: 15,
          thin_film_weight: 0.45,
          thin_film_thickness: 0.48,
          coat_weight: 0.45,
          coat_roughness: 0.01,
        },
      },
      bioluminescent_core: {
        inputs: {
          base_color: [0.06, 0.45, 0.34],
          emission_color: [0.12, 1.0, 0.68],
          emission_luminance: 24.0,
        },
      },
      warm_amber_pearl: {
        inputs: {
          base_color: [1.0, 0.72, 0.28],
          emission_color: [1.0, 0.64, 0.22],
          emission_luminance: 32.0,
        },
      },
    },
    buffers: lotus.buffers,
    geometry: {
      ...lotus.geometry,
      basin_mesh: { std: "revolve", profile: bowlProfile, segments: 128 },
    },
    nodes: [
      {
        type: "light",
        name: "hdr_env",
        shape: "environment",
        material: "env_light",
        energy: useHdr ? 0.85 : 1.0,
      },
      {
        type: "light",
        name: "golden_sun",
        shape: "sun",
        energy: useHdr ? 3.2 : 18.0,
        angle: 0.018,
        rotation: { euler: [-0.42, 0.36, 0] },
        color: [1.0, 0.88, 0.72],
      },
      {
        type: "mesh",
        name: "walnut_deck",
        translation: [0, -0.08, 0],
        geometry: { std: "box", size: [26, 0.16, 26] },
        materials: ["walnut_table"],
      },
      {
        type: "mesh",
        name: "ceramic_basin_node",
        geometry: "basin_mesh",
        materials: ["ceramic_basin"],
      },
      {
        type: "mesh",
        name: "water_pool",
        translation: [0, 0.28, 0],
        geometry: { std: "cylinder", radius: 1.51, height: 0.26, segments: 96 },
        materials: ["basin_water"],
      },
      {
        type: "mesh",
        name: "bronze_plinth",
        translation: [0, 0.26, 0],
        geometry: { std: "cylinder", radius: 0.46, height: 0.24, segments: 64 },
        materials: ["lotus_bronze"],
      },
      ...lotus.nodes,
      {
        type: "mesh",
        name: "seed_core",
        translation: [0, 1.52, 0],
        geometry: { std: "capsule", radius: 0.24, height: 1.45, segments: 48, rings: 24 },
        materials: ["bioluminescent_core"],
      },
      {
        type: "mesh",
        name: "upper_pearl",
        translation: [0, 2.42, 0],
        geometry: { std: "sphere", radius: 0.14, segments: 48, rings: 24 },
        materials: ["warm_amber_pearl"],
      },
      {
        type: "mesh",
        name: "orbital_gold_ring_1",
        translation: [0, 1.62, 0],
        rotation: { euler: [0.52, 0.35, -0.38] },
        geometry: { std: "torus", radius: 1.28, tube: 0.026, segments: 128, rings: 24 },
        materials: ["lotus_bronze"],
      },
      {
        type: "mesh",
        name: "orbital_crystal_ring_2",
        translation: [0, 1.62, 0],
        rotation: { euler: [-0.46, 0.28, 0.44] },
        geometry: { std: "torus", radius: 1.54, tube: 0.034, segments: 128, rings: 24 },
        materials: ["lotus_crystal"],
      },
      {
        type: "light",
        name: "practical_warm_key",
        shape: "rectangle",
        visible_camera: false,
        translation: [3.8, 3.6, 3.2],
        target: [0, 1.45, 0],
        size: 2.4,
        size_y: 2.2,
        energy: 420,
        color: [1.0, 0.72, 0.42],
      },
      {
        type: "light",
        name: "cool_rim_fill",
        shape: "rectangle",
        visible_camera: false,
        translation: [-3.6, 2.8, -2.4],
        target: [0, 1.5, 0],
        size: 2.8,
        size_y: 1.8,
        energy: 280,
        color: [0.42, 0.82, 1.0],
      },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.42, 2.38, isSquare ? 6.8 : 7.6],
        target: [0, 1.46, 0],
        focus_object: "seed_core",
        material: {
          program: "std/camera",
          inputs: { lens: 45, use_dof: true, aperture_fstop: 3.0, aperture_blades: 7 },
        },
      },
    ],
    render: {
      resolution,
      duration: 1,
      background: useHdr ? "environment" : [0.05, 0.08, 0.12],
      display: {
        program: "std/agx",
        inputs: useHdr ? { exposure: -0.25 } : { exposure: -2.8 },
      },
      compositor: buildKarisBloomCompositor(resolution, {
        threshold: 1.05,
        strength: 0.052,
        radius: 0.3,
      }),
    },
  };
}

/* ============================================================================
 * 4. VERCEL-SHIP INSPIRED 3D DEVELOPER BADGE & HELICAL TROPHY (personal_monogram)
 *    Combines CNC Damascus-Titanium Lanyard Badge Architecture + Helical Swept
 *    Light Ribbons (beacon.py) + Twisted Crystal Seed + Wet Rippled Obsidian Floor
 * ========================================================================== */

const MONOGRAM_PALETTES: Record<
  VorkMaterialStyle,
  {
    hero: Record<string, unknown>;
    ring: Record<string, unknown>;
    helixPrimary: [number, number, number];
    helixSecondary: [number, number, number];
    keyColor: [number, number, number];
    fillColor: [number, number, number];
  }
> = {
  gold: {
    hero: {
      base_color: [0.98, 0.78, 0.4],
      base_metalness: 0.99,
      specular_roughness: 0.14,
      coat_weight: 0.35,
      coat_roughness: 0.04,
    },
    ring: { base_color: [0.96, 0.75, 0.38], base_metalness: 0.98, specular_roughness: 0.16 },
    helixPrimary: [1.0, 0.64, 0.22],
    helixSecondary: [0.22, 0.88, 1.0],
    keyColor: [1.0, 0.9, 0.74],
    fillColor: [0.35, 0.78, 1.0],
  },
  titanium: {
    hero: {
      base_color: [0.86, 0.9, 0.96],
      base_metalness: 0.97,
      specular_roughness: 0.16,
      coat_weight: 0.3,
      coat_roughness: 0.05,
    },
    ring: { base_color: [0.78, 0.83, 0.9], base_metalness: 0.96, specular_roughness: 0.18 },
    helixPrimary: [0.32, 0.86, 1.0],
    helixSecondary: [0.72, 0.56, 1.0],
    keyColor: [0.94, 0.97, 1.0],
    fillColor: [0.35, 0.74, 1.0],
  },
  crystal: {
    hero: {
      base_color: [0.99, 0.995, 1.0],
      specular_roughness: 0.015,
      specular_ior: 1.64,
      transmission_weight: 0.98,
      transmission_color: [0.92, 0.97, 1.0],
      transmission_depth: 1.1,
      transmission_dispersion_scale: 1.0,
      transmission_dispersion_abbe_number: 14,
      thin_film_weight: 0.55,
      thin_film_thickness: 0.48,
      coat_weight: 0.5,
      coat_roughness: 0.01,
    },
    ring: { base_color: [0.88, 0.91, 0.96], base_metalness: 0.96, specular_roughness: 0.14 },
    helixPrimary: [0.26, 0.92, 1.0],
    helixSecondary: [1.0, 0.48, 0.78],
    keyColor: [1.0, 0.94, 0.88],
    fillColor: [0.3, 0.82, 1.0],
  },
  obsidian: {
    hero: {
      base_color: [0.08, 0.11, 0.16],
      base_metalness: 0.88,
      specular_roughness: 0.11,
      coat_weight: 0.92,
      coat_roughness: 0.02,
      thin_film_weight: 0.48,
      thin_film_thickness: 0.46,
    },
    ring: {
      base_color: [0.2, 0.9, 1.0],
      emission_color: [0.15, 0.85, 1.0],
      emission_luminance: 12,
    },
    helixPrimary: [0.14, 0.92, 1.0],
    helixSecondary: [0.18, 1.0, 0.66],
    keyColor: [0.82, 0.94, 1.0],
    fillColor: [0.18, 0.8, 1.0],
  },
};

export function buildPersonalMonogramScene(
  resolution: [number, number],
  customization?: VorkSceneCustomization,
): Record<string, unknown> {
  const rawTitle =
    (customization?.title ?? "BETTER ME").replace(/[\r\n\t]/g, " ").trim().slice(0, 24) || "BETTER ME";
  const rawSubtitle = (customization?.subtitle ?? "CRAFT · ARCHITECTURE · 2026")
    .replace(/[\r\n\t]/g, " ")
    .trim()
    .slice(0, 40);
  const styleKey: VorkMaterialStyle =
    customization?.materialStyle && customization.materialStyle in MONOGRAM_PALETTES
      ? customization.materialStyle
      : "gold";
  const palette = MONOGRAM_PALETTES[styleKey];

  const titleFont = resolveDisplayFont(rawTitle, "title");
  const subFont = resolveDisplayFont(rawSubtitle || "A", "subtitle");

  const aspect = resolution[0] / resolution[1];
  const isSquare = aspect < 1.2;
  const visualLen = [...rawTitle].reduce((sum, ch) => sum + (/[\u4e00-\u9fff]/.test(ch) ? 1.55 : 1), 0);
  const baseSize =
    visualLen <= 3 ? 1.12 : visualLen <= 6 ? 0.92 : visualLen <= 10 ? 0.78 : visualLen <= 14 ? 0.65 : 0.54;
  const titleSize = isSquare ? baseSize * 0.86 : baseSize;
  const subSize = isSquare ? 0.165 : 0.19;
  const camZ = isSquare ? 11.2 : 12.8;

  // Swept helical light ribbons weaving cleanly behind the 3D typography inside the badge window
  const helixCurves: { points: Vec3[]; radius: number }[] = [];
  for (let j = 0; j < 8; j++) {
    const pts: Vec3[] = [];
    const steps = 64;
    for (let s = 0; s <= steps; s++) {
      const t = (s / steps) * Math.PI;
      const a = (j * Math.PI * 2) / 8 + t * 1.12;
      const rad = 1.52 * Math.sin(t);
      pts.push([rad * Math.cos(a), 2.24 + 1.12 * Math.cos(t), -0.68 + rad * Math.sin(a) * 0.22]);
    }
    helixCurves.push({ points: pts, radius: 0.016 });
  }
  const helixMesh = buildSweptTubeMesh("badge_helix", helixCurves, 10);

  // Inner Lissajous harmonic core loops behind the 3D typography
  const coreCurves: { points: Vec3[]; radius: number }[] = [];
  for (let k = 0; k < 3; k++) {
    const pts: Vec3[] = [];
    const steps = 80;
    for (let s = 0; s <= steps; s++) {
      const a = (s / steps) * Math.PI * 2;
      pts.push([1.08 * Math.cos(a), 2.24 + 0.56 * Math.sin(a * 2 + k), -0.58 + 0.18 * Math.sin(a)]);
    }
    coreCurves.push({ points: pts, radius: 0.02 });
  }
  const coreMesh = buildSweptTubeMesh("badge_core_loops", coreCurves, 10);

  // CNC Developer Badge outer chassis with central window cutout (Vercel Ship style)
  const badgeOuter = roundedRectPts(0, 2.08, 7.2, 3.55, 0.42, 8);
  const badgeWindowHole = roundedRectPts(0, 2.24, 6.2, 2.35, 0.28, 8);

  // Corner precision hex bolts on the CNC badge chassis
  const boltCoords: [number, number][] = [
    [-3.22, 3.5],
    [3.22, 3.5],
    [-3.22, 0.65],
    [3.22, 0.65],
  ];
  const boltNodes = boltCoords.map(([bx, by], idx) => ({
    type: "mesh",
    name: `badge_bolt_${idx}`,
    translation: [bx, by, 0.16],
    rotation: { euler: [Math.PI / 2, 0, 0] },
    geometry: { std: "cylinder", radius: 0.065, height: 0.08, segments: 6 },
    materials: ["ring_finish"],
  }));

  return {
    $schema: "https://voyager.so/vork/schema/scene.schema.json",
    version: 2,
    programs: {
      wet_floor: { source: SLANG_WET_OBSIDIAN_FLOOR },
      damascus: { source: SLANG_DAMASCUS_TITANIUM },
    },
    materials: {
      wet_mirror_floor: {
        program: "wet_floor",
        inputs: { tint: [0.008, 0.011, 0.018], wetness: 1.0 },
      },
      damascus_chassis: {
        program: "damascus",
        inputs: {
          base_a: [0.032, 0.04, 0.056],
          base_b: [0.082, 0.102, 0.138],
          metalness: 0.95,
        },
      },
      hero_finish: { inputs: palette.hero },
      ring_finish: { inputs: palette.ring },
      satin_titanium: {
        inputs: {
          base_color: [0.82, 0.86, 0.92],
          base_metalness: 0.95,
          specular_roughness: 0.19,
        },
      },
      dichroic_window_glass: {
        inputs: {
          base_color: [0.98, 0.995, 1.0],
          specular_roughness: 0.014,
          specular_ior: 1.6,
          transmission_weight: 0.97,
          transmission_color: [0.91, 0.97, 1.0],
          transmission_depth: 1.4,
          transmission_dispersion_scale: 1.0,
          transmission_dispersion_abbe_number: 16,
          thin_film_weight: 0.48,
          thin_film_thickness: 0.48,
          coat_weight: 0.45,
          coat_roughness: 0.01,
        },
      },
      helix_primary_glow: {
        inputs: {
          base_color: palette.helixPrimary,
          emission_color: palette.helixPrimary,
          emission_luminance: 16.0,
        },
      },
      helix_secondary_glow: {
        inputs: {
          base_color: palette.helixSecondary,
          emission_color: palette.helixSecondary,
          emission_luminance: 14.0,
        },
      },
    },
    buffers: {
      ...helixMesh.buffers,
      ...coreMesh.buffers,
    },
    geometry: {
      ...helixMesh.geometry,
      ...coreMesh.geometry,
    },
    nodes: [
      { type: "mesh", name: "floor", geometry: { std: "grid", size: [140, 140] }, materials: ["wet_mirror_floor"] },
      // CNC Damascus-Titanium pedestal base
      {
        type: "mesh",
        name: "pedestal_base",
        translation: [0, 0.14, 0],
        geometry: { std: "rounded_box", size: [7.8, 0.28, 1.65], radius: 0.06, segments: 6 },
        materials: ["damascus_chassis"],
      },
      {
        type: "mesh",
        name: "pedestal_light_slot",
        translation: [0, 0.285, 0.72],
        geometry: { std: "box", size: [6.8, 0.022, 0.026] },
        materials: ["helix_primary_glow"],
      },
      // Vercel-Ship inspired CNC Developer ID Badge Chassis with window cutout
      {
        type: "mesh",
        name: "cnc_badge_frame",
        translation: [0, 0, -0.18],
        geometry: {
          std: "extrude",
          outline: badgeOuter,
          holes: [badgeWindowHole],
          depth: 0.32,
          bevel_depth: 0.045,
          bevel_resolution: 6,
        },
        materials: ["damascus_chassis"],
      },
      // Top CNC Lanyard Clasp Bridge & Suspension Ring
      {
        type: "mesh",
        name: "lanyard_clasp_bridge",
        translation: [0, 3.96, -0.18],
        geometry: { std: "rounded_box", size: [1.45, 0.34, 0.28], radius: 0.06, segments: 6 },
        materials: ["satin_titanium"],
      },
      {
        type: "mesh",
        name: "lanyard_ring",
        translation: [0, 4.28, -0.18],
        geometry: { std: "torus", radius: 0.34, tube: 0.048, segments: 64, rings: 20 },
        materials: ["ring_finish"],
      },
      ...boltNodes,
      // Dispersive crystal core suspended inside the badge cutout window
      {
        type: "mesh",
        name: "window_crystal_prism",
        translation: [0, 2.24, -0.62],
        rotation: { euler: [0.38, 0.62, 0.24] },
        geometry: { std: "extrude", outline: polygonPts(0.66, 6), depth: 0.36, bevel_depth: 0.09, bevel_resolution: 6 },
        materials: ["dichroic_window_glass"],
      },
      // Intertwined 3D helical swept-tube energy ribbons & Lissajous loops
      { type: "mesh", name: "badge_helix_mesh", geometry: "badge_helix", materials: ["helix_secondary_glow"] },
      { type: "mesh", name: "badge_core_loops_mesh", geometry: "badge_core_loops", materials: ["helix_primary_glow"] },
      // Precision orbital bezel ring around the window (upright in XY plane behind text)
      {
        type: "mesh",
        name: "window_gyro_ring",
        translation: [0, 2.24, -0.62],
        rotation: { euler: [Math.PI / 2 + 0.08, 0.08, 0] },
        geometry: { std: "torus", radius: 1.36, tube: 0.026, segments: 128, rings: 24 },
        materials: ["ring_finish"],
      },
      // Hero 3D Extruded Bevelled Typography (User's Name / Role / Motto)
      {
        type: "mesh",
        name: "hero_title",
        translation: [0, rawSubtitle ? 2.02 : 1.9, 0.26],
        rotation: { euler: [-0.02, 0, 0] },
        geometry: {
          std: "text",
          body: rawTitle,
          font: titleFont,
          size: titleSize,
          extrude: 0.14,
          bevel_depth: 0.022,
          bevel_resolution: 6,
          align_x: "center",
          align_y: "center",
        },
        materials: ["hero_finish"],
      },
      ...(rawSubtitle
        ? [
            {
              type: "mesh",
              name: "hero_subtitle",
              translation: [0, 0.66, 0.12],
              geometry: {
                std: "text",
                body: rawSubtitle,
                font: subFont,
                size: subSize,
                extrude: 0.036,
                bevel_depth: 0.005,
                bevel_resolution: 3,
                align_x: "center",
                align_y: "center",
              },
              materials: ["satin_titanium"],
            },
          ]
        : []),
      {
        type: "light",
        name: "key_overhead",
        shape: "rectangle",
        visible_camera: false,
        translation: [4.2, 6.2, 5.4],
        target: [0, 1.9, 0],
        size: 6.5,
        size_y: 2.0,
        energy: 1250,
        color: palette.keyColor,
      },
      {
        type: "light",
        name: "front_sheen",
        shape: "rectangle",
        visible_camera: false,
        translation: [-2.2, 4.2, 7.2],
        target: [0, 1.9, 0],
        size: 6.0,
        size_y: 1.4,
        energy: 520,
        color: palette.keyColor,
      },
      {
        type: "light",
        name: "fill_cool",
        shape: "rectangle",
        visible_camera: false,
        translation: [-6.0, 3.0, 2.8],
        target: [0, 1.8, 0],
        size: 4.5,
        size_y: 2.0,
        energy: 780,
        color: palette.fillColor,
      },
      {
        type: "camera",
        name: "main_cam",
        translation: [0.28, 2.12, camZ],
        target: [0, 1.95, 0],
        focus_object: "hero_title",
        material: {
          program: "std/camera",
          inputs: { lens: 50, use_dof: true, aperture_fstop: 3.2, aperture_blades: 7 },
        },
      },
    ],
    render: {
      resolution,
      duration: 1,
      background: [0.004, 0.006, 0.011],
      display: { program: "std/agx" },
      compositor: buildKarisBloomCompositor(resolution, {
        threshold: 1.0,
        strength: 0.056,
        radius: 0.32,
        dispersion: 0.009,
      }),
    },
  };
}

export const VORK_PRESETS: VorkPresetDefinition[] = [
  {
    id: "personal_monogram",
    name: "专属 3D 极客铭牌 · 全息螺旋徽章 (Developer Badge)",
    category: "极客铭牌",
    description:
      "致敬 Vercel Ship 3D 极客工牌与 vork 螺旋光轨：CNC 大马士革钛金属镂空铭牌、9 股螺旋能量灯管与雨夜涟漪倒影，支持自定义中英文立体铭文。",
    thumb: "/wallpapers/thumbs/vork_personal_monogram.jpg?v=3",
    defaultResolution: [1920, 1080],
    supportsCustomization: true,
    buildScene: buildPersonalMonogramScene,
  },
  {
    id: "quantum_prism",
    name: "史瓦西黑洞 · 引力透镜与星舰 (Schwarzschild Gargantua)",
    category: "相对论光追",
    description:
      "基于 vork 官方黑洞开源案例：史瓦西度规弯曲时空光线传播 (propagation.slang)、CIE 1931 普朗克黑体多普勒吸积盘、爱因斯坦光环与 Corinth 星舰。",
    thumb: "/wallpapers/thumbs/vork_quantum_prism.jpg?v=3",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildQuantumPrismScene(resolution),
  },
  {
    id: "sunset_solitude",
    name: "鎏金莲华 · 森林 HDR 与生漆茶席 (Bioluminescent Lotus)",
    category: "有机雕塑",
    description:
      "基于 vork 官方 vfx-artifact 与 water 开源案例：6 瓣扭曲青瓷/古铜莲子雕塑、128 段车削裂纹釉瓷盆、Slang 程序化核桃木纹与 32-bit 森林 HDR 环境光。",
    thumb: "/wallpapers/thumbs/vork_sunset_solitude.jpg?v=3",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildSunsetSolitudeScene(resolution),
  },
  {
    id: "cyber_neon",
    name: "雨夜霓虹 · 螺旋光轨与星芒色散 (After-Rain Neon Helix)",
    category: "赛博流体",
    description:
      "基于 vork 官方 vfx-neon 开源案例：9 股空间螺旋扫掠霓虹灯管、Lissajous 谐振光核、亚毫米级动态雨水波纹地面 (wet.slang) 与 7 级 Karis 辉光色散。",
    thumb: "/wallpapers/thumbs/vork_cyber_neon.jpg?v=3",
    defaultResolution: [1920, 1080],
    buildScene: (resolution) => buildCyberNeonScene(resolution),
  },
];
