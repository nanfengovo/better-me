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
let mockDevJobIndexCalls = 0;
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
        ],
        sqliteSlowQueries: [{ label: "checkpoints.list", durationMs: 24.5, timestamp: new Date().toISOString() }],
      }),
      { status: 200, headers: { "Content-Type": "application/json", "Server-Timing": "app;dur=0.92" } },
    );
  }
  if (raw.includes("/__better-me/dev/local-job-index")) {
    mockDevJobIndexCalls += 1;
    return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "Content-Type": "application/json" } });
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
  window.__BETTERME_PERF__?.close();
  window.__BETTERME_PERF__?.reset();
  resetPerfRemediationForTests();
  dom.localStorage.clear();
  mockAgentPerfCalls = 0;
  mockDevJobIndexCalls = 0;
  await act(async () => {
    root?.unmount();
    root = undefined;
  });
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
  await window.fetch("http://localhost:5173/api/v1/jobs/perf");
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
  } finally {
    if (previousDescriptor) {
      Object.defineProperty(dom.document, "visibilityState", previousDescriptor);
    } else {
      Reflect.deleteProperty(dom.document, "visibilityState");
    }
  }
});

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
