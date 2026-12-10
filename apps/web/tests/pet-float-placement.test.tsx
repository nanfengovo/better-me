import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Window } from "happy-dom";
import React, { act, useRef } from "react";
import { activatePrincipal } from "../src/lib/identity";
import { privateKey } from "../src/lib/private-storage";
import { petPanelOffset, PET_FLOAT_DEFAULT, placePet, projectPet, readPetPlacement, scalePet } from "../src/lib/pet-float-layout";
import { usePetFloatPlacement } from "../src/lib/usePetFloatPlacement";

const desktop = { left: 0, top: 0, width: 1300, height: 900 };

test("placements normalize, clamp to a resized viewport, and recover from stale values", () => {
  assert.deepEqual(readPetPlacement('{"x":4,"y":-2,"zoom":12}'), { x: 1, y: 0, zoom: 2 });
  for (const raw of ["null", "broken", "[]", '{"x":0.2,"zoom":1}']) assert.deepEqual(readPetPlacement(raw), PET_FLOAT_DEFAULT);
  const position = placePet(PET_FLOAT_DEFAULT, desktop, { x: 120, y: 100 });
  for (const viewport of [desktop, { left: 34, top: 90, width: 320, height: 260 }]) {
    const rect = projectPet(position, viewport);
    assert.ok(rect.x >= viewport.left && rect.x + rect.width <= viewport.left + viewport.width);
    assert.ok(rect.y >= viewport.top && rect.y + rect.height <= viewport.top + viewport.height);
    const panel = { width: Math.min(358, viewport.width - 24), height: Math.min(600, viewport.height - 34) };
    for (const x of [0, 0.5, 1]) for (const y of [0, 0.5, 1]) {
      const pet = projectPet({ x, y, zoom: 2 }, viewport);
      const offset = petPanelOffset(pet, panel, viewport);
      assert.ok(pet.x + offset.x >= viewport.left && pet.x + offset.x + panel.width <= viewport.left + viewport.width);
      assert.ok(pet.y + offset.y >= viewport.top && pet.y + offset.y + panel.height <= viewport.top + viewport.height);
    }
  }
});

test("zoom keeps the point on the illustration under the cursor", () => {
  const pose = { x: 0.5, y: 0.5, zoom: 1 };
  const rect = projectPet(pose, desktop);
  const cursor = { x: rect.x + rect.width / 3, y: rect.y + rect.height / 5 };
  const bigger = projectPet(scalePet(pose, desktop, 1.5, cursor), desktop);
  assert.ok(Math.abs(bigger.x + bigger.width / 3 - cursor.x) < 0.001);
  assert.ok(Math.abs(bigger.y + bigger.height / 5 - cursor.y) < 0.001);
});

const dom = new Window({ url: "http://companion.test" });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, React })) {
  previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, value });
}
const { createRoot } = await import("react-dom/client");
after(() => {
  activatePrincipal(undefined);
  dom.happyDOM.abort();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("drag consumes only its own click, persists by identity, and supports pinch, keys and reset", async () => {
  const alice = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "A" };
  const bob = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "B" };
  activatePrincipal(alice);
  const key = () => privateKey("betterme.pet.placement.v1");
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  let opened = 0;
  function Fixture({ enabled }: { enabled: boolean }) {
    const dock = useRef<HTMLDivElement>(null);
    const float = usePetFloatPlacement(dock, enabled);
    return <div ref={dock}><button className="agent-sidebar-launcher" onClick={() => opened++}>Agent</button><output>{float.zoom}</output></div>;
  }
  try {
    await act(async () => root.render(<Fixture enabled />));
    const button = host.querySelector("button")!;
    const dock = button.parentElement!;
    const pointer = (kind: string, x: number, y: number, id = 1, pointerType = "mouse") =>
      button.dispatchEvent(new dom.PointerEvent(kind, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, pointerId: id, pointerType }));
    const click = () => button.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    const keypress = (key: string) => button.dispatchEvent(new dom.KeyboardEvent("keydown", { bubbles: true, key }));
    const saved = () => JSON.parse(dom.localStorage.getItem(key())!);

    await act(async () => {
      pointer("pointerdown", 600, 400); pointer("pointerup", 601, 401); click();
      pointer("pointerdown", 600, 400); pointer("pointermove", 420, 290);
    });
    const nextFrame = () => new Promise<void>(resolve => dom.requestAnimationFrame(() => resolve()));
    await nextFrame();
    const lean = parseFloat(dock.style.getPropertyValue("--pet-drag-tilt"));
    assert.ok(lean < 0 && lean >= -2.5);
    await act(async () => { pointer("pointerup", 420, 290); click(); });
    await nextFrame();
    assert.equal(parseFloat(dock.style.getPropertyValue("--pet-drag-tilt")), 0);
    assert.equal(opened, 1);
    assert.ok(saved().x < 1 && saved().y < 1);
    await act(async () => {
      pointer("pointerdown", 420, 290, 10, "touch"); pointer("pointerdown", 450, 290, 11, "touch");
      pointer("pointermove", 485, 290, 11, "touch"); pointer("pointerup", 485, 290, 11, "touch");
      pointer("pointerup", 420, 290, 10, "touch"); click();
    });
    assert.equal(opened, 1);
    assert.equal(saved().zoom, 2);
    await act(async () => {
      const wheel = new dom.WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 });
      // happy-dom implements WheelEvent without the inherited mouse coordinates.
      button.dispatchEvent(Object.assign(wheel, { clientX: 450, clientY: 290 }));
      dom.dispatchEvent(new dom.Event("blur"));
    });
    assert.ok(saved().zoom > 1 && saved().zoom < 2);
    assert.ok(Number.isFinite(saved().x) && Number.isFinite(saved().y));
    await act(async () => keypress("-"));
    assert.ok(saved().zoom < 2 && saved().zoom > 1);
    const previousPosition = saved();
    await act(async () => activatePrincipal(bob));
    assert.equal(dom.localStorage.getItem(key()), null);
    assert.equal(host.querySelector("output")!.textContent, "1");
    await act(async () => { keypress("ArrowLeft"); keypress("0"); });
    assert.deepEqual(saved(), PET_FLOAT_DEFAULT);
    await act(async () => activatePrincipal(alice));
    assert.deepEqual(saved(), previousPosition);
    await act(async () => root.render(<Fixture enabled={false} />));
    assert.equal(dock.style.getPropertyValue("--pet-float-x"), "");
    await act(async () => { pointer("pointerdown", 500, 300); pointer("pointerup", 400, 200); click(); });
    assert.equal(opened, 2);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
