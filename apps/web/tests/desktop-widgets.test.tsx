import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Window } from "happy-dom";
import type { FactBase } from "@better-me/core";

type MockStatusSnapshot = {
  groups: Array<{
    id: "proxy" | "engines" | "models";
    label: string;
    items: Array<{
      id: string;
      label: string;
      health: "ok" | "warn" | "down" | "unknown";
      detail: string;
      standby?: boolean;
    }>;
  }>;
  loading: boolean;
  totals: { input: number; output: number; calls: number };
  usage?: {
    models: Array<{
      label: string;
      calls: number;
      failures: number;
      metered: boolean;
      inputTokens: number;
      outputTokens: number;
      lastAt: string;
    }>;
  } | null;
  costSummary: {
    allLocalFree: boolean;
    totalEstimatedUsd: number | null;
  };
};

let currentMockStatus: MockStatusSnapshot = {
  groups: [
    { id: "proxy", label: "代理", items: [{ id: "proxy", label: "网络代理", health: "ok", detail: "直接连接" }] },
    {
      id: "engines",
      label: "引擎",
      items: [
        { id: "host", label: "Agent 服务", health: "ok", detail: "在线" },
        { id: "jobs", label: "岗位服务", health: "down", detail: "不可达" },
      ],
    },
    {
      id: "models",
      label: "模型",
      items: [{ id: "models", label: "模型通道", health: "unknown", standby: true, detail: "今日尚未调用" }],
    },
  ],
  loading: false,
  totals: { input: 0, output: 0, calls: 0 },
  usage: { models: [] },
  costSummary: { allLocalFree: false, totalEstimatedUsd: null },
};

(globalThis as Record<string, unknown>).__widgetMockStatus = () => currentMockStatus;

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    if (url.endsWith("/src/lib/use-system-status.ts")) {
      return {
        format: "module",
        source: "export const useSystemStatus = () => globalThis.__widgetMockStatus();",
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const dom = new Window({ url: "http://widgets-fixture.invalid", width: 1440, height: 900 });
const React = await import("react");
const fetchCalls: string[] = [];

const globals: Record<string, unknown> = {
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
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent,
  KeyboardEvent: dom.KeyboardEvent,
  ResizeObserver: dom.ResizeObserver,
  MutationObserver: dom.MutationObserver,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
  fetch: async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    fetchCalls.push(url);
    if (url.startsWith("https://api.open-meteo.com/v1/forecast")) {
      return Response.json({
        current: {
          temperature_2m: 22.6,
          relative_humidity_2m: 58,
          weather_code: 61,
        },
        daily: {
          temperature_2m_max: [25.2],
          temperature_2m_min: [17.8],
        },
      });
    }
    return Response.json({});
  },
};

const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries(globals)) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { BetterMeAgentProvider } = await import("../src/lib/betterme-agent/react");
const { createMemoryAgentRepository } = await import("../src/lib/betterme-agent/storage");
const { AgentSidebarProvider } = await import("../src/components/AgentSidebar");
const { computeDesktopResumeTelemetry } = await import("../src/lib/desktop-live-telemetry");
const {
  DesktopWidgetLayer,
  MERGE_DISTANCE_PX,
  NEIGHBOR_GAP_PX,
  SNAP_THRESHOLD_PX,
  WEATHER_CITIES,
  WIDGET_HEIGHT,
  WIDGET_STORAGE_KEY,
  WIDGET_WIDTH,
  canFetchLiveWeather,
  computeWidgetSnapAndGuides,
  computeWidgetStageBounds,
  mapWmoWeatherCode,
} = await import("../src/components/desktop/DesktopWidgetLayer");
const { OPEN_STATUS_EVENT } = await import("../src/components/desktop/DynamicIsland");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(fn: () => void = () => {}) {
  await act(async () => {
    fn();
    await nextTurn();
    await nextTurn();
  });
}

afterEach(async () => {
  if (root) await flush(() => root!.unmount());
  root = undefined;
  await dom.happyDOM.cancelAsync();
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
  dom.sessionStorage.clear();
  dom.happyDOM.setURL("http://widgets-fixture.invalid");
  fetchCalls.length = 0;
});

after(async () => {
  hooks.deregister();
  await dom.happyDOM.cancelAsync();
  dom.happyDOM.abort();
  Reflect.deleteProperty(globalThis, "__widgetMockStatus");
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("AgentSidebar header buttons keep symmetrical 16px icons and CSS avoids specificity squish", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);
  await flush(() =>
    root!.render(
      <UiPreferencesProvider>
        <BetterMeAgentProvider workspaceKey="header-icon-check" repository={createMemoryAgentRepository()}>
          <AgentSidebarProvider>
            <div>workspace</div>
          </AgentSidebarProvider>
        </BetterMeAgentProvider>
      </UiPreferencesProvider>,
    ),
  );

  const launcher = dom.document.querySelector<HTMLButtonElement>(".agent-sidebar-launcher");
  assert.ok(launcher);
  await flush(() => launcher.click());

  const helpBtn = dom.document.querySelector<HTMLButtonElement>(
    ".agent-sidebar-header-actions .agent-help-launcher",
  );
  const collapseBtn = dom.document.querySelector<HTMLButtonElement>(
    ".agent-sidebar-header-actions .agent-sidebar-collapse-btn",
  );
  assert.ok(helpBtn);
  assert.ok(collapseBtn);

  const helpSvg = helpBtn.querySelector("svg");
  const collapseSvg = collapseBtn.querySelector("svg");
  assert.equal(helpSvg?.getAttribute("width"), "16");
  assert.equal(collapseSvg?.getAttribute("width"), "16");
  assert.equal(helpSvg?.getAttribute("stroke-width"), "1.9");
  assert.equal(collapseSvg?.getAttribute("stroke-width"), "1.9");

  const sidebarCss = readFileSync(
    new URL("../src/components/agent-sidebar.css", import.meta.url),
    "utf8",
  );
  const helpCss = readFileSync(
    new URL("../src/components/agent-help-home.css", import.meta.url),
    "utf8",
  );
  const widgetCss = readFileSync(
    new URL("../src/components/desktop/desktop-widgets.css", import.meta.url),
    "utf8",
  );

  assert.doesNotMatch(helpCss, /\.agent-help-launcher\{[^}]*width:\s*36px/);
  assert.match(
    sidebarCss,
    /\.agent-sidebar \.agent-sidebar-header-actions>button[^{]*\{[^}]*width:30px;height:30px;min-width:30px;min-height:30px;padding:0;border-radius:8px/,
  );
  assert.match(sidebarCss, /\.agent-sidebar \.agent-sidebar-header-actions>button svg\{width:16px;height:16px/);
  assert.match(sidebarCss, /inset:0 5\.5px/);
  assert.doesNotMatch(sidebarCss, /transition:\s*all\b/);
  assert.doesNotMatch(helpCss, /transition:\s*all\b/);
  assert.doesNotMatch(widgetCss, /transition:\s*all\b/);
});

test("computeDesktopResumeTelemetry matches ContinuityHomeWorkspace readiness formula with zero fake metrics", () => {
  const sampleFacts: FactBase = {
    schemaVersion: 1,
    updatedAt: "2026-11-28T10:00:00.000Z",
    profile: {
      displayName: { zh: "林知行", en: "Zhixing Lin" },
      links: [],
      traits: [],
      targetRoles: [{ zh: "AI 平台工程师", en: "AI Platform Engineer" }],
      constraints: [],
    },
    experiences: [
      {
        id: "exp-1",
        type: "work",
        org: { zh: "星海智能", en: "StarSea AI" },
        title: { zh: "高级后端工程师", en: "Senior Backend Engineer" },
        start: "2024-03",
        end: null,
        techStack: ["TypeScript", "Node.js"],
        claims: [
          { id: "c1", kind: "action", text: { zh: "构建任务编排内核", en: "Built task kernel" }, tags: [] },
          { id: "c2", kind: "metric", text: { zh: "降低延迟", en: "Reduced latency" }, tags: [] },
          { id: "c3", kind: "action", text: { zh: "完善监控链路", en: "Improved telemetry" }, tags: [] },
          { id: "c4", kind: "action", text: { zh: "隔离多租户存储", en: "Isolated storage" }, tags: [] },
        ],
      },
    ],
  };

  const result = computeDesktopResumeTelemetry({
    factBase: sampleFacts,
    activeResume: { name: "Default" },
    resumeCount: 2,
    issueCount: 1,
    opportunityCount: 3,
    interviewCount: 1,
    pendingCount: 4,
    totalTasksCount: 7,
    trainingCount: 2,
    configuredProvider: "Anthropic",
    configuredModel: "claude-sonnet-4",
    activeResumeTab: "content",
  });

  // verifiedRatio = round(((4 - 1) / 4) * 100) = 75
  // readinessScore = round(75 * 0.55 + 25 + 10 + 10) = round(41.25 + 45) = 86
  assert.equal(result.displayName, "林知行");
  assert.equal(result.resumeName, "我的简历");
  assert.equal(result.targetRole, "AI 平台工程师");
  assert.equal(result.topCompany, "星海智能");
  assert.equal(result.topExperienceTitle, "高级后端工程师");
  assert.equal(result.verifiedRatio, 75);
  assert.equal(result.readinessScore, 86);
  assert.equal(result.pendingCount, 4);
  assert.equal(result.configuredProvider, "Anthropic");
});

test("DesktopWidgetLayer eliminates all fabricated strings, guards .invalid weather, and renders live telemetry", async () => {
  assert.equal(WEATHER_CITIES.length, 4);
  assert.equal(canFetchLiveWeather(), false, ".invalid test host must never fire external weather requests");
  assert.deepEqual(mapWmoWeatherCode(0), { zh: "晴", en: "Sunny", kind: "sunny" });
  assert.deepEqual(mapWmoWeatherCode(3), { zh: "阴", en: "Overcast", kind: "cloudy" });
  assert.deepEqual(mapWmoWeatherCode(95), { zh: "雷阵雨", en: "Thunderstorm", kind: "rainy" });

  // Unstack all 5 cards via persisted state so every card renders simultaneously
  dom.localStorage.setItem(
    "betterme.desktop.widgets.v1",
    JSON.stringify({
      cityIndex: 0,
      stacks: [
        { id: "s1", right: 16, top: 14, cards: ["focus-pulse"], activeIndex: 0 },
        { id: "s2", right: 16, top: 174, cards: ["weather"], activeIndex: 0 },
        { id: "s3", right: 16, top: 334, cards: ["ai-quota-3in1"], activeIndex: 0 },
        { id: "s4", right: 286, top: 14, cards: ["ai-providers-7"], activeIndex: 0 },
      ],
    }),
  );

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  let statusOpened = 0;
  const onOpenStatus = () => {
    statusOpened += 1;
  };
  dom.addEventListener(OPEN_STATUS_EVENT, onOpenStatus);

  try {
    await flush(() =>
      root!.render(
        <UiPreferencesProvider>
          <DesktopWidgetLayer open={true} onNavigate={() => {}} />
        </UiPreferencesProvider>,
      ),
    );

    const text = dom.document.body.textContent ?? "";
    assert.equal(fetchCalls.length, 0, "no external Open-Meteo fetch on .invalid host");

    // Zero hardcoded fake values anywhere
    for (const forbidden of ["WorkBuddy", "余 88%", "$21.40", "余 95%", "92%", "湿度 70%"]) {
      assert.equal(text.includes(forbidden), false, `must not contain fake value: ${forbidden}`);
    }

    // Honest fallbacks when telemetry omitted & zero tokens called
    assert.match(text, /--/);
    assert.match(text, /0 项/);
    assert.match(text, /待续接队列/);
    assert.match(text, /--°/);
    assert.match(text, /开启实时天气/);
    assert.match(text, /离线城市卡片 · 默认不联网/);
    assert.match(text, /2\/3 服务在线/);
    assert.match(text, /0 次 · 0 tok/);
    assert.match(text, /\$0\.00/);
    assert.match(text, /2\/3 在线/);
    assert.match(text, /实时监测 · 2\/3 项在线 · 滚轮翻页/);

    // Matrix tone mapping reflects real health (ok, down)
    const tones = [...dom.document.querySelectorAll(".os-widget-matrix-pill > i")].map((el) =>
      el.getAttribute("data-tone"),
    );
    assert.deepEqual(tones, ["ok", "down", "ok"]);

    // Clicking AI quota rows opens Dynamic Island
    const aiRows = dom.document.querySelector<HTMLElement>(".os-widget-ai-rows");
    assert.ok(aiRows);
    await flush(() => aiRows.click());
    assert.equal(statusOpened, 1);

    // Now test populated real telemetry + live Open-Meteo fetch + sessionStorage cache on localhost
    currentMockStatus = {
      groups: [
        { id: "proxy", label: "代理", items: [{ id: "proxy", label: "网络代理", health: "ok", detail: "直连" }] },
        {
          id: "engines",
          label: "引擎",
          items: [
            { id: "host", label: "Agent 服务", health: "ok", detail: "在线" },
            { id: "jobs", label: "岗位服务", health: "warn", detail: "部分就绪" },
            { id: "runtime:claude", label: "Claude Code", health: "ok", detail: "可用" },
            { id: "runtime:codex", label: "Codex", health: "down", detail: "异常" },
            { id: "vork", label: "渲染 · Metal", health: "ok", detail: "可用" },
          ],
        },
        {
          id: "models",
          label: "模型",
          items: [{ id: "model:claude-sonnet-4", label: "claude-sonnet-4", health: "ok", detail: "正常" }],
        },
      ],
      loading: false,
      totals: { input: 12_000, output: 3_000, calls: 4 },
      usage: {
        models: [
          {
            label: "claude-sonnet-4",
            calls: 4,
            failures: 0,
            metered: true,
            inputTokens: 12_000,
            outputTokens: 3_000,
            lastAt: "2026-11-28T10:00:00.000Z",
          },
        ],
      },
      costSummary: { allLocalFree: false, totalEstimatedUsd: 0.081 },
    };

    dom.happyDOM.setURL("http://localhost:5173/");
    assert.equal(canFetchLiveWeather(), false, "live weather stays off on localhost until explicit opt-in");

    const liveTelemetry = {
      displayName: "林知行",
      resumeName: "我的简历",
      resumeCount: 1,
      targetRole: "全栈工程师",
      topCompany: "星海",
      topExperienceTitle: "工程师",
      experienceCount: 2,
      factBulletCount: 6,
      issueCount: 0,
      verifiedRatio: 100,
      readinessScore: 90,
      opportunityCount: 2,
      interviewCount: 1,
      pendingCount: 5,
      totalTasksCount: 3,
    };

    await flush(() =>
      root!.render(
        <UiPreferencesProvider>
          <DesktopWidgetLayer open={true} telemetry={liveTelemetry} onNavigate={() => {}} />
        </UiPreferencesProvider>,
      ),
    );

    const enableWeatherBtn = dom.document.querySelector<HTMLButtonElement>(
      '[aria-label="开启实时天气"]',
    );
    assert.ok(enableWeatherBtn);
    await flush(() => enableWeatherBtn.click());
    await flush();
    assert.equal(canFetchLiveWeather(), true);

    const updatedText = dom.document.body.textContent ?? "";
    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0]!, /latitude=31\.2304&longitude=121\.4737/);
    assert.ok(dom.sessionStorage.getItem("betterme.weather.v1:shanghai"));
    assert.match(updatedText, /90%/);
    assert.match(updatedText, /5 项/);
    assert.match(updatedText, /23°/);
    assert.match(updatedText, /小雨/);
    assert.match(updatedText, /高\/低 25° \/ 18° · 湿度 58%/);
    assert.match(updatedText, /今日 15k tok/);
    assert.match(updatedText, /claude-sonnet-4/);
    assert.match(updatedText, /15k tok · 4 次/);
    assert.match(updatedText, /1\/2 可用/);
    assert.match(updatedText, /实时监测 · 5\/7 项在线 · 滚轮翻页/);

    // Unmetered CLI calls (totalTokens === 0 && totalCalls > 0) must never display "$0.00" when not local-free
    currentMockStatus = {
      ...currentMockStatus,
      totals: { input: 0, output: 0, calls: 2 },
      usage: {
        models: [
          {
            label: "Codex CLI",
            calls: 2,
            failures: 0,
            metered: false,
            inputTokens: 0,
            outputTokens: 0,
            lastAt: "2026-11-28T10:05:00.000Z",
          },
        ],
      },
      costSummary: { allLocalFree: false, totalEstimatedUsd: null },
    };
    await flush(() =>
      root!.render(
        <UiPreferencesProvider>
          <DesktopWidgetLayer open={true} telemetry={liveTelemetry} onNavigate={() => {}} />
        </UiPreferencesProvider>,
      ),
    );
    const unmeteredText = dom.document.body.textContent ?? "";
    assert.match(unmeteredText, /未上报 \(2 次\)/);
    assert.equal(unmeteredText.includes("$0.00"), false);
  } finally {
    dom.removeEventListener(OPEN_STATUS_EVENT, onOpenStatus);
  }
});

function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: {
    clientX: number;
    clientY: number;
    pointerId?: number;
    button?: number;
    altKey?: boolean;
  },
) {
  const EvtCtor = dom.PointerEvent ?? dom.MouseEvent;
  const event = new EvtCtor(type, {
    bubbles: true,
    cancelable: true,
    button: init.button ?? 0,
    clientX: init.clientX,
    clientY: init.clientY,
    altKey: init.altKey ?? false,
    ...(dom.PointerEvent ? { pointerId: init.pointerId ?? 1 } : {}),
  });
  target.dispatchEvent(event);
}

test("computeWidgetSnapAndGuides and computeWidgetStageBounds handle edge, center, 14px gap, altKey, merge-skip, and Dock clearance", () => {
  assert.equal(MERGE_DISTANCE_PX, 42);
  assert.equal(SNAP_THRESHOLD_PX, 8);
  assert.equal(NEIGHBOR_GAP_PX, 14);

  const stageBounds = computeWidgetStageBounds(1440, 868);
  assert.deepEqual(stageBounds, {
    minRight: 12,
    maxRight: 1440 - WIDGET_WIDTH - 12,
    minTop: 10,
    maxTop: 868 - WIDGET_HEIGHT - 86,
  });

  const siblings = [
    { id: "anchor", right: 100, top: 80 },
    { id: "wide-sib", right: 520, top: 320, width: 300, height: 200 },
  ];

  // 1. Right + Top edge magnetic snap within 8px emits x and y guides
  const edgeSnap = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 105,
    rawTop: 76,
    siblings,
    bounds: stageBounds,
  });
  assert.equal(edgeSnap.right, 100);
  assert.equal(edgeSnap.top, 80);
  assert.equal(edgeSnap.snappedX, true);
  assert.equal(edgeSnap.snappedY, true);
  assert.deepEqual(
    edgeSnap.guides.map((g) => ({ axis: g.axis, pos: g.pos })),
    [
      { axis: "x", pos: 100 },
      { axis: "y", pos: 80 },
    ],
  );

  // 2. CenterX + CenterY alignment against custom-dimension sibling
  // wide-sib centerX = 520 + 150 = 670 -> dragged targetRight = 670 - 128 = 542
  // wide-sib centerY = 320 + 100 = 420 -> dragged targetTop = 420 - 74 = 346
  const centerSnap = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 546,
    rawTop: 342,
    siblings,
    bounds: stageBounds,
  });
  assert.equal(centerSnap.right, 542);
  assert.equal(centerSnap.top, 346);
  assert.deepEqual(
    centerSnap.guides.map((g) => ({ axis: g.axis, pos: g.pos })),
    [
      { axis: "x", pos: 670 },
      { axis: "y", pos: 420 },
    ],
  );

  // 3. Left + Bottom edge alignment against custom-dimension sibling
  // wide-sib leftEdge = 520 + 300 = 820 -> dragged targetRight = 820 - 256 = 564
  // wide-sib bottomEdge = 320 + 200 = 520 -> dragged targetTop = 520 - 148 = 372
  const farEdgeSnap = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 568,
    rawTop: 376,
    siblings,
    bounds: stageBounds,
  });
  assert.equal(farEdgeSnap.right, 564);
  assert.equal(farEdgeSnap.top, 372);
  assert.deepEqual(
    farEdgeSnap.guides.map((g) => ({ axis: g.axis, pos: g.pos })),
    [
      { axis: "x", pos: 820 },
      { axis: "y", pos: 520 },
    ],
  );

  // 4. Tidy 14px neighbor gap snapping (vertical below + horizontal left column)
  // Below anchor: 80 + 148 + 14 = 242; Left of anchor: 100 + 256 + 14 = 370
  const gapSnap = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 366,
    rawTop: 246,
    siblings,
    bounds: stageBounds,
  });
  assert.equal(gapSnap.right, 370);
  assert.equal(gapSnap.top, 242);
  assert.equal(gapSnap.guides.length, 2);

  // 5. Alt key bypasses snapping for raw pixel placement
  const rawAlt = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 105,
    rawTop: 76,
    siblings,
    bounds: stageBounds,
    altKey: true,
  });
  assert.equal(rawAlt.right, 105);
  assert.equal(rawAlt.top, 76);
  assert.equal(rawAlt.guides.length, 0);

  // 6. Merge zone skips guide snapping
  const mergingRes = computeWidgetSnapAndGuides({
    stackId: "dragged",
    rawRight: 103,
    rawTop: 82,
    siblings,
    bounds: stageBounds,
    isMerging: true,
  });
  assert.equal(mergingRes.right, 103);
  assert.equal(mergingRes.top, 82);
  assert.equal(mergingRes.guides.length, 0);
});

test("whole-card drag from AI quota rows and matrix pills uses GPU transform, zero move-frame storage churn, and suppresses trailing click while preserving plain click", async () => {
  dom.localStorage.setItem(
    WIDGET_STORAGE_KEY,
    JSON.stringify({
      cityIndex: 0,
      stacks: [
        { id: "s-clock", right: 16, top: 14, cards: ["clock"], activeIndex: 0, zOrder: 1 },
        { id: "s-quota", right: 16, top: 190, cards: ["ai-quota-3in1"], activeIndex: 0, zOrder: 2 },
        { id: "s-matrix", right: 16, top: 366, cards: ["ai-providers-7"], activeIndex: 0, zOrder: 3 },
      ],
    }),
  );

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  let statusOpened = 0;
  const onOpenStatus = () => {
    statusOpened += 1;
  };
  dom.addEventListener(OPEN_STATUS_EVENT, onOpenStatus);

  const prevGlobalStorage = globalThis.localStorage;
  let widgetStorageWrites = 0;
  const spiedStorage = new Proxy(dom.localStorage, {
    get(target, prop) {
      if (prop === "setItem") {
        return (key: string, value: string) => {
          if (key === WIDGET_STORAGE_KEY) widgetStorageWrites += 1;
          return target.setItem(key, value);
        };
      }
      const val = Reflect.get(target, prop, target);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: spiedStorage,
  });

  try {
    await flush(() =>
      root!.render(
        <UiPreferencesProvider>
          <DesktopWidgetLayer open={true} onNavigate={() => {}} />
        </UiPreferencesProvider>,
      ),
    );

    const layer = dom.document.querySelector<HTMLElement>(".os-desktop-widgets");
    assert.ok(layer);
    layer.getBoundingClientRect = () =>
      ({
        width: 1440,
        height: 868,
        top: 0,
        left: 0,
        right: 1440,
        bottom: 868,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    widgetStorageWrites = 0;

    // 1. Grab directly on .os-widget-ai-rows (center of AI 额度管家) and drag across desktop
    const aiRows = dom.document.querySelector<HTMLElement>(".os-widget-ai-rows");
    const quotaStack = dom.document.querySelector<HTMLElement>('[data-stack-id="s-quota"]');
    assert.ok(aiRows);
    assert.ok(quotaStack);

    await flush(() => {
      dispatchPointer(aiRows, "pointerdown", { clientX: 1200, clientY: 240, pointerId: 7 });
      // Sub-threshold 4px jitter should not promote drag yet
      dispatchPointer(aiRows, "pointermove", { clientX: 1197, clientY: 242, pointerId: 7 });
    });
    assert.equal(layer.getAttribute("data-dragging-active"), null);
    assert.equal(widgetStorageWrites, 0);

    // Move across desktop to align top=14 with s-clock (rawTop = 190 - 174 = 16 -> snaps to 14!)
    // dx = -500 -> rawRight = 16 - (-500) = 516
    await flush(() => {
      dispatchPointer(aiRows, "pointermove", { clientX: 900, clientY: 160, pointerId: 7 });
      dispatchPointer(aiRows, "pointermove", { clientX: 700, clientY: 66, pointerId: 7 });
    });

    assert.equal(layer.getAttribute("data-dragging-active"), "true");
    assert.equal(quotaStack.getAttribute("data-dragging"), "true");
    assert.match(quotaStack.style.transform, /translate3d\(-500px,\s*-176px,\s*0(?:px)?\)\s*scale\(1\.028\)/);
    // Snapped to s-clock's top=14 -> horizontal alignment hairline rendered!
    const activeGuides = dom.document.querySelectorAll(".os-widget-guide-line");
    assert.equal(activeGuides.length, 1);
    assert.equal(activeGuides[0]?.getAttribute("data-axis"), "y");
    assert.equal(activeGuides[0]?.getAttribute("data-pos"), "14");
    assert.equal(widgetStorageWrites, 0, "zero localStorage writes during live pointermove frames");

    // Release drag + simulate browser's trailing click on aiRows
    await flush(() => {
      dispatchPointer(aiRows, "pointerup", { clientX: 700, clientY: 66, pointerId: 7 });
      aiRows.click();
    });

    assert.equal(statusOpened, 0, "trailing click after dragging AI quota rows must be suppressed");
    assert.equal(widgetStorageWrites, 1, "localStorage written once on pointerup drop");
    assert.equal(layer.getAttribute("data-dragging-active"), null);
    assert.equal(dom.document.querySelectorAll(".os-widget-guide-line").length, 0);
    assert.equal(quotaStack.style.right, "516px");
    assert.equal(quotaStack.style.top, "14px");
    assert.equal(quotaStack.style.transform, "");

    // Plain click (<= 6px movement) on aiRows still opens Dynamic Island!
    await flush(() => {
      dispatchPointer(aiRows, "pointerdown", { clientX: 700, clientY: 66, pointerId: 8 });
      dispatchPointer(aiRows, "pointermove", { clientX: 702, clientY: 68, pointerId: 8 });
      dispatchPointer(aiRows, "pointerup", { clientX: 702, clientY: 68, pointerId: 8 });
      aiRows.click();
    });
    assert.equal(statusOpened, 1, "plain click on AI quota rows opens Dynamic Island");

    // 2. Grab directly on .os-widget-matrix-pill button inside AI 通道矩阵 and drag freely!
    const matrixPill = dom.document.querySelector<HTMLButtonElement>(".os-widget-matrix-pill");
    const matrixStack = dom.document.querySelector<HTMLElement>('[data-stack-id="s-matrix"]');
    assert.ok(matrixPill);
    assert.ok(matrixStack);

    widgetStorageWrites = 0;
    await flush(() => {
      dispatchPointer(matrixPill, "pointerdown", { clientX: 1220, clientY: 410, pointerId: 9 });
      dispatchPointer(matrixPill, "pointermove", {
        clientX: 520,
        clientY: 460,
        pointerId: 9,
        altKey: true,
      });
    });
    assert.equal(widgetStorageWrites, 0);
    assert.equal(matrixStack.getAttribute("data-dragging"), "true");

    await flush(() => {
      dispatchPointer(matrixPill, "pointerup", {
        clientX: 520,
        clientY: 460,
        pointerId: 9,
        altKey: true,
      });
      matrixPill.click();
    });

    assert.equal(statusOpened, 1, "trailing click after dragging matrix pill must be suppressed");
    assert.equal(widgetStorageWrites, 1);
    assert.equal(matrixStack.style.right, "716px");
    assert.equal(matrixStack.style.top, "416px");

    // Plain click on matrixPill opens Dynamic Island
    await flush(() => {
      dispatchPointer(matrixPill, "pointerdown", { clientX: 520, clientY: 460, pointerId: 10 });
      dispatchPointer(matrixPill, "pointerup", { clientX: 520, clientY: 460, pointerId: 10 });
      matrixPill.click();
    });
    assert.equal(statusOpened, 2, "plain click on matrix pill opens Dynamic Island");
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: prevGlobalStorage,
    });
    dom.removeEventListener(OPEN_STATUS_EVENT, onOpenStatus);
  }
});

test("free placement preserves overlapping non-merged drops without grid teleporting, persists zOrder, and clamps on resize", async () => {
  dom.localStorage.setItem(
    WIDGET_STORAGE_KEY,
    JSON.stringify({
      cityIndex: 0,
      stacks: [
        { id: "s1", right: 200, top: 120, cards: ["clock"], activeIndex: 0, zOrder: 1 },
        { id: "s2", right: 600, top: 120, cards: ["weather"], activeIndex: 0, zOrder: 2 },
      ],
    }),
  );

  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider>
        <DesktopWidgetLayer open={true} onNavigate={() => {}} />
      </UiPreferencesProvider>,
    ),
  );

  const layer = dom.document.querySelector<HTMLElement>(".os-desktop-widgets")!;
  layer.getBoundingClientRect = () =>
    ({
      width: 1440,
      height: 868,
      top: 0,
      left: 0,
      right: 1440,
      bottom: 868,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  const s1 = dom.document.querySelector<HTMLElement>('[data-stack-id="s1"]')!;
  // Drop s1 overlapping s2 at (right=540, top=155): center distance = hypot(60, 35) ≈ 69.5px >= 42px!
  // Previously MERGE_DISTANCE_PX=88 swallowed it OR decollideStacks teleported it 160px away!
  await flush(() => {
    dispatchPointer(s1, "pointerdown", { clientX: 1000, clientY: 150, pointerId: 1 });
    dispatchPointer(s1, "pointermove", {
      clientX: 660,
      clientY: 185,
      pointerId: 1,
      altKey: true,
    });
    dispatchPointer(s1, "pointerup", {
      clientX: 660,
      clientY: 185,
      pointerId: 1,
      altKey: true,
    });
  });

  // Both stacks remain separate AND s1 stays right at (540, 155) with top zOrder=2!
  assert.equal(dom.document.querySelectorAll(".os-widget-stack").length, 2);
  assert.equal(s1.style.right, "540px");
  assert.equal(s1.style.top, "155px");
  assert.equal(s1.style.zIndex, "2");

  const saved = JSON.parse(dom.localStorage.getItem(WIDGET_STORAGE_KEY) ?? "{}") as {
    stacks: Array<{ id: string; right: number; top: number; zOrder?: number }>;
  };
  const savedS1 = saved.stacks.find((s) => s.id === "s1");
  assert.deepEqual(savedS1, {
    id: "s1",
    right: 540,
    top: 155,
    cards: ["clock"],
    activeIndex: 0,
    zOrder: 2,
  });

  // Remount from localStorage: overlapping custom coordinates (540, 155) & (600, 120) must be preserved!
  await flush(() => root!.unmount());
  root = createRoot(host as unknown as Element);
  await flush(() =>
    root!.render(
      <UiPreferencesProvider>
        <DesktopWidgetLayer open={true} onNavigate={() => {}} />
      </UiPreferencesProvider>,
    ),
  );

  const remountedS1 = dom.document.querySelector<HTMLElement>('[data-stack-id="s1"]')!;
  const remountedS2 = dom.document.querySelector<HTMLElement>('[data-stack-id="s2"]')!;
  assert.equal(remountedS1.style.right, "540px");
  assert.equal(remountedS1.style.top, "155px");
  assert.equal(remountedS2.style.right, "600px");
  assert.equal(remountedS2.style.top, "120px");

  // Window resize clamps only out-of-bounds s2 (600 > maxRight 532 for 800px width), leaving valid positions untouched
  const remountedLayer = dom.document.querySelector<HTMLElement>(".os-desktop-widgets")!;
  remountedLayer.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 700,
      top: 0,
      left: 0,
      right: 800,
      bottom: 700,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  await flush(() => {
    dom.dispatchEvent(new dom.Event("resize"));
  });

  const expectedMaxRight = 800 - WIDGET_WIDTH - 12; // 532
  assert.equal(remountedS1.style.right, `${expectedMaxRight}px`);
  assert.equal(remountedS1.style.top, "155px");
  assert.equal(remountedS2.style.right, `${expectedMaxRight}px`);
  assert.equal(remountedS2.style.top, "120px");
});

test("deliberate dead-center merge (< 42px), Unstack, Expand all, hover toolbar on every card, and keyboard arrow nudging", async () => {
  let pinToggled = 0;
  const host = dom.document.createElement("div");
  dom.document.body.append(host);
  root = createRoot(host as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider>
        <DesktopWidgetLayer
          open={true}
          pinnedTop={false}
          onTogglePinTop={() => {
            pinToggled += 1;
          }}
          onNavigate={() => {}}
        />
      </UiPreferencesProvider>,
    ),
  );

  const layer = dom.document.querySelector<HTMLElement>(".os-desktop-widgets")!;
  layer.getBoundingClientRect = () =>
    ({
      width: 1440,
      height: 868,
      top: 0,
      left: 0,
      right: 1440,
      bottom: 868,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  // Default has 2 stacks; EVERY stack has hover tools with grip cue, Pin toggle, Reset button, and zero-occlusion placement
  const initialStacks = dom.document.querySelectorAll<HTMLElement>(".os-widget-stack");
  assert.equal(initialStacks.length, 2);
  assert.equal(initialStacks[0]?.getAttribute("data-tools-placement"), "bottom"); // top=14 < 38 flips below
  assert.equal(initialStacks[1]?.getAttribute("data-tools-placement"), "top"); // top=176 >= 38 floats above
  for (const st of initialStacks) {
    assert.ok(st.querySelector(".os-widget-grip-cue"));
    assert.ok(st.querySelector('[aria-label="切换小组件置顶悬浮"]'));
    assert.ok(st.querySelector('[aria-label="重置小组件默认布局"]'));
  }

  // Clicking Pin on the 2nd stack works!
  const secondStackPin = initialStacks[1]!.querySelector<HTMLButtonElement>(
    '[aria-label="切换小组件置顶悬浮"]',
  )!;
  await flush(() => secondStackPin.click());
  assert.equal(pinToggled, 1);

  // Clicking "全部展开" (Expand all) lays out all 5 cards into 5 unobstructed stacks in 2 columns!
  const expandAllBtn = dom.document.querySelector<HTMLButtonElement>(
    '[aria-label="全部展开所有小组件卡片"]',
  );
  assert.ok(expandAllBtn);
  await flush(() => expandAllBtn.click());

  const expandedStacks = [...dom.document.querySelectorAll<HTMLElement>(".os-widget-stack")];
  assert.equal(expandedStacks.length, 5);
  const distinctColumns = new Set(expandedStacks.map((el) => el.style.right));
  assert.equal(distinctColumns.size, 2, "5 cards arranged cleanly across 2 columns");

  // Deliberate dead-center merge (< 42px): drag stack-focus-pulse (16, 176) onto stack-clock (16, 14)
  // dy = -150 -> rawTop = 26 -> center distance = 12px < 42px!
  const focusStack = dom.document.querySelector<HTMLElement>('[data-stack-id="stack-focus-pulse"]')!;
  const clockStack = dom.document.querySelector<HTMLElement>('[data-stack-id="stack-clock"]')!;
  await flush(() => {
    dispatchPointer(focusStack, "pointerdown", { clientX: 1200, clientY: 220, pointerId: 3 });
    dispatchPointer(focusStack, "pointermove", { clientX: 1200, clientY: 70, pointerId: 3 });
  });
  assert.equal(clockStack.getAttribute("data-drop-target"), "true");

  await flush(() => {
    dispatchPointer(focusStack, "pointerup", { clientX: 1200, clientY: 70, pointerId: 3 });
  });
  assert.equal(dom.document.querySelectorAll(".os-widget-stack").length, 4);

  // Unstack ("拆分") splits the merged card back out into 5 individual stacks
  const unstackBtn = clockStack.querySelector<HTMLButtonElement>(
    '[aria-label="拆分当前卡片为独立小组件"]',
  );
  assert.ok(unstackBtn);
  await flush(() => unstackBtn.click());
  assert.equal(dom.document.querySelectorAll(".os-widget-stack").length, 5);

  // Keyboard ArrowLeft (8px) and Shift+ArrowDown (24px) nudging on focused .os-widget-stack
  const weatherStack = dom.document.querySelector<HTMLElement>('[data-stack-id="stack-weather"]')!;
  const initialRight = Number.parseInt(weatherStack.style.right, 10);
  const initialTop = Number.parseInt(weatherStack.style.top, 10);
  assert.equal(weatherStack.getAttribute("tabindex"), "0");

  await flush(() => {
    weatherStack.dispatchEvent(
      new dom.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
    );
    weatherStack.dispatchEvent(
      new dom.KeyboardEvent("keydown", {
        key: "ArrowDown",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.equal(Number.parseInt(weatherStack.style.right, 10), initialRight + 8);
  assert.equal(Number.parseInt(weatherStack.style.top, 10), initialTop + 24);

  // Reset layout button restores default 2-stack configuration
  const resetBtn = weatherStack.querySelector<HTMLButtonElement>(
    '[aria-label="重置小组件默认布局"]',
  )!;
  await flush(() => resetBtn.click());
  assert.equal(dom.document.querySelectorAll(".os-widget-stack").length, 2);

  // Verify CSS contract for dragging elevation and alignment guides
  const widgetCss = readFileSync(
    new URL("../src/components/desktop/desktop-widgets.css", import.meta.url),
    "utf8",
  );
  assert.match(widgetCss, /\.os-desktop-widgets\[data-dragging-active="true"\]\s*\{[^}]*z-index:\s*48/);
  assert.match(widgetCss, /\.os-widget-guide-line\s*\{[^}]*pointer-events:\s*none/);
  assert.match(widgetCss, /\.os-widget-hover-tools\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*5px\)[^}]*pointer-events:\s*none/);
  assert.match(widgetCss, /\.os-widget-hover-tools::before\s*\{/);
  assert.match(widgetCss, /\.os-widget-stack\[data-tools-placement="bottom"\]\s+\.os-widget-hover-tools\s*\{[^}]*top:\s*calc\(100%\s*\+\s*5px\)/);
  assert.doesNotMatch(widgetCss, /transition:\s*all\b/);
});

test("DesktopWidgetLayer scopes widget layout and weather cache by active ownerId on account switch", async () => {
  const { activatePrincipal } = await import("../src/lib/identity");
  const ownerA = {
    id: "11111111-1111-4111-8111-111111111111",
    username: "alpha",
    displayName: "Alpha",
  };
  const ownerB = {
    id: "22222222-2222-4222-8222-222222222222",
    username: "beta",
    displayName: "Beta",
  };

  try {
    activatePrincipal(ownerA);
    const host = dom.document.createElement("div");
    dom.document.body.append(host);
    root = createRoot(host as unknown as Element);
    await flush(() =>
      root!.render(
        <UiPreferencesProvider>
          <DesktopWidgetLayer open={true} onNavigate={() => {}} />
        </UiPreferencesProvider>,
      ),
    );

    const cityBtn = dom.document.querySelector<HTMLButtonElement>('[aria-label="切换城市定位"]');
    assert.ok(cityBtn);
    assert.match(cityBtn.textContent ?? "", /Shanghai/);
    await flush(() => cityBtn.click());
    assert.match(
      dom.document.querySelector('[aria-label="切换城市定位"]')?.textContent ?? "",
      /Beijing/,
    );
    assert.ok(
      dom.localStorage.getItem(`betterme.owner.v1:${ownerA.id}:${WIDGET_STORAGE_KEY}`),
      "ownerA widget layout is scoped under ownerA namespace",
    );
    assert.equal(
      dom.localStorage.getItem(`betterme.owner.v1:${ownerB.id}:${WIDGET_STORAGE_KEY}`),
      null,
    );

    await flush(() => activatePrincipal(ownerB));
    assert.match(
      dom.document.querySelector('[aria-label="切换城市定位"]')?.textContent ?? "",
      /Shanghai/,
      "switching to ownerB resets widget city to ownerB's clean default without leaking ownerA's city",
    );
  } finally {
    await flush(() => activatePrincipal(undefined));
  }
});
