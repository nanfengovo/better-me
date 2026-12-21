import assert from "node:assert/strict";
import test from "node:test";
import { attachWheelZoomPipeline } from "../src/components/atlas/prototypes/maplibre/wheel-pipeline";

function wheelFixture() {
  const element = new EventTarget();
  let wheel = 0, normal = 0;
  const ctrl = {
    _delta: 0, _needsRerender: true, _type: null as string | null,
    setZoomRate(rate: number) { normal = rate; },
    setWheelZoomRate(rate: number) { wheel = rate; },
  };
  Reflect.deleteProperty(ctrl, "_type"); // Assigned lazily in production.
  let onRender: (() => void) | undefined;
  const detach = attachWheelZoomPipeline(element as HTMLElement, {
    scrollZoom: ctrl, once: (_: string, callback: () => void) => { onRender = callback; },
    off: () => { onRender = undefined; },
  } as never);
  function frame(deltas: number[], ctrlKey = false, deltaMode = 0) {
    for (const deltaY of deltas) {
      ctrl._delta -= deltaY * (deltaMode ? 40 : 1);
      element.dispatchEvent(Object.assign(new Event("wheel"), { deltaY, deltaX: 0, deltaMode, ctrlKey }));
    }
    const rate = ctrl._type === "wheel" && Math.abs(ctrl._delta) > 4.000244140625 ? wheel : normal;
    const zoom = Math.sign(ctrl._delta) * Math.log2(2 / (1 + Math.exp(-Math.abs(ctrl._delta) * rate)));
    ctrl._delta = 0;
    const callback = onRender;
    onRender = undefined;
    callback?.();
    return zoom;
  }
  return { frame, detach, ctrl };
}

test("mouse reversals are independent of event batching up to three notches per frame", () => {
  const { frame, detach } = wheelFixture();
  try {
    assert.ok(Math.abs(frame([60, -80]) - frame([60]) - frame([-80])) < 1e-8);
    const single = frame([-100]);
    assert.ok(single > 0.3 && single < 0.4);
    assert.ok(Math.abs(frame([300]) + 3 * single) < 1e-8);
    assert.ok(Math.abs(frame([100, 100, -100]) + single) < 1e-8);
    assert.ok(Math.abs(frame([100, 100]) + 2 * single) < 1e-8);
    assert.ok(Math.abs(frame([3], false, 1) - frame([120])) < 1e-8);
    assert.ok(Math.abs(frame([5000])) < 1);
  } finally { detach(); }
});

test("small trackpad and pinch deltas use their own rates and cancel within a frame", () => {
  const { frame, detach, ctrl } = wheelFixture();
  try {
    const small = frame([-4]);
    assert.ok(frame([-4], true) > small);
    assert.ok(Math.abs(frame([4, 4, 4]) + 3 * small) < 1e-8);
    assert.equal(Math.abs(frame([-4, 4])), 0);
    assert.equal(ctrl._type, "trackpad");
  } finally { detach(); }
});


test("four coalesced 120px wheel notches return to the same level after four separate reverse ticks", () => {
  const { frame, detach } = wheelFixture();
  try {
    const first = frame([120, 120, 120, 120]);
    assert.ok(Math.abs(first) < 1);
    let total = first + frame([]);
    for (let i = 0; i < 4; i++) total += frame([-120]);
    assert.ok(Math.abs(total) < 1e-8);
    assert.ok(Math.abs(frame([480]) + frame([-120]) + frame([-360]) + frame([])) < 1e-8);
  } finally { detach(); }
});
