import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { collectWater, triangulateWater } from "../src/components/atlas/prototypes/buildings3d/water-geometry.ts";
import { createCityWater, type CityWaterDraw } from "../src/components/atlas/prototypes/buildings3d/city-water.ts";
import { EARTH_CIRCUMFERENCE_M, lngLatToMercatorXY, mercatorUnitsPerMeterAtLat } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";

const unit = mercatorUnitsPerMeterAtLat(0), degree = 360 / EARTH_CIRCUMFERENCE_M;
const point = (x: number, y: number) => [x * degree, y * degree];
const box = (l: number, b: number, r: number, t: number) => [point(l,b),point(r,b),point(r,t),point(l,t),point(l,b)];
const polygon = (coordinates: number[][][], properties = {}) => ({ properties, geometry: { type: "Polygon", coordinates } });
function source(layers: Record<string, unknown[]>) {
  return { querySourceFeatures: (_id: string, opts: { sourceLayer: string }) => layers[opts.sourceLayer] ?? [] } as unknown as MapLibreMap;
}
function area(vertices: Float32Array) {
  let sum = 0;
  for (let i = 0; i < vertices.length; i += 6) {
    sum += Math.abs((vertices[i+2]! - vertices[i]!) * (vertices[i+5]! - vertices[i+1]!) -
      (vertices[i+3]! - vertices[i+1]!) * (vertices[i+4]! - vertices[i]!)) / (2 * unit * unit);
  }
  return sum;
}
function covers(vertices: Float32Array, x: number, y: number) {
  for (let i = 0; i < vertices.length; i += 6) {
    const edge = (a: number, b: number) => {
      const ax = vertices[i+a]! / unit, ay = -vertices[i+a+1]! / unit;
      const bx = vertices[i+b]! / unit, by = -vertices[i+b+1]! / unit;
      return (bx-ax)*(y-ay) - (by-ay)*(x-ax);
    };
    const signs = [edge(0,2), edge(2,4), edge(4,0)];
    if (signs.every(s => s >= -0.00001) || signs.every(s => s <= 0.00001)) return true;
  }
  return false;
}

test("loaded water polygons preserve islands, separate basins, bridge openings and surveyed deck widths", () => {
  const water = { geometry: { type: "MultiPolygon", coordinates: [
    [box(0,0,100,100), box(15,15,25,25)], [box(140,0,150,10)],
  ] }, properties: {} };
  const map = source({ water: [water, water, polygon([box(200,0,240,40)], { brunnel: "tunnel" })], transportation: [
    polygon([box(-3,40,103,50), box(40,43,60,47)], { brunnel: "bridge" }),
    { geometry: { type: "LineString", coordinates: [point(-1,75),point(101,75)] }, properties: { bridge: "yes", width: "4 m" } },
    { geometry: { type: "LineString", coordinates: [point(-1,90),point(101,90)] }, properties: { brunnel: "bridge" } },
  ] });
  const input = collectWater(map, "tiles", 0, 0)!;
  assert.equal(input.water.length, 2);
  const vertices = triangulateWater(structuredClone(input), .5, .5, unit);
  assert.ok(Math.abs(area(vertices) - 8680) < 0.05, "water surface equals the surveyed area minus two occupied decks and the island");
  for (const [x,y] of [[20,20],[20,45],[10,75],[180,4],[220,20]]) assert.equal(covers(vertices,x!,y!),false);
  for (const [x,y] of [[40,55],[50,45],[10,90],[144,6]]) assert.equal(covers(vertices,x!,y!),true);
});

test("canonical tile interiors meet once, camera panning preserves the fingerprint, and the dateline stays local", () => {
  const body = polygon([box(-80,10,80,90)]);
  const features = [8191, 8192].map(x => ({ ...body, tile: { x, y: 8191, z: 14 } }));
  const input = collectWater(source({ water: features }), "tiles", 0, 0)!;
  const reordered = collectWater(source({water: [...features].reverse()}), "tiles", degree, 0)!;
  assert.equal(input.fingerprint, reordered.fingerprint);
  assert.ok(Math.abs(area(triangulateWater(input,.5,.5,unit)) - 12_800) < 0.1);
  const wrap = (v: number) => v - 360 * Math.floor((v + 180) / 360);
  const crossing = box(-70,10,70,30).map(([x,y]) => [wrap(180 + x!), y!]);
  const atDateLine = collectWater(source({ water: [polygon([crossing])] }), "tiles", 179.9999, 0)!;
  const [ox,oy] = lngLatToMercatorXY(-180.0001,0);
  const vertices = triangulateWater(atDateLine,ox,oy,unit);
  assert.ok(Math.abs(area(vertices) - 2800) < 0.05);
  assert.ok(vertices.every(value => Math.abs(value / unit) < 100));
  assert.equal(collectWater(source({water:[polygon([box(0,0,15,15), [[0.1,NaN],[0,1],[0,0]]])]}), "tiles", 0,0), undefined);
});

test("concave shoreline is clipped to the bounded local area without filling its notch", () => {
  const ring = [point(-3000,-3000),point(3000,-3000),point(3000,3000),point(500,3000),point(500,100),point(-3000,100),point(-3000,-3000)];
  const input = collectWater(source({ water: [polygon([ring])] }), "tiles", 0,0)!;
  const vertices = triangulateWater(input,.5,.5,unit);
  assert.ok(vertices.every(v => Math.abs(v / unit) <= 2400.01));
  assert.ok(covers(vertices,1000,1000));
  assert.equal(covers(vertices,0,1000),false);
  assert.equal(covers(vertices,2404,0),false);
});

function gpu(complete = true) {
  const keys = ["ARRAY_BUFFER","ARRAY_BUFFER_BINDING","DRAW_FRAMEBUFFER","DRAW_FRAMEBUFFER_BINDING","RENDERBUFFER",
    "RENDERBUFFER_BINDING","VIEWPORT","DEPTH_RANGE","DEPTH_WRITEMASK","DEPTH_FUNC","COLOR_WRITEMASK","SCISSOR_TEST",
    "STENCIL_TEST","CULL_FACE","BLEND","POLYGON_OFFSET_FILL","DEPTH_TEST","FRAMEBUFFER_COMPLETE","TRIANGLES","LEQUAL",
    "COLOR","DEPTH","VERTEX_SHADER","FRAGMENT_SHADER","COMPILE_STATUS","LINK_STATUS","COLOR_ATTACHMENT0","DEPTH_ATTACHMENT"];
  const c = Object.fromEntries(keys.map((name,i) => [name,i+1])) as Record<string, number>;
  const host = { framebuffer: {}, renderbuffer: {}, buffer: {}, viewport: [6,9,800,550], range: [0.1,0.95],
    writeDepth:false, depthFunc:201, colors:[true,false,true,true], enabled:new Set([c.BLEND!,c.STENCIL_TEST!]) };
  const state = { ...host, enabled: new Set(host.enabled) };
  const calls: string[] = [], sizes: number[][] = [];
  const draws: { kind: string; buffer: unknown; reflection: number }[] = [];
  let program: { kind: string } | null = null, reflection = 0;
  const methods = {
    isContextLost: () => false,
    createShader: () => ({}), shaderSource: (s: { code: string }, code: string) => { s.code=code; },
    createProgram: () => ({ kind:"" }), attachShader: (p: { kind:string }, s: {code:string}) => {
      if (s.code.includes("layout(location=0)")) p.kind = s.code.includes("u_wave_origin") ? "water" : "mirror";
    },
    createBuffer: () => ({}), createVertexArray: () => ({}), createTexture: () => ({}), createFramebuffer: () => ({}), createRenderbuffer: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => true, checkFramebufferStatus: () => complete ? c.FRAMEBUFFER_COMPLETE : 0,
    getUniformLocation: (_p: unknown, name: string) => name,
    getParameter: (param: number) => {
      calls.push("getParameter");
      return ({ [c.ARRAY_BUFFER_BINDING!]:state.buffer,[c.DRAW_FRAMEBUFFER_BINDING!]:state.framebuffer,
        [c.RENDERBUFFER_BINDING!]:state.renderbuffer,[c.VIEWPORT!]:state.viewport,[c.DEPTH_RANGE!]:state.range,
        [c.DEPTH_WRITEMASK!]:state.writeDepth,[c.DEPTH_FUNC!]:state.depthFunc,[c.COLOR_WRITEMASK!]:state.colors })[param];
    },
    useProgram: (p:{kind:string}) => { program=p; },
    uniform1f: (name:string,value:number) => { if(name==="u_has_reflection") reflection=value; },
    bindFramebuffer: (_target:number, f: object) => {state.framebuffer=f;},
    bindRenderbuffer: (_target:number, r:object) => {state.renderbuffer=r;},
    bindBuffer: (_target:number,b:object) => {state.buffer=b;},
    viewport: (...v:number[]) => {state.viewport=v;},
    depthRange: (...v:number[]) => {state.range=v;},
    depthMask: (v:boolean) => {state.writeDepth=v;},
    depthFunc: (v:number) => {state.depthFunc=v;},
    colorMask: (...v:boolean[]) => {state.colors=v;},
    isEnabled: (cap:number) => state.enabled.has(cap), enable: (cap:number) => state.enabled.add(cap), disable:(cap:number) => state.enabled.delete(cap),
    texImage2D: (_t:number,_l:number,_i:number,w:number,h:number) => sizes.push([w,h]),
    drawArrays: () => draws.push({kind:program!.kind,buffer:state.framebuffer,reflection}),
    clearBufferfv: () => { assert.notEqual(state.framebuffer,host.framebuffer,"the host target is never cleared"); },
  };
  const gl = new Proxy({ ...c, ...methods }, {get(obj,prop:string) {
    return prop in obj ? obj[prop as keyof typeof obj] : (..._args:unknown[]) => {calls.push(prop);};
  }}) as unknown as WebGL2RenderingContext;
  return { gl, calls, sizes, draws, state, host };
}
const frame = (): CityWaterDraw => ({
  chunk: { originX:.5, originY:.5, mercPerMeter:unit, featureCount:1, solidVertices:new Float32Array(42),solidVertexCount:3,
    shadowVertices:new Float32Array(),shadowVertexCount:0,aoVertices:new Float32Array(),aoVertexCount:0,signature:"same" },
  vertices:Float32Array.of(0,0,0.01,0,0,0.01),mvp:Float32Array.of(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1),
  camera:[0,0,100],solidVao:{} as WebGLVertexArrayObject,mode:"street",heightScale:1,moving:false,width:2400,height:1200,
});

test("the mirrored mesh, light and camera are cached; dragging keeps only world-fixed water and never clears map depth", () => {
  const f=gpu(), water=createCityWater(f.gl), args=frame();
  water.draw(args);
  assert.deepEqual(f.draws.map(d=>d.kind),["mirror","water"]);
  assert.deepEqual(f.sizes.at(-1),[640,320]);
  assert.deepEqual(f.state,f.host);
  const reads=f.calls.filter(n=>n==="getParameter").length;
  water.draw(args); water.draw({...args,moving:true});
  assert.deepEqual(f.draws.slice(-2).map(d=>[d.kind,d.reflection]),[["water",1],["water",0]]);
  const beforeNewShore = f.draws.length;
  water.draw({...args, vertices:args.vertices.slice(),moving:true});
  assert.equal(f.draws.length,beforeNewShore,"a pending shoreline uses native water during a flight");
  assert.equal(f.calls.filter(n=>n==="getParameter").length, reads, "no state reads for a cached or moving camera");
  args.mvp[12]=0.023; water.draw(args);
  water.draw({...args,mode:"evening"}); water.draw({...args,mode:"dark"});
  water.draw({...args,mode:"dark",chunk:{...args.chunk}});
  assert.equal(f.draws.filter(d=>d.kind==="mirror").length,5,"palette and new geometry invalidate equal-length cached frames");
  assert.deepEqual(f.state,f.host);
  water.dispose(false);
  assert.equal(f.calls.filter(n=>n==="deleteProgram").length,2);
});

test("incomplete reflection targets fall back to water, and lost-context teardown never deletes invalid handles", () => {
  const f=gpu(false), water=createCityWater(f.gl), args=frame();
  water.draw(args); water.draw(args);
  assert.deepEqual(f.draws.map(d=>[d.kind,d.reflection]),[["water",0],["water",0]]);
  assert.deepEqual(f.state,f.host);
  const deletes=f.calls.filter(name=>name.startsWith("delete")).length;
  water.dispose(true);
  assert.equal(f.calls.filter(name=>name.startsWith("delete")).length,deletes);
  water.draw(args);
  assert.equal(f.draws.length,2);
});
