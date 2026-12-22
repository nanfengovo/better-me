import assert from "node:assert/strict";
import test from "node:test";
import {
  ARCHITECTURAL_LIGHT_PRESETS,
  buildArchitecturalChunk,
  composeLocalMvpFloat32,
  createBuilding3DController,
  CUSTOM_BUILDING_SCENE_LAYER_ID,
  CUSTOM_BUILDING_SHADOW_LAYER_ID,
  extractCameraLocalPositionMeters,
  invertMat4Float64,
  lngLatToMercatorXY,
  mercatorUnitsPerMeterAtLat,
  sunDirectionENU,
  sunShadowMercatorPerMeter,
  type BuildingFeatureInput,
} from "../src/components/atlas/prototypes/building-3d-scene.ts";

import { buildingElevations, buildingHeightScale } from "../src/components/atlas/prototypes/buildings3d/mercator-camera-math.ts";
import { createStreetRenderer } from "../src/components/atlas/prototypes/buildings3d/street-renderer.ts";
import { createStreetTileWindow } from "../src/components/atlas/prototypes/buildings3d/street-tiles.ts";
import { createBuildingGlState, extractSerializableBuildings } from "../src/components/atlas/prototypes/buildings3d/building-gl-resources.ts";

function matMul4(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row]! * b[col * 4 + 0]! +
        a[1 * 4 + row]! * b[col * 4 + 1]! +
        a[2 * 4 + row]! * b[col * 4 + 2]! +
        a[3 * 4 + row]! * b[col * 4 + 3]!;
    }
  }
  return out;
}

function makePerspectiveMat4(fovyRad: number, aspect: number, near: number, far: number): Float64Array {
  const f = 1 / Math.tan(fovyRad / 2);
  const nf = 1 / (near - far);
  return new Float64Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function makeLookAtMat4(eye: [number, number, number], target: [number, number, number], up: [number, number, number]): Float64Array {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  const zLen = Math.hypot(zx, zy, zz) || 1;
  zx /= zLen; zy /= zLen; zz /= zLen;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  const xLen = Math.hypot(xx, xy, xz) || 1;
  xx /= xLen; xy /= xLen; xz /= xLen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float64Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

test("Mercator projection helpers and sun shadow vectors follow MapLibre coordinate axes", () => {
  const [x0, y0] = lngLatToMercatorXY(0, 0);
  assert.ok(Math.abs(x0 - 0.5) < 1e-12);
  assert.ok(Math.abs(y0 - 0.5) < 1e-12);

  const mercPerM = mercatorUnitsPerMeterAtLat(40);
  assert.ok(mercPerM > 2.5e-8 && mercPerM < 4e-8);

  // Southwest afternoon sun casts shadows northeast (east > 0, south < 0).
  const [dx, dy] = sunShadowMercatorPerMeter(222, 36, mercPerM);
  assert.ok(dx > 0, "southwest sun casts shadow eastward (+mercatorX)");
  assert.ok(dy < 0, "southwest sun casts shadow northward (-mercatorY)");
  assert.ok(Math.abs(Math.hypot(dx, dy) / mercPerM - 1 / Math.tan(36 * Math.PI / 180)) < 1e-10);

  const sun = sunDirectionENU(222, 36);
  const norm = Math.hypot(sun[0], sun[1], sun[2]);
  assert.ok(Math.abs(norm - 1) < 1e-12);
});

test("composeLocalMvpFloat32 and extractCameraLocalPositionMeters recover camera eye accurately", () => {
  const originLng = 116.458;
  const originLat = 39.910;
  const [originX, originY] = lngLatToMercatorXY(originLng, originLat);
  const mercPerM = mercatorUnitsPerMeterAtLat(originLat);

  // Build synthetic view-projection in local ENU meters, mapped back to full Mercator world matrix.
  const eyeENU: [number, number, number] = [-140, -260, 320];
  const view = makeLookAtMat4(eyeENU, [0, 0, 40], [0, 0, 1]);
  const proj = makePerspectiveMat4(Math.PI / 4, 16 / 9, 5, 6000);
  const enuVp = matMul4(proj, view);

  // ENU = [ (x - originX)/m, -(y - originY)/m, z/m, 1 ]
  const invM = 1 / mercPerM;
  const mercToEnu = new Float64Array([
    invM, 0, 0, 0,
    0, -invM, 0, 0,
    0, 0, invM, 0,
    -originX * invM, originY * invM, 0, 1,
  ]);
  const fullMainMatrix = matMul4(enuVp, mercToEnu);

  const out64 = new Float64Array(16);
  const local32 = composeLocalMvpFloat32(fullMainMatrix, originX, originY, mercPerM, out64);
  assert.equal(local32.length, 16);

  const inv = invertMat4Float64(out64);
  assert.ok(inv, "local MVP matrix is cleanly invertible");

  const recovered = extractCameraLocalPositionMeters(out64, mercPerM);
  assert.ok(Math.abs(recovered[0] - eyeENU[0]) < 1e-2, `east mismatch: ${recovered[0]} vs ${eyeENU[0]}`);
  assert.ok(Math.abs(recovered[1] - eyeENU[1]) < 1e-2, `north mismatch: ${recovered[1]} vs ${eyeENU[1]}`);
  assert.ok(Math.abs(recovered[2] - eyeENU[2]) < 1e-2, `height mismatch: ${recovered[2]} vs ${eyeENU[2]}`);
});

test("buildArchitecturalChunk preserves the surveyed footprint, courtyard and height in its walls, roof and shadows", () => {
  const originLng = 116.458;
  const originLat = 39.910;
  // ~40m x 40m box in CW order plus an inner courtyard hole in CW order to verify automatic orientation normalization.
  const d = 0.00022;
  const h = d * 0.35;
  const towerFeature = {
    type: "Feature" as const,
    properties: { render_height: 84, render_min_height: 0, colour: "#c2b280" },
    geometry: {
      type: "Polygon" as const,
      coordinates: [
        [
          [originLng - d, originLat - d],
          [originLng - d, originLat + d],
          [originLng + d, originLat + d],
          [originLng + d, originLat - d],
          [originLng - d, originLat - d],
        ],
        [
          [originLng - h, originLat - h],
          [originLng - h, originLat + h],
          [originLng + h, originLat + h],
          [originLng + h, originLat - h],
          [originLng - h, originLat - h],
        ],
      ],
    },
  };
  const hiddenFeature = {
    properties: { render_height: 30, hide_3d: true },
    geometry: towerFeature.geometry,
  };
  const flatFeature = {
    properties: { height: 0 },
    geometry: towerFeature.geometry,
  };

  const chunk = buildArchitecturalChunk([towerFeature, hiddenFeature, flatFeature], originLng, originLat);
  assert.equal(chunk.featureCount, 1, "excludes hide_3d and flat features");
  assert.equal(chunk.solidVertexCount, 72, "eight roof triangles and sixteen wall triangles");
  assert.ok(chunk.shadowVertexCount > 24);
  assert.ok(chunk.aoVertexCount >= 24, "generates perimeter contact AO skirt and corner bevel fans");

  let roofArea = 0;
  const xs = (lng: number) => lngLatToMercatorXY(lng, originLat)[0]!;
  const ys = (lat: number) => lngLatToMercatorXY(originLng, lat)[1]!;
  const area = (half: number) => Math.abs((xs(originLng + half) - xs(originLng - half)) * (ys(originLat + half) - ys(originLat - half)));
  for (let i = 0; i < chunk.solidVertexCount; i++) {
    const offset = i * 14;
    const v = chunk.solidVertices;
    const top = v[offset + 2]!;
    assert.ok(top === 0 || top === 84, "surfaces stay at the source elevations");
    assert.ok(Math.abs(Math.hypot(v[offset + 3]!, v[offset + 4]!, v[offset + 5]!) - 1) < 1e-4);
    assert.ok(Math.abs(v[offset + 11]! - 0xc2 / 255) < 1e-3, "source building tint reaches the shader");
    const role = v[offset + 7]!;
    assert.ok(role === 0 || role === 1, "only source walls and roofs appear");
    if (role === 1 && i % 3 === 0) {
      const a = offset, b = offset + 14, c = offset + 28;
      const abX = v[b]! - v[a]!, abY = v[b + 1]! - v[a + 1]!;
      const acX = v[c]! - v[a]!, acY = v[c + 1]! - v[a + 1]!;
      roofArea += Math.abs(abX * acY - abY * acX) / 2;
    }
  }
  const expectedRoofArea = area(d) - area(h);
  assert.ok(Math.abs(roofArea - expectedRoofArea) / expectedRoofArea < 1e-6, "roof area exactly excludes the courtyard");
  const recentered = buildArchitecturalChunk([towerFeature], originLng + d, originLat + d);
  assert.equal(recentered.solidVertices[10], chunk.solidVertices[10], "facade material stays anchored to the building on pan");

  // Duplicate identical footprint is deduplicated.
  const deduped = buildArchitecturalChunk([towerFeature, towerFeature], originLng, originLat);
  assert.equal(deduped.featureCount, 1);
  assert.equal(deduped.solidVertexCount, chunk.solidVertexCount);

  assert.ok(ARCHITECTURAL_LIGHT_PRESETS.dark.nightEmissive > 0.5);
  assert.equal(ARCHITECTURAL_LIGHT_PRESETS.street.nightEmissive, 0);
});

test("raised parts, hidden outlines and zoom scaling match vector-tile elevations", () => {
  assert.deepEqual(buildingElevations({ render_height: "632", render_min_height: "617" }), { top: 632, bottom: 617 });
  for (const hide_3d of [true, 1, "true", "1"]) {
    assert.equal(buildingElevations({ render_height: 632, hide_3d }), null);
  }
  assert.equal(buildingElevations({}), null);
  assert.equal(buildingElevations({ render_height: 8, render_min_height: 9 }), null);
  assert.equal(buildingElevations({ height: 0.4 })?.top, 0.4);
  assert.deepEqual([5, 13, 14, 15, 18].map(buildingHeightScale), [0, 0, 0.5, 1, 1]);
});

test("grouped tiles retain every nearby footprint and invalidate caches for height, material and shape", () => {
  const near = [[[10, 10], [10.002, 10], [10.002, 10.002], [10, 10.002], [10, 10]]];
  const far = [[[15, 15], [16, 15], [16, 16], [15, 16], [15, 15]]];
  const grouped = { geometry: { type: "MultiPolygon" as const, coordinates: [near, far] }, properties: { render_height: 36 } };
  const included = extractSerializableBuildings([grouped], 10, 10, 1, [9.9, 9.9, 10.1, 10.1]);
  assert.deepEqual(included.features[0]?.geometry, { type: "Polygon", coordinates: near });
  assert.equal(extractSerializableBuildings([grouped], 10, 10, 1).features.length, 0, "custom pass leaves dense views to native buildings");
  const base = { geometry: { type: "Polygon" as const, coordinates: near }, properties: { render_height: 36 } };
  const fingerprint = (feature: Parameters<typeof extractSerializableBuildings>[0][number]) => extractSerializableBuildings([feature], 10, 10, 1).fingerprint;
  const initial = fingerprint(base);
  for (const change of [{ render_height: 42 }, { render_min_height: 9 }, { colour: "#cc7766" }]) {
    assert.notEqual(fingerprint({ ...base, properties: { ...base.properties, ...change } }), initial);
  }
  const inset = structuredClone(near);
  inset[0]![2]![0] = 10.0015;
  assert.notEqual(fingerprint({ ...base, geometry: { type: "Polygon", coordinates: inset } }), initial);
  const distinct = buildArchitecturalChunk([base, { ...base, geometry: { type: "Polygon", coordinates: inset } }], 10, 10);
  assert.equal(distinct.featureCount, 2, "distinct footprints can share vertex counts, extents and height");
});

function createMockWebGL2() {
  const draws: number[] = [];
  const deletedResources: string[] = [];
  let viewportQueries = 0;
  const texImageSizes: Array<[number, number]> = [];
  const viewportCalls: Array<[number, number, number, number]> = [];
  const fakeGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    RENDERBUFFER: 0x8d41,
    DEPTH24_STENCIL8: 0x88f0,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_STENCIL_ATTACHMENT: 0x821a,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER_BINDING: 0x8ca6,
    VIEWPORT: 0x0ba2,
    COLOR_BUFFER_BIT: 0x4000,
    STENCIL_BUFFER_BIT: 0x0400,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    STENCIL_TEST: 0x0b90,
    BLEND: 0x0be2,
    EQUAL: 0x0202,
    LEQUAL: 0x0203,
    KEEP: 0x1e00,
    INCR: 0x1e02,
    MAX: 0x8008,
    FUNC_ADD: 0x8006,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    TEXTURE0: 0x84c0,
    TRIANGLES: 0x0004,
    drawingBufferWidth: 1200,
    drawingBufferHeight: 800,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => { deletedResources.push("program"); },
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => { deletedResources.push("buffer"); },
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    deleteVertexArray: () => { deletedResources.push("vao"); },
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    deleteFramebuffer: () => { deletedResources.push("fbo"); },
    createTexture: () => ({}),
    bindTexture: () => {},
    texImage2D: (_target: number, _level: number, _internal: number, w: number, h: number) => { texImageSizes.push([w, h]); },
    texParameteri: () => {},
    activeTexture: () => {},
    deleteTexture: () => { deletedResources.push("tex"); },
    createRenderbuffer: () => ({}),
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    deleteRenderbuffer: () => { deletedResources.push("rbo"); },
    getParameter: (param: number) => {
      if (param === 0x0ba2) {
        viewportQueries++;
        return new Int32Array([0, 0, 1200, 800]);
      }
      return null;
    },
    viewport: (x: number, y: number, w: number, h: number) => { viewportCalls.push([x, y, w, h]); },
    colorMask: () => {},
    enable: () => {},
    disable: () => {},
    depthMask: () => {},
    depthFunc: () => {},
    polygonOffset: () => {},
    stencilMask: () => {},
    stencilFunc: () => {},
    stencilOp: () => {},
    blendEquation: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clearStencil: () => {},
    clear: () => {},
    useProgram: () => {},
    getUniformLocation: () => ({}),
    uniformMatrix4fv: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    drawArrays: (_mode: number, _first: number, count: number) => { draws.push(count); },
  };
  return { fakeGl, draws, deletedResources, texImageSizes, viewportCalls, getViewportQueries: () => viewportQueries };
}

function triangle() {
  return { ...buildArchitecturalChunk([], 121, 31), solidVertexCount: 3, solidVertices: new Float32Array(3 * 14) };
}

test("street initialization rejects a missing vertex array, missing buffer or unsuccessful allocation", () => {
  for (const missing of ["buffer", "solid", "screen", "bytes"] as const) {
    const { fakeGl, deletedResources } = createMockWebGL2();
    let arrays = 0;
    const gl = { ...fakeGl, createBuffer: () => missing === "buffer" ? null : {},
      createVertexArray: () => (++arrays === (missing === "solid" ? 1 : missing === "screen" ? 2 : 0)) ? null : {},
      getBufferParameter: () => 0,
    } as unknown as WebGL2RenderingContext;
    const state = createBuildingGlState(undefined, "street");
    assert.equal(state.ensurePrograms(gl), missing === "bytes");
    assert.equal(state.uploadChunkIfNeeded(gl, triangle()), false);
    assert.equal(state.chunkUploaded, false);
    state.disposeGlResources();
    assert.equal(deletedResources.filter(item => item === "program").length, 1);
  }
});

test("leaving during street setup cancels the next GPU step and releases the temporary context", async () => {
  for (const stop of ["before", "programs", "mesh", "lost"] as const) {
    const controller = new AbortController();
    const { fakeGl, deletedResources } = createMockWebGL2();
    let uploads = 0, lost = false, released = 0, opened = 0;
    const gl = {
      ...fakeGl,
      getBufferParameter: () => 168,
      getExtension: () => ({ loseContext: () => { released++; } }),
      isContextLost: () => lost,
      createProgram() {
        if (stop === "programs") queueMicrotask(() => controller.abort());
        return fakeGl.createProgram();
      },
      bufferData() {
        uploads++;
        queueMicrotask(() => { if (stop === "lost") lost = true; else controller.abort(); });
      },
    };
    const canvas = { getContext() { opened++; return gl; } } as unknown as HTMLCanvasElement;
    const scene = { chunk: triangle() } as Parameters<typeof createStreetRenderer>[2];
    const render = createStreetRenderer({} as never, canvas, scene, () => assert.fail("never draw a partial scene"), false, controller.signal);
    if (stop === "before") controller.abort();
    await assert.rejects(render, stop === "lost" ? /图形资源已释放/ : { name: "AbortError" });
    assert.equal(opened, stop === "before" ? 0 : 1);
    assert.equal(uploads, stop === "mesh" || stop === "lost" ? 1 : 0);
    assert.equal(released, stop === "programs" || stop === "mesh" ? 1 : 0);
    assert.equal(deletedResources.filter(item => item === "program").length, released * 2);
  }
});

test("street lighting binds only the solid mesh while the map retains its projected passes", () => {
  const chunk = triangle();
  for (const view of ["street", "map"] as const) {
    const { fakeGl, deletedResources } = createMockWebGL2();
    const uploads: Float32Array[] = [];
    const gl = { ...fakeGl, bufferData: (_target: number, data: Float32Array) => uploads.push(data),
      getBufferParameter: () => { assert.equal(view, "street"); return uploads[0]?.byteLength; },
    } as unknown as WebGL2RenderingContext;
    const state = createBuildingGlState(undefined, view);
    assert.equal(state.ensurePrograms(gl), true);
    assert.ok(state.buildingProgram && state.solidVao);
    assert.equal(Boolean(state.shadowCasterProgram && state.aoProgram && state.shadowCompositeProgram), view === "map");
    assert.ok(state.uploadChunkIfNeeded(gl, chunk));
    assert.equal(state.uploadChunkIfNeeded(gl, chunk), false);
    assert.equal(uploads[0], chunk.solidVertices);
    assert.equal(uploads.length, view === "map" ? 3 : 1);
    state.disposeGlResources();
    assert.equal(deletedResources.filter(resource => resource === "program").length, view === "map" ? 4 : 1);
  }
});

test("createBuilding3DController no-ops gracefully without WebGL2 and drives render passes when WebGL2 is present", () => {
  // 1. No-WebGL2 stub (node synthetic DOM)
  const stubMap = {
    getCanvas: () => ({ getContext: () => null, clientWidth: 800, clientHeight: 600 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    addLayer: () => { throw new Error("should not attach without webgl2"); },
  };
  const noGlController = createBuilding3DController(stubMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "dark",
    initialFlat: false,
  });
  noGlController.attach();
  assert.equal(noGlController.isRenderingCustom(), false);
  noGlController.dispose();

  // 2. WebGL2 mock verifying attachment order, prerender/render draws, visual transitions, and cleanup.
  const { fakeGl, draws, deletedResources, texImageSizes, viewportCalls, getViewportQueries } = createMockWebGL2();

  type MockCustomLayer = {
    id: string;
    onAdd?: (map: unknown, gl: unknown) => void;
    prerender?: (gl: unknown, opts: unknown) => void;
    render?: (gl: unknown, opts: unknown) => void;
  };
  const added: Array<{ layer: MockCustomLayer; beforeId?: string }> = [];
  const removed: string[] = [];
  const activeStates: boolean[] = [];
  let zoom = 16.5;
  const glMap = {
    getCanvas: () => ({ getContext: (kind: string) => (kind === "webgl2" ? fakeGl : null), clientWidth: 600, clientHeight: 400 }),
    getStyle: () => ({ layers: [{ id: "road" }, { id: "basemap:building:3d" }, { id: "basemap:building:3d-edges" }] }),
    getLayer: (id: string) => id === "basemap:building:3d" || added.some((item) => item.layer.id === id && !removed.includes(item.layer.id)),
    addLayer: (layer: MockCustomLayer, beforeId?: string) => { added.push({ layer, beforeId }); layer.onAdd?.(glMap, fakeGl); },
    removeLayer: (id: string) => { removed.push(id); },
    getZoom: () => zoom,
    getCenter: () => ({ lng: 116.458, lat: 39.910 }),
    querySourceFeatures: () => [{
      properties: { render_height: 45 },
      geometry: {
        type: "Polygon",
        coordinates: [[[116.4578, 39.9098], [116.4582, 39.9098], [116.4582, 39.9102], [116.4578, 39.9102], [116.4578, 39.9098]]],
      },
    }],
    triggerRepaint: () => {},
  };

  const controller = createBuilding3DController(glMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "dark",
    initialFlat: false,
    onCustomStateChange: (active) => activeStates.push(active),
  });
  controller.attach();
  assert.deepEqual(
    added.map((entry) => [entry.layer.id, entry.beforeId]),
    [
      [CUSTOM_BUILDING_SHADOW_LAYER_ID, "basemap:building:3d"],
      [CUSTOM_BUILDING_SCENE_LAYER_ID, "basemap:building:3d"],
    ],
  );
  assert.equal(controller.isRenderingCustom(), true);
  assert.deepEqual(activeStates, [true]);

  const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const renderArgs = {
    defaultProjectionData: { mainMatrix: identity, fallbackMatrix: identity, projectionTransition: 0 },
  };
  added[0]!.layer.prerender?.(fakeGl, renderArgs);
  added[0]!.layer.render?.(fakeGl, renderArgs);
  added[1]!.layer.render?.(fakeGl, renderArgs);
  assert.ok(draws.length === 4 && draws[2] === 3, "executes shadow, AO, fullscreen shadow composite, and architectural pass");
  assert.equal(getViewportQueries(), 0, "prerender avoids synchronous gl.getParameter(VIEWPORT) pipeline flushes");
  assert.deepEqual(texImageSizes.at(-1), [600, 400], "shadow FBO allocates at 0.5x backing resolution");
  assert.deepEqual(viewportCalls, [[0, 0, 600, 400], [0, 0, 1200, 800]], "prerender sets shadow FBO viewport and restores full canvas viewport");

  // Flat view pauses custom 3D cleanly.
  controller.setVisualState("street", true);
  assert.equal(controller.isRenderingCustom(), false);
  controller.setVisualState("street", false);
  assert.equal(controller.isRenderingCustom(), true);

  // Zooming out clears active state safely.
  zoom = 10.5;
  controller.scheduleSync(true);
  assert.equal(controller.isRenderingCustom(), false);

  controller.dispose();
  assert.deepEqual(removed, [CUSTOM_BUILDING_SCENE_LAYER_ID, CUSTOM_BUILDING_SHADOW_LAYER_ID]);
  assert.ok(deletedResources.includes("program") && deletedResources.includes("fbo"));
});

test("buildArchitecturalChunk prioritizes landmark towers under maxBuildings cap and scheduleSync defers while map is moving", async () => {
  const originLng = 116.458;
  const originLat = 39.910;
  const manyFeatures: Parameters<typeof buildArchitecturalChunk>[0][number][] = [];
  for (let i = 0; i < 900; i++) {
    const col = i % 30;
    const row = Math.floor(i / 30);
    const cx = originLng + (col - 15) * 0.0005;
    const cy = originLat + (row - 15) * 0.0005;
    const d = 0.0001;
    // Place two tall skyscrapers far from 0 and many short blocks around them.
    const h = i === 10 || i === 880 ? 220 : 12 + (i % 15);
    manyFeatures.push({
      properties: { render_height: h, render_min_height: 0 },
      geometry: {
        type: "Polygon" as const,
        coordinates: [[[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]],
      },
    });
  }

  const defaultCapped = buildArchitecturalChunk(manyFeatures, originLng, originLat);
  assert.equal(defaultCapped.featureCount, 750, "enforces 750-building chunk ceiling cleanly");
  const tightCapped = buildArchitecturalChunk(manyFeatures, originLng, originLat, 24);
  assert.equal(tightCapped.featureCount, 24, "respects explicit maxBuildings cap");
  // Tall 220m skyscrapers must survive the tight cap even when many shorter blocks exist.
  let maxTopY = 0;
  for (let i = 2; i < tightCapped.solidVertices.length; i += 14) {
    if (tightCapped.solidVertices[i]! > maxTopY) maxTopY = tightCapped.solidVertices[i]!;
  }
  assert.ok(maxTopY >= 200, `retains high-priority 220m towers inside maxBuildings cap (got ${maxTopY})`);

  // Verify scheduleSync(false) defers rebuild while isMoving() is true once chunk exists.
  let moving = false;
  let queryCalls = 0;
  const { fakeGl: syncFakeGl } = createMockWebGL2();
  const fakeCanvas = { getContext: (kind: string) => (kind === "webgl2" ? syncFakeGl : null), clientWidth: 600, clientHeight: 400 };
  const fakeMap = {
    getCanvas: () => fakeCanvas,
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: (id: string) => id === "basemap:building:3d",
    addLayer: (layer: { onAdd?: (m: unknown, g: unknown) => void }) => { layer.onAdd?.(fakeMap, syncFakeGl); },
    removeLayer: () => {},
    getZoom: () => 16.5,
    getCenter: () => ({ lng: originLng, lat: originLat }),
    isMoving: () => moving,
    isZooming: () => moving,
    isRotating: () => false,
    querySourceFeatures: () => {
      queryCalls++;
      return manyFeatures.slice(0, 3);
    },
    triggerRepaint: () => {},
  };

  const deferredCtrl = createBuilding3DController(fakeMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "dark",
    initialFlat: false,
  });
  deferredCtrl.attach();
  const initialQueries = queryCalls;
  assert.equal(initialQueries, 1);

  moving = true;
  deferredCtrl.scheduleSync(false);
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(queryCalls, initialQueries, "scheduleSync(false) does not rebuild geometry mid-motion");

  moving = false;
  await new Promise((resolve) => setTimeout(resolve, 280));
  assert.ok(queryCalls > initialQueries, "scheduleSync(false) completes pending sync after motion settles");
  deferredCtrl.dispose();
});

test("createBuilding3DController skips offscreen shadow FBO passes during active interaction and restores them on settle", () => {
  const { fakeGl, draws } = createMockWebGL2();
  type MockCustomLayer = {
    id: string;
    onAdd?: (map: unknown, gl: unknown) => void;
    prerender?: (gl: unknown, opts: unknown) => void;
    render?: (gl: unknown, opts: unknown) => void;
  };
  const added: MockCustomLayer[] = [];
  let repaints = 0;
  const glMap = {
    getCanvas: () => ({ getContext: (kind: string) => (kind === "webgl2" ? fakeGl : null), clientWidth: 600, clientHeight: 400 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: (id: string) => id === "basemap:building:3d" || added.some((layer) => layer.id === id),
    addLayer: (layer: MockCustomLayer) => { added.push(layer); layer.onAdd?.(glMap, fakeGl); },
    removeLayer: () => {},
    getZoom: () => 16.2,
    getCenter: () => ({ lng: 116.458, lat: 39.910 }),
    querySourceFeatures: () => [{
      properties: { render_height: 50 },
      geometry: {
        type: "Polygon",
        coordinates: [[[116.4578, 39.9098], [116.4582, 39.9098], [116.4582, 39.9102], [116.4578, 39.9102], [116.4578, 39.9098]]],
      },
    }],
    triggerRepaint: () => { repaints++; },
  };

  const controller = createBuilding3DController(glMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "dark",
    initialFlat: false,
    disableWorker: true,
  });
  controller.attach();
  const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const renderArgs = { defaultProjectionData: { mainMatrix: identity, fallbackMatrix: identity, projectionTransition: 0 } };

  // During active pan/zoom interaction, shadow FBO prerender & blur composite are skipped (only architectural solid pass runs).
  controller.setInteracting?.(true);
  draws.length = 0;
  added[0]!.prerender?.(fakeGl, renderArgs);
  added[0]!.render?.(fakeGl, renderArgs);
  added[1]!.render?.(fakeGl, renderArgs);
  assert.equal(draws.length, 1, "active zoom/pan skips 2-pass offscreen shadow FBO + blur composite");

  // Settling interaction triggers repaint and restores full 4-pass shadow + architectural rendering.
  const repaintsBeforeSettle = repaints;
  controller.setInteracting?.(false);
  assert.ok(repaints > repaintsBeforeSettle, "settling interaction schedules a crisp repaint with full shadows");
  draws.length = 0;
  added[0]!.prerender?.(fakeGl, renderArgs);
  added[0]!.render?.(fakeGl, renderArgs);
  added[1]!.render?.(fakeGl, renderArgs);
  assert.equal(draws.length, 4, "settled frame renders shadow, AO, shadow composite, and architectural pass");
  controller.dispose();
});

test("createBuilding3DController spatial-bounds + tile-epoch cache skips redundant querySourceFeatures while zooming in and avoids FRAMEBUFFER_BINDING stalls without terrain", () => {
  const { fakeGl } = createMockWebGL2();
  let fboBindingQueries = 0;
  fakeGl.getParameter = (param: number) => {
    if (param === 0x8ca6) fboBindingQueries += 1;
    return null;
  };
  type MockCustomLayer = {
    id: string;
    onAdd?: (map: unknown, gl: unknown) => void;
    prerender?: (gl: unknown, opts: unknown) => void;
  };
  const added: MockCustomLayer[] = [];
  let zoom = 14.3;
  const centerLng = 121.4997;
  const centerLat = 31.2397;
  let halfSpan = 0.012;
  let qsfCalls = 0;

  const glMap = {
    getCanvas: () => ({ getContext: (kind: string) => (kind === "webgl2" ? fakeGl : null), clientWidth: 800, clientHeight: 600 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: (id: string) => id === "basemap:building:3d" || added.some((layer) => layer.id === id),
    addLayer: (layer: MockCustomLayer) => { added.push(layer); layer.onAdd?.(glMap, fakeGl); },
    removeLayer: () => {},
    getTerrain: () => null,
    getZoom: () => zoom,
    getCenter: () => ({ lng: centerLng, lat: centerLat }),
    getBounds: () => ({
      getWest: () => centerLng - halfSpan,
      getEast: () => centerLng + halfSpan,
      getSouth: () => centerLat - halfSpan,
      getNorth: () => centerLat + halfSpan,
    }),
    isMoving: () => false,
    isZooming: () => false,
    isRotating: () => false,
    querySourceFeatures: () => {
      qsfCalls += 1;
      return [{
        properties: { render_height: 68 },
        geometry: {
          type: "Polygon",
          coordinates: [[[121.4995, 31.2395], [121.4999, 31.2395], [121.4999, 31.2399], [121.4995, 31.2399], [121.4995, 31.2395]]],
        },
      }];
    },
    triggerRepaint: () => {},
  };

  const controller = createBuilding3DController(glMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "street",
    initialFlat: false,
    disableWorker: true,
  });
  controller.attach();
  assert.equal(qsfCalls, 1, "initial attach queries visible building features once");

  const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  added[0]!.prerender?.(fakeGl, { defaultProjectionData: { mainMatrix: identity, fallbackMatrix: identity, projectionTransition: 0 } });
  assert.equal(fboBindingQueries, 0, "prerender avoids synchronous gl.getParameter(FRAMEBUFFER_BINDING) when 3D terrain is inactive");

  // Zooming in across z14.3 -> z15.5 -> z17.1 shrinks viewport bounds inside the 28% padded envelope:
  // with no new tile arrivals, syncGeometry skips querySourceFeatures in O(1).
  zoom = 15.5;
  halfSpan = 0.005;
  return new Promise<void>((resolve) => {
    controller.scheduleSync(false);
    setTimeout(() => {
      assert.equal(qsfCalls, 1, "zooming in within cached envelope and unchanged tile epoch skips querySourceFeatures");
      zoom = 17.1;
      halfSpan = 0.0018;
      controller.scheduleSync(false);
      setTimeout(() => {
        assert.equal(qsfCalls, 1, "deep building zoom continues reusing cached 3D geometry without main-thread scans");
        // Arriving vector tile increments tile epoch and refreshes cleanly.
        controller.notifyTileData?.();
        controller.scheduleSync(false);
        setTimeout(() => {
          assert.equal(qsfCalls, 2, "new tile arrival triggers a fresh geometry sync");
          controller.dispose();
          resolve();
        }, 210);
      }, 210);
    }, 210);
  });
});

test("createBuilding3DController recovers programs, FBOs, and uploaded geometry cleanly after WebGL context loss and restore", () => {
  const ctx1 = createMockWebGL2();
  const ctx2 = createMockWebGL2();
  let currentGl = ctx1.fakeGl;
  let lost = false;
  const canvasListeners = new Map<string, Set<(e: Event) => void>>();

  type MockCustomLayer = {
    id: string;
    onAdd?: (map: unknown, gl: unknown) => void;
    prerender?: (gl: unknown, opts: unknown) => void;
    render?: (gl: unknown, opts: unknown) => void;
  };
  const added: MockCustomLayer[] = [];
  const activeTransitions: boolean[] = [];

  const mockCanvas = {
    clientWidth: 600,
    clientHeight: 400,
    getContext: (kind: string) => (kind === "webgl2" ? currentGl : null),
    addEventListener: (type: string, fn: (e: Event) => void) => {
      if (!canvasListeners.has(type)) canvasListeners.set(type, new Set());
      canvasListeners.get(type)!.add(fn);
    },
    removeEventListener: (type: string, fn: (e: Event) => void) => {
      canvasListeners.get(type)?.delete(fn);
    },
  };

  (ctx1.fakeGl as unknown as { isContextLost: () => boolean }).isContextLost = () => lost;
  (ctx2.fakeGl as unknown as { isContextLost: () => boolean }).isContextLost = () => false;

  const glMap = {
    getCanvas: () => mockCanvas,
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: (id: string) => id === "basemap:building:3d" || added.some((layer) => layer.id === id),
    addLayer: (layer: MockCustomLayer) => { added.push(layer); layer.onAdd?.(glMap, currentGl); },
    removeLayer: () => {},
    getZoom: () => 16.4,
    getCenter: () => ({ lng: 121.4997, lat: 31.2397 }),
    querySourceFeatures: () => [{
      properties: { render_height: 60 },
      geometry: {
        type: "Polygon",
        coordinates: [[[121.4995, 31.2395], [121.4999, 31.2395], [121.4999, 31.2399], [121.4995, 31.2399], [121.4995, 31.2395]]],
      },
    }],
    triggerRepaint: () => {},
  };

  const controller = createBuilding3DController(glMap as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "dark",
    initialFlat: false,
    disableWorker: true,
    onCustomStateChange: (active) => activeTransitions.push(active),
  });
  controller.attach();
  assert.equal(controller.isRenderingCustom(), true);

  const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const renderArgs = { defaultProjectionData: { mainMatrix: identity, fallbackMatrix: identity, projectionTransition: 0 } };
  added[0]!.prerender?.(currentGl, renderArgs);
  added[0]!.render?.(currentGl, renderArgs);
  added[1]!.render?.(currentGl, renderArgs);
  assert.equal(ctx1.draws.length, 4);

  // Simulate GPU reset: webglcontextlost invalidates ctx1 without calling deleteProgram on dead handles
  lost = true;
  let defaultPrevented = false;
  for (const fn of canvasListeners.get("webglcontextlost") ?? []) {
    fn({ preventDefault: () => { defaultPrevented = true; } } as unknown as Event);
  }
  assert.equal(defaultPrevented, true, "webglcontextlost must preventDefault so browser restores context");
  assert.equal(controller.isRenderingCustom(), false, "custom 3D paused while WebGL context is lost");
  assert.equal(ctx1.deletedResources.length, 0, "must not call gl.delete* on invalidated lost-context handles");

  // Simulate webglcontextrestored on fresh WebGL2 context: programs re-link, chunk re-uploads, 4 passes draw again!
  currentGl = ctx2.fakeGl;
  for (const fn of canvasListeners.get("webglcontextrestored") ?? []) {
    fn({} as Event);
  }
  assert.equal(controller.isRenderingCustom(), true, "custom 3D resumes automatically on webglcontextrestored");

  added[0]!.prerender?.(currentGl, renderArgs);
  added[0]!.render?.(currentGl, renderArgs);
  added[1]!.render?.(currentGl, renderArgs);
  assert.equal(ctx2.draws.length, 4, "restored context executes all 4 shadow + AO + composite + architectural passes");

  controller.dispose();
  assert.ok(ctx2.deletedResources.includes("program") && ctx2.deletedResources.includes("fbo"));
});


test("the native layer covers incomplete tiles and pans outside the cached mesh while stale workers are discarded", async () => {
  const { fakeGl } = createMockWebGL2();
  const listeners = new Map<string, () => void>();
  let loaded = false;
  let lng = 10;
  const feature = (height: number, x = lng): BuildingFeatureInput => ({
    geometry: { type: "Polygon", coordinates: [[[x, 10], [x + 0.001, 10], [x, 10.001], [x, 10]]] },
    properties: { render_height: height },
  });
  let features = [feature(40)];
  const map = {
    getCanvas: () => ({ getContext: () => fakeGl, clientWidth: 800 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: () => false,
    addLayer: () => {},
    on: (event: string, listener: () => void) => { listeners.set(event, listener); },
    off: (event: string) => { listeners.delete(event); },
    getZoom: () => 16,
    getCenter: () => ({ lng, lat: 10 }),
    getBounds: () => ({
      getWest: () => lng - 0.005, getEast: () => lng + 0.005,
      getSouth: () => 9.995, getNorth: () => 10.005,
    }),
    isSourceLoaded: () => loaded,
    querySourceFeatures: () => features,
    triggerRepaint: () => {},
  };
  let requestId = 0;
  let resolveRequest: (() => void) | undefined;
  const waitForWorker = () => new Promise<void>((resolve) => { resolveRequest = resolve; });
  const captured: { worker?: PendingWorker } = {};
  class PendingWorker {
    onerror?: () => void;
    onmessage?: (e: { data: { requestId: number; chunk: ReturnType<typeof buildArchitecturalChunk> } }) => void;
    constructor() { captured.worker = this; }
    postMessage(req: { requestId: number }) { requestId = req.requestId; resolveRequest?.(); }
    terminate() {}
  }
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { value: PendingWorker, configurable: true });
  const controller = createBuilding3DController(map as never, { sourceId: "vector", initialMode: "street", initialFlat: false });
  try {
    controller.attach();
    assert.equal(controller.isRenderingCustom(), false, "partial tile coverage remains native");
    loaded = true;
    controller.scheduleSync(true);
    assert.equal(controller.isRenderingCustom(), true);
    lng = 10.0025;
    listeners.get("move")?.();
    features.push(feature(72, 10.0095));
    controller.notifyTileData?.();
    const secondDistrict = waitForWorker();
    controller.scheduleSync(false);
    await secondDistrict;
    assert.equal(controller.isRenderingCustom(), true, "the old mesh still covers east 10.0075");
    lng = 10.0055;
    listeners.get("move")?.();
    assert.equal(controller.isRenderingCustom(), false, "east 10.0105 exceeds the displayed mesh at 10.0082");
    const expanded = buildArchitecturalChunk(features, lng, 10);
    captured.worker?.onmessage?.({ data: { requestId: requestId - 1, chunk: expanded } });
    assert.equal(controller.isRenderingCustom(), false, "an outdated worker cannot commit coverage");
    captured.worker?.onmessage?.({ data: { requestId, chunk: expanded } });
    assert.equal(controller.isRenderingCustom(), true, "the latest mesh reaches 10.0107 and contains the 10.0095 building");
    lng += 1;
    listeners.get("move")?.();
    assert.equal(controller.isRenderingCustom(), false, "a flight leaving the cached district restores full native coverage");
    features = [feature(82)];
    const thirdDistrict = waitForWorker();
    controller.scheduleSync(false);
    await thirdDistrict;
    const stale = buildArchitecturalChunk(features, lng, 10);
    features = [];
    controller.scheduleSync(true);
    captured.worker?.onmessage?.({ data: { requestId, chunk: stale } });
    assert.equal(controller.isRenderingCustom(), false, "late worker results cannot revive the departed district");

    features = Array.from({ length: 150 }, (_, i) => feature(50 + i, lng + i / 100000));
    controller.scheduleSync(true);
    captured.worker?.onerror?.();
    assert.equal(controller.isRenderingCustom(), false, "dense worker fallback leaves native buildings visible");
    features = [feature(28)];
    controller.scheduleSync(true);
    assert.equal(controller.isRenderingCustom(), true, "small districts still render after worker failure");
  } finally {
    controller.dispose();
    if (originalWorker) Object.defineProperty(globalThis, "Worker", originalWorker);
    else Reflect.deleteProperty(globalThis, "Worker");
  }
});

test("a staged tower can draw over incomplete tiles without claiming viewport coverage", () => {
  const { fakeGl, draws } = createMockWebGL2();
  const states: boolean[] = [];
  let loaded = false, request = 0;
  const home: BuildingFeatureInput = {
    properties: { render_height: 80 },
    geometry: { type: "Polygon", coordinates: [[[0, 0], [0, .001], [.001, .001], [.001, 0], [0, 0]]] },
  };
  const mesh = buildArchitecturalChunk([home], 0, 0);
  type Result = { data: { requestId: number; chunk: typeof mesh } };
  let resolve: ((event: Result) => void) | undefined;
  class TestWorker {
    onmessage?: (event: Result) => void;
    postMessage(req: { requestId: number }) { request = req.requestId; resolve = this.onmessage; }
    terminate() {}
  }
  type Layer = { id: string; render?: (gl: unknown, args: unknown) => void };
  const layers: Layer[] = [];
  const map = {
    getCanvas: () => ({ getContext: () => fakeGl, clientWidth: 900 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }, { id: "basemap:building:low-rises" }] }),
    getLayer: () => false, addLayer: (layer: Layer) => layers.push(layer),
    getZoom: () => 15, getCenter: () => ({ lng: 0, lat: 0 }),
    isSourceLoaded: () => loaded,
    querySourceFeatures: (_: string, options: { sourceLayer: string }) => options.sourceLayer === "building" ? [home] : [],
    triggerRepaint: () => {},
  };
  const abort = new AbortController();
  const tiles = createStreetTileWindow(abort.signal);
  tiles.remember("https://tiles.openfreemap.org/planet/test/14/8192/8192.pbf", new ArrayBuffer(3));
  tiles.attach(map);
  const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { value: TestWorker, configurable: true });
  const controller = createBuilding3DController(map as never, { sourceId: "vector", initialMode: "street", initialFlat: false,
    onCustomStateChange: active => states.push(active) });
  try {
    controller.attach();
    const leave = controller.stageApproach?.([0, 0]);
    assert.ok(leave);
    assert.ok(resolve);
    resolve({ data: { requestId: request, chunk: mesh } });
    const mainMatrix = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    layers.find(layer => layer.id === controller.buildingLayerId)?.render?.(fakeGl, {
      defaultProjectionData: { mainMatrix, fallbackMatrix: mainMatrix, projectionTransition: 0 },
    });
    assert.ok(draws.includes(mesh.solidVertexCount), "overlay actually rendered");
    assert.equal(controller.isRenderingCustom(), false);
    assert.deepEqual(states, [], "native low rises and distant towers remain enabled");
    leave();
    loaded = true;
    controller.scheduleSync(true);
    assert.deepEqual(states, [], "worker has not returned the district yet");
    resolve({ data: { requestId: request, chunk: mesh } });
    assert.deepEqual(states, [true]);
    assert.equal(controller.isRenderingCustom(), true);
  } finally {
    controller.dispose();
    abort.abort();
    if (original) Object.defineProperty(globalThis, "Worker", original);
    else Reflect.deleteProperty(globalThis, "Worker");
  }
});

test("rapid zoom reversals reuse the uploaded district only inside its verified tile extent", () => {
  const { fakeGl } = createMockWebGL2();
  const listeners = new Map<string, () => void>();
  let center = 10, span = .005, reads = 0, zoom = 16;
  const building = {
    geometry: { type: "Polygon", coordinates: [[[10, 10], [10.001, 10], [10, 10.001], [10, 10]]] },
    properties: { render_height: 16 }, tile: { x: 34588, y: 30938, z: 16 },
  };
  const map = {
    getCanvas: () => ({ getContext: () => fakeGl, clientWidth: 800 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }] }),
    getLayer: () => false, addLayer() {}, triggerRepaint() {},
    on: (event: string, fn: () => void) => listeners.set(event, fn),
    off: (event: string) => listeners.delete(event),
    getZoom: () => zoom,
    getCenter: () => ({ lng: center, lat: 10 }),
    getBounds: () => ({
      getWest: () => center - span, getEast: () => center + span,
      getSouth: () => 10 - span, getNorth: () => 10 + span,
    }),
    isSourceLoaded: () => true,
    querySourceFeatures: () => { reads++; return [building]; },
  };
  const controller = createBuilding3DController(map as never, { sourceId: "vector", initialMode: "street", initialFlat: false, disableWorker: true });
  try {
    controller.attach();
    assert.ok(controller.isRenderingCustom());
    for (let i = 0; i < 12; i++) {
      zoom = 15.8; span = .006;
      listeners.get("move")!();
      assert.equal(controller.isRenderingCustom(), false, "padding alone cannot certify an unqueried tile");
      zoom = 16.5; span = .004;
      listeners.get("move")!();
      assert.ok(controller.isRenderingCustom(), "return inside the previous coverage immediately restores detail");
    }
    assert.equal(reads, 1);
    span = .006;
    listeners.get("move")!();
    controller.notifyTileData?.(true);
    span = .004;
    listeners.get("move")!();
    assert.equal(controller.isRenderingCustom(), false, "a replaced source cannot revive an old GPU mesh");
    controller.scheduleSync(true);
    assert.ok(controller.isRenderingCustom());
    center = 12; listeners.get("move")!();
    center = 10; listeners.get("move")!();
    assert.equal(controller.isRenderingCustom(), false, "a different district releases the mesh");
  } finally { controller.dispose(); }
});

test("multi-zoom pitched frustum tiles and active drag/zoom gestures keep procedural 3D buildings stable without flashing to native extrusions", async () => {
  const { verifiedMeshBounds } = await import("../src/components/atlas/prototypes/buildings3d/mesh-coverage.ts");
  // Shanghai Huaihai / Xiangyang z14 tile (13719, 6695) covers [121.44287, 31.20340, 121.46484, 31.22220].
  const view: [number, number, number, number] = [121.4555, 31.2150, 121.4610, 31.2200];
  const padded: [number, number, number, number] = [121.4460, 31.2065, 121.4680, 31.2215];
  // Foreground overzoomed z16 feature mixed with horizon z14 tile: previously collapsed to `view` (0 margin).
  const mixedFeatures = [
    {
      geometry: { type: "Polygon" as const, coordinates: [[[121.458, 31.217], [121.4584, 31.217], [121.4584, 31.2174], [121.458, 31.217]]] },
      properties: { render_height: 88 },
      tile: { x: 13719 * 4 + 2, y: 6695 * 4 + 1, z: 16 },
    },
    {
      geometry: { type: "Polygon" as const, coordinates: [[[121.451, 31.218], [121.4513, 31.218], [121.4513, 31.2183], [121.451, 31.218]]] },
      properties: { render_height: 24 },
      tile: { x: 13719, y: 6695, z: 14 },
    },
  ];
  const verified = verifiedMeshBounds(mixedFeatures, padded, view);
  assert.ok(verified);
  assert.equal(verified[0], padded[0], "west side retains full verified z14 padding despite mixed z14/z16 frustum");
  assert.equal(verified[1], padded[1], "south side retains full verified z14 padding");
  assert.equal(verified[3], padded[3], "north side retains full verified z14 padding");
  assert.ok(verified[2] > view[2] && verified[2] <= 121.46484375, "east side expands up to the loaded z14 boundary without certifying uncached 13720");

  // Simulate active click-drag & wheel-zoom across margins with background Worker streaming.
  const { fakeGl } = createMockWebGL2();
  const listeners = new Map<string, () => void>();
  const customTransitions: boolean[] = [];
  const lat = 31.2175;
  let lng = 121.458, zoom = 16.4, halfSpan = 0.0028, moving = false;
  const makeTower = (cx: number): BuildingFeatureInput & { tile: { x: number; y: number; z: number } } => ({
    geometry: {
      type: "Polygon",
      coordinates: [[[cx - 0.0002, lat - 0.0002], [cx + 0.0002, lat - 0.0002], [cx + 0.0002, lat + 0.0002], [cx - 0.0002, lat - 0.0002]]],
    },
    properties: { render_height: 96 },
    tile: { x: 13719, y: 6695, z: 14 },
  });
  let workerPosts = 0;
  class StreamingWorker {
    onmessage?: (e: { data: { requestId: number; chunk: ReturnType<typeof buildArchitecturalChunk> } }) => void;
    postMessage(req: { requestId: number; features: BuildingFeatureInput[]; originLng: number; originLat: number; maxBuildings: number }) {
      workerPosts += 1;
      const built = buildArchitecturalChunk(req.features, req.originLng, req.originLat, req.maxBuildings);
      setTimeout(() => {
        this.onmessage?.({ data: { requestId: req.requestId, chunk: built } });
      }, 15);
    }
    terminate() {}
  }
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", { value: StreamingWorker, configurable: true });
  const map = {
    getCanvas: () => ({ getContext: () => fakeGl, clientWidth: 800 }),
    getStyle: () => ({ layers: [{ id: "basemap:building:3d" }, { id: "basemap:building:low-rises" }] }),
    getLayer: () => false,
    addLayer: () => {},
    on: (event: string, fn: () => void) => { listeners.set(event, fn); },
    off: (event: string) => { listeners.delete(event); },
    getZoom: () => zoom,
    getMaxZoom: () => 22,
    getCenter: () => ({ lng, lat }),
    getBounds: () => ({
      getWest: () => lng - halfSpan,
      getEast: () => lng + halfSpan,
      getSouth: () => lat - halfSpan,
      getNorth: () => lat + halfSpan,
    }),
    isMoving: () => moving,
    isZooming: () => moving,
    isSourceLoaded: () => true,
    getSource: () => ({ type: "vector", tileSize: 512, minzoom: 0, maxzoom: 14 }),
    coveringTiles: () => [
      { canonical: { x: 13719, y: 6695, z: 14 } },
      { canonical: { x: 13720, y: 6695, z: 14 } },
    ],
    querySourceFeatures: () => [makeTower(lng), makeTower(lng + 0.002)],
    triggerRepaint: () => {},
  };
  const controller = createBuilding3DController(map as never, {
    sourceId: "basemap:openmaptiles",
    initialMode: "street",
    initialFlat: false,
    onCustomStateChange: (active) => customTransitions.push(active),
  });
  try {
    controller.attach();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(controller.isRenderingCustom(), true);
    assert.deepEqual(customTransitions, [true]);

    // Begin continuous click-drag + zoom-out across the initial margin while interacting.
    moving = true;
    controller.setInteracting?.(true);
    const postsBeforeGesture = workerPosts;
    for (let step = 1; step <= 6; step++) {
      lng += 0.0009;
      zoom -= 0.08;
      halfSpan += 0.00025;
      listeners.get("move")?.();
      assert.equal(controller.isRenderingCustom(), true, `step ${step}: custom 3D stays active mid-drag/zoom without flashing to native`);
      await new Promise((r) => setTimeout(r, 25));
    }
    await new Promise((r) => setTimeout(r, 95));
    assert.ok(workerPosts > postsBeforeGesture, "proactively streams updated 3D building chunks in background during continuous drag/zoom");

    // Finish interaction cleanly: zero drop to false at any point.
    moving = false;
    controller.setInteracting?.(false);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(controller.isRenderingCustom(), true);
    assert.deepEqual(customTransitions, [true], "never toggles custom 3D off during or after active zoom/drag");
  } finally {
    controller.dispose();
    if (originalWorker) Object.defineProperty(globalThis, "Worker", originalWorker);
    else Reflect.deleteProperty(globalThis, "Worker");
  }
});

test("readBuildingViewportBounds clamps steep skyline horizon bounds and districtStreetTiles returns wider cached z14 rings", async () => {
  const { readBuildingViewportBounds, tilesCoverZ14Point } = await import("../src/components/atlas/prototypes/buildings3d/mesh-coverage.ts");
  const { districtStreetTiles } = await import("../src/components/atlas/prototypes/buildings3d/street-tiles.ts");

  // At pitch 78° (skyline / 看整栋), MapLibre's raw getBounds() stretches 25 km to the horizon (31.48°).
  const clamped = readBuildingViewportBounds({
    getPitch: () => 78,
    getZoom: () => 15.6,
    getCenter: () => ({ lng: 121.495261, lat: 31.241891 }),
    getCanvas: () => ({ clientWidth: 401, clientHeight: 640 }),
    getBounds: () => ({
      getWest: () => 121.35,
      getSouth: () => 31.22,
      getEast: () => 121.65,
      getNorth: () => 31.48,
    }),
  } as never);
  assert.ok(clamped);
  assert.ok(clamped[3] < 31.2597, `clamps 25 km horizon north (31.48) inside active z14 building range (got ${clamped[3]})`);
  assert.ok(clamped[2] - clamped[0] < 0.02, "clamps horizontal horizon fan to active near/mid-field buildings");

  // Unpitched maps preserve exact raw getBounds().
  const unpitched = readBuildingViewportBounds({
    getPitch: () => 0,
    getZoom: () => 15.6,
    getCenter: () => ({ lng: 121.495261, lat: 31.241891 }),
    getBounds: () => ({ getWest: () => 121.35, getSouth: () => 31.22, getEast: () => 121.65, getNorth: () => 31.48 }),
  } as never);
  assert.deepEqual(unpitched, [121.35, 31.22, 121.65, 31.48]);

  // districtStreetTiles gathers all cached z14 tiles across a 3x3 neighborhood (up to 9 cells) instead of 2x2.
  const abort = new AbortController();
  const win = createStreetTileWindow(abort.signal);
  const mockMap = {};
  win.attach(mockMap);
  for (const dx of [-1, 0, 1]) {
    for (const dy of [-1, 0, 1]) {
      win.remember(`https://tiles.openfreemap.org/planet/rev1/14/${13721 + dx}/${6693 + dy}.pbf`, new Uint8Array(128).buffer);
    }
  }
  const ring = districtStreetTiles(mockMap, 121.495261, 31.241891, [121.47, 31.225, 121.52, 31.265]);
  assert.equal(ring.length, 9, "returns all 9 cached z14 cells intersecting the district bounds");
  assert.equal(tilesCoverZ14Point(ring, 121.495261, 31.241891), true);
  abort.abort();
});
