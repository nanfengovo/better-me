import assert from "node:assert/strict";
import test from "node:test";
import { buildArchitecturalChunk } from "../src/components/atlas/prototypes/buildings3d/architectural-chunk-builder.ts";
import { createBuildingSunMap, fitBuildingSun, streetShadowCrop, sunCasterBounds } from "../src/components/atlas/prototypes/buildings3d/building-sun-map.ts";
import { sunDirectionENU } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { createBuildingRenderLayers } from "../src/components/atlas/prototypes/buildings3d/building-render-layers.ts";

const mesh = () => buildArchitecturalChunk([{
  geometry: { type: "Polygon", coordinates: [[[0, 0], [0.0002, 0], [0.0002, 0.0003], [0, 0.0003], [0, 0]]] },
  properties: { render_height: 50, render_min_height: 5 },
}], 0, 0);
const sun: [number, number, number] = [0.6, 0, 0.8];
const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const clip = (m: Float32Array, [x, y, z]: [number, number, number]) =>
  [0, 1, 2].map(i => m[i]! * x + m[i + 4]! * y + m[i + 8]! * z + m[i + 12]!);

test("the same light ray reaches the tower, a lower facade and the ground with increasing depth", () => {
  const bounds = sunCasterBounds(mesh());
  assert.ok(bounds);
  assert.equal(bounds.height, 50);
  assert.ok(bounds.east > 21 && bounds.north > 32 && Math.abs(bounds.west) < 1e-4);
  for (const scale of [0.2, 0.5, 1]) {
    const fit = fitBuildingSun(bounds, sun, scale);
    const top = 50 * scale;
    const shadowEnd = -top * sun[0] / sun[2];
    assert.equal(fit.ground[0], shadowEnd);
    const roof = clip(fit.matrix, [0, 5, top]);
    const facade = clip(fit.matrix, [shadowEnd / 2, 5, top / 2]);
    const ground = clip(fit.matrix, [shadowEnd, 5, 0]);
    assert.ok(roof[2]! < facade[2]! && facade[2]! < ground[2]!);
    for (const p of [roof, facade, ground]) {
      assert.ok(p.every(v => v > -1 && v < 1));
      assert.ok(Math.abs(p[0]! - roof[0]!) < 1e-6 && Math.abs(p[1]! - roof[1]!) < 1e-6);
    }
  }
  assert.equal(sunCasterBounds(buildArchitecturalChunk([], 0, 0)), null);
});

test("re-anchoring an unchanged block preserves its light-space sampling coordinates", () => {
  const base = { west: -60, east: 160, south: -50, north: 128, height: 64 };
  const east = 37.23, north = -21.74;
  const moved = { ...base, west: base.west - east, east: base.east - east, north: base.north - north, south: base.south - north };
  const ray = sunDirectionENU(223, 41);
  const first = fitBuildingSun(base, ray, 1, 1500000, -2200000);
  const next = fitBuildingSun(moved, ray, 1, 1500000 + east, -2200000 + north);
  const v = clip(first.matrix, [10, 20, 15]);
  const other = clip(next.matrix, [10 - east, 20 - north, 15]);
  assert.ok(v.every((value, i) => Math.abs(value - other[i]!) < 1e-6));
});

test("the 96 m street crop follows an off-centre stand without clipping the far tower casting its shadow", () => {
  const scene = fitBuildingSun({ west: -780, east: 850, south: -520, north: 400, height: 650 }, sun, 1);
  const focus = { east: -420, north: 190 }, near = streetShadowCrop(scene, focus);
  const aim: [number, number, number] = [focus.east, focus.north, 4];
  const district = clip(scene.matrix, aim), local = clip(near.matrix, aim);
  assert.ok(Math.abs(near.u - .5) + Math.abs(near.v - .5) > .1);
  assert.ok(Math.abs(near.u - (.5 + district[0]! / 2)) < 1e-6 && Math.abs(near.v - (.5 + district[1]! / 2)) < 1e-6);
  assert.ok(Math.abs(local[0]!) < 1e-5 && Math.abs(local[1]!) < 1e-5);
  // With the sun in the east, north/south is the horizontal light-space axis.
  for (const offset of [-48, 48]) {
    const edge = clip(near.matrix, [aim[0], aim[1] + offset, aim[2]]);
    assert.ok(Math.abs(Math.abs(edge[0]!) - 1) < 1e-5 && Math.abs(edge[1]!) < 1e-5);
  }
  const districtSpan = 2 / Math.hypot(scene.matrix[0]!, scene.matrix[4]!, scene.matrix[8]!);
  assert.ok(Math.abs(districtSpan / near.scale - 96) < 1e-5);
  const roof: [number, number, number] = [aim[0] + 450, aim[1], aim[2] + 600];
  const localRoof = clip(near.matrix, roof), districtRoof = clip(scene.matrix, roof);
  assert.ok(Math.abs(localRoof[0]!) < 1e-5 && Math.abs(localRoof[1]!) < 1e-5, "the distant caster lands on the same near-field texel");
  assert.equal(localRoof[2], districtRoof[2]);
  assert.equal(local[2], district[2]);
  assert.ok(localRoof[2]! > -1 && localRoof[2]! < local[2]! && local[2]! < 1);
});

function mockGpu(complete = true, focus?: Parameters<typeof createBuildingSunMap>[3]) {
  const calls: string[] = [];
  const draws: { program: string; framebuffer: unknown; vertices: number; viewport: number[]; matrix?: Float32Array }[] = [];
  const storage: { format: number; width: number; height: number }[] = [];
  const focusUniforms = new Map<string, number[]>();
  const depthEvents: string[] = [];
  const facade = { name: "building" } as unknown as WebGLProgram;
  const hostDraw = { name: "host-draw" }, hostRead = { name: "host-read" };
  let drawTarget: unknown = hostDraw, readTarget: unknown = hostRead;
  let viewport = [3, 5, 960, 540];
  let program = "";
  let matrix: Float32Array | undefined;
  let vao: unknown = null, polygonOffset = [0, 0], offsetEnabled = false;
  const api = {
    TEXTURE_2D: 3553, TEXTURE0: 33984, DEPTH_COMPONENT24: 33190, FRAMEBUFFER: 36160,
    DRAW_FRAMEBUFFER: 36009, READ_FRAMEBUFFER: 36008, DRAW_FRAMEBUFFER_BINDING: 36006,
    READ_FRAMEBUFFER_BINDING: 36010, VIEWPORT: 2978, FRAMEBUFFER_COMPLETE: 36053, TRIANGLES: 4, TRIANGLE_STRIP: 5,
    POLYGON_OFFSET_FILL: 32823, DEPTH_BUFFER_BIT: 256,
    createTexture: () => ({}), createFramebuffer: () => ({}),
    texStorage2D: (_target: number, _levels: number, format: number, width: number, height: number) => { storage.push({ format, width, height }); },
    checkFramebufferStatus: () => complete ? 36053 : 0,
    getUniformLocation: (_p: unknown, name: string) => name,
    useProgram: (p: { name: string }) => { program = p.name; },
    uniformMatrix4fv: (location: string, _transpose: boolean, value: Float32Array) => { if (location === "u_enu_to_sun") matrix = value.slice(); },
    uniform3f: (location: string, x: number, y: number, z: number) => { if (location === "u_focus") focusUniforms.set(program, [x, y, z]); },
    bindVertexArray: (value: unknown) => { vao = value; },
    enable: (capability: number) => { if (capability === api.POLYGON_OFFSET_FILL) offsetEnabled = true; },
    disable: (capability: number) => { if (capability === api.POLYGON_OFFSET_FILL) offsetEnabled = false; },
    polygonOffset: (factor: number, units: number) => { polygonOffset = [factor, units]; },
    clear: (mask: number) => { if (mask & api.DEPTH_BUFFER_BIT) depthEvents.push("clear"); },
    bindFramebuffer: (target: number, framebuffer: unknown) => {
      if (target !== api.READ_FRAMEBUFFER) drawTarget = framebuffer;
      if (target !== api.DRAW_FRAMEBUFFER) readTarget = framebuffer;
    },
    viewport: (x: number, y: number, w: number, h: number) => { viewport = [x, y, w, h]; },
    getParameter: (param: number) => {
      calls.push("getParameter");
      if (param === api.VIEWPORT) return viewport;
      return param === api.READ_FRAMEBUFFER_BINDING ? readTarget : drawTarget;
    },
    drawArrays: (_mode: number, _first: number, vertices: number) => {
      if (program === "sun-depth") depthEvents.push("draw");
      draws.push({ program, framebuffer: drawTarget, vertices, viewport: [...viewport], matrix });
    },
  };
  const gl = new Proxy(api, {
    get(target, prop: keyof typeof api) {
      if (prop in target) return target[prop];
      return (..._args: unknown[]) => { calls.push(String(prop)); };
    },
  }) as unknown as WebGL2RenderingContext;
  const link = (_gl: WebGL2RenderingContext, vertex: string) =>
    ({ name: vertex.includes("u_model_scale") ? "sun-depth" : "ground" }) as unknown as WebGLProgram;
  const map = createBuildingSunMap(gl, facade, link, focus);
  return { gl, map, facade, calls, draws, hostDraw, hostRead, storage, focusUniforms, depthEvents,
    current: () => ({ drawTarget, readTarget, viewport }), casterState: () => ({ vao, polygonOffset, offsetEnabled }) };
}

test("the map preserves host framebuffer state, caches a light pass, and releases unsupported targets", () => {
  const gpu = mockGpu();
  assert.ok(gpu.map);
  const c = mesh();
  const vao = {} as WebGLVertexArrayObject;
  gpu.map.prepare(c, "street", sun, 1, vao);
  assert.equal(gpu.draws.length, 1);
  assert.notEqual(gpu.draws[0]!.framebuffer, gpu.hostDraw);
  assert.equal(gpu.draws[0]!.vertices, c.solidVertexCount);
  assert.deepEqual(gpu.current(), { drawTarget: gpu.hostDraw, readTarget: gpu.hostRead, viewport: [3, 5, 960, 540] });
  const reads = gpu.calls.filter(name => name === "getParameter").length;
  gpu.map.prepare(c, "street", sun, 1, vao);
  assert.equal(gpu.map.strength(c, "street", 1), 1);
  assert.equal(gpu.map.strength(c, "dark", 1), 0);
  assert.equal(gpu.map.strength(c, "street", 0.5), 0);
  gpu.map.drawGround(c, identity, sun, [0.1, 0.1, 0.1], 0.3, 1, vao);
  assert.deepEqual(gpu.draws.map(d => d.program), ["sun-depth", "ground"]);
  assert.equal(gpu.calls.filter(name => name === "getParameter").length, reads);
  gpu.map.prepare(c, "dark", sunDirectionENU(215, 42), 1, vao);
  assert.equal(gpu.draws.filter(d => d.program === "sun-depth").length, 2);
  const changed = mesh();
  assert.equal(gpu.map.strength(changed, "dark", 1), 0, "equal buffer sizes do not identify a mesh");
  gpu.map.releaseChunk();
  assert.equal(gpu.map.strength(c, "dark", 1), 0);
  gpu.map.dispose();
  assert.equal(gpu.calls.filter(n => n === "deleteProgram").length, 2);
  const incomplete = mockGpu(false);
  assert.equal(incomplete.map, null);
  assert.ok(incomplete.calls.includes("deleteTexture") && incomplete.calls.includes("deleteFramebuffer"));
  assert.deepEqual(incomplete.current(), { drawTarget: incomplete.hostDraw, readTarget: incomplete.hostRead, viewport: [3, 5, 960, 540] });
});

const streetBlock = () => buildArchitecturalChunk([{
  geometry: { type: "Polygon", coordinates: [[[0, 0], [.003, 0], [.003, .001], [0, .001], [0, 0]]] },
  properties: { render_height: 360 },
}], 0, 0);

test("street facades and ground sample two depth passes in one atlas, reused until the chunk changes", () => {
  const branches: string[] = [];
  const focus = { east: 52, north: 95, branches: {
    bind() { branches.push("bind"); }, unbind() { branches.push("unbind"); },
  } };
  const gpu = mockGpu(true, focus), chunk = streetBlock(), vao = {} as WebGLVertexArrayObject;
  assert.ok(gpu.map);
  assert.equal(gpu.storage.length, 1);
  const { width, height, format } = gpu.storage[0]!;
  assert.ok(width > 0 && height === width * 2 && format === gpu.gl.DEPTH_COMPONENT24);
  const scene = fitBuildingSun(sunCasterBounds(chunk)!, sun, 1, chunk.originX / chunk.mercPerMeter, -chunk.originY / chunk.mercPerMeter);
  const close = streetShadowCrop(scene, focus);
  assert.ok(close.scale > 1);
  gpu.map.prepare(chunk, "street", sun, 1, vao);
  assert.deepEqual(gpu.depthEvents, ["clear", "draw", "draw"], "clearing between the rows would erase the broad cascade");
  assert.deepEqual(gpu.draws.map(d => d.vertices), [chunk.solidVertexCount, chunk.solidVertexCount]);
  assert.deepEqual(gpu.draws.map(d => d.viewport), [[0, 0, width, width], [0, width, width, width]]);
  assert.notEqual(gpu.draws[0]!.framebuffer, gpu.hostDraw);
  assert.equal(gpu.draws[0]!.framebuffer, gpu.draws[1]!.framebuffer);
  assert.deepEqual(gpu.draws.map(d => d.matrix), [scene.matrix, close.matrix]);
  assert.deepEqual(gpu.current(), { drawTarget: gpu.hostDraw, readTarget: gpu.hostRead, viewport: [3, 5, 960, 540] });
  assert.deepEqual(gpu.casterState(), { vao: null, polygonOffset: [0, 0], offsetEnabled: false });
  assert.deepEqual(branches, ["bind", "unbind"]);

  gpu.gl.useProgram(gpu.facade);
  gpu.map.bindFacade(1);
  gpu.map.drawGround(chunk, identity, sun, [.1, .1, .1], .4, 1, vao);
  for (const program of ["building", "ground"]) {
    assert.deepEqual(gpu.focusUniforms.get(program), [close.u, close.v, close.scale]);
  }
  gpu.map.prepare(chunk, "street", sun, 1, vao);
  assert.deepEqual(gpu.depthEvents, ["clear", "draw", "draw"]);
  assert.equal(gpu.map.strength(chunk, "street", 1), 1);
  gpu.map.releaseChunk();
  assert.equal(gpu.map.strength(chunk, "street", 1), 0);
  gpu.map.prepare(chunk, "street", sun, 1, vao);
  assert.deepEqual(gpu.depthEvents, ["clear", "draw", "draw", "clear", "draw", "draw"]);
  assert.equal(gpu.storage.length, 1);
  gpu.map.dispose();
  assert.equal(gpu.calls.filter(name => name === "deleteTexture").length, 1);
  assert.equal(gpu.calls.filter(name => name === "deleteFramebuffer").length, 1);
  assert.equal(gpu.calls.filter(name => name === "deleteProgram").length, 2);
});

test("an interrupted close pass restores its host target and rebakes both rows on retry", t => {
  const branches: string[] = [];
  const gpu = mockGpu(true, { east: 64, north: 22, branches: {
    bind() { branches.push("bind"); }, unbind() { branches.push("unbind"); },
  } });
  assert.ok(gpu.map);
  const map = gpu.map, chunk = streetBlock(), vao = {} as WebGLVertexArrayObject;
  const draw = gpu.gl.drawArrays.bind(gpu.gl);
  let submissions = 0;
  t.mock.method(gpu.gl, "drawArrays", (mode: number, first: number, count: number) => {
    if (++submissions === 2) throw new Error("interrupted close pass");
    draw(mode, first, count);
  });
  assert.throws(() => map.prepare(chunk, "street", sun, 1, vao), /interrupted close pass/);
  assert.deepEqual(gpu.current(), { drawTarget: gpu.hostDraw, readTarget: gpu.hostRead, viewport: [3, 5, 960, 540] });
  assert.deepEqual(gpu.casterState(), { vao: null, polygonOffset: [0, 0], offsetEnabled: false });
  assert.deepEqual(branches, ["bind", "unbind"]);
  assert.equal(map.strength(chunk, "street", 1), 0, "a half-written atlas cannot shade the next frame");
  map.prepare(chunk, "street", sun, 1, vao);
  assert.equal(submissions, 4);
  assert.equal(map.strength(chunk, "street", 1), 1);
  map.dispose();
});

test("dragging keeps the world shadow under buildings without a new light or screen-space pass", () => {
  const gpu = mockGpu();
  const chunk = mesh(), vao = {} as WebGLVertexArrayObject;
  let moving = false;
  assert.ok(gpu.map);
  const fakeState = {
    ensurePrograms: () => true, programsReady: true, chunkUploaded: true, uploadChunkIfNeeded: () => false,
    ensureSunMap: () => gpu.map, sunMap: gpu.map, ensureShadowFbo: () => false, uniforms: {}, solidVao: vao,
    emptyVao: vao, buildingProgram: gpu.facade,
  };
  const layers = createBuildingRenderLayers({
    glState: fakeState as never, map: { getZoom: () => 16, getTerrain: () => null } as never,
    isDisposed: () => false, isFlat: () => false, getVisualMode: () => "street", getChunk: () => chunk,
    getCachedClientWidth: () => 960, refreshCanvasClientWidth: () => {}, isMapInteracting: () => moving,
    notifyCustomActive: () => {}, getCachedSunDir: () => sun, getCachedShadowProj: () => [0, 0],
  });
  const frame = (matrix: Float32Array) => {
    const opts = { defaultProjectionData: { mainMatrix: matrix, fallbackMatrix: matrix, projectionTransition: 0 } } as never;
    layers.shadowLayer.prerender!(gpu.gl, opts);
    layers.shadowLayer.render(gpu.gl, opts);
    layers.architecturalLayer.render(gpu.gl, opts);
  };
  frame(identity);
  moving = true;
  const pan = identity.slice();
  pan[12] = 0.001;
  frame(pan);
  moving = false;
  frame(pan);
  assert.deepEqual(gpu.draws.map(d => d.program), ["sun-depth", "ground", "building", "ground", "building", "ground", "building"]);
  gpu.map.dispose();
});
