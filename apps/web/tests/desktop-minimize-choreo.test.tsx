import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
const css = registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : nextLoad(url, context);
  },
});
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type { MinimizeChoreoDetail } from "../src/lib/desktop-minimize-effect";

const dom = new Window({ url: "http://desktop-choreo.invalid", width: 1280, height: 900 });
const React = await import("react");
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  CustomEvent: dom.CustomEvent,
  Event: dom.Event,
  MouseEvent: dom.MouseEvent,
  KeyboardEvent: dom.KeyboardEvent,
  PointerEvent: dom.PointerEvent,
  StorageEvent: dom.StorageEvent,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
};
const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell.tsx");
const { DesktopWindow } = await import("../src/components/desktop/DesktopWindow.tsx");
const { DesktopDock } = await import("../src/components/desktop/DesktopDock.tsx");
const { DesktopMenuDropdowns } = await import("../src/components/desktop/DesktopMenuDropdowns.tsx");
const { IPhoneMirrorWindow } = await import("../src/components/desktop/IPhoneMirrorWindow.tsx");
const { UiPreferencesProvider, UI_PREFERENCES_KEY } = await import("../src/lib/ui-preferences.tsx");
const {
  MINIMIZE_EFFECT_STORAGE_KEY,
  MINIMIZE_EFFECT_CHANGED_EVENT,
  readMinimizeEffect,
  writeMinimizeEffect,
  useMinimizeEffect,
  emitMinimizeChoreo,
  subscribeMinimizeChoreo,
} = await import("../src/lib/desktop-minimize-effect.ts");
const { getCachedWindowTexture, clearWindowTextureCache } = await import(
  "../src/components/desktop/captureWindowTexture.ts"
);

let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

function button(label: string) {
  const element = [...dom.document.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label,
  );
  assert.ok(element, `Missing button: ${label}`);
  return element;
}

async function click(label: string, init?: { shiftKey?: boolean }) {
  await flush(() => {
    const target = button(label);
    if (init?.shiftKey) {
      target.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }));
    } else {
      target.click();
    }
  });
}

async function mountShell(initialPreferences?: Record<string, unknown>) {
  function Harness() {
    const [page, setPage] = React.useState<import("../src/components/desktop/desktop-app-registry").DesktopPage>("resume");
    const [mainHidden, setMainHidden] = React.useState(false);
    const [draft, setDraft] = React.useState("合成草稿");
    React.useLayoutEffect(() => {
      const stage = dom.document.querySelector<HTMLElement>(".os-stage")!;
      Object.defineProperty(stage, "getBoundingClientRect", {
        configurable: true,
        value: () => new dom.DOMRect(0, 34, dom.innerWidth, dom.innerHeight - 34),
      });
    }, []);
    return h(
      DesktopShell,
      { page, mainHidden, setMainHidden, onNavigate: setPage, onDesign() {}, onHistory() {}, onAiConfig() {}, onNetwork() {} },
      h("textarea", {
        "aria-label": "合成编辑器",
        value: draft,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value),
      }),
      h("output", null, page),
    );
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() =>
    root!.render(
      h(
        UiPreferencesProvider,
        initialPreferences ? { initialPreferences: initialPreferences as never } : null,
        h(Harness),
      ),
    ),
  );
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  clearWindowTextureCache();
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.happyDOM.setWindowSize({ width: 1280, height: 900 });
});

after(async () => {
  css.deregister();
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("desktop-minimize-effect persists independently without mutating UI_PREFERENCES_KEY and syncs across windows", async () => {
  assert.equal(readMinimizeEffect(), "genie");
  dom.localStorage.setItem(MINIMIZE_EFFECT_STORAGE_KEY, "invalid-value");
  assert.equal(readMinimizeEffect(), "genie");

  const events: string[] = [];
  const onChanged = (raw: Event) => {
    events.push(String((raw as CustomEvent).detail));
  };
  dom.addEventListener(MINIMIZE_EFFECT_CHANGED_EVENT, onChanged);

  function Probe() {
    const [effect, setEffect] = useMinimizeEffect();
    return h(
      "div",
      null,
      h("output", { "data-testid": "effect" }, effect),
      h("button", { type: "button", onClick: () => setEffect("scale") }, "Switch Scale"),
      h("button", { type: "button", onClick: () => setEffect("genie") }, "Switch Genie"),
    );
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(Probe)));
  assert.equal(dom.document.querySelector('[data-testid="effect"]')?.textContent, "genie");

  await click("Switch Scale");
  assert.equal(dom.document.querySelector('[data-testid="effect"]')?.textContent, "scale");
  assert.equal(dom.localStorage.getItem(MINIMIZE_EFFECT_STORAGE_KEY), "scale");
  assert.equal(dom.localStorage.getItem(UI_PREFERENCES_KEY), null, "UI_PREFERENCES_KEY must never be touched");
  assert.deepEqual(events, ["scale"]);

  // Simulate cross-window StorageEvent without echoing writes
  let writes = 0;
  const origStorage = Object.getOwnPropertyDescriptor(dom, "localStorage");
  dom.localStorage.setItem(MINIMIZE_EFFECT_STORAGE_KEY, "genie");
  Object.defineProperty(dom, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => origStorage?.value?.getItem?.(key) ?? (key === MINIMIZE_EFFECT_STORAGE_KEY ? "genie" : null),
      setItem: () => {
        writes += 1;
      },
      removeItem: () => {},
      clear: () => {},
    },
  });
  try {
    await flush(() =>
      dom.dispatchEvent(new dom.StorageEvent("storage", { key: MINIMIZE_EFFECT_STORAGE_KEY, newValue: "genie" })),
    );
    assert.equal(dom.document.querySelector('[data-testid="effect"]')?.textContent, "genie");
    assert.equal(writes, 0);
  } finally {
    if (origStorage) Object.defineProperty(dom, "localStorage", origStorage);
    dom.removeEventListener(MINIMIZE_EFFECT_CHANGED_EVENT, onChanged);
  }

  await flush(() => writeMinimizeEffect("scale"));
  assert.equal(readMinimizeEffect(), "scale");
});

test("DesktopSettings switches Genie <-> Scale in Desktop & Dock without altering F20 radios or UI_PREFERENCES_KEY", async () => {
  await mountShell();
  await click("打开系统设置");

  const searchInput = dom.document.querySelector<HTMLInputElement>(".os-settings-search input")!;
  await flush(() => {
    const setter = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!;
    setter.call(searchInput, "genie");
    searchInput.dispatchEvent(new dom.Event("input", { bubbles: true }));
  });
  const navLabels = [...dom.document.querySelectorAll(".os-settings-sidebar nav button")].map((b) => b.textContent?.trim());
  assert.ok(navLabels.includes("桌面与 Dock"), "Searching 'genie' must match Desktop & Dock");

  await click("桌面与 Dock");
  assert.equal(
    dom.document.querySelectorAll('.os-dock-position-switch [role="radio"]').length,
    3,
    "F20 Dock position radiogroup must stay untouched",
  );
  assert.match(dom.document.querySelector(".os-settings-content")!.textContent!, /Shift \+ 点击/);

  const combobox = dom.document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="最小化窗口时使用"]')!;
  assert.ok(combobox, "Minimize effect SelectMenu must render");
  assert.equal(combobox.dataset.value, "genie");

  await flush(() => combobox.click());
  const scaleOption = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("缩放效果 (Scale)"),
  );
  assert.ok(scaleOption, "Scale option must be selectable");
  await flush(() => scaleOption!.click());

  assert.equal(combobox.dataset.value, "scale");
  assert.equal(dom.localStorage.getItem(MINIMIZE_EFFECT_STORAGE_KEY), "scale");
  assert.equal(dom.localStorage.getItem(UI_PREFERENCES_KEY), null, "Changing minimize effect must not write UI_PREFERENCES_KEY");

  await flush(() => combobox.click());
  const genieOption = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("神奇效果 (Genie)"),
  );
  assert.ok(genieOption, "Genie option must be selectable");
  await flush(() => genieOption!.click());
  assert.equal(combobox.dataset.value, "genie");
  assert.equal(dom.localStorage.getItem(MINIMIZE_EFFECT_STORAGE_KEY), "genie");
});

test("Beat 3 & Beat 4: minimized Dock icon exposes data-minimized capsule & hint while preserving aria-label and restore launch spring", async () => {
  await mountShell();
  const editor = dom.document.querySelector("textarea")!;
  const resumeDockBtn = dom.document.querySelector<HTMLButtonElement>('[data-dock-app="resume"]')!;

  assert.equal(resumeDockBtn.getAttribute("aria-label"), "简历");
  assert.equal(resumeDockBtn.getAttribute("aria-pressed"), "true");
  assert.equal(resumeDockBtn.getAttribute("data-minimized"), null);
  assert.equal(resumeDockBtn.querySelector(".os-dock-label-hint"), null);

  await click("最小化简历工作室");
  assert.equal(dom.document.querySelector(".os-business-window")!.getAttribute("data-hidden"), "true");
  assert.equal(resumeDockBtn.getAttribute("data-minimized"), "true");
  assert.equal(resumeDockBtn.getAttribute("aria-label"), "简历", "aria-label must stay unchanged");
  assert.equal(resumeDockBtn.getAttribute("aria-pressed"), "false");
  assert.equal(resumeDockBtn.querySelector(".os-dock-label-hint")?.textContent, "已最小化");

  await click("简历");
  assert.equal(dom.document.querySelector(".os-business-window")!.getAttribute("data-hidden"), "false");
  assert.equal(resumeDockBtn.getAttribute("data-minimized"), null);
  assert.equal(resumeDockBtn.getAttribute("aria-pressed"), "true");
  assert.equal(resumeDockBtn.getAttribute("data-restoring-launch"), "true");
  assert.equal(resumeDockBtn.querySelector(".os-dock-label-hint"), null);
  assert.equal(dom.document.querySelector("textarea"), editor);
  assert.equal(editor.value, "合成草稿");
});

test("TC-14: opening the memory network from the desktop must not restore a closed or minimized editor", async () => {
  await mountShell();
  const main = dom.document.querySelector(".os-business-window")!;
  const editor = dom.document.querySelector("textarea")!;
  for (const action of ["关闭简历工作室窗口", "最小化简历工作室"]) {
    await click(action);
    assert.equal(main.getAttribute("data-hidden"), "true");
    await click("打开记忆星云（本地四臂召回与原文溯源）");
    assert.equal(main.getAttribute("data-hidden"), "true", "opening a global tool must leave the desktop as it was");
    await click("简历");
    assert.equal(main.getAttribute("data-hidden"), "false");
    assert.equal(dom.document.querySelector("textarea"), editor);
    assert.equal(editor.value, "合成草稿");
  }
});

test("Beat 2 & auto-hide hold: betterme:minimize-choreo drives both auto-hidden and always-visible Docks and respects reduced motion", async () => {
  // 1. Auto-hidden Dock (default dockAutoHide: true)
  await mountShell();
  const dockSystem = dom.document.querySelector<HTMLElement>(".os-dock-system")!;
  const resumeDockBtn = dom.document.querySelector<HTMLButtonElement>('[data-dock-app="resume"]')!;
  assert.equal(dockSystem.dataset.autoHide, "true");
  assert.equal(dockSystem.dataset.visible, "false");

  await flush(() =>
    emitMinimizeChoreo({
      jobId: 101,
      mode: "minimize",
      effect: "genie",
      targetAppId: "resume",
      p: 0,
      velocity: 2.2,
      phase: "start",
    }),
  );
  assert.equal(dockSystem.dataset.visible, "true", "Hidden Dock must auto-reveal on choreo start");

  await flush(() =>
    emitMinimizeChoreo({
      jobId: 101,
      mode: "minimize",
      effect: "genie",
      targetAppId: "resume",
      p: 0.87,
      velocity: 1.9,
      phase: "impact",
    }),
  );
  assert.equal(resumeDockBtn.dataset.absorbing, "true");
  assert.ok(dom.document.querySelector('.os-dock .os-dock-ripple[data-ripple-app="resume"]'), "Radial shockwave must mount on impact");

  await flush(() =>
    emitMinimizeChoreo({
      jobId: 101,
      mode: "minimize",
      effect: "genie",
      targetAppId: "resume",
      p: 1,
      velocity: 0,
      phase: "complete",
    }),
  );
  await act(async () => {
    await delay(240);
  });
  assert.equal(dockSystem.dataset.visible, "true", "Dock must stay held visible before 520ms post-complete hold elapses");
  await act(async () => {
    await delay(340);
  });
  assert.equal(dockSystem.dataset.visible, "false", "Auto-hidden Dock must tuck back after 520ms hold");

  // 2. Always-visible Dock (dockAutoHide: false)
  await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  await mountShell({ locale: "zh", theme: "light", dockAutoHide: false });
  const visibleDockSystem = dom.document.querySelector<HTMLElement>(".os-dock-system")!;
  const atlasDockBtn = dom.document.querySelector<HTMLButtonElement>('[data-dock-app="atlas"]')!;
  assert.equal(visibleDockSystem.dataset.autoHide, "false");

  await flush(() =>
    emitMinimizeChoreo({
      jobId: 102,
      mode: "minimize",
      effect: "scale",
      targetAppId: "atlas",
      p: 0.86,
      velocity: 1.7,
      phase: "impact",
    }),
  );
  assert.equal(atlasDockBtn.dataset.absorbing, "true", "Always-visible Dock must also run impact compression");
  assert.ok(dom.document.querySelector('.os-dock .os-dock-ripple[data-ripple-app="atlas"]'));

  // 3. Reduced motion skips impact squash and shockwave
  await flush(() => root!.unmount());
  root = undefined;
  dom.document.body.replaceChildren();
  await mountShell({ locale: "zh", theme: "light", dockAutoHide: false, reduceMotion: true });
  const reducedResumeBtn = dom.document.querySelector<HTMLButtonElement>('[data-dock-app="resume"]')!;
  await flush(() =>
    emitMinimizeChoreo({
      jobId: 103,
      mode: "minimize",
      effect: "genie",
      targetAppId: "resume",
      p: 0.88,
      velocity: 1.5,
      phase: "impact",
    }),
  );
  assert.equal(reducedResumeBtn.dataset.absorbing, undefined);
  assert.equal(dom.document.querySelector(".os-dock-ripple"), null);
});

test("Shift+Click forwards slowMotion across DesktopWindow, DesktopDock, DesktopMenuDropdowns (clean label), and IPhoneMirrorWindow", async () => {
  const windowHideCalls: Array<{ shiftKey?: boolean } | undefined> = [];
  const dockMinimizeCalls: Array<{ shiftKey?: boolean } | undefined> = [];
  const dockRestoreCalls: Array<{ page: string; shiftKey?: boolean }> = [];
  const menuMinimizeCalls: Array<{ shiftKey?: boolean } | undefined> = [];
  const mirrorMinimizeCalls: Array<{ hasElement: boolean; shiftKey?: boolean }> = [];

  function ShiftHarness() {
    const [hidden, setHidden] = React.useState(false);
    return h(
      UiPreferencesProvider,
      null,
      h(DesktopWindow, {
        title: "简历工作室",
        hidden: false,
        genieCloaked: true,
        genieSettled: false,
        onHide: (opts) => windowHideCalls.push(opts),
        children: h("div", null, "Body"),
      }),
      h(DesktopDock, {
        page: "resume",
        settingsOpen: false,
        mainHidden: hidden,
        onMinimize: (opts) => {
          dockMinimizeCalls.push(opts);
          setHidden(true);
        },
        onNavigate: (next, opts) => {
          dockRestoreCalls.push({ page: next, shiftKey: opts?.shiftKey });
          setHidden(false);
        },
        onSettings: () => {},
        onCloseSettings: () => {},
      }),
      h(DesktopMenuDropdowns, {
        page: "resume",
        onNavigate: () => {},
        desktopWidgetsOpen: true,
        onToggleDesktopWidgets: () => {},
        desktopWidgetsPinTop: false,
        onToggleDesktopWidgetsPinTop: () => {},
        onResetDesktopWidgets: () => {},
        windowSnapMode: "maximized",
        onSelectWindowSnap: () => {},
        onMinimizeWindow: (opts) => menuMinimizeCalls.push(opts),
        mainHidden: false,
        onToggleShowDesktop: () => {},
        iphoneMirrorOpen: true,
        onToggleIphoneMirror: () => {},
        windowedLaunchpadOpen: false,
        onToggleWindowedLaunchpad: () => {},
        onOpenSettings: () => {},
      }),
      h(IPhoneMirrorWindow, {
        open: true,
        onClose: () => {},
        onMinimize: (_rect, opts) =>
          mirrorMinimizeCalls.push({ hasElement: Boolean(opts?.element), shiftKey: opts?.shiftKey }),
        onNavigate: () => {},
      }),
    );
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(ShiftHarness)));

  // Verify genieCloaked attribute on DesktopWindow (and absence of legacy data-genie-restoring)
  const winEl = dom.document.querySelector<HTMLElement>(".os-business-window")!;
  assert.equal(winEl.dataset.genieCloaked, "true");
  assert.equal(winEl.getAttribute("data-genie-restoring"), null);

  // 1. DesktopWindow traffic-light minimize Shift+Click
  await click("最小化简历工作室", { shiftKey: true });
  assert.equal(windowHideCalls.length, 1);
  assert.equal(windowHideCalls[0]?.shiftKey, true);

  // 2. DesktopDock active icon Shift+Click minimize -> minimized icon Shift+Click restore
  await click("简历", { shiftKey: true });
  assert.equal(dockMinimizeCalls.length, 1);
  assert.equal(dockMinimizeCalls[0]?.shiftKey, true);
  await click("简历", { shiftKey: true });
  assert.equal(dockRestoreCalls.length, 1);
  assert.equal(dockRestoreCalls[0]?.page, "resume");
  assert.equal(dockRestoreCalls[0]?.shiftKey, true);

  // 3. DesktopMenuDropdowns clean label + Shift+Click
  await click("窗口");
  const minMenuBtn = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) =>
    el.textContent?.includes("最小化窗口"),
  );
  assert.ok(minMenuBtn, "Window dropdown must contain 最小化窗口");
  assert.doesNotMatch(minMenuBtn!.textContent!, /220层/, "Legacy 220-slice demo copy must be removed");
  await flush(() =>
    minMenuBtn!.dispatchEvent(new dom.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true })),
  );
  assert.equal(menuMinimizeCalls.length, 1);
  assert.equal(menuMinimizeCalls[0]?.shiftKey, true);

  // 4. IPhoneMirrorWindow minimize Shift+Click passes live element & shiftKey
  const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
  Object.defineProperty(mirrorEl, "getBoundingClientRect", {
    configurable: true,
    value: () => new dom.DOMRect(900, 40, 276, 528),
  });
  await click("最小化 iPhone 镜像", { shiftKey: true });
  assert.equal(mirrorMinimizeCalls.length, 1);
  assert.equal(mirrorMinimizeCalls[0]?.hasElement, true);
  assert.equal(mirrorMinimizeCalls[0]?.shiftKey, true);
});

test("desktop.css deletes legacy os-genie-restore-reveal, enforces zero-flash cloak, gates new hover, and uses 180ms opacity-only reduced motion", async () => {
  const styles = await readFile(new URL("../src/components/desktop/desktop.css", import.meta.url), "utf8");
  assert.doesNotMatch(styles, /os-genie-restore-reveal/, "Legacy 400ms keyframe must be deleted");
  assert.match(styles, /\.os-window\[data-genie-cloaked="true"\]/);
  assert.match(styles, /\.os-window\[data-genie-settled="true"\]/);
  assert.match(styles, /\.os-dock-ripple/);
  assert.match(styles, /@keyframes os-dock-absorb-bottom/);
  assert.match(styles, /@keyframes os-dock-absorb-left/);
  assert.match(styles, /@keyframes os-dock-absorb-right/);
  assert.match(styles, /@keyframes os-dock-restore-launch-bottom/);
  assert.match(styles, /@keyframes os-dock-restore-launch-left/);
  assert.match(styles, /@keyframes os-dock-restore-launch-right/);
  assert.match(styles, /\.os-desktop\[data-reduced-motion="true"\] \.os-window\[data-hidden="true"\]/);
  assert.match(styles, /transition-duration:\s*180ms\s*!important/);

  const phase12Section = styles.slice(styles.indexOf("/* 8. Phase 12"));
  assert.doesNotMatch(phase12Section, /transition\s*:\s*all/i, "Zero transition: all allowed");
});

test("DesktopShell end-to-end: synchronous live capture before hide, theme-flip cloaked re-capture, and mid-flight reversal", async () => {
  // Stub a lightweight 2D canvas context so canRunGenieCanvas & captureWindowTexture execute end-to-end
  const fakeGrad = { addColorStop() {} };
  const makeFakeCtx = () =>
    ({
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect() {},
      clearRect() {},
      drawImage() {},
      fillText() {},
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      translate() {},
      scale() {},
      setTransform() {},
      createLinearGradient: () => fakeGrad,
      createRadialGradient: () => fakeGrad,
      globalAlpha: 1,
      fillStyle: "#000",
      strokeStyle: "#000",
      lineWidth: 1,
      font: "12px sans-serif",
      textBaseline: "top",
      textAlign: "left",
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      globalCompositeOperation: "source-over",
      lineCap: "butt",
      lineJoin: "miter",
    }) as unknown as CanvasRenderingContext2D;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(type: string) {
      if (type === "2d") return makeFakeCtx();
      return null;
    },
  });

  const choreoEvents: MinimizeChoreoDetail[] = [];
  const unsub = subscribeMinimizeChoreo((detail) => choreoEvents.push(detail));

  try {
    writeMinimizeEffect("scale");
    await mountShell({ locale: "zh", theme: "light", dockAutoHide: false, dockPosition: "left" });

    const winEl = dom.document.querySelector<HTMLElement>(".os-business-window")!;
    Object.defineProperty(winEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(80, 44, 1120, 820),
    });

    // 1. Shift+Click minimize captures live DOM synchronously before hiding and emits start with Scale effect
    await click("最小化简历工作室", { shiftKey: true });
    assert.equal(winEl.getAttribute("data-hidden"), "true");
    const lightCached = getCachedWindowTexture("resume", "light");
    assert.ok(lightCached, "Live visible window must be synchronously captured into LRU cache on minimize");
    assert.equal(lightCached!.theme, "light");
    const minStart = choreoEvents.find((e) => e.mode === "minimize" && e.phase === "start");
    assert.ok(minStart, "GenieMinimizeOverlay must emit synchronous start telemetry");
    assert.equal(minStart!.effect, "scale");
    assert.equal(minStart!.targetAppId, "resume");

    // 2. Mid-flight reversal: allow minimize to enter mid-flight, then click Dock icon to reverse smoothly
    await act(async () => {
      await delay(50);
    });
    await click("简历");
    assert.equal(winEl.getAttribute("data-hidden"), "false");
    assert.equal(winEl.dataset.genieCloaked, "true", "Restored window must stay cloaked until animation completes");
    assert.ok(
      choreoEvents.some((e) => e.mode === "restore" && e.phase === "start"),
      "Mid-flight Dock click must issue reversed restore flight immediately",
    );

    // Wait for critically-damped spring turnaround to settle and verify cloak lifts cleanly
    await act(async () => {
      await delay(820);
    });
    assert.equal(winEl.dataset.genieCloaked, undefined, "Cloak must lift on completion commit");

    // 3. Minimize again, flip theme light -> dark while minimized, then restore:
    // useLayoutEffect must synchronously re-capture dark snapshot BEFORE emitting a single restore "start"
    choreoEvents.length = 0;
    await click("最小化简历工作室");
    await act(async () => {
      await delay(460);
    });
    assert.equal(getCachedWindowTexture("resume", "dark"), null);

    // Flip theme to dark via toolbar button while window is minimized
    await click("切换日间与深色冰晶外观");
    choreoEvents.length = 0;
    await click("简历");

    const darkCached = getCachedWindowTexture("resume", "dark");
    assert.ok(darkCached, "Theme flip while minimized must trigger synchronous cloaked re-capture in useLayoutEffect");
    assert.equal(darkCached!.theme, "dark");
    const restoreStarts = choreoEvents.filter((e) => e.mode === "restore" && e.phase === "start");
    assert.equal(restoreStarts.length, 1, "Pre-paint recapture deferral must emit exactly one restore start event");

    await act(async () => {
      await delay(520);
    });
    assert.equal(winEl.dataset.genieCloaked, undefined);
  } finally {
    unsub();
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});

test("Cross-window interruptions clear prior cloaks, viewport resize invalidates stale cache, and aborted choreo unlocks auto-hidden Dock", async () => {
  const fakeGrad = { addColorStop() {} };
  const makeFakeCtx = () =>
    ({
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect() {},
      clearRect() {},
      drawImage() {},
      fillText() {},
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      translate() {},
      scale() {},
      setTransform() {},
      createLinearGradient: () => fakeGrad,
      createRadialGradient: () => fakeGrad,
      globalAlpha: 1,
      fillStyle: "#000",
      strokeStyle: "#000",
      lineWidth: 1,
      font: "12px sans-serif",
      textBaseline: "top",
      textAlign: "left",
      shadowColor: "transparent",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      globalCompositeOperation: "source-over",
      lineCap: "butt",
      lineJoin: "miter",
    }) as unknown as CanvasRenderingContext2D;

  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(type: string) {
      if (type === "2d") return makeFakeCtx();
      return null;
    },
  });

  try {
    writeMinimizeEffect("genie");
    await mountShell({ locale: "zh", theme: "light", dockAutoHide: true });

    const winEl = dom.document.querySelector<HTMLElement>(".os-business-window")!;
    const settingsEl = dom.document.querySelector<HTMLElement>(".os-settings-window")!;
    const dockSystem = dom.document.querySelector<HTMLElement>(".os-dock-system")!;
    let currentWinRect = new dom.DOMRect(40, 44, 1200, 820);
    Object.defineProperty(winEl, "getBoundingClientRect", {
      configurable: true,
      value: () => currentWinRect,
    });
    Object.defineProperty(settingsEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(200, 90, 780, 610),
    });

    // 1. Start minimize on "resume" (reveals auto-hidden Dock), then switch mid-flight to "atlas"
    await click("最小化简历工作室", { shiftKey: true });
    assert.equal(dockSystem.dataset.visible, "true", "Auto-hidden Dock reveals on minimize start");
    await click("岗位地图");
    assert.equal(winEl.dataset.genieCloaked, undefined);
    // Move focus back into the active window (minimizeMain focused the Dock icon) and leave Dock:
    // Dock must NOT stay wedged open by a stranded choreoActiveRef!
    const dockEl = dom.document.querySelector<HTMLElement>(".os-dock")!;
    await flush(() => {
      dom.document.querySelector<HTMLElement>("textarea")!.focus();
      dockEl.dispatchEvent(new dom.PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }));
    });
    await act(async () => {
      await delay(580);
    });
    assert.equal(dockSystem.dataset.visible, "false", "Auto-hidden Dock must unlock and tuck back after mid-flight cancellation");

    // 2. Cross-window interruption: start restoring "atlas" (cloaks main), then immediately open Settings via tray button
    await click("最小化岗位地图");
    await act(async () => {
      await delay(520);
    });
    await click("岗位地图", { shiftKey: true });
    assert.equal(winEl.dataset.genieCloaked, "true");
    await click("打开系统设置");
    assert.equal(winEl.dataset.genieCloaked, undefined, "Opening Settings mid-main-restore must uncloak main immediately");

    // 3a. Cross-window interruption: start restoring Settings via Dock (cloaks settings), then minimize main window mid-flight
    await click("关闭系统设置窗口");
    await act(async () => {
      await delay(520);
    });
    await click("系统设置", { shiftKey: true });
    assert.equal(settingsEl.dataset.genieCloaked, "true", "Restoring Settings from Dock must cloak settings window");
    await click("最小化岗位地图");
    assert.equal(settingsEl.dataset.genieCloaked, undefined, "Minimizing main mid-settings-restore must clear settings cloak unconditionally");
    await act(async () => {
      await delay(520);
    });

    // 3b. Cross-window interruption: open iPhone Mirror, start restoring main (cloaks main), then minimize iPhone Mirror mid-flight
    await flush(() => dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "F8", bubbles: true, cancelable: true })));
    const mirrorEl = dom.document.querySelector<HTMLElement>(".os-iphone-mirror")!;
    assert.ok(mirrorEl, "F8 must open iPhone Mirror");
    Object.defineProperty(mirrorEl, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(900, 44, 276, 528),
    });
    await click("岗位地图", { shiftKey: true });
    assert.equal(winEl.dataset.genieCloaked, "true");
    await click("最小化 iPhone 镜像");
    assert.equal(winEl.dataset.genieCloaked, undefined, "Minimizing iPhone Mirror mid-main-restore must clear main cloak unconditionally");
    await act(async () => {
      await delay(520);
    });

    // 4. Window snap / float action cancels active restore cloak
    await click("最小化岗位地图");
    await act(async () => {
      await delay(520);
    });
    await click("岗位地图", { shiftKey: true });
    assert.equal(winEl.dataset.genieCloaked, "true");
    await click("窗口");
    const leftSnap = [...dom.document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')].find((el) =>
      el.textContent?.includes("左半屏分屏"),
    );
    assert.ok(leftSnap);
    await flush(() => leftSnap!.click());
    assert.equal(winEl.dataset.genieCloaked, undefined, "selectWindowSnap must cancel active restore and clear cloak");

    // 5. Viewport resize while minimized invalidates stale cache and forces cloaked pre-paint re-capture
    await click("最小化岗位地图");
    await act(async () => {
      await delay(520);
    });
    const beforeResizeSnap = getCachedWindowTexture("atlas", "light");
    assert.ok(beforeResizeSnap);
    assert.equal(beforeResizeSnap!.logicalWidth, 1200);

    dom.happyDOM.setWindowSize({ width: 920, height: 680 });
    currentWinRect = new dom.DOMRect(20, 44, 880, 600);
    await click("岗位地图");
    const afterResizeSnap = getCachedWindowTexture("atlas", "light");
    assert.ok(afterResizeSnap, "Viewport resize while minimized must trigger pre-paint cloaked re-capture");
    assert.equal(afterResizeSnap!.logicalWidth, 880);
    assert.equal(afterResizeSnap!.logicalHeight, 600);

    await act(async () => {
      await delay(480);
    });
    assert.equal(winEl.dataset.genieCloaked, undefined);
  } finally {
    Object.defineProperty(dom.HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: origGetContext,
    });
  }
});
