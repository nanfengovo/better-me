import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://localhost:5173/?workspace=resume" });
const React = await import("react");
const originals = new Map<string, PropertyDescriptor | undefined>();

let mockAgentPerfCalls = 0;
let mockSlowAgentRoute = false;
let mockDevJobIndexCalls = 0;
let mockDevJobIndexAvailable = false;
let emitLongTasks: ((entries: { startTime: number; duration: number }[]) => void) | undefined;
let emitEntries: ((type: string, entries: object[]) => void) | undefined;
const observerHandlers = new Map<string, (entries: object[]) => void>();

class HudPerformanceObserver {
  static supportedEntryTypes = ["longtask", "long-animation-frame", "layout-shift", "paint", "event", "largest-contentful-paint", "visibility-state"];

  constructor(private readonly callback: (list: { getEntries: () => object[] }) => void) {}

  observe({ type }: PerformanceObserverInit) {
    if (!type) return;
    observerHandlers.set(type, entries => this.callback({ getEntries: () => entries }));
    emitEntries = (entryType, entries) => observerHandlers.get(entryType)?.(entries);
    if (type === "longtask") emitLongTasks = entries => this.callback({ getEntries: () => entries });
  }
}

const mockFetch: typeof fetch = async input => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (raw.includes("/api/v1/agent/perf")) {
    mockAgentPerfCalls += 1;
    return new Response(
      JSON.stringify({
        service: "agent-host",
        timestamp: new Date().toISOString(),
        uptimeSec: 180,
        memory: { rssMB: 88.4, heapUsedMB: 41.2, heapTotalMB: 64.0 },
        eventLoop: { minMs: 0.1, p50Ms: 0.8, p95Ms: 2.4, p99Ms: 4.1, maxMs: 9.2 },
        routes: [
          { route: "GET /api/v1/agent/tasks", count: 6, p50Ms: 4.2, p95Ms: 11.8, maxMs: 14.0, errors: 0 },
          ...(mockSlowAgentRoute ? [{ route: "GET /api/v1/agent/local-models", count: 1, p50Ms: 1810, p95Ms: 1810, maxMs: 1810, errors: 0 }] : []),
        ],
        sqliteSlowQueries: [{ label: "checkpoints.list", durationMs: 23.5 + mockAgentPerfCalls, timestamp: new Date(mockAgentPerfCalls).toISOString() }],
      }),
      { status: 200, headers: { "Content-Type": "application/json", "Server-Timing": "app;dur=0.92" } },
    );
  }
  if (raw.includes("/__better-me/dev/local-job-index")) {
    mockDevJobIndexCalls += 1;
    if (mockDevJobIndexAvailable) {
      return new Response(
        JSON.stringify({ endpoint: "http://127.0.0.1:5178", token: "dev-jobs-token" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (raw.includes("127.0.0.1:5178/api/v1/perf")) {
    return new Response(
      JSON.stringify({
        service: "job-service",
        timestamp: new Date().toISOString(),
        uptimeSec: 95,
        memory: { rssMB: 64.0, heapUsedMB: 28.5, heapTotalMB: 44.0 },
        eventLoop: { minMs: 0.1, p50Ms: 0.4, p95Ms: 1.1, p99Ms: 1.8, maxMs: 3.0 },
        routes: [
          { route: "POST /api/v1/atlas/browse", count: 3, p50Ms: 12.4, p95Ms: 19.2, maxMs: 21.0, errors: 0 },
        ],
        sqliteSlowQueries: [],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return new Response(JSON.stringify({ status: "ok" }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Server-Timing": 'app;dur=3.45, db;dur=1.12;desc="sqlite"' },
  });
};

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  localStorage: dom.localStorage,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  KeyboardEvent: dom.KeyboardEvent,
  FocusEvent: dom.FocusEvent,
  PerformanceObserver: HudPerformanceObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: mockFetch,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
Object.defineProperty(dom, "fetch", { configurable: true, writable: true, value: mockFetch });

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { UiPreferencesProvider, readUiPreferences } = await import("../src/lib/ui-preferences");
const { WALLPAPER_LIVE_PLAY_KEY, writeWallpaperLivePlay } = await import("../src/lib/desktop-wallpaper");
const {
  derivePerfRecommendations,
  evaluateAutoGuardSample,
  PERF_ATLAS_DOWNGRADE_EVENT,
  resetPerfRemediationForTests,
  setPerfAutoGuard,
} = await import("../src/lib/perf-remediation");
const {
  PERF_BASELINE_STORAGE_KEY,
  installPerfMonitor,
  isPerfHudLayoutShift,
  parseServerTimingHeader,
  summarizeLongTaskWindow,
  PERF_MONITOR_TOGGLE_EVENT,
  setPerfWorkspace,
} = await import("../src/lib/perf-monitor");
const { PerfMonitorOverlay } = await import("../src/app-shell/PerfMonitorOverlay");
const { useIdleCoalescedValue } = await import("../src/lib/useIdleCoalescedValue");

let root: ReturnType<typeof createRoot> | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
    root = undefined;
    window.__BETTERME_PERF__?.close();
    window.__BETTERME_PERF__?.reset();
    resetPerfRemediationForTests();
  });
  dom.localStorage.clear();
  mockAgentPerfCalls = 0;
  mockSlowAgentRoute = false;
  mockDevJobIndexCalls = 0;
  mockDevJobIndexAvailable = false;
  dom.document.body.replaceChildren();
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("parseServerTimingHeader extracts duration and description tokens cleanly", () => {
  assert.deepEqual(parseServerTimingHeader(null), []);
  assert.deepEqual(parseServerTimingHeader('app;dur=12.34, db;dur=4.5;desc="sqlite", cache'), [
    { name: "app", durMs: 12.34 },
    { name: "db", durMs: 4.5, desc: "sqlite" },
    { name: "cache", durMs: null },
  ]);
});

test("perf-monitor installs window.__BETTERME_PERF__, intercepts API Server-Timing, and responds to events & Alt+Shift+P", async () => {
  const perf = installPerfMonitor();
  assert.equal(window.__BETTERME_PERF__, perf);
  setPerfWorkspace("atlas");
  assert.equal(perf.isOpen(), false);
  assert.equal(perf.getSnapshot().fps.active, false);
  assert.equal(perf.getSnapshot().workspace, "atlas");

  await window.fetch("http://localhost:5173/api/v1/agent/health");
  const snapAfterCall = perf.getSnapshot();
  assert.equal(snapAfterCall.api.totalCalls, 1);
  assert.equal(snapAfterCall.api.recent[0]?.path, "/api/v1/agent/health");
  assert.deepEqual(snapAfterCall.api.recent[0]?.serverTiming, [
    { name: "app", durMs: 3.45 },
    { name: "db", durMs: 1.12, desc: "sqlite" },
  ]);

  window.dispatchEvent(new dom.CustomEvent(PERF_MONITOR_TOGGLE_EVENT));
  assert.equal(perf.isOpen(), true);

  window.dispatchEvent(
    new dom.KeyboardEvent("keydown", { key: "P", code: "KeyP", altKey: true, shiftKey: true, bubbles: true }),
  );
  assert.equal(perf.isOpen(), false);
  assert.equal(perf.getSnapshot().fps.active, false);
});

test("PerfMonitorOverlay polls backend health only while open and renders Web Vitals, Event Loop, SQLite, and API waterfall", async () => {
  const perf = installPerfMonitor();
  setPerfWorkspace("resume");
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await act(async () => {
    root!.render(
      <UiPreferencesProvider>
        <PerfMonitorOverlay />
      </UiPreferencesProvider>,
    );
  });

  assert.equal(dom.document.querySelector('[data-testid="perf-monitor-hud"]'), null);
  assert.equal(mockAgentPerfCalls, 0, "closed HUD never polls /api/v1/agent/perf");

  perf.recordApiMetric({
    timestamp: new Date().toISOString(),
    method: "POST",
    url: "http://127.0.0.1:5178/api/v1/atlas/browse",
    path: "/api/v1/atlas/browse",
    status: 200,
    ok: true,
    durationMs: 24.6,
    transferBytes: 5_200_000,
    contentEncoding: "br",
    serverTiming: [{ name: "app", durMs: 18.2 }],
  });

  await act(async () => {
    perf.open();
    await new Promise(resolve => setTimeout(resolve, 40));
  });

  const hud = dom.document.querySelector('[data-testid="perf-monitor-hud"]');
  assert.ok(hud, "HUD renders when opened");
  assert.equal(mockAgentPerfCalls, 1, "opening HUD fetches /api/v1/agent/perf");
  assert.equal(perf.getSnapshot().api.totalCalls, 1, "HUD telemetry poll does not pollute API waterfall");
  const text = hud.textContent ?? "";
  assert.match(text, /LCP/);
  assert.match(text, /INP/);
  assert.match(text, /CLS/);
  assert.match(text, /P95 2\.4ms/);
  assert.match(text, /checkpoints\.list/);
  assert.match(text, /\/api\/v1\/atlas\/browse/);
  assert.match(text, /app:18\.2ms/);

  const closeBtn = dom.document.querySelector<HTMLButtonElement>('button[aria-label="关闭性能监测"]');
  assert.ok(closeBtn);
  await act(async () => {
    closeBtn.click();
  });
  assert.equal(dom.document.querySelector('[data-testid="perf-monitor-hud"]'), null);
});

test("useIdleCoalescedValue coalesces rapid typing bursts and flushes immediately on flushKey change", async () => {
  const commits: string[] = [];
  function Harness({ text, tab }: { text: string; tab: string }) {
    const coalesced = useIdleCoalescedValue(text, { quietMs: 60, idleTimeoutMs: 30, flushKey: tab });
    commits.push(coalesced);
    return <div data-coalesced={coalesced} />;
  }

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await act(async () => {
    root!.render(<Harness text="a" tab="content" />);
  });
  assert.equal(host.firstElementChild?.getAttribute("data-coalesced"), "a");

  commits.length = 0;
  for (const ch of ["ab", "abc", "abcd", "abcde"]) {
    await act(async () => {
      root!.render(<Harness text={ch} tab="content" />);
    });
  }
  assert.equal(
    host.firstElementChild?.getAttribute("data-coalesced"),
    "a",
    "intermediate burst keystrokes do not trigger synchronous downstream commits",
  );

  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 110));
  });
  assert.equal(host.firstElementChild?.getAttribute("data-coalesced"), "abcde");

  await act(async () => {
    root!.render(<Harness text="abcdef" tab="content" />);
  });
  assert.equal(host.firstElementChild?.getAttribute("data-coalesced"), "abcde");

  await act(async () => {
    root!.render(<Harness text="abcdef" tab="design" />);
  });
  assert.equal(
    host.firstElementChild?.getAttribute("data-coalesced"),
    "abcdef",
    "tab switch flushes coalesced value synchronously",
  );
});

test("PerfMonitorOverlay excludes dev-index bootstrap from API waterfall, enables Lite Mode with lossless restore, and collapses to compact pill", async () => {
  const perf = installPerfMonitor();
  setPerfWorkspace("atlas");
  writeWallpaperLivePlay(true);

  await window.fetch("http://localhost:5173/__better-me/dev/local-job-index");
  await window.fetch("http://localhost:5173/api/v1/perf");
  assert.equal(perf.getSnapshot().api.totalCalls, 0, "internal perf/bootstrap probes never pollute API waterfall");
  mockDevJobIndexCalls = 0;

  let atlasDowngraded = 0;
  const onAtlasDowngrade = () => {
    atlasDowngraded += 1;
  };
  window.addEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await act(async () => {
    root!.render(
      <UiPreferencesProvider
        initialPreferences={{
          locale: "zh",
          theme: "light",
          workspaceThemeId: "plum",
          windowBlur: 28,
          dockBlur: 22,
          dockMagnification: true,
          reduceMotion: false,
          windowOpacity: 0.9,
          menuOpacity: 0.88,
        }}
      >
        <PerfMonitorOverlay />
      </UiPreferencesProvider>,
    );
  });

  perf.recordApiMetric({
    timestamp: new Date().toISOString(),
    method: "GET",
    url: "http://localhost:5173/api/v1/agent/records/continuity",
    path: "/api/v1/agent/records/continuity",
    status: 200,
    ok: true,
    durationMs: 920,
    transferBytes: 1200,
    contentEncoding: null,
    serverTiming: [{ name: "db", durMs: 68.4 }],
  });

  await act(async () => {
    perf.open();
    await new Promise(resolve => setTimeout(resolve, 210));
  });

  assert.equal(dom.document.documentElement.dataset.theme, "light");
  assert.equal(dom.document.documentElement.dataset.workspaceTheme, "plum");
  assert.equal(mockDevJobIndexCalls, 1, "dev-job-index bootstrap probed once on open");

  const remediationPanel = dom.document.querySelector('[data-testid="perf-remediation-panel"]');
  assert.ok(remediationPanel, "remediation panel renders inside HUD");
  assert.equal(remediationPanel.getAttribute("data-tier"), "standard");
  assert.ok(
    dom.document.querySelector('[data-recommendation-id="slow-backend"]'),
    "slow API / SQLite surfaces actionable recommendation",
  );

  const liteToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="perf-lite-toggle"]');
  assert.ok(liteToggle);
  await act(async () => {
    liteToggle.click();
  });

  assert.equal(dom.document.documentElement.dataset.perfLite, "true", "Lite mode sets root data-perf-lite");
  assert.equal(dom.localStorage.getItem(WALLPAPER_LIVE_PLAY_KEY), "false", "Lite mode pauses live wallpaper");
  assert.equal(atlasDowngraded, 1, "Lite mode dispatches Atlas 2D downgrade");
  const litePrefs = readUiPreferences();
  assert.equal(litePrefs.windowBlur, 0);
  assert.equal(litePrefs.dockBlur, 0);
  assert.equal(litePrefs.dockMagnification, false);
  assert.equal(litePrefs.reduceMotion, true);

  // Restore original visual settings losslessly
  const restoreBtn = dom.document.querySelector<HTMLButtonElement>('[data-testid="perf-lite-toggle"]');
  assert.ok(restoreBtn);
  await act(async () => {
    restoreBtn.click();
  });

  assert.equal(dom.document.documentElement.dataset.perfLite, undefined, "Restore clears root data-perf-lite");
  assert.equal(dom.localStorage.getItem(WALLPAPER_LIVE_PLAY_KEY), "true", "Restore resumes live wallpaper");
  const restoredPrefs = readUiPreferences();
  assert.equal(restoredPrefs.windowBlur, 28);
  assert.equal(restoredPrefs.dockBlur, 22);
  assert.equal(restoredPrefs.dockMagnification, true);
  assert.equal(restoredPrefs.reduceMotion, false);

  // Compact pill collapse & expand
  const compactToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="perf-toggle-compact"]');
  assert.ok(compactToggle);
  await act(async () => {
    compactToggle.click();
  });
  const compactHud = dom.document.querySelector('[data-testid="perf-monitor-hud"]');
  assert.ok(compactHud?.classList.contains("is-compact"), "HUD collapses into compact floating pill");

  const expandToggle = dom.document.querySelector<HTMLButtonElement>('[data-testid="perf-toggle-compact"]');
  assert.ok(expandToggle);
  await act(async () => {
    expandToggle.click();
  });
  assert.equal(
    dom.document.querySelector('[data-testid="perf-monitor-hud"]')?.classList.contains("is-compact"),
    false,
    "HUD expands back to full inspector",
  );

  window.removeEventListener(PERF_ATLAS_DOWNGRADE_EVENT, onAtlasDowngrade);
});

test("evaluateAutoGuardSample and derivePerfRecommendations respond deterministically to degraded FPS and CLS", () => {
  const baseSnap = installPerfMonitor().getSnapshot();
  const degradedSnap = {
    ...baseSnap,
    workspace: "atlas",
    status: "bad" as const,
    alertCount: 2,
    fps: { active: true, currentFps: 18, avgFps: 21, p95FrameMs: 99.9, droppedOver20ms: 30 },
    webVitals: { ...baseSnap.webVitals, cls: 0.93, inpMaxMs: 248, interactionCount: 12 },
    longTasks: { count: 10, maxMs: 280, totalBlockingTimeMs: 950, recent: [] },
  };

  const recs = derivePerfRecommendations({
    frontend: degradedSnap,
    tier: "standard",
    liveWallpaperPlaying: true,
    hasGlassBlur: true,
    backendSlowQueryCount: 2,
  });
  const recIds = recs.map(r => r.id);
  assert.ok(recIds.includes("enable-lite"));
  assert.ok(recIds.includes("atlas-2d-lite"));
  assert.ok(recIds.includes("pause-live-wallpaper"));
  assert.ok(recIds.includes("disable-glass-blur"));

  setPerfAutoGuard(true);
  assert.equal(evaluateAutoGuardSample(degradedSnap), null);
  assert.equal(evaluateAutoGuardSample(degradedSnap), null);
  assert.equal(evaluateAutoGuardSample(degradedSnap), "FPS 18", "3 consecutive <28 FPS samples trigger Auto-Guard");
});

test("long-task budgets use a rolling window so TBT recovers instead of growing for the whole session", () => {
  const entries: Array<[number, number]> = [];
  for (let i = 0; i < 600; i++) entries.push([i * 100, 85]);
  const early = summarizeLongTaskWindow(entries.slice(), 90_000);
  assert.equal(early.count, 300);
  assert.equal(early.maxMs, 85);
  assert.equal(early.totalBlockingTimeMs, 300 * 35);
  const late = summarizeLongTaskWindow(entries, 59_900 + 60_000);
  assert.equal(late.count, 1, "only tasks that ended within the last 60s remain");
  assert.equal(entries.length, 1, "expired entries are pruned in place");
  assert.deepEqual(summarizeLongTaskWindow(entries, 200_000), { count: 0, maxMs: 0, totalBlockingTimeMs: 0 });
});

test("cached long-task window expires exactly after the boundary and refreshes on new samples and reset", t => {
  let now = 100_000;
  t.mock.method(performance, "now", () => now);
  const perf = installPerfMonitor();
  emitLongTasks?.([{ startTime: now - 59_000, duration: 300 }]);
  assert.equal(perf.getSnapshot().longTasks.totalBlockingTimeMs, 250);
  now += 1_300;
  assert.equal(perf.getSnapshot().longTasks.count, 1);
  now += 1;
  assert.equal(perf.getSnapshot().longTasks.count, 0);
  assert.ok(!perf.getSnapshot().alerts.some(alert => alert.id === "longtask"));
  emitLongTasks?.([{ startTime: now, duration: 80 }]);
  assert.equal(perf.getSnapshot().longTasks.totalBlockingTimeMs, 30);
  perf.reset();
  assert.equal(perf.getSnapshot().longTasks.count, 0);
});

test("layout shifts produced inside the HUD itself are excluded from page CLS", () => {
  const hud = dom.document.createElement("aside");
  hud.className = "bm-perf-hud";
  const section = dom.document.createElement("section");
  hud.appendChild(section);
  const text = dom.document.createTextNode("TBT");
  section.appendChild(text);
  const page = dom.document.createElement("div");
  dom.document.body.append(hud, page);
  assert.equal(isPerfHudLayoutShift({ sources: [{ node: section as unknown as Node }, { node: text as unknown as Node }] }), true);
  assert.equal(isPerfHudLayoutShift({ sources: [{ node: section as unknown as Node }, { node: page as unknown as Node }] }), false);
  assert.equal(isPerfHudLayoutShift({ sources: [{ node: null }] }), false);
  assert.equal(isPerfHudLayoutShift({ sources: [] }), false);
  assert.equal(isPerfHudLayoutShift({}), false);
});

test("installPerfMonitor records a fallback LCP once a hidden-boot window becomes visible", async () => {
  const previousDescriptor = Object.getOwnPropertyDescriptor(dom.document, "visibilityState");
  Object.defineProperty(dom.document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });
  try {
    const perf = installPerfMonitor();
    assert.equal(perf.getSnapshot().webVitals.lcpMs, null);
    Object.defineProperty(dom.document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    dom.document.dispatchEvent(new dom.Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    const lcpMs = perf.getSnapshot().webVitals.lcpMs;
    assert.equal(typeof lcpMs, "number");
    assert.ok((lcpMs ?? -1) >= 0);
    assert.equal(perf.getSnapshot().diagnostics?.lcpSource, "visibility-estimate");
    assert.equal(perf.getSnapshot().alerts.some(alert => alert.id === "lcp"), false);
    assert.equal(perf.pinBaseline().lcpMs, null);
  } finally {
    if (previousDescriptor) {
      Object.defineProperty(dom.document, "visibilityState", previousDescriptor);
    } else {
      Reflect.deleteProperty(dom.document, "visibilityState");
    }
  }
});

test("legacy baselines keep non-paint metrics without comparing incompatible navigation clocks", () => {
  dom.localStorage.setItem(PERF_BASELINE_STORAGE_KEY, JSON.stringify({
    version: 1, pinnedAt: "2026-12-21T00:00:00Z", workspace: "resume",
    fcpMs: 2_961_468, lcpMs: 2_961_468, inpMaxMs: 120, cls: 0.1, totalBlockingTimeMs: 150, domNodes: 1200,
  }));
  const baseline = installPerfMonitor().getBaseline();
  assert.equal(baseline?.inpMaxMs, 120);
  assert.equal(baseline?.fcpMs, null);
  assert.equal(baseline?.lcpMs, null);
});

test("background startup keeps raw navigation times but budgets only the wait after first visibility", () => {
  const perf = installPerfMonitor();
  emitEntries?.("visibility-state", [{ name: "hidden", startTime: 0 }, { name: "visible", startTime: 2_961_074.1 }]);
  emitEntries?.("paint", [{ name: "first-contentful-paint", startTime: 2_961_468 }]);
  emitEntries?.("largest-contentful-paint", [{ startTime: 2_961_468 }]);
  const snapshot = perf.getSnapshot();
  assert.equal(snapshot.webVitals.fcpMs, 2_961_468);
  assert.equal(snapshot.webVitals.lcpMs, 2_961_468);
  assert.deepEqual(snapshot.alerts.filter(alert => ["fcp", "lcp"].includes(alert.id)), []);
  assert.equal(perf.pinBaseline().fcpMs, 393.9);
  assert.equal(perf.pinBaseline().lcpMs, 393.9);
  assert.equal(installPerfMonitor().getBaseline()?.lcpMs, 393.9);
  emitEntries?.("largest-contentful-paint", [{ startTime: 2_963_074.1 }]);
  assert.equal(perf.getSnapshot().alerts.find(alert => alert.id === "lcp")?.value, 2000);

});

test("timing diagnostics distinguish native paint, first foreground and the script in a blocking frame", () => {
  const perf = installPerfMonitor();
  emitEntries?.("visibility-state", [
    { name: "hidden", startTime: 0 },
    { name: "visible", startTime: 510_000 },
  ]);
  emitEntries?.("largest-contentful-paint", [{ startTime: 510_472 }]);
  emitEntries?.("long-animation-frame", [{
    startTime: 509_735,
    duration: 871,
    blockingDuration: 821,
    renderStart: 510_420,
    styleAndLayoutStart: 510_445,
    scripts: [
      { duration: 15, sourceURL: "https://example.test/unrelated.js?secret=ignored" },
      { duration: 710, sourceURL: "http://localhost:5173/src/atlas.ts?private=ignored", sourceFunctionName: "renderAtlas", sourceCharPosition: 321 },
    ],
  }]);

  const snapshot = perf.getSnapshot();
  assert.equal(snapshot.webVitals.lcpMs, 510_472);
  assert.equal(snapshot.diagnostics?.lcpSource, "native");
  assert.equal(snapshot.diagnostics?.initialVisibility, "hidden");
  assert.equal(snapshot.diagnostics?.initialVisibilitySource, "browser");
  assert.equal(snapshot.diagnostics?.firstVisibleMs, 510_000);
  assert.deepEqual(snapshot.diagnostics?.longFrames[0], {
    startTime: 509_735, durationMs: 871, blockingMs: 821,
    renderStartMs: 510_420, styleAndLayoutStartMs: 510_445,
    script: { durationMs: 710, path: "/src/atlas.ts", functionName: "renderAtlas", charPosition: 321 },
  });
  assert.equal(JSON.stringify(snapshot.diagnostics).includes("private"), false);
  emitEntries?.("long-animation-frame", [{
    startTime: 511_000,
    duration: 200,
    blockingDuration: 150,
    scripts: [{ duration: 180, sourceURL: "http://localhost:5173/@fs/tmp/private-cache/deps/maplibre-gl.js?v=ignored" }],
  }]);
  assert.deepEqual(perf.getSnapshot().diagnostics?.longFrames[0]?.script, { durationMs: 180, dependency: "maplibre-gl.js" });
  emitEntries?.("long-animation-frame", [{
    startTime: 512_000,
    duration: 200,
    blockingDuration: 150,
    scripts: [{ duration: 182, sourceURL: "https://example.test/secret.js", sourceFunctionName: "privateFetch" }],
  }]);
  assert.deepEqual(perf.getSnapshot().diagnostics?.longFrames[0]?.script, { durationMs: 182 });
  perf.reset();
  assert.deepEqual(perf.getSnapshot().diagnostics?.longFrames, []);
});

test("HUD interaction latency counts each browser interaction once", () => {
  const perf = installPerfMonitor();
  emitEntries?.("event", [
    { interactionId: 7, duration: 152, name: "pointerdown" },
    { interactionId: 7, duration: 280, name: "click" },
    { interactionId: 7, duration: 160, name: "pointerup" },
    { interactionId: 14, duration: 24, name: "keydown" },
    { interactionId: 0, duration: 500, name: "input" },
  ]);
  const vitals = perf.getSnapshot().webVitals;
  assert.equal(vitals.interactionCount, 2);
  assert.equal(vitals.inpMaxMs, 280);
  assert.equal(vitals.inpP95Ms, 280);
});

test("CLS attribution follows the largest session window and identifies its displaced node", () => {
  const perf = installPerfMonitor();
  const action = dom.document.createElement("button");
  action.className = "atlas-filter-toggle-btn is-expanded";
  const earlier = dom.document.createElement("section");
  earlier.className = "earlier-layout";
  const hud = dom.document.createElement("aside");
  hud.className = "bm-perf-hud";
  dom.document.body.append(hud);
  emitEntries?.("layout-shift", [
    { startTime: 700, value: 0.18, sources: [{ node: earlier }] },
    { startTime: 2_000, value: 0.14, sources: [{ node: hud }, { node: action, previousRect: { x: 10, y: 30 }, currentRect: { x: 30, y: 71 } }] },
    { startTime: 2_300, value: 0.09, sources: [{ node: earlier }] },
    { startTime: 2_400, value: 3, hadRecentInput: true, sources: [{ node: earlier }] },
    { startTime: 2_500, value: 4, sources: [{ node: hud }] },
  ]);
  const snapshot = perf.getSnapshot();
  assert.equal(snapshot.webVitals.cls, 0.23);
  assert.equal(snapshot.webVitals.clsElement, ".atlas-filter-toggle-btn");
  assert.deepEqual(snapshot.diagnostics?.peakLayoutShift, {
    count: 2, topShift: { startTimeMs: 2000, score: 0.14, node: ".atlas-filter-toggle-btn", dx: 20, dy: 41, hasHudSource: true },
  });
  perf.reset();
  assert.equal(perf.getSnapshot().diagnostics?.peakLayoutShift, undefined);
});

test("snapshot keeps evidence when polling evicts a slow call and the largest layout shift has no node", async () => {
  const perf = installPerfMonitor();
  const button = dom.document.createElement("button");
  button.className = "os-dock-button";
  const svg = dom.document.createElementNS("http://www.w3.org/2000/svg", "svg");
  button.append(svg);
  emitEntries?.("event", [{ interactionId: 14, duration: 264, startTime: 510, name: "pointerup", target: svg }]);
  emitEntries?.("layout-shift", [
    { startTime: 1400, value: 0.3, sources: [] },
    { startTime: 1500, value: 0.12, sources: [{ node: button }] },
  ]);
  const path = "/api/v1/agent/phone-use/apps/discover";
  const timestamp = new Date(Date.now() - 900_000).toISOString();
  const call = {
    method: "POST", path: path + "?q=private-query", url: path + "?q=private-query", timestamp,
    status: 200, ok: true, durationMs: 17_981.6, transferBytes: null, contentEncoding: null,
    serverTiming: [{ name: "app", durMs: 17_977.13, desc: "private-description" }],
  };
  perf.recordApiMetric(call);
  for (let i = 0; i < 50; i++) {
    perf.recordApiMetric({ ...call, path: "/healthz", url: "/healthz", durationMs: 1, serverTiming: [] });
  }
  const snapshot = perf.getSnapshot();
  assert.equal(snapshot.api.recent.length, 40);
  assert.equal(snapshot.api.recent.some(row => row.durationMs > 500), false);
  assert.deepEqual(snapshot.diagnostics?.peakRequest, {
    method: "POST", path, timestamp, durationMs: 17_981.6, serverAppMs: 17_977.13,
  });
  assert.equal(snapshot.diagnostics?.peakLayoutShift?.topShift.node, undefined);
  assert.equal(snapshot.diagnostics?.peakLayoutShift?.attributedShift?.node, ".os-dock-button");
  assert.equal(snapshot.diagnostics?.worstInteraction?.target, ".os-dock-button");
  assert.equal(snapshot.diagnostics?.worstInteraction?.startTimeMs, 510);
  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  root = createRoot(container as never);
  await act(async () => { perf.open(); root!.render(<UiPreferencesProvider><PerfMonitorOverlay /></UiPreferencesProvider>); });
  assert.match(container.querySelector('[data-evidence="api"]')?.textContent ?? "", /发现|discover/);
  assert.match(container.querySelector('[data-evidence="layout"]')?.textContent ?? "", /os-dock-button/);
  await act(async () => { perf.reset(); });
  assert.equal(perf.getSnapshot().diagnostics?.peakRequest, undefined);
});

test("HUD shows actionable timing evidence beside the budget alerts", async t => {
  const perf = installPerfMonitor();
  const originalEntries = performance.getEntriesByType.bind(performance);
  t.mock.method(performance, "getEntriesByType", (type: string) => type === "navigation"
    ? [{ requestStart: 5, responseStart: 856 }] : originalEntries(type));
  mockSlowAgentRoute = true;
  emitEntries?.("visibility-state", [{ name: "visible", startTime: 0 }]);
  const filter = dom.document.createElement("button");
  filter.className = "atlas-filter-toggle-btn";
  const now = performance.now();
  emitEntries?.("paint", [{ name: "first-contentful-paint", startTime: 1260 }]);
  emitEntries?.("layout-shift", [{
    startTime: now, value: 0.2, sources: [{ node: filter, previousRect: { x: 7, y: 25 }, currentRect: { x: 7, y: 119 } }],
  }]);
  emitEntries?.("event", [{ interactionId: 7, name: "click", startTime: now, duration: 288, processingStart: now + 90, processingEnd: now + 170, target: filter }]);
  emitEntries?.("long-animation-frame", [{
    startTime: now, duration: 350, blockingDuration: 300, scripts: [{ duration: 300, sourceURL: "http://localhost:5173/src/map-renderer.ts" }],
  }]);
  perf.recordApiMetric({
    timestamp: new Date().toISOString(), method: "GET", url: "/api/v1/enrichment/status?q=omit-value",
    path: "/api/v1/enrichment/status?q=omit-value", status: 200, ok: true, durationMs: 970,
    transferBytes: 140, contentEncoding: null, serverTiming: [{ name: "app", durMs: 210 }],
  });
  const container = dom.document.createElement("div");
  dom.document.body.append(container);
  root = createRoot(container as never);
  await act(async () => {
    perf.open();
    root!.render(<UiPreferencesProvider><PerfMonitorOverlay /></UiPreferencesProvider>);
  });
  const evidence = container.querySelector('[data-testid="perf-bottleneck-evidence"]');
  assert.ok(evidence);
  assert.ok(evidence.closest('[data-testid="perf-budget-bar"]'));
  assert.match(evidence.querySelector('[data-evidence="layout"]')?.textContent ?? "", /atlas-filter-toggle-btn.*94/);
  assert.match(evidence.querySelector('[data-evidence="paint"]')?.textContent ?? "", /851 ms.*404 ms/);
  assert.match(evidence.querySelector('[data-evidence="input"]')?.textContent ?? "", /atlas-filter-toggle-btn.*90 ms.*80 ms.*118 ms/);
  assert.match(evidence.querySelector('[data-evidence="frame"]')?.textContent ?? "", /map-renderer\.ts.*300 ms/);
  assert.match(evidence.querySelector('[data-evidence="api"]')?.textContent ?? "", /enrichment\/status.*970 ms.*210 ms/);
  assert.doesNotMatch(evidence.textContent ?? "", /omit-value/);
  assert.match(evidence.querySelector('[data-evidence="backend"]')?.textContent ?? "", /local-models.*1810 ms/);
});

for (const sessionAuth of [false, true]) {
  test(`desktop HUD reads job-service telemetry through the gateway with ${sessionAuth ? "session" : "bearer"} auth`, async t => {
    const perf = installPerfMonitor();
    const origin = window.location.origin;
    const jobToken = "j".repeat(43);
    const auth = sessionAuth ? { sessionAuth: true } : { agentToken: "a".repeat(43), jobToken };
    Object.defineProperty(window, "__BETTER_ME_RUNTIME__", { configurable: true, value: { mode: "desktop", origin, ...auth } });
    t.after(() => { Reflect.deleteProperty(window, "__BETTER_ME_RUNTIME__"); });

    const requests: { url: string; authorization: string | null; credentials?: RequestCredentials }[] = [];
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(origin) && url.endsWith("/perf") && !url.includes("/agent/")) {
        requests.push({ url, authorization: new Headers(init?.headers).get("Authorization"), credentials: init?.credentials });
        if (url === origin + "/api/v1/perf") return mockFetch("http://127.0.0.1:5178/api/v1/perf");
        return new Response(null, { status: 404 });
      }
      return mockFetch(input, init);
    });

    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);
    await act(async () => { root!.render(<UiPreferencesProvider><PerfMonitorOverlay /></UiPreferencesProvider>); });
    await act(async () => { perf.open(); });
    assert.ok(requests.length > 0);
    for (const request of requests) {
      assert.equal(request.url, origin + "/api/v1/perf");
      assert.equal(request.authorization, sessionAuth ? null : "Bearer " + jobToken);
      assert.equal(request.credentials, sessionAuth ? "same-origin" : undefined);
    }
    assert.equal(mockDevJobIndexCalls, 0);
  });
}

test("PerfMonitorOverlay suppresses live-wallpaper warning when wallpaper is static or occluded, and isolates job-service tab from agent-host routes", async () => {
  const perf = installPerfMonitor();
  setPerfWorkspace("agent");

  const wallpaperEl = dom.document.createElement("div");
  wallpaperEl.className = "os-wallpaper";
  wallpaperEl.setAttribute("data-video-live", "true");
  wallpaperEl.setAttribute("data-occluded", "true");
  dom.document.body.append(wallpaperEl);

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await act(async () => {
    root!.render(
      <UiPreferencesProvider>
        <PerfMonitorOverlay />
      </UiPreferencesProvider>,
    );
    perf.open();
    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  const hud = dom.document.querySelector('[data-testid="perf-monitor-hud"]');
  assert.ok(hud);
  assert.equal(
    dom.document.querySelector('[data-recommendation-id="pause-live-wallpaper"]'),
    null,
    "occluded wallpaper behind maximized window must not trigger pause-live-wallpaper warning",
  );

  // Switch to job-service tab when jobsPerf is unavailable: must not leak agent-host routes
  const jobsTab = [...dom.document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
    (btn) => btn.textContent?.trim() === "job-service",
  );
  assert.ok(jobsTab);
  const prevDevCalls = mockDevJobIndexCalls;
  await act(async () => {
    jobsTab!.click();
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  assert.ok(mockDevJobIndexCalls > prevDevCalls, "selecting job-service tab retries telemetry discovery");
  assert.equal(
    (hud.textContent ?? "").includes("/api/v1/agent/tasks"),
    false,
    "job-service tab must not display agent-host route metrics when jobsPerf is null",
  );
});

test("open HUD does not self-oscillate (<500ms) on longtask/event bursts and recovers job-service discovery after cooldown", async () => {
  const perf = installPerfMonitor();
  setPerfWorkspace("resume");

  let notifications = 0;
  const unsubscribe = perf.subscribe(() => {
    notifications += 1;
  });

  // Trigger rapid API metrics while HUD is open: notifications are coalesced (>=500ms), never <250ms bursts
  perf.open();
  notifications = 0;
  for (let i = 0; i < 6; i++) {
    perf.recordApiMetric({
      timestamp: new Date().toISOString(),
      method: "GET",
      url: `http://localhost:5173/api/v1/agent/test-${i}`,
      path: `/api/v1/agent/test-${i}`,
      status: 200,
      ok: true,
      durationMs: 12,
      transferBytes: 128,
      contentEncoding: null,
      serverTiming: [],
    });
  }
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.equal(notifications, 0, "HUD must coalesce rapid observer/API bursts beyond 260ms instead of 4Hz self-oscillating");
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.ok(notifications <= 1, "HUD notifies at most once after the 500ms coalesce window");
  unsubscribe();
  perf.close();

  // Verify devJobsConnRef recovers after 10s cooldown once job-service becomes ready
  const realDateNow = Date.now;
  let fakeNow = realDateNow();
  Date.now = () => fakeNow;
  try {
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);

    await act(async () => {
      root!.render(
        <UiPreferencesProvider>
          <PerfMonitorOverlay />
        </UiPreferencesProvider>,
      );
      perf.open();
      await new Promise(resolve => setTimeout(resolve, 40));
    });

    const jobsTab = [...dom.document.querySelectorAll<HTMLButtonElement>('button[role="tab"]')].find(
      (btn) => btn.textContent?.trim() === "job-service",
    )!;
    await act(async () => {
      jobsTab.click();
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    assert.equal(dom.document.querySelector('[data-testid="perf-monitor-hud"]')?.textContent?.includes("/api/v1/atlas/browse"), false);

    // Advance past 10s negative cache TTL and make local-job-index available
    mockDevJobIndexAvailable = true;
    fakeNow += 11_000;
    const refreshBtn = dom.document.querySelector<HTMLButtonElement>('button[aria-label="立即刷新后端遥测"]')!;
    await act(async () => {
      refreshBtn.click();
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    assert.ok(
      dom.document.querySelector('[data-testid="perf-monitor-hud"]')?.textContent?.includes("/api/v1/atlas/browse"),
      "PerfMonitorOverlay recovers job-service telemetry once cooldown expires",
    );
  } finally {
    Date.now = realDateNow;
  }
});

test("visible HUD uses one sampling clock for API bursts and drag moves avoid telemetry renders", async t => {
  const perf = installPerfMonitor();
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  let frame: FrameRequestCallback | undefined;
  t.mock.method(globalThis, "requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 100; });
  let commits = 0, renderMs = 0;
  await act(async () => {
    root!.render(<UiPreferencesProvider><React.Profiler id="hud" onRender={(_id, _phase, duration) => {
      commits++; renderMs += duration;
    }}><PerfMonitorOverlay /></React.Profiler></UiPreferencesProvider>);
    perf.open();
  });
  const hud = dom.document.querySelector<HTMLElement>('[data-testid="perf-monitor-hud"]')!;
  const header = hud.querySelector("header")!;
  const reads = t.mock.method(performance, "getEntriesByType");
  await act(async () => { hud.querySelector<HTMLButtonElement>('button[aria-label="立即刷新后端遥测"]')!.click(); });
  const refreshReads = reads.mock.calls.filter(call => call.arguments[0] === "navigation").length;
  commits = 0; renderMs = 0;
  const point = (name: string, position: number) => header.dispatchEvent(new dom.PointerEvent(name, {
    bubbles: true, button: 0, pointerId: 7, clientX: position, clientY: position,
  }));
  await act(async () => { point("pointerdown", 10); });
  for (let i = 1; i <= 20; i++) await act(async () => { point("pointermove", 10 + i); });
  await act(async () => { point("pointerup", 30); });
  const dragCommits = commits, dragMs = renderMs;
  const before = performance.now();
  let publishes = 0;
  const unsubscribe = perf.subscribe(() => { publishes++; });
  try {
    for (let i = 1; i <= 3; i++) {
      perf.recordApiMetric({ timestamp: "2026-01-01T00:00:00.000Z", method: "GET", url: "/api/fixture", path: "/api/fixture", status: 200,
        ok: true, durationMs: 16, transferBytes: null, contentEncoding: null, serverTiming: [] });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 520)); });
      await act(async () => { frame!(before + 1_010 * i); });
    }
  } finally { unsubscribe(); }
  t.diagnostic("20 drag moves: " + dragCommits + " HUD commits (" + dragMs.toFixed(1) + " ms); 3 sampling frames with API calls: " + publishes + " notifications; backend refresh frontend snapshots: " + refreshReads);
  assert.equal(hud.style.translate, "20px 36px");
  assert.equal(dragCommits, 0, "dragging should reposition the existing HUD without rerendering telemetry");
  assert.equal(refreshReads, 0, "backend-only updates reuse the last frontend sample");
  assert.equal(publishes, 3, "new calls are read on the next active frame-sampling tick");
  await act(async () => { perf.close(); });
  await act(async () => { perf.open(); });
  const reopened = dom.document.querySelector<HTMLElement>('[data-testid="perf-monitor-hud"]')!;
  assert.equal(reopened.style.translate, "20px 36px", "reopening the panel keeps its last position");
  await act(async () => { reopened.querySelector("header")!.dispatchEvent(new dom.MouseEvent("dblclick", { bubbles: true })); });
  assert.equal(reopened.style.translate, "", "double-click restores the default position");
  await act(async () => { perf.close(); });
});

test("rolling HUD metrics update existing display slots and retain the same network request row", async t => {
  const perf = installPerfMonitor();
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  let frame: FrameRequestCallback | undefined;
  t.mock.method(globalThis, "requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 100; });
  const start = performance.now();
  function recordRequest(number: number) {
    const path = `/api/v1/agent/fixture-${number}`;
    perf.recordApiMetric({
      timestamp: new Date().toISOString(), method: "GET", url: path, path, status: 200,
      ok: true, durationMs: 16, transferBytes: null, contentEncoding: null, serverTiming: [],
    });
  }
  assert.ok(emitLongTasks);
  emitLongTasks(Array.from({ length: 6 }, (_, index) => ({ startTime: start + index, duration: 51 + index })));
  for (let i = 0; i < 8; i++) recordRequest(i);
  await act(async () => {
    root!.render(<UiPreferencesProvider><PerfMonitorOverlay /></UiPreferencesProvider>);
    perf.open();
  });
  const pills = () => [...host.querySelectorAll(".bm-perf-lt-pill")];
  const before = pills();
  assert.equal(before.length, 6);
  const oldSql = host.querySelector(".bm-perf-sql-item");
  assert.ok(oldSql);
  const request = host.querySelector('td[title="/api/v1/agent/fixture-6"]')!;
  request.tabIndex = 0;
  request.focus();
  let publishes = 0;
  const unsubscribe = perf.subscribe(() => { publishes++; });
  try {
    emitLongTasks([{ startTime: start + 1_000, duration: 73 }]);
    recordRequest(8);
    assert.equal(publishes, 0, "observed long tasks wait for the next sampling tick");
    await act(async () => { frame!(start + 1_020); });
    assert.equal(publishes, 1);
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="立即刷新后端遥测"]')!.click(); });
    const after = pills();
    const reused = before.filter((node, slot) => node === after[slot]).length;
    const sqlReused = host.querySelector(".bm-perf-sql-item") === oldSql;
    t.diagnostic(`Rolling HUD: ${reused}/6 long-task slots reused, slow query slot reused: ${sqlReused}`);
    assert.equal(reused, 6, "a new long task changes the text of the six most recent slots in place");
    assert.equal(sqlReused, true, "backend polling updates the slow query slot in place");
    assert.match(oldSql.textContent, /25\.5ms/);
    assert.match(after[0]!.textContent, /73ms/);
    assert.match(after[1]!.textContent, /56ms/);
    assert.equal(host.querySelector('td[title="/api/v1/agent/fixture-6"]') === request, true);
    assert.equal(dom.document.activeElement, request, "a shifted request keeps its own focus");
    assert.equal(host.querySelector('td[title="/api/v1/agent/fixture-0"]'), null, "the oldest request leaves the waterfall");
    assert.equal(perf.getSnapshot().longTasks.session?.count, 7, "the HUD continues to count every observed long task");
  } finally {
    unsubscribe();
    await act(async () => { perf.close(); });
  }
});

test("export includes telemetry recorded after the most recent HUD publication", async t => {
  const perf = installPerfMonitor();
  t.mock.method(globalThis, "requestAnimationFrame", () => 100);
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root!.render(<UiPreferencesProvider><PerfMonitorOverlay /></UiPreferencesProvider>);
    perf.open();
  });
  const path = "/api/v1/agent/between-samples";
  perf.recordApiMetric({
    timestamp: new Date().toISOString(), method: "GET", url: path, path, status: 200, ok: true,
    durationMs: 21, transferBytes: null, contentEncoding: null, serverTiming: [],
  });
  assert.equal(host.textContent.includes(path), false, "the periodic display has not published the new request");
  const downloads: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (value: Blob) => {
    downloads.push(value);
    return "blob:synthetic-hud-export";
  });
  t.mock.method(dom.HTMLAnchorElement.prototype, "click", () => {});
  await act(async () => { host.querySelector<HTMLButtonElement>('button[title*="JSON"]')!.click(); });
  assert.equal(downloads.length, 1);
  const exported = JSON.parse(await downloads[0]!.text());
  assert.equal(exported.frontend.api.totalCalls, 1);
  assert.equal(exported.frontend.api.recent[0].path, path);
  await act(async () => { perf.close(); });
});
