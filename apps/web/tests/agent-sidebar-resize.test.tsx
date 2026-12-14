import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://agent-resize-fixture.invalid", width: 1440, height: 900 });
const React = await import("react");

let rafSeq = 0;
const rafQueue = new Map<number, FrameRequestCallback>();
const testRequestAnimationFrame = (callback: FrameRequestCallback) => {
  const id = ++rafSeq;
  rafQueue.set(id, callback);
  return id;
};
const testCancelAnimationFrame = (id: number) => {
  rafQueue.delete(id);
};
function flushAnimationFrames() {
  const callbacks = [...rafQueue.values()];
  rafQueue.clear();
  for (const cb of callbacks) cb(performance.now());
}

const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  FormData: dom.FormData,
  CustomEvent: dom.CustomEvent,
  PointerEvent: dom.PointerEvent,
  KeyboardEvent: dom.KeyboardEvent,
  MouseEvent: dom.MouseEvent,
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  requestAnimationFrame: testRequestAnimationFrame,
  cancelAnimationFrame: testCancelAnimationFrame,
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async () => Response.json({ runtimes: [], data: [] }),
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { act } = React;
const {
  AGENT_WIDTH_DEFAULT,
  AGENT_WIDTH_MIN,
  AgentSidebarProvider,
  clampAgentWidth,
  useAgentSidebar,
} = await import("../src/components/AgentSidebar");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { createMemoryAgentRepository } = await import("../src/lib/betterme-agent/storage");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");

let root: ReturnType<typeof createRoot> | undefined;
let childRenderCount = 0;

function setViewportWidth(width: number) {
  Object.defineProperty(dom, "innerWidth", { configurable: true, writable: true, value: width });
}

function ProbeApp() {
  childRenderCount++;
  const sidebar = useAgentSidebar();
  return (
    <div data-testid="probe-app">
      <button type="button" onClick={() => sidebar?.show()}>
        打开侧栏
      </button>
      <span data-testid="sidebar-state">{sidebar?.open ? "open" : "closed"}</span>
    </div>
  );
}

async function mountSidebar(viewportWidth = 1440, viewportOverlay?: React.ReactNode) {
  setViewportWidth(viewportWidth);
  const repository = createMemoryAgentRepository();
  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  root = createRoot(container as unknown as Element);
  await act(async () => {
    root!.render(
      <UiPreferencesProvider initialPreferences={{ locale: "zh", theme: "light" }}>
        <BetterMeAgentProvider workspaceKey="resize-fixture" repository={repository}>
          <AgentSidebarProvider viewportOverlay={viewportOverlay}>
            <ProbeApp />
          </AgentSidebarProvider>
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    );
  });
  const openBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="probe-app"] button');
  assert.ok(openBtn);
  await act(async () => openBtn.click());
  const layout = dom.document.querySelector<HTMLElement>(".agent-layout");
  const resizer = dom.document.querySelector<HTMLElement>('[role="separator"][aria-label="调节 Agent 面板宽度"]');
  const hud = dom.document.querySelector<HTMLElement>(".agent-sidebar-resize-hud");
  assert.ok(layout);
  assert.ok(resizer);
  assert.ok(hud);
  return { layout, resizer, hud };
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    root = undefined;
  });
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  rafQueue.clear();
  childRenderCount = 0;
  setViewportWidth(1440);
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("the inspector commits width on release and Escape restores the previous size without closing the trace", async () => {
  const { ResizeGrip } = await import("../src/components/agent-inspector/ResizeGrip");
  const { privateKey } = await import("../src/lib/private-storage");
  const sheet = dom.document.createElement("aside");
  sheet.id = "test-inspector";
  sheet.className = "agent-inspector";
  dom.document.body.append(sheet);
  const property = "--ai-size-panel";
  const preference = privateKey("betterme:inspector-size:v1") + ":panel";
  Object.defineProperty(sheet, "offsetWidth", { get: () => parseInt(sheet.style.getPropertyValue(property), 10) || 640 });
  root = createRoot(sheet as unknown as Element);
  await act(async () => root!.render(<ResizeGrip kind="panel" controls={sheet.id} label="Resize inspector" t={text => text}/>));
  const grip = sheet.querySelector('[role="separator"]')!;
  const pointer = (type: string, clientX: number) => grip.dispatchEvent(new dom.PointerEvent(type, {
    bubbles: true, isPrimary: true, button: 0, pointerId: 7, clientX,
  }));
  pointer("pointerdown", 700);
  pointer("pointermove", 600);
  flushAnimationFrames();
  assert.equal(sheet.style.getPropertyValue(property), "740px");
  assert.equal(dom.localStorage.getItem(preference), null);
  pointer("pointerup", 600);
  assert.equal(dom.localStorage.getItem(preference), "740");

  let escapeBubbled = false;
  sheet.addEventListener("keydown", () => { escapeBubbled = true; });
  pointer("pointerdown", 600);
  pointer("pointermove", 500);
  flushAnimationFrames();
  assert.equal(grip.getAttribute("aria-valuenow"), "840");
  grip.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  pointer("pointerup", 500);
  assert.equal(escapeBubbled, false);
  assert.equal(sheet.style.getPropertyValue(property), "740px");
  assert.equal(sheet.dataset.resizing, undefined);
  assert.equal(dom.localStorage.getItem(preference), "740");
});

test("live viewport overlays stay outside the workspace subtree and respect a covering sidebar", async t => {
  dom.happyDOM.setViewport({ width: 640, height: 480 });
  t.after(() => dom.happyDOM.setViewport({ width: 1440, height: 900 }));
  const { layout } = await mountSidebar(640, <aside aria-label="Synthetic telemetry" />);
  const telemetry = dom.document.querySelector('[aria-label="Synthetic telemetry"]')!;
  assert.ok(telemetry);
  assert.equal(layout.contains(telemetry), false);
  assert.equal(telemetry.parentElement, layout.nextElementSibling);
  assert.equal(telemetry.parentElement?.hidden, true);
  assert.ok(telemetry.closest("[inert]"));
});

test("the open HUD stays inside the identity lock and resumes after the same account signs back in", async t => {
  const { IdentityGate } = await import("../src/components/IdentityGate");
  const { PerfMonitorOverlay } = await import("../src/app-shell/PerfMonitorOverlay");
  const { openPerfMonitor, closePerfMonitor } = await import("../src/lib/perf-monitor");
  const { activatePrincipal } = await import("../src/lib/identity");
  const principal = { id: "11111111-1111-4111-8111-111111111111", username: "hud-test", displayName: "HUD fixture" };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const path = new URL(String(input), dom.location.href).pathname;
    if (/\/identity\/(session|sign-in)$/.test(path)) return Response.json({ principal });
    return Response.json({});
  });

  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  root = createRoot(container as unknown as Element);
  try {
    await act(async () => {
      openPerfMonitor();
      root!.render(<UiPreferencesProvider><IdentityGate>
        <BetterMeAgentProvider workspaceKey="hud-lock-fixture" repository={createMemoryAgentRepository()}>
          <AgentSidebarProvider viewportOverlay={<PerfMonitorOverlay />}><ProbeApp /></AgentSidebarProvider>
        </BetterMeAgentProvider>
      </IdentityGate></UiPreferencesProvider>);
    });
    const button = dom.document.querySelector<HTMLButtonElement>('[data-testid="perf-toggle-compact"]');
    assert.ok(button);
    assert.equal(button.closest("[hidden], [inert]"), null);
    await act(async () => { dom.dispatchEvent(new dom.Event("betterme:identity-expired")); });
    assert.ok(dom.document.querySelector(".identity-screen"));
    assert.ok(button.closest("[hidden]"), "the open HUD is hidden together with private workspace contents");
    assert.ok(button.closest("[inert]"), "locked HUD controls are excluded from pointer, keyboard and accessibility interaction");

    const form = dom.document.querySelector("form")!;
    form.querySelector<HTMLInputElement>('[name="username"]')!.value = principal.username;
    form.querySelector<HTMLInputElement>('[name="password"]')!.value = "synthetic-hud-test-password";
    await act(async () => { form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true })); });
    assert.equal(dom.document.querySelector(".identity-screen"), null);
    assert.equal(dom.document.querySelector('[data-testid="perf-toggle-compact"]'), button, "same-account reauthentication preserves the HUD");
    assert.equal(button.closest("[hidden], [inert]"), null);
    await act(async () => { button.click(); });
    assert.ok(dom.document.querySelector(".bm-perf-hud.is-compact"), "HUD controls work after unlocking");
  } finally {
    await act(async () => {
      closePerfMonitor();
      root!.unmount();
      root = undefined;
    });
    activatePrincipal(undefined);
  }
});

test("clampAgentWidth supports wide arbitrary range up to 82% / vw - 260", () => {
  assert.equal(AGENT_WIDTH_MIN, 280);
  assert.equal(AGENT_WIDTH_DEFAULT, 380);
  assert.equal(clampAgentWidth(100, 1440), 280);
  assert.equal(clampAgentWidth(280, 1440), 280);
  assert.equal(clampAgentWidth(950, 1440), 950);
  assert.equal(clampAgentWidth(1500, 1440), 1180);
  assert.equal(clampAgentWidth(Number.POSITIVE_INFINITY, 1440), 1180);
  assert.equal(clampAgentWidth(2000, 2048), 1679);
  assert.equal(clampAgentWidth(Number.POSITIVE_INFINITY, 2048), 1679);
  assert.equal(clampAgentWidth(500, 500), 280);
});

test("pointer drag updates CSS variable via single rAF with zero React re-renders during pointermove", async () => {
  const { layout, resizer, hud } = await mountSidebar(1440);
  assert.equal(layout.getAttribute("data-user-resized"), null);
  assert.equal(resizer.getAttribute("aria-valuemin"), "280");
  assert.equal(resizer.getAttribute("aria-valuemax"), "1180");

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 1, button: 0, bubbles: true }));
  });
  // Zero-movement pointerdown must NOT capture or flash is-agent-resizing so clicks/double-clicks stay clean.
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(resizer.hasPointerCapture(1), false);

  await act(async () => {
    // First move crossing > 2px enters resizing state and captures pointer once.
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 900, pointerId: 1, bubbles: true }));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), true);
  assert.equal(resizer.hasPointerCapture(1), true);

  const rendersAfterResizeStart = childRenderCount;
  // Multiple subsequent pointermoves inside one frame coalesce into a single rAF without triggering React renders.
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 880, pointerId: 1, bubbles: true }));
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 860, pointerId: 1, bubbles: true }));
  assert.equal(rafQueue.size, 1, "multiple pointermove events in a frame schedule only one rAF");
  assert.equal(childRenderCount, rendersAfterResizeStart, "pointermove must cause 0 React re-renders");

  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "520px");
  assert.equal(resizer.getAttribute("aria-valuenow"), "520");
  assert.equal(hud.textContent, "520px · 36%");
  assert.equal(childRenderCount, rendersAfterResizeStart, "rAF flush must cause 0 React re-renders");

  // Drag up to wide range (1000 -> 200 = +800 => 1180px max on 1440px)
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 100, pointerId: 1, bubbles: true }));
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "1180px");
  assert.equal(hud.textContent, "1180px · 82%");

  // Drag back to 980px and release
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 400, pointerId: 1, bubbles: true }));
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "980px");

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(layout.getAttribute("data-user-resized"), "true");
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "980px");
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), "980");
});

test("magnetic soft snap engages at 380px default and 50% viewport, and Alt bypasses snap", async () => {
  const { layout, resizer, hud } = await mountSidebar(1440);

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 2, button: 0, bubbles: true }));
  });

  // Within ±8px of 50% (720px on 1440px): 380 + (1000 - 665) = 715px -> snaps to 720px
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 665, pointerId: 2, bubbles: true }));
  });
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "720px");
  assert.equal(hud.textContent, "720px · 50%");

  // Alt key bypasses magnetic snap: 380 + (1000 - 665) = 715px exact
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 665, altKey: true, pointerId: 2, bubbles: true }));
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "715px");
  assert.equal(hud.textContent, "715px · 50%");

  // Within ±8px of 380px default: 380 + (1000 - 994) = 386px -> snaps to 380px
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 994, pointerId: 2, bubbles: true }));
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(hud.textContent, "380px · 默认");

  // Alt key bypasses default snap: exact 386px
  resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 994, altKey: true, pointerId: 2, bubbles: true }));
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "386px");
  assert.equal(hud.textContent, "386px · 27%");

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerup", { pointerId: 2, bubbles: true }));
  });
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), "386");
});

test("Escape and pointercancel restore original width without writing localStorage or closing sidebar", async () => {
  const { layout, resizer } = await mountSidebar(1440);

  // First drag with Escape cancel
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 3, button: 0, bubbles: true }));
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 700, pointerId: 3, bubbles: true }));
  });
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "680px");

  await act(async () => {
    dom.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(layout.classList.contains("is-agent-open"), true, "Escape during drag must not close the sidebar");
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(layout.getAttribute("data-user-resized"), null);
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), null);

  // Second drag with pointercancel
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 4, button: 0, bubbles: true }));
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 1090, pointerId: 4, bubbles: true }));
  });
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "290px");

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointercancel", { pointerId: 4, bubbles: true }));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), null);
});

test("window blur and lostpointercapture commit live width cleanly", async () => {
  const { layout, resizer } = await mountSidebar(1440);

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 5, button: 0, bubbles: true }));
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 760, pointerId: 5, bubbles: true }));
  });
  flushAnimationFrames();
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "620px");

  await act(async () => {
    dom.dispatchEvent(new dom.Event("blur"));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), "620");

  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1000, pointerId: 6, button: 0, bubbles: true }));
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 1120, pointerId: 6, bubbles: true }));
  });
  flushAnimationFrames();
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("lostpointercapture", { pointerId: 6, bubbles: true }));
  });
  assert.equal(layout.classList.contains("is-agent-resizing"), false);
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "500px");
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), "500");
});

test("keyboard Home/End/ArrowLeft/ArrowRight/Enter and double-click reset manage userResized and persistence", async () => {
  const { layout, resizer } = await mountSidebar(1440);

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "280px");
  assert.equal(layout.getAttribute("data-user-resized"), "true");

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "312px");

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "304px");

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "End", bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "1180px");

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(layout.getAttribute("data-user-resized"), null);

  await act(async () => {
    resizer.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "348px");
  assert.equal(layout.getAttribute("data-user-resized"), "true");

  await act(async () => {
    resizer.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(layout.getAttribute("data-user-resized"), null);
});

test("Chromium double-click sequence after dragging to 740px resets width to 380px without capture/commit interference", async () => {
  const { layout, resizer } = await mountSidebar(1440);

  // Drag from 380px to 740px
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 1060, pointerId: 7, button: 0, bubbles: true }));
  });
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 700, pointerId: 7, bubbles: true }));
  });
  flushAnimationFrames();
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerup", { clientX: 700, pointerId: 7, bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "740px");
  assert.equal(resizer.getAttribute("aria-valuenow"), "740");
  assert.equal(layout.getAttribute("data-user-resized"), "true");

  // Exact Chromium double-click sequence: pointerdown -> pointerup -> pointerdown -> pointerup -> dblclick
  const rendersBeforeDblClick = childRenderCount;
  await act(async () => {
    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 700, pointerId: 8, button: 0, bubbles: true }));
    // Tiny <= 2px jitter should still be ignored cleanly
    resizer.dispatchEvent(new dom.PointerEvent("pointermove", { clientX: 701, pointerId: 8, bubbles: true }));
    assert.equal(resizer.hasPointerCapture(8), false);
    assert.equal(layout.classList.contains("is-agent-resizing"), false);
    resizer.dispatchEvent(new dom.PointerEvent("pointerup", { clientX: 701, pointerId: 8, bubbles: true }));

    resizer.dispatchEvent(new dom.PointerEvent("pointerdown", { clientX: 701, pointerId: 9, button: 0, bubbles: true }));
    assert.equal(resizer.hasPointerCapture(9), false);
    assert.equal(layout.classList.contains("is-agent-resizing"), false);
    resizer.dispatchEvent(new dom.PointerEvent("pointerup", { clientX: 701, pointerId: 9, bubbles: true }));
  });
  assert.equal(childRenderCount, rendersBeforeDblClick, "zero-move clicks before dblclick must not trigger resizing renders");

  await act(async () => {
    resizer.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true }));
  });
  assert.equal(layout.style.getPropertyValue("--agent-sidebar-width"), "380px");
  assert.equal(resizer.getAttribute("aria-valuenow"), "380");
  assert.equal(layout.getAttribute("data-user-resized"), null);
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-width.v1"), "380");
  assert.equal(dom.localStorage.getItem("betterme.agent.sidebar-user-resized.v1"), null);
});

test("agent-sidebar.css preserves boundary invariants and adds zero-interference drag + HUD styles", () => {
  const css = readFileSync(new URL("../src/components/agent-sidebar.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.agent-layout\.is-agent-open:not\(\[data-user-resized="true"\]\):not\(\.is-agent-resizing\):has\(\[data-agent-yield-editor="true"\]\)>\.agent-sidebar\[data-state=open\]\{min-width:min\(580px,50vw\)\}/,
  );
  assert.match(css, /\.agent-layout\.is-agent-resizing>\.agent-layout-app,\.agent-layout\.is-agent-resizing>\.agent-sidebar\{pointer-events:none\}/);
  assert.match(css, /\.agent-layout\.is-agent-resizing>\.agent-sidebar\{transition:none;animation:none\}/);
  assert.match(css, /\.agent-sidebar-resize-hud\{[^}]*opacity:0;[^}]*\}/);
  assert.match(css, /\.agent-layout\.is-agent-resizing \.agent-sidebar-resize-hud\{opacity:1;/);
  assert.doesNotMatch(css, /transition\s*:\s*all\b/);
});
