import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import { createDefaultResumeView, createDemoFactBase } from "@better-me/core";

let cobeUpdates: Array<Record<string, unknown>> = [];
const localRuntimeState = {
  selectedRuntime: { id: "codex", name: "Codex CLI", version: "0.1.0", available: true },
  selectedRuntimeId: "codex",
  ready: true,
  loading: false,
  online: true,
};

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cobe") {
      return {
        url: "data:text/javascript,export default function createGlobe(_el, init) { globalThis.__recordCobeUpdate?.({ init }); return { update(u) { globalThis.__recordCobeUpdate?.(u); }, destroy() {} }; }",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    if (url.endsWith("/src/lib/local-agent-runtime.tsx") || url.endsWith("/src/lib/local-agent-runtime.ts")) {
      return {
        format: "module",
        source: `
          export function useLocalAgentRuntime() { return globalThis.__getLocalRuntimeState(); }
          export function LocalAgentRuntimeProvider({ children }) { return children; }
        `,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://track-d-fixture.invalid", width: 1280, height: 900 });
const React = await import("react");
Object.defineProperty(globalThis, "__recordCobeUpdate", {
  configurable: true,
  value: (entry: Record<string, unknown>) => {
    cobeUpdates.push(entry);
  },
});
Object.defineProperty(globalThis, "__getLocalRuntimeState", {
  configurable: true,
  value: () => localRuntimeState,
});

const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  HTMLSelectElement: dom.HTMLSelectElement,
  HTMLCanvasElement: dom.HTMLCanvasElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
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

const { createRoot } = await import("react-dom/client");
const { SWRConfig } = await import("swr");
const { activatePrincipal } = await import("../src/lib/identity.ts");
const { privateStorage } = await import("../src/lib/private-storage.ts");
const { staticPreviewOwnerId } = await import("../src/lib/runtime-mode.ts");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences.tsx");
const { LoginGlobe } = await import("../src/components/LoginGlobe.tsx");
const { exportInteractivePortfolioHtml } = await import("../src/lib/interactive-portfolio-export.ts");
const { AgentMarkdownRenderer } = await import("../src/components/AgentMarkdownRenderer.tsx");
const { openSystemSettings } = await import("../src/lib/settings-navigation.ts");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell.tsx");
const { DesktopSourcesSettings } = await import("../src/components/desktop/DesktopSourcesSettings.tsx");
const { sourcesClient } = await import("../src/services/sources-client.ts");
const { BetterMeAgentProvider, useBetterMeAgent } = await import("../src/lib/betterme-agent/react.tsx");
const { captureCoachRepository } = await import("../src/lib/career-coach/storage.ts");
const { createCoachState } = await import("../src/lib/career-coach/state.ts");
const { AutopilotStudioWorkspace } = await import("../src/components/AutopilotStudioWorkspace.tsx");

const originalFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  cobeUpdates = [];
  globalThis.fetch = originalFetch;
  activatePrincipal(undefined);
  dom.happyDOM.setURL("http://track-d-fixture.invalid");
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.sessionStorage.clear();
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.cancelAsync();
  await dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("LoginGlobe survives negative first-frame timestamp, balances save/restore on 2D FX glitches, spins idle, and keeps drag phi across resize", async () => {
  const rafQueue: FrameRequestCallback[] = [];
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origResizeObserver = globalThis.ResizeObserver;
  const origNow = performance.now.bind(performance);
  const origGetContext = dom.HTMLCanvasElement.prototype.getContext;

  let fakeNow = 500;
  let saveDepth = 0;
  let throwOnceInArc = false;
  const arcRadii: number[] = [];
  let resizeCallback: ResizeObserverCallback | undefined;

  performance.now = () => fakeNow;
  const mockRaf = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  }) as typeof requestAnimationFrame;
  globalThis.requestAnimationFrame = mockRaf;
  (dom as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = mockRaf;
  globalThis.cancelAnimationFrame = () => {};

  class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      resizeCallback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: MockResizeObserver });

  dom.HTMLCanvasElement.prototype.getContext = function (contextId: string) {
    if (contextId === "webgl2" || contextId === "webgl") {
      return {
        getExtension: () => null,
        getParameter: () => "Apple M3 Hardware",
      } as unknown as RenderingContext;
    }
    if (contextId === "2d") {
      return {
        save() { saveDepth += 1; },
        restore() { saveDepth -= 1; },
        scale() {},
        clearRect() {},
        translate() {},
        rotate() {},
        beginPath() {},
        ellipse() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        arc(_x: number, _y: number, radius: number) {
          arcRadii.push(radius);
          if (radius < 0) {
            throw new DOMException(`The radius provided (${radius}) is negative.`, "IndexSizeError");
          }
          if (throwOnceInArc) {
            throwOnceInArc = false;
            throw new Error("Simulated transient 2D canvas glitch");
          }
        },
        fill() {},
        measureText(text: string) { return { width: text.length * 6 }; },
        roundRect() {},
        fillText() {},
        strokeStyle: "",
        fillStyle: "",
        lineWidth: 1,
        globalAlpha: 1,
        lineCap: "butt",
        font: "",
      } as unknown as RenderingContext;
    }
    return null;
  } as typeof dom.HTMLCanvasElement.prototype.getContext;

  try {
    const showcase = dom.document.createElement("div");
    showcase.className = "login-showcase";
    Object.defineProperty(showcase, "getBoundingClientRect", {
      configurable: true,
      value: () => new dom.DOMRect(0, 0, 600, 600),
    });
    dom.document.body.append(showcase);
    root = createRoot(showcase as unknown as Element);

    await flush(() => {
      root!.render(React.createElement(LoginGlobe, { paused: false }));
    });
    // Initialization waits for two paint opportunities and an idle delay.
    assert.ok(rafQueue.length, "first initialization frame scheduled");
    rafQueue.shift()!(100);
    assert.ok(rafQueue.length, "second initialization frame scheduled");
    rafQueue.shift()!(116);
    await new Promise<void>(resolve => setTimeout(resolve, 90));
    await flush();

    const globeCanvas = showcase.querySelector<HTMLElement>(".login-globe-canvas")!;
    let clientWidth = 500;
    Object.defineProperty(globeCanvas, "clientWidth", { configurable: true, get: () => clientWidth });

    assert.ok(rafQueue.length >= 1, "initial animationFrame scheduled");
    assert.equal(saveDepth, 0, "initial renderFxLayer balanced ctx.save/restore");

    // (a) First rAF fires with timestamp earlier than t0 (e.g. shader compilation took 320ms inside same frame)
    const firstAnimate = rafQueue.shift()!;
    firstAnimate(180); // now (180) < t0 (500) => negative elapsed if unclamped!
    assert.equal(saveDepth, 0, "ctx.save/restore remains balanced after negative timestamp frame");
    assert.ok(arcRadii.every((r) => r > 0), "all canvas arc radii must be strictly positive");
    assert.ok(rafQueue.length >= 1, "rAF loop survives negative timestamp frame");

    // (b) Transient 2D FX error must neither leak ctx.save() nor kill rAF scheduling
    throwOnceInArc = true;
    const secondAnimate = rafQueue.shift()!;
    secondAnimate(550);
    assert.equal(saveDepth, 0, "ctx.restore() runs in finally even when 2D drawing throws");
    assert.ok(rafQueue.length >= 1, "rAF loop survives transient 2D FX glitch");

    // (c) Subsequent frames spin basePhi smoothly in idle
    const thirdAnimate = rafQueue.shift()!;
    thirdAnimate(630);
    const phiValues = cobeUpdates.flatMap((u) => (typeof u.phi === "number" ? [u.phi] : []));
    assert.ok(phiValues.length >= 2 && phiValues[phiValues.length - 1]! > 2.55, "globe idle spin advances phi");

    // (d) Pointer drag accumulates dragPhiAccumulator and ResizeObserver preserves it
    showcase.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 200 }));
    showcase.dispatchEvent(new dom.PointerEvent("pointermove", { bubbles: true, clientX: 400, clientY: 200 }));
    dom.dispatchEvent(new dom.PointerEvent("pointerup", { bubbles: true }));

    const fourthAnimate = rafQueue.shift()!;
    fourthAnimate(660);
    const draggedPhi = cobeUpdates.at(-1)?.phi as number;
    assert.ok(draggedPhi > 3.5, "pointer drag rotates phi significantly");

    clientWidth = 580;
    fakeNow = 680;
    assert.ok(resizeCallback, "ResizeObserver registered");
    resizeCallback!([] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
    // Execute scheduled resize rAF
    const resizeRaf = rafQueue.pop()!;
    resizeRaf(680);
    assert.equal(saveDepth, 0);
    const resizeUpdate = cobeUpdates.at(-1);
    assert.equal(typeof resizeUpdate?.phi, "number", "ResizeObserver updates globe with current dragged phi");
    assert.ok(Math.abs((resizeUpdate!.phi as number) - draggedPhi) < 0.1, "ResizeObserver preserves dragPhiAccumulator without jumping back");
  } finally {
    performance.now = origNow;
    globalThis.requestAnimationFrame = origRaf;
    (dom as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, writable: true, value: origResizeObserver });
    dom.HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});

test("exportInteractivePortfolioHtml escapes quotes in inline esc() and strips javascript:/data:/vbscript: links", () => {
  const factBase = createDemoFactBase();
  const payloadBreakout = `ts" onfocus="window.__xss=1'`;
  factBase.experiences[0]!.techStack = [payloadBreakout, ...(factBase.experiences[0]!.techStack ?? [])];
  factBase.profile.links = [
    { label: "GitHub", url: "https://github.com/better-me" },
    { label: "Email", url: "mailto:dev@example.com" },
    { label: "JS XSS", url: "javascript:alert(1)" },
    { label: "JS Tab XSS", url: "  JaVaScRiPt:alert(2)  " },
    { label: "Data XSS", url: "data:text/html,<script>alert(1)</script>" },
    { label: "VB XSS", url: "vbscript:msgbox(1)" },
  ];
  const view = createDefaultResumeView(factBase);
  view.experienceSelection = "all";
  view.includedExperienceIds = factBase.experiences.map((e) => e.id);
  factBase.experiences[0]!.claims[0]!.tags = [payloadBreakout];

  const html = exportInteractivePortfolioHtml({ factBase, view, locale: "zh" });
  assert.match(html, /href="https:\/\/github\.com\/better-me"/);
  assert.match(html, /href="mailto:dev@example\.com"/);
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /vbscript:/i);
  assert.doesNotMatch(html, /data:text\/html/i);

  const subWin = new Window({
    url: "http://portfolio-sandbox.invalid",
    settings: { enableJavaScriptEvaluation: true },
  });
  try {
    subWin.document.write(html);
    subWin.document.close();
    const keycaps = [...subWin.document.querySelectorAll("button.keycap")];
    assert.ok(keycaps.length > 0, "rendered skill keycaps");
    const targetCap = keycaps.find((btn) => btn.getAttribute("data-skill") === `skill:${payloadBreakout}`);
    assert.ok(targetCap, "keycap preserves literal quote-containing skill id in data-skill attribute");
    assert.equal(targetCap.getAttribute("onfocus"), null, "quote breakout into event handler attribute is prevented");
    assert.equal((subWin as unknown as { __xss?: number }).__xss, undefined);
  } finally {
    subWin.happyDOM.abort();
  }
});

test("AgentMarkdownRenderer renders javascript:/data:/vbscript: links as plain text while keeping safe links", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  const markdown = [
    "请参考 [官方文档](https://developer.mozilla.org/zh-CN/) 与 [联系邮箱](mailto:sec@example.com)。",
    "危险链接：[JS注入](javascript:alert(1))、[混淆JS](  JaVaScRiPt:evil() )、[Data注入](data:text/html,<svg onload=alert(1)>)、[VB注入](vbscript:msgbox(1))。",
  ].join("\n\n");

  await flush(() => {
    root!.render(React.createElement(AgentMarkdownRenderer, { content: markdown }));
  });

  const anchors = [...host.querySelectorAll("a")];
  assert.deepEqual(
    anchors.map((a) => a.getAttribute("href")),
    ["https://developer.mozilla.org/zh-CN/", "mailto:sec@example.com"],
  );
  assert.match(host.textContent ?? "", /JS注入/);
  assert.match(host.textContent ?? "", /混淆JS/);
  assert.match(host.textContent ?? "", /Data注入/);
  assert.match(host.textContent ?? "", /VB注入/);
});

test("DesktopShell opens sources and evals settings sections on betterme:open-settings", async () => {
  const origListLib = sourcesClient.listLibrary;
  const origListCreds = sourcesClient.listCredentials;
  const origListInst = sourcesClient.listInstances;
  sourcesClient.listLibrary = async () => [];
  sourcesClient.listCredentials = async () => [];
  sourcesClient.listInstances = async () => [];

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);

    await flush(() => {
      root!.render(
        React.createElement(
          UiPreferencesProvider,
          null,
          React.createElement(
            DesktopShell,
            {
              page: "resume",
              mainHidden: false,
              setMainHidden() {},
              onNavigate() {},
              onDesign() {},
              onHistory() {},
              onAiConfig() {},
              onNetwork() {},
            },
            React.createElement("div", null, "studio"),
          ),
        ),
      );
    });

    await flush(() => openSystemSettings("sources"));
    assert.equal(dom.document.querySelector(".os-settings-window")?.getAttribute("data-hidden"), "false");
    assert.equal(dom.document.querySelector(".os-settings-content h1")?.textContent, "外部来源与凭据");

    await flush(() => openSystemSettings("evals"));
    assert.equal(dom.document.querySelector(".os-settings-window")?.getAttribute("data-hidden"), "false");
    assert.equal(dom.document.querySelector(".os-settings-content h1")?.textContent, "领域基准评测");
  } finally {
    sourcesClient.listLibrary = origListLib;
    sourcesClient.listCredentials = origListCreds;
    sourcesClient.listInstances = origListInst;
  }
});

test("DesktopSourcesSettings catches rejected policy/delete mutations into error banner without unhandledRejection", async () => {
  const origListLib = sourcesClient.listLibrary;
  const origListCreds = sourcesClient.listCredentials;
  const origListInst = sourcesClient.listInstances;
  const origUpdatePolicy = sourcesClient.updateLibraryPolicy;
  const origRemoveLib = sourcesClient.removeLibraryItem;
  const origRemoveCred = sourcesClient.removeCredential;
  const origRemoveInst = sourcesClient.removeInstance;

  const unhandled: unknown[] = [];
  const onUnhandled = (err: unknown) => unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);

  sourcesClient.listLibrary = async () => [
    {
      id: "lib-1",
      ownerId: "owner-1",
      label: "Private Repo",
      url: "https://github.com/user/private-repo",
      provider: "github",
      sourceKind: "git_repo",
      visibility: "private",
      scope: { url: "https://github.com/user/private-repo" },
      contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: ["codex"], authorizedAt: "2026-11-26T00:00:00Z" },
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
    },
  ];
  sourcesClient.listCredentials = async () => [
    {
      id: "cred-1",
      ownerId: "owner-1",
      label: "GH PAT",
      platform: "github",
      instanceOrigin: "https://github.com",
      platformAccountLogin: "demo",
      tokenHint: "ghp_...1234",
      encryptionBackend: "safeStorage",
      createdAt: "2026-11-26T00:00:00Z",
      updatedAt: "2026-11-26T00:00:00Z",
    },
  ];
  sourcesClient.listInstances = async () => [
    {
      id: "inst-1",
      ownerId: "owner-1",
      label: "Corp GitLab",
      provider: "gitlab",
      origin: "https://gitlab.corp.internal:8443",
      protocol: "https:",
      hostname: "gitlab.corp.internal",
      port: 8443,
      createdAt: "2026-11-26T00:00:00Z",
    },
  ];
  sourcesClient.updateLibraryPolicy = async () => { throw new Error("策略更新被拒绝"); };
  sourcesClient.removeLibraryItem = async () => { throw new Error("来源移除被拒绝"); };
  sourcesClient.removeCredential = async () => { throw new Error("凭据删除被拒绝"); };
  sourcesClient.removeInstance = async () => { throw new Error("实例移除被拒绝"); };

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);
    await flush(() => {
      root!.render(React.createElement(UiPreferencesProvider, null, React.createElement(DesktopSourcesSettings)));
    });

    for (const [btnLabel, expectedMsg] of [
      ["收紧为仅本机", "策略更新被拒绝"],
      ["移除", "来源移除被拒绝"],
      ["删除", "凭据删除被拒绝"],
      ["移除实例", "实例移除被拒绝"],
    ] as const) {
      const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === btnLabel);
      assert.ok(btn, `Expected button ${btnLabel}`);
      await flush(() => btn.click());
      await new Promise((r) => setTimeout(r, 15));
      assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(expectedMsg));
    }
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    sourcesClient.listLibrary = origListLib;
    sourcesClient.listCredentials = origListCreds;
    sourcesClient.listInstances = origListInst;
    sourcesClient.updateLibraryPolicy = origUpdatePolicy;
    sourcesClient.removeLibraryItem = origRemoveLib;
    sourcesClient.removeCredential = origRemoveCred;
    sourcesClient.removeInstance = origRemoveInst;
  }
});

test("Static public preview uses local IndexedDB for BetterMeAgentProvider and CoachRepository without 404 HTTP requests", async () => {
  dom.happyDOM.setURL("https://nanfengovo.github.io/better-me/");
  activatePrincipal({ id: staticPreviewOwnerId(), username: "preview", displayName: "Preview" });

  const agentFetches: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    agentFetches.push(url);
    return new Response("Not Found", { status: 404 });
  };

  let observedReady = false;
  let observedError = "unset";
  function Probe() {
    const { snapshot } = useBetterMeAgent();
    observedReady = Boolean(snapshot?.ready);
    observedError = snapshot?.error ?? "";
    return React.createElement("div", null, snapshot?.ready ? "ready" : "loading");
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() => {
    root!.render(
      React.createElement(
        BetterMeAgentProvider,
        {
          workspaceKey: "static-preview-ws",
          understandingClient: {
            getSession: async () => {
              agentFetches.push("/api/v1/agent/understanding/sessions");
              throw new Error("404");
            },
          } as never,
        },
        React.createElement(Probe),
      ),
    );
  });
  await new Promise((r) => setTimeout(r, 30));
  await flush();

  assert.equal(observedReady, true, "BetterMeAgent becomes ready via IndexedDB in static preview");
  assert.equal(observedError, "", "BetterMeAgent has zero HTTP 404 lockout errors in static preview");

  const coachRepo = captureCoachRepository();
  const initialCoach = createCoachState("static-coach-ws");
  await coachRepo.save({ ...initialCoach, revision: 1 }, 0);
  const loadedCoach = await coachRepo.load("static-coach-ws");
  assert.equal(loadedCoach?.revision, 1, "CoachRepository persists locally in IndexedDB during static preview");
  assert.deepEqual(agentFetches, [], "zero /api/v1/agent HTTP requests fired in static preview");
});

test("Hidden AutopilotStudioWorkspace (active=false) neither steals Space/Arrow keys nor ticks auto-loop timers", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  const renderAutopilot = (active: boolean) =>
    React.createElement(
      SWRConfig,
      { value: { provider: () => new Map(), revalidateOnMount: false, isPaused: () => true } },
      React.createElement(
        UiPreferencesProvider,
        null,
        React.createElement(AutopilotStudioWorkspace, { active }),
      ),
    );

  // Mount active first and start Space auto-loop
  await flush(() => root!.render(renderAutopilot(true)));
  const activeSpace = new dom.KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true, cancelable: true });
  await flush(() => dom.dispatchEvent(activeSpace));
  assert.equal(activeSpace.defaultPrevented, true, "Active Autopilot handles Space");

  // Switch workspace away -> active=false while staying mounted
  await flush(() => root!.render(renderAutopilot(false)));
  const spotlightBefore = host.querySelector('[data-node-id][aria-pressed="true"]')?.getAttribute("data-node-id");

  const hiddenSpace = new dom.KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true, cancelable: true });
  await flush(() => dom.dispatchEvent(hiddenSpace));
  assert.equal(hiddenSpace.defaultPrevented, false, "Hidden Autopilot must not preventDefault Space");

  const hiddenArrow = new dom.KeyboardEvent("keydown", { code: "ArrowRight", key: "ArrowRight", bubbles: true, cancelable: true });
  await flush(() => dom.dispatchEvent(hiddenArrow));
  const spotlightAfterKey = host.querySelector('[data-node-id][aria-pressed="true"]')?.getAttribute("data-node-id");
  assert.equal(spotlightAfterKey, spotlightBefore, "Hidden Autopilot must not step nodes on ArrowRight");
});

test("App.tsx undo/redo guards editable & dialog/sidebar targets, includes all modals in modalOpen & deps, and AtlasWorkspace uses privateStorage", async () => {
  const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  // All 5 modal states must be included in modalOpen AND in the keydown useEffect dependency list
  for (const flag of ["isHistoryOpen", "isAtsDiagnosticsOpen", "isSkillAtlasOpen", "inventoryOpen", "isTranslationOpen"]) {
    assert.match(appSource, new RegExp(`const modalOpen =[^;]*\\b${flag}\\b`), `modalOpen includes ${flag}`);
    assert.match(appSource, new RegExp(`window\\.removeEventListener\\("keydown", onKeyDown\\);\\s*\\}, \\[[^\\]]*\\b${flag}\\b`), `keydown effect deps include ${flag}`);
  }
  assert.match(appSource, /isEditableOrOverlayShortcutTarget\(event\.target\)/, "App.tsx guards document undo/redo with isEditableOrOverlayShortcutTarget");

  const { isEditableOrOverlayShortcutTarget } = await import("../src/lib/shortcuts.ts");
  const textarea = dom.document.createElement("textarea");
  const input = dom.document.createElement("input");
  const sidebar = dom.document.createElement("aside");
  sidebar.className = "agent-sidebar";
  const sidebarBtn = dom.document.createElement("button");
  sidebar.append(sidebarBtn);
  const dialog = dom.document.createElement("div");
  dialog.setAttribute("role", "dialog");
  const dialogBtn = dom.document.createElement("button");
  dialog.append(dialogBtn);
  const settingsWin = dom.document.createElement("div");
  settingsWin.className = "os-settings-window";
  const settingsBtn = dom.document.createElement("button");
  settingsWin.append(settingsBtn);
  const plainCanvasBtn = dom.document.createElement("button");
  dom.document.body.append(textarea, input, sidebar, dialog, settingsWin, plainCanvasBtn);

  assert.equal(isEditableOrOverlayShortcutTarget(textarea as unknown as EventTarget), true);
  assert.equal(isEditableOrOverlayShortcutTarget(input as unknown as EventTarget), true);
  assert.equal(isEditableOrOverlayShortcutTarget(sidebarBtn as unknown as EventTarget), true);
  assert.equal(isEditableOrOverlayShortcutTarget(dialogBtn as unknown as EventTarget), true);
  assert.equal(isEditableOrOverlayShortcutTarget(settingsBtn as unknown as EventTarget), true);
  assert.equal(isEditableOrOverlayShortcutTarget(plainCanvasBtn as unknown as EventTarget), false);

  // Verify AtlasWorkspace reads/writes better-me:atlas-anchor:v1 via privateStorage (isolated per BetterMe account)
  const atlasSource = await readFile(new URL("../src/components/AtlasWorkspace.tsx", import.meta.url), "utf8");
  assert.match(atlasSource, /privateStorage\.(?:getItem|setItem|removeItem)\("better-me:atlas-anchor:v1"/);
  assert.doesNotMatch(atlasSource, /(?<!privateStorage\.)\blocalStorage\.(?:getItem|setItem|removeItem)\("better-me:atlas-anchor:v1"/);

  activatePrincipal({ id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Alice" });
  privateStorage.setItem("better-me:atlas-anchor:v1", JSON.stringify({ latitude: 31.23, longitude: 121.47 }));
  activatePrincipal({ id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Bob" });
  assert.equal(privateStorage.getItem("better-me:atlas-anchor:v1"), null, "Bob never inherits Alice's home GPS coordinates");
});
