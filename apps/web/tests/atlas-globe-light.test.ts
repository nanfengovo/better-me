import assert from "node:assert/strict";
import test from "node:test";
import type { Map as MapLibreMap } from "maplibre-gl";
import { globeLightLayer } from "../src/components/atlas/prototypes/maplibre/globe-light";

test("globe lighting fades before streets, skips flat views and releases its program", () => {
  let zoom = 2, draws = 0, deleted = 0, linked = true;
  const opacity: number[] = [];
  const map = { getZoom: () => zoom } as MapLibreMap;
  const layer = globeLightLayer(map);
  const gl = {
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, deleteShader() {},
    createProgram: () => ({}), attachShader() {}, linkProgram() {}, getProgramParameter: () => linked,
    deleteProgram(program: unknown) { if (program) deleted++; },
    getUniformLocation: () => ({}), useProgram() {}, uniformMatrix4fv() {},
    uniform1f(_: unknown, value: number) { opacity.push(value); },
    drawArrays() { draws++; },
  } as unknown as WebGL2RenderingContext;
  const draw = (projectionTransition: number) => layer.render(gl, {
    defaultProjectionData: { projectionTransition, mainMatrix: new Float32Array(16) },
  } as Parameters<typeof layer.render>[1]);
  layer.onAdd!(map, gl);
  draw(0);
  assert.equal(draws, 0);
  draw(1);
  zoom = 4;
  draw(1);
  assert.equal(opacity[0], 1);
  assert.ok(Math.abs(opacity[1]! - .5) < .001);
  zoom = 5;
  draw(1);
  assert.equal(draws, 2);
  layer.onRemove!(map, gl);
  assert.equal(deleted, 1);
  linked = false;
  zoom = 2;
  layer.onAdd!(map, gl);
  draw(1);
  assert.equal(draws, 2, "shader failure leaves the original map usable");
  assert.equal(deleted, 2);
});
