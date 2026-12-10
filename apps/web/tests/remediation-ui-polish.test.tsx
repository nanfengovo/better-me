import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import { createDemoFactBase } from "@better-me/core";

const cssHooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) return { format: "module", source: "export {};", shortCircuit: true };
    return nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://127.0.0.1:5173/?workspace=sources", width: 1280, height: 900 });
const React = await import("react");
const { createElement: h, act } = React;
const globals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  StorageEvent: dom.StorageEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent,
  KeyboardEvent: dom.KeyboardEvent,
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
};
const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { resolveUserDisplayName, resolveUserAvatarInitial } = await import("../src/lib/user-display-name");
const { workspacePageFromSearch, useWorkspaceNavigation } = await import("../src/lib/workspace-navigation");
const { UiPreferencesProvider, UI_PREFERENCES_KEY, useUiPreferences } = await import("../src/lib/ui-preferences");
const { computeGlobeCalloutRect } = await import("../src/components/LoginGlobe");
const { parseDevJobIndexBootstrap } = await import("../src/components/atlas/dev-index-bootstrap");
const { SESSION_AUTH_TOKEN } = await import("../src/lib/runtime-connection");
const { fetchJobServiceHealth } = await import("../src/services/system-status-client");
const { buildProbeCacheKey, clearProbeCache, runDedupedProbe } = await import("../src/services/probe-cache");
const { createUnderstandingClient } = await import("../src/services/understanding-client");
const { DesktopShell } = await import("../src/components/desktop/DesktopShell");
const { AtlasWorkbench } = await import("../src/components/atlas/AtlasWorkbench");
const { AgentSidebarProvider, useAgentSidebar } = await import("../src/components/AgentSidebar");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { createMemoryAgentRepository } = await import("../src/lib/betterme-agent/storage");
const { emitShellEvent } = await import("../src/lib/shell-bus");

let root: ReturnType<typeof createRoot> | undefined;
const originalFetch = globalThis.fetch;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

function readSource(relativePath: string): string {
  return readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
}

afterEach(async () => {
  if (root) {
    await flush(() => root!.unmount());
    root = undefined;
  }
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  clearProbeCache();
  globalThis.fetch = originalFetch;
  dom.happyDOM.setWindowSize({ width: 1280, height: 900 });
});

after(async () => {
  cssHooks.deregister();
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("UI-INT-02: resolveUserDisplayName ignores demo placeholders and falls back to principal displayName", () => {
  const factBase = createDemoFactBase("2026-01-01T00:00:00.000Z");
  factBase.profile.displayName = { zh: "你的名字", en: "Your Name" };

  assert.equal(
    resolveUserDisplayName(factBase, { displayName: "林远", username: "linyuan" }, { locale: "zh" }),
    "林远",
  );
  assert.equal(
    resolveUserAvatarInitial(factBase, { displayName: "Alice Lin", username: "alice" }),
    "A",
  );
  assert.equal(
    resolveUserDisplayName(factBase, { displayName: "", username: "dev_owner" }, { locale: "zh" }),
    "dev_owner",
  );

  factBase.profile.displayName = { zh: "陈默", en: "Mo Chen" };
  assert.equal(
    resolveUserDisplayName(factBase, { displayName: "林远", username: "linyuan" }, { locale: "zh" }),
    "陈默",
  );
  assert.equal(
    resolveUserDisplayName(factBase, { displayName: "林远", username: "linyuan" }, { locale: "en" }),
    "Mo Chen",
  );
});

test("UI-INT-03: legacy workspace aliases (?workspace=sources & knowledge) map to resources and normalize URL", async () => {
  assert.equal(workspacePageFromSearch("?workspace=sources"), "resources");
  assert.equal(workspacePageFromSearch("?workspace=knowledge"), "resources");
  assert.equal(workspacePageFromSearch("?workspace=atlas"), "atlas");

  dom.happyDOM.setURL("http://127.0.0.1:5173/?workspace=sources");
  let observedPage = "";
  function Probe() {
    const nav = useWorkspaceNavigation();
    observedPage = nav.page;
    return h("output", null, nav.page);
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(Probe)));

  assert.equal(observedPage, "resources");
  assert.equal(new URL(dom.location.href).searchParams.get("workspace"), "resources");
});

test("UI-THM-02: UiPreferencesProvider storage listener updates windowOpacity, windowBlur, and menuOpacity", async () => {
  let latest: { windowOpacity: number | undefined; windowBlur: number | undefined; menuOpacity: number | undefined } | undefined;
  function Probe() {
    const prefs = useUiPreferences();
    latest = { windowOpacity: prefs.windowOpacity, windowBlur: prefs.windowBlur, menuOpacity: prefs.menuOpacity };
    return h("output", null, `${prefs.windowOpacity}/${prefs.windowBlur}/${prefs.menuOpacity}`);
  }
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);
  await flush(() => root!.render(h(UiPreferencesProvider, null, h(Probe))));

  const nextValue = JSON.stringify({ locale: "zh", theme: "light", windowOpacity: 0.68, windowBlur: 12, menuOpacity: 0.75 });
  dom.localStorage.setItem(UI_PREFERENCES_KEY, nextValue);
  await flush(() => {
    dom.dispatchEvent(new dom.StorageEvent("storage", { key: UI_PREFERENCES_KEY, newValue: nextValue }));
  });

  assert.deepEqual(latest, { windowOpacity: 0.68, windowBlur: 12, menuOpacity: 0.75 });
});

test("UI-LAY-08: computeGlobeCalloutRect flips left near right edge and stays clamped inside visible showcase clip bounds", () => {
  const rightEdge = computeGlobeCalloutRect(480, 220, 140, 22, 520, 520, 8);
  assert.equal(rightEdge.flipLeft, true);
  assert.ok(rightEdge.labelX >= 8 && rightEdge.labelX + 140 <= 512);

  const extremeRight = computeGlobeCalloutRect(515, 10, 160, 22, 520, 520, 8);
  assert.equal(extremeRight.flipLeft, true);
  assert.ok(extremeRight.labelX >= 8 && extremeRight.labelX + 160 <= 512);
  assert.ok(extremeRight.labelY >= 8);

  const leftEdge = computeGlobeCalloutRect(12, 510, 120, 22, 520, 520, 8);
  assert.equal(leftEdge.flipLeft, false);
  assert.ok(leftEdge.labelX >= 8 && leftEdge.labelX + 120 <= 512);
  assert.ok(leftEdge.labelY <= 520 - 8);

  // 1024x768 regression: canvas (695px) overflows .login-showcase (604px) on the right by 80px
  const showcaseClip = { minX: 10, maxX: 614, minY: 0, maxY: 658 };
  const shanghaiClipped = computeGlobeCalloutRect(560, 320, 145, 17, 695, 695, 14, showcaseClip);
  assert.equal(shanghaiClipped.flipLeft, true);
  assert.ok(shanghaiClipped.labelX >= showcaseClip.minX + 14);
  assert.ok(shanghaiClipped.labelX + 145 <= showcaseClip.maxX - 14);
});

test("UI-NET-02: dev-index-bootstrap accepts custom loopback ports and rejects external origins", () => {
  const token = "t".repeat(43);
  assert.deepEqual(
    parseDevJobIndexBootstrap({ endpoint: "http://127.0.0.1:15178", token }),
    { ok: true, endpoint: "http://127.0.0.1:15178", token },
  );
  assert.deepEqual(
    parseDevJobIndexBootstrap({ endpoint: "http://localhost:15179", token }),
    { ok: true, endpoint: "http://localhost:15179", token },
  );
  assert.equal(
    parseDevJobIndexBootstrap({ endpoint: "https://evil.example:5178", token }),
    undefined,
  );
  assert.equal(
    parseDevJobIndexBootstrap({ endpoint: "http://192.168.1.20:5178", token }),
    undefined,
  );
});

test("UI-NET-03: runDedupedProbe coalesces concurrent probes and survives caller abort without aborting shared fetch", async () => {
  let fetchCount = 0;
  let release!: (value: string) => void;
  const fetcher = () => {
    fetchCount += 1;
    return new Promise<string>(resolve => {
      release = resolve;
    });
  };
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const key = buildProbeCacheKey("test:probe");

  const p1 = runDedupedProbe(key, fetcher, { ttlMs: 1_500, signal: ac1.signal });
  const p2 = runDedupedProbe(key, fetcher, { ttlMs: 1_500, signal: ac2.signal });
  assert.equal(fetchCount, 1);

  ac1.abort();
  await assert.rejects(p1, { name: "AbortError" });
  release("shared-ok");
  assert.equal(await p2, "shared-ok");

  // Cached within TTL
  assert.equal(await runDedupedProbe(key, fetcher, { ttlMs: 1_500 }), "shared-ok");
  assert.equal(fetchCount, 1);

  // Understanding client deduplicates overlapping getCapabilities calls
  let capabilityCalls = 0;
  const client = createUnderstandingClient({
    fetch: async () => {
      capabilityCalls += 1;
      return Response.json({ runtimes: [{ id: "local", name: "Local", supported: true, available: true }] });
    },
  });
  const [r1, r2] = await Promise.all([client.getCapabilities(), client.getCapabilities()]);
  assert.equal(capabilityCalls, 1);
  assert.deepEqual(r1, r2);
});

test("UI-LAY-02: AgentSidebar aligns to 940px breakpoint and auto-collapses on settings open when covering app", async () => {
  const originalMatchMedia = dom.matchMedia;
  const observedQueries: string[] = [];
  dom.matchMedia = ((query: string) => {
    observedQueries.push(query);
    return {
      matches: query.includes("940px"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; },
    };
  }) as unknown as typeof dom.matchMedia;

  let sidebarOpen = false;
  let openFn: (() => void) | undefined;
  function Probe() {
    const sidebar = useAgentSidebar();
    sidebarOpen = Boolean(sidebar?.open);
    openFn = () => sidebar?.show("conversation", "writing");
    return h("div", null, String(sidebar?.open));
  }

  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host);
    const repo = createMemoryAgentRepository();
    await flush(() => root!.render(
      h(UiPreferencesProvider, null,
        h(BetterMeAgentProvider, { workspaceKey: "remediation-sidebar", repository: repo },
          h(AgentSidebarProvider, null, h(Probe)))),
    ));
    assert.ok(observedQueries.some(query => /max-width:\s*940px/.test(query)));
    await flush(() => openFn?.());
    assert.equal(sidebarOpen, true);

    await flush(() => emitShellEvent("betterme:open-settings", "appearance"));
    assert.equal(sidebarOpen, false);
  } finally {
    dom.matchMedia = originalMatchMedia;
  }
});

test("UI-INT-01: AtlasWorkbench suppresses mobile detail modal when modalSuspended or another dialog is open", async () => {
  const host = dom.document.createElement("div");
  host.className = "atlas-workspace";
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() => root!.render(
    h(UiPreferencesProvider, null,
      h(AtlasWorkbench, {
        map: h("p", null, "map"),
        jobs: h("p", null, "jobs"),
        detail: h("p", null, "detail"),
        hasDetail: true,
        layout: "narrow",
        modalSuspended: true,
      })),
  ));
  assert.equal(dom.document.querySelector(".atlas-mobile-detail"), null);

  await flush(() => root!.render(
    h(UiPreferencesProvider, null,
      h(AtlasWorkbench, {
        map: h("p", null, "map"),
        jobs: h("p", null, "jobs"),
        detail: h("p", null, "detail"),
        hasDetail: true,
        layout: "narrow",
        modalSuspended: false,
      })),
  ));
  assert.ok(dom.document.querySelector(".atlas-mobile-detail"));
});

test("DesktopShell wallpaper URL safety rejects external http(s) and traversal URLs while permitting packaged wallpapers", async () => {
  const baseProps = {
    page: "resume" as const,
    mainHidden: false,
    setMainHidden() {},
    onNavigate() {},
    onDesign() {},
    onHistory() {},
    onAiConfig() {},
    onNetwork() {},
  };

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host);

  await flush(() => root!.render(
    h(UiPreferencesProvider, {
      key: "external-blocked",
      initialPreferences: { locale: "zh", theme: "light", wallpaper: "https://evil.example/beacon.png" },
    }, h(DesktopShell, baseProps, h("div", null, "content"))),
  ));
  assert.equal(dom.document.querySelector(".os-wallpaper img"), null);

  await flush(() => root!.render(
    h(UiPreferencesProvider, {
      key: "traversal-blocked",
      initialPreferences: { locale: "zh", theme: "light", wallpaper: "/wallpapers/../secrets.png" },
    }, h(DesktopShell, baseProps, h("div", null, "content"))),
  ));
  assert.equal(dom.document.querySelector(".os-wallpaper img"), null);

  await flush(() => root!.render(
    h(UiPreferencesProvider, {
      key: "packaged-allowed",
      initialPreferences: { locale: "zh", theme: "light", wallpaper: "/wallpapers/vork_cyber_neon.jpg" },
    }, h(DesktopShell, baseProps, h("div", null, "content"))),
  ));
  assert.equal(dom.document.querySelector<HTMLImageElement>(".os-wallpaper img")?.getAttribute("src"), "/wallpapers/vork_cyber_neon.jpg");
});

test("CSS & markup regression invariants cover UI-LAY-01..11, UI-THM-01..04, UI-INT-04, and T9 parity", () => {
  const desktopCss = readSource("components/desktop/desktop.css");
  const islandCss = readSource("components/desktop/dynamic-island.css");
  const windowResizeCss = readSource("components/desktop/window-resize.css");
  const studioCss = readSource("components/studio-workbench.css");
  const advisorCompactCss = readSource("components/advisor-compact.css");
  const workspaceUiCss = readSource("components/workspace-ui.css");
  const petCss = readSource("components/agent-pet-launcher.css");
  const sidebarCss = readSource("components/agent-sidebar.css");
  const knowledgeCss = readSource("components/knowledge-hub.css");
  const identityCss = readSource("components/identity.css");
  const autopilotCss = readSource("components/autopilot-studio.css");
  const autopilotTsx = readSource("components/AutopilotStudioWorkspace.tsx");
  const atlasCss = readSource("components/atlas/atlas.css");
  const atlasExpCss = readSource("components/atlas/atlas-experience.css");
  const jobBadgesCss = readSource("components/atlas/job-source-badges.css");
  const jobDetailCss = readSource("components/atlas/AtlasJobDetail.css");
  const primarySearchTsx = readSource("components/atlas/AtlasPrimarySearchBar.tsx");
  const dynamicIslandTsx = readSource("components/desktop/DynamicIsland.tsx");
  const atlasWorkspaceTsx = readSource("components/AtlasWorkspace.tsx");

  // UI-LAY-01: unconditional toolbar nowrap & narrow chrome rules + island flex flow
  assert.match(desktopCss, /\.os-window-toolbar\s+button\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(windowResizeCss, /\.os-desktop\s+\.os-window-toolbar\s+:is\(\.os-snap-label-tag,\s*\.os-opacity-val-badge\)\s*\{\s*display:\s*none;\s*\}/);
  assert.match(studioCss, /\.os-desktop\s+\.os-window-toolbar\s+:is\(\.os-snap-label-tag,\.os-opacity-val-badge\)\s*\{\s*display:none;\s*\}/);
  assert.match(islandCss, /@media\s*\(max-width:\s*1120px\)/);

  // UI-LAY-02: aligned 940px breakpoint in agent-sidebar.css
  assert.match(sidebarCss, /@media\s*\(max-width:\s*940px\)/);

  // UI-LAY-03: no duplicate advisor-tasks below 719px
  assert.match(windowResizeCss, /\.advisor-navigation-compact\s+\.advisor-tasks\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(advisorCompactCss, /\.advisor-navigation-compact\s+\.advisor-tasks\s*\{[^}]*display:\s*none\s*!important/);
  assert.match(workspaceUiCss, /\.advisor-navigation-compact\s+\.advisor-tasks\s*\{[^}]*display:\s*none\s*!important/);

  // UI-LAY-04: desktop pet safe-inset (specificity > atelier.css) & compact mobile corner badge
  assert.match(petCss, /@media\s*\(max-width:\s*940px\)/);
  assert.match(petCss, /width:\s*48px;\s*height:\s*48px/);
  assert.match(desktopCss, /html\s+\.os-desktop\s+\.studio-app\s+\.studio-footer\{padding:7px\s+128px\s+7px\s+16px/);

  // UI-LAY-05: fact-editor single-row nowrap tabs (with width:auto beating responsive-workspace.css), save-indicator ellipsis, 2-row narrow preview-toolbar
  assert.match(studioCss, /\.studio-app\s+\.fact-editor>div:first-child>div:first-child\s*\{[^}]*width:\s*auto/);
  assert.match(studioCss, /\.studio-app\s+\.fact-editor>div:first-child>div:last-child\s*\{[^}]*width:\s*auto/);
  assert.match(studioCss, /\.fact-editor>div:first-child>div:first-child>div\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(studioCss, /\.fact-editor\s*>\s*div:first-child\s+button\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(studioCss, /\.save-indicator\s*>\s*span\s*\{[^}]*text-overflow:\s*ellipsis/);
  assert.match(studioCss, /\.preview-toolbar-main,[\s\S]*?\.preview-toolbar-secondary,[\s\S]*?\.preview-template-control\s*\{\s*display:\s*contents;\s*\}/);

  // UI-LAY-06: empty overlay excluded from 100% height stretch + constrained max-height
  assert.match(atlasCss, /\.atlas-scene\s*>\s*\*:not\(\.atlas-map-empty-overlay\)/);
  assert.match(atlasExpCss, /max-height:\s*calc\(100%\s*-\s*140px\)/);

  // UI-LAY-07: knowledge-hub flex fill + bm-page-header
  assert.match(knowledgeCss, /\.knowledge-hub-workspace\s*\{[^}]*flex:\s*1[^}]*width:\s*100%/);
  assert.match(knowledgeCss, /\.bm-page-header/);

  // UI-LAY-09: login-form-panel thin scrollbar restored
  assert.match(identityCss, /\.login-form-panel\s*\{[^}]*scrollbar-width:\s*thin/);

  // UI-LAY-10 & UI-THM-01: autopilot mobile stacked layout, bottom-anchored toast, AA contrast colors
  assert.match(autopilotCss, /@media\s*\(max-width:\s*767px\)/);
  assert.match(autopilotTsx, /fixed bottom-16 left-1\/2 -translate-x-1\/2/);
  assert.match(autopilotTsx, /text-amber-700/);
  assert.match(autopilotTsx, /text-cyan-700/);
  assert.match(autopilotTsx, /#925509/);

  // UI-LAY-11: writing-agent-scroll bottom padding + dock label max-content
  assert.match(sidebarCss, /scroll-padding-bottom:\s*112px/);
  assert.match(desktopCss, /\.os-dock-label\s*\{[^}]*width:\s*max-content/);

  // UI-THM-03: DynamicIsland muted separator before call count
  assert.match(dynamicIslandTsx, /className="os-island-meter-sep"/);

  // UI-THM-04 & UI-INT-01: dark provenance badge overrides & hidden duplicate mobile detail close button
  assert.match(jobBadgesCss, /:root\[data-theme="dark"\]\s+\.job-source-badge/);
  assert.match(jobDetailCss, /\.atlas-mobile-detail\s+\.atlas-job-detail\s+\.atlas-job-detail-close\s*\{[^}]*display:\s*none/);

  // UI-INT-04: data-close-menu on recruitment & platform triggers
  assert.match(primarySearchTsx, /data-close-menu\s+className="atlas-auth-hub-trigger"/);
  assert.match(primarySearchTsx, /data-close-menu[^>\n]*className="atlas-platform-trigger"/);

  // T9 Desktop Atlas parity: launch live search when desktop session is already ready
  assert.match(atlasWorkspaceTsx, /embeddedRecruitment\s*&&\s*!platformReady\s*\?\s*\(\)\s*=>\s*showRecruitmentAccounts\(\)/);
});

test("Step B sessionAuth: dev-index-bootstrap accepts matching sessionAuth runtime and rejects mismatches/invalid URLs", () => {
  const win = dom as unknown as { __BETTER_ME_RUNTIME__?: unknown };
  const origin = "http://127.0.0.1:5173";
  dom.happyDOM.setURL(`${origin}/`);
  try {
    // Rejected when no runtime connection exists
    delete win.__BETTER_ME_RUNTIME__;
    assert.equal(parseDevJobIndexBootstrap({ endpoint: origin, sessionAuth: true }), undefined);

    // Rejected when runtime is token-bearing (not sessionAuth: true)
    const token = "a".repeat(48);
    win.__BETTER_ME_RUNTIME__ = { mode: "desktop", origin, agentToken: token, jobToken: token };
    assert.equal(parseDevJobIndexBootstrap({ endpoint: origin, sessionAuth: true }), undefined);

    // Accepted when runtime has sessionAuth: true and endpoint matches origin cleanly
    win.__BETTER_ME_RUNTIME__ = { mode: "docker", origin, sessionAuth: true };
    assert.deepEqual(
      parseDevJobIndexBootstrap({ endpoint: origin, sessionAuth: true }),
      { ok: true, endpoint: origin, token: SESSION_AUTH_TOKEN },
    );
    assert.deepEqual(
      parseDevJobIndexBootstrap({ endpoint: `${origin}/`, sessionAuth: true }),
      { ok: true, endpoint: origin, token: SESSION_AUTH_TOKEN },
    );

    // Rejected on mismatched origin, subpath, query, hash, or userinfo
    assert.equal(parseDevJobIndexBootstrap({ endpoint: "http://127.0.0.1:5178", sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: `${origin}/api`, sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: `${origin}/?a=1`, sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: `${origin}/?`, sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: `${origin}/#frag`, sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: "http://user@127.0.0.1:5173/", sessionAuth: true }), undefined);
    assert.equal(parseDevJobIndexBootstrap({ endpoint: origin, sessionAuth: false }), undefined);
  } finally {
    delete win.__BETTER_ME_RUNTIME__;
  }
});

test("Step B sessionAuth: fetchJobServiceHealth uses same-origin cookies without Bearer in sessionAuth mode and preserves desktop Bearer", async () => {
  const win = dom as unknown as { __BETTER_ME_RUNTIME__?: unknown };
  const origin = "http://127.0.0.1:5173";
  dom.happyDOM.setURL(`${origin}/`);

  const calls: Array<{ url: string; headers?: HeadersInit; credentials?: RequestCredentials }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers, credentials: init?.credentials });
    return Response.json({ mode: "local-job-service", status: "ok" });
  }) as unknown as typeof fetch;

  try {
    // 1. Docker/OIDC sessionAuth: true -> omit Authorization, send credentials: "same-origin"
    win.__BETTER_ME_RUNTIME__ = { mode: "docker", origin, sessionAuth: true };
    const sessionHealth = await fetchJobServiceHealth();
    assert.equal(sessionHealth.health, "ok");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, `${origin}/api/v1/jobs/health`);
    assert.equal(calls[0]!.credentials, "same-origin");
    assert.equal(new Headers(calls[0]!.headers).get("authorization"), null);

    // 2. Desktop token mode -> keep Authorization: Bearer <jobToken> unchanged
    clearProbeCache();
    const agentToken = "a".repeat(48);
    const jobToken = "j".repeat(48);
    win.__BETTER_ME_RUNTIME__ = { mode: "desktop", origin, agentToken, jobToken };
    const desktopHealth = await fetchJobServiceHealth();
    assert.equal(desktopHealth.health, "ok");
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.url, `${origin}/api/v1/jobs/health`);
    assert.equal(new Headers(calls[1]!.headers).get("authorization"), `Bearer ${jobToken}`);
  } finally {
    delete win.__BETTER_ME_RUNTIME__;
  }
});
