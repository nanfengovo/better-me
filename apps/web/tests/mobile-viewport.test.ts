import assert from "node:assert/strict";
import test from "node:test";
import { Window as BrowserWindow } from "happy-dom";
import { bindMobileViewport } from "../src/lib/mobile-viewport.ts";

test("only keyboard occlusion while editing reduces the shell and blur restores it", () => {
  const win = new BrowserWindow({ width: 390, height: 844 });
  const view = Object.assign(new win.EventTarget(), { scale: 1, height: 844, offsetTop: 0 });
  let update: FrameRequestCallback | undefined;
  Object.defineProperty(win, "visualViewport", { value: view });
  const viewportWindow = win as unknown as Window;
  viewportWindow.requestAnimationFrame = fn => { update = fn; return 1; };
  const dispose = bindMobileViewport(viewportWindow);
  const root = win.document.documentElement;
  const changed = () => {
    view.dispatchEvent(new win.Event("resize"));
    const run = update;
    update = undefined;
    assert.ok(run);
    run(0);
    return root.hasAttribute("data-keyboard-open");
  };
  try {
    view.height = 470;
    assert.equal(changed(), false, "no focused text field");
    const field = win.document.createElement("textarea");
    win.document.body.append(field);
    field.focus();
    view.height = 844;
    assert.equal(changed(), false, "hardware keyboard");
    view.height = 780;
    assert.equal(changed(), false, "browser toolbar");
    view.height = 448;
    view.scale = 1.8;
    assert.equal(changed(), false, "pinch zoom");
    view.scale = 1;
    view.offsetTop = 28;
    assert.equal(changed(), true);
    assert.equal(root.style.getPropertyValue("--bm-viewport-height"), "448px");
    assert.equal(root.style.getPropertyValue("--bm-viewport-top"), "28px");
    field.blur();
    assert.equal(changed(), false);
    assert.equal(root.style.getPropertyValue("--bm-viewport-height"), "");
    field.focus();
    assert.equal(changed(), true);
  } finally {
    dispose?.();
    void win.happyDOM.abort();
  }
  assert.equal(root.hasAttribute("data-keyboard-open"), false);
  assert.equal(root.style.getPropertyValue("--bm-viewport-top"), "");
  view.dispatchEvent(new win.Event("resize"));
  assert.equal(update, undefined);
});
