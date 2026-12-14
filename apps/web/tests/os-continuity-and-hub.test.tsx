import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, afterEach } from "node:test";
import { Window } from "happy-dom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInitialDocument } from "@better-me/storage";
import { scanFactBase } from "@better-me/core";

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    return next(url, context);
  },
});

const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { activatePrincipal, privateKey } = await import("../src/lib/identity");
const { defaultLearningClient } = await import("../src/services/learning-client");
const { buildContinuityInbox } = await import("../src/lib/continuity-inbox");
const { emitShellEvent, subscribeShellEvent } = await import("../src/lib/shell-bus");
const { OPPORTUNITY_STORAGE_KEY, addOpportunity, emptyOpportunityLibrary, saveOpportunityLibrary, updateApplication,
  recordInterviewInvitation, recordSubmissionPending, dismissPendingSubmission } = await import("../src/lib/opportunities");
const { ApplicationFollowups } = await import("../src/components/ApplicationFollowups");
const { ContinuityHomeWorkspace } = await import("../src/components/ContinuityHomeWorkspace");
const { sourcesClient } = await import("../src/services/sources-client");
const { KnowledgeHubWorkspace } = await import("../src/components/KnowledgeHubWorkspace");

let dom: Window | undefined;
let root: Root | undefined;

function setupDom(url = "http://localhost:5173/?preview=static") {
  dom = new Window({ url, width: 1280, height: 840 });
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLButtonElement: dom.HTMLButtonElement,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    MouseEvent: dom.MouseEvent,
    PointerEvent: dom.PointerEvent,
    KeyboardEvent: dom.KeyboardEvent,
    Node: dom.Node,
    Element: dom.Element,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    React,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
  }
  if (dom) {
    await dom.happyDOM.close();
    dom = undefined;
  }
});

after(() => {
  hooks.deregister();
});

test("shell-bus delivers typed payloads and unsubscribes cleanly", () => {
  setupDom();
  const received: string[] = [];
  const off = subscribeShellEvent("betterme:open-settings", section => {
    received.push(section);
  });
  emitShellEvent("betterme:open-settings", "sources");
  off();
  emitShellEvent("betterme:open-settings", "mcp");
  assert.deepEqual(received, ["sources"]);
});

test("home ranks all live deadlines chronologically before regular work and skips closed applications", () => {
  const now = new Date(2026, 11, 11, 9);
  const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
  let library = emptyOpportunityLibrary();
  for (const [stage, hours] of [
    ["interview", 3], ["offer", 1], ["preparing", 24], ["applied", -1], ["evaluating", -3],
    ["saved", undefined], ["rejected", -10], ["withdrawn", -8],
  ] as const) {
    const saved = addOpportunity(library, { company: stage, title: "Test role" }, at(-48));
    library = updateApplication(saved.library, saved.job.id, {
      stage, nextActionAt: hours === undefined ? undefined : at(hours),
    }, { submittedConfirmed: true, now: at(-24) });
  }
  const entries = buildContinuityInbox(library.jobs, [], [
    { id: "paused", kind: "resume_tailor", status: "paused", title: "Paused draft", updatedAt: at(0) },
  ], now.toISOString());
  assert.deepEqual(entries.map(row => row.kind === "job" ? [row.job.company, row.followupState] : row.kind), [
    ["evaluating", "overdue"], ["applied", "overdue"], ["offer", "today"], ["interview", "today"],
    "task", ["preparing", "upcoming"], ["saved", undefined],
  ]);
});

test("home and the library open the same invitation, pending outcome and deadline, then refresh on wake and rapid updates", async t => {
  setupDom();
  const midnight = new Date(2026, 11, 12).getTime();
  const at = (seconds: number) => new Date(midnight + seconds * 1000).toISOString();
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: midnight - 500 });
  const company = "合成测试";
  const one = addOpportunity(emptyOpportunityLibrary(), { company, title: "支付", description: "支付治理", applicationDeadlineDate: "2026-12-11" }, at(-3600));
  const two = addOpportunity(one.library, { company, title: "物流", description: "物流平台" }, at(-3500));
  const three = addOpportunity(two.library, { company, title: "架构", description: "架构治理" }, at(-3400));
  const withInvite = recordInterviewInvitation(three.library, two.job.id, { id: "interview-1", round: "技术面", occurredAt: at(-1800),
    scheduledAt: at(10), timeZone: "Asia/Shanghai", channel: "视频", summary: "已收到邀请", closePrevious: false, confirmed: true }, at(-1500));
  const library = saveOpportunityLibrary(recordSubmissionPending(withInvite, three.job.id, { id: "awaiting", channel: "原站" }, at(-600)));
  const doc = createInitialDocument();
  const host = dom!.document.createElement("div");
  dom!.document.body.appendChild(host);
  root = createRoot(host);
  const noop = () => {};
  const handoffs: unknown[] = [];
  const open = (job: { id: string }, target?: unknown) => handoffs.push([job.id, target]);
  await act(async () => {
    root!.render(<UiPreferencesProvider>
      <ContinuityHomeWorkspace active factBase={doc.factBase} activeResume={doc.resumeViews[0]!} resumeCount={1}
        issues={[]} onNavigate={noop} onOpenResumeDiscovery={noop} onOpenJobSearch={noop} onOpenInventory={noop}
        onOpenGrowthWorkshop={noop} onAnalyzeOpportunity={noop} onOpenOpportunity={open} />
      <ApplicationFollowups jobs={library.jobs} onOpen={open} />
    </UiPreferencesProvider>);
  });
  for (const [kind, jobId, target] of [
    ["deadline", one.job.id, { section: "prepare" }],
    ["verify", three.job.id, { section: "delivery", itemId: "awaiting" }],
    ["interview", two.job.id, { section: "interview", itemId: "interview-1" }],
  ] as const) {
    const home = host.querySelector<HTMLButtonElement>(`.continuity-inbox-item[data-action="${kind}"] .continuity-inbox-title-btn`)!;
    const queue = host.querySelector<HTMLButtonElement>(`.application-queue-item[data-action="${kind}"]`)!;
    await act(async () => { home.click(); queue.click(); });
    assert.deepEqual(handoffs.splice(0), [[jobId, target], [jobId, target]]);
  }
  assert.ok(host.querySelector('.application-queue.today [data-action="deadline"]'));
  await act(async () => t.mock.timers.tick(500));
  assert.ok(host.querySelector('.application-queue.overdue [data-action="deadline"]'));
  assert.ok(host.querySelector('.application-queue.today [data-action="interview"]'));
  assert.match(host.querySelector('.continuity-inbox-item[data-action="deadline"]')!.textContent!, /截止日已过/);
  t.mock.timers.setTime(midnight + 12000);
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  assert.match(host.querySelector('.continuity-inbox-item[data-action="interview"]')!.textContent!, /记录面试结果/);
  assert.ok(host.querySelector('.application-queue.overdue [data-action="interview"]'));
  await act(async () => {
    const cleared = saveOpportunityLibrary(dismissPendingSubmission(library, three.job.id, "awaiting", at(12)));
    emitShellEvent("betterme:opportunities-updated");
    saveOpportunityLibrary(updateApplication(cleared, one.job.id, { stage: "withdrawn" }, { now: at(12) }));
    emitShellEvent("betterme:opportunities-updated");
  });
  assert.equal(host.querySelector('.continuity-inbox-item[data-action="verify"]'), null);
  assert.equal(host.querySelector('.continuity-inbox-item[data-action="deadline"]'), null);
});

test("home keeps submitted and Offer deadlines above five retests across midnight, wake and another window's update", async t => {
  setupDom("http://localhost:5173/");
  const midnight = new Date(2026, 11, 12).getTime();
  const at = (seconds: number) => new Date(midnight + seconds * 1000).toISOString();
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: midnight - 15_000 });
  const ownerId = crypto.randomUUID();
  activatePrincipal({ id: ownerId, username: "test", displayName: "Test" });
  t.after(() => activatePrincipal(undefined));
  const requests = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  t.mock.method(defaultLearningClient.training, "list", async () => Array.from({ length: 5 }, (_, i) => ({
    id: crypto.randomUUID(), ownerId, version: "a".repeat(64), origin: "local", stage: "retest", title: `练习 ${i + 1}`,
  })));
  const saved = addOpportunity(emptyOpportunityLibrary(), { company: "远期收藏", title: "Engineer" }, at(-3600));
  const sent = addOpportunity(saved.library, { company: "已投企业", title: "Engineer" }, at(-3600));
  const applied = updateApplication(sent.library, sent.job.id, { stage: "applied", nextActionAt: at(-60) },
    { submittedConfirmed: true, now: at(-120) });
  const offer = addOpportunity(applied, { company: "录用企业", title: "Engineer" }, at(-3600));
  const library = saveOpportunityLibrary(updateApplication(offer.library, offer.job.id,
    { stage: "offer", nextAction: "回复录用通知", nextActionAt: at(30) }, { now: at(-120) }));
  const doc = createInitialDocument();
  const host = dom!.document.createElement("div");
  dom!.document.body.appendChild(host);
  root = createRoot(host);
  let openedJobId = "";
  const noop = () => {};
  await act(async () => {
    root!.render(React.createElement(UiPreferencesProvider, null, React.createElement(ContinuityHomeWorkspace, {
      active: true, factBase: doc.factBase, activeResume: doc.resumeViews[0]!, resumeCount: doc.resumeViews.length,
      issues: scanFactBase(doc.factBase), onNavigate: noop, onOpenResumeDiscovery: noop, onOpenJobSearch: noop,
      onOpenInventory: noop, onOpenGrowthWorkshop: noop, onAnalyzeOpportunity: noop, onOpenOpportunity: job => { openedJobId = job.id; },
    })));
  });
  const inbox = host.querySelector('section[aria-label="待续接队列"]')!;
  const rows = () => [...inbox.querySelectorAll("article.continuity-inbox-item")];
  assert.match(inbox.textContent!, /8 项待处理/);
  assert.deepEqual(rows().map(row => row.getAttribute("data-kind")), ["job", "retest", "retest", "retest"]);
  assert.match(rows()[0]!.textContent!, /已投企业/);
  const initialReads = requests.mock.callCount();
  await act(async () => t.mock.timers.tick(30_000));
  assert.deepEqual(rows().map(row => row.getAttribute("data-kind")), ["job", "job", "retest", "retest"]);
  assert.match(rows()[1]!.textContent!, /今日待办.*录用企业.*回复录用通知/);
  await act(async () => rows()[1]!.querySelector<HTMLButtonElement>(".continuity-inbox-title-btn")!.click());
  assert.equal(openedJobId, offer.job.id);
  t.mock.timers.setTime(midnight + 60_000);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  assert.match(rows()[1]!.textContent!, /逾期跟进.*录用企业/);
  saveOpportunityLibrary(updateApplication(library, sent.job.id, { stage: "withdrawn" }));
  await act(async () => {
    dom!.dispatchEvent(new dom!.StorageEvent("storage", { key: privateKey(OPPORTUNITY_STORAGE_KEY) }));
  });
  assert.match(inbox.textContent!, /7 项待处理/);
  assert.match(rows()[0]!.textContent!, /录用企业/);
  assert.doesNotMatch(inbox.textContent!, /已投企业/);
  assert.equal(requests.mock.callCount(), initialReads);
});

test("ContinuityHomeWorkspace renders career readiness and Continuity Inbox with zero automatic network calls", async () => {
  setupDom("http://localhost:5173/?preview=static");
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error("unexpected network call");
  }) as unknown as typeof fetch;

  try {
    const doc = createInitialDocument();
    const activeResume = doc.resumeViews[0]!;
    const issues = scanFactBase(doc.factBase);
    let navigatedTo: string | undefined;

    const host = dom!.document.createElement("div");
    dom!.document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        React.createElement(
          UiPreferencesProvider,
          null,
          React.createElement(ContinuityHomeWorkspace, {
            active: true,
            factBase: doc.factBase,
            activeResume,
            resumeCount: doc.resumeViews.length,
            issues,
            onNavigate: page => {
              navigatedTo = page;
            },
            onOpenResumeDiscovery: () => {},
            onOpenJobSearch: () => {},
            onOpenInventory: () => {},
            onOpenGrowthWorkshop: () => {
              navigatedTo = "growth";
            },
            onAnalyzeOpportunity: () => {},
          }),
        ),
      );
    });

    assert.equal(fetchCalls, 0, "ContinuityHomeWorkspace must make zero automatic model/network calls in static/offline mode");
    assert.match(host.textContent ?? "", /待续接队列/);
    assert.match(host.textContent ?? "", /履历资产与双语精修/);
    assert.match(host.textContent ?? "", /面试攻防与靶向训练工坊/);

    const growthButtons = [...host.querySelectorAll("button")].filter(btn => btn.textContent?.includes("进入成长工坊"));
    assert.equal(growthButtons.length, 1);
    await act(async () => {
      growthButtons[0]!.click();
    });
    assert.equal(navigatedTo, "growth");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("KnowledgeHubWorkspace renders My Evidence Sources tab by default and toggles to Curated References", async () => {
  setupDom("http://localhost:5173/");
  const host = dom!.document.createElement("div");
  dom!.document.body.appendChild(host);
  root = createRoot(host);

  await act(async () => {
    root!.render(
      React.createElement(
        UiPreferencesProvider,
        null,
        React.createElement(KnowledgeHubWorkspace),
      ),
    );
  });

  assert.match(host.textContent ?? "", /知识与取证中心/);
  assert.match(host.textContent ?? "", /我的取证来源库/);

  const curatedTab = [...host.querySelectorAll("button")].find(btn => btn.textContent?.includes("精选求职参考"));
  assert.ok(curatedTab, "Expected Curated References segmented tab");
  await act(async () => {
    curatedTab.click();
  });

  assert.match(host.textContent ?? "", /Tech Interview Handbook/);
  const searchInput = host.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(searchInput, "Expected search input from embedded ResourceLibrary");
});

test("refreshing evidence sources keeps the existing cards mounted until the updated list arrives", async context => {
  setupDom("http://localhost:5173/");
  const item = {
    id: "test-source", ownerId: "test-owner", label: "Synthetic source", url: "https://example.org/source",
    sourceKind: "git_repo", provider: "github", visibility: "public", scope: { url: "https://example.org/source" },
    createdAt: "2026-12-09", updatedAt: "2026-12-09",
    contentEgressPolicy: { mode: "allow_specific_cloud", allowedRuntimeIds: ["test-runtime"] },
  } satisfies Awaited<ReturnType<typeof sourcesClient.listLibrary>>[number];
  type Library = Awaited<ReturnType<typeof sourcesClient.listLibrary>>;
  const nextRead = Promise.withResolvers<Library>();
  const list = context.mock.method(sourcesClient, "listLibrary", async (): Promise<Library> => [item]);
  context.mock.method(sourcesClient, "listCredentials", async () => []);
  context.mock.method(sourcesClient, "listInstances", async () => []);
  const host = dom!.document.createElement("div");
  dom!.document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(React.createElement(UiPreferencesProvider, null, React.createElement(KnowledgeHubWorkspace)));
  });
  const card = host.querySelector(".knowledge-hub-card");
  assert.ok(card);
  list.mock.mockImplementation(() => nextRead.promise);
  const refreshButton = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("刷新"))!;
  await act(async () => refreshButton.click());
  assert.equal(refreshButton.disabled, true);
  assert.ok(host.querySelector(".knowledge-hub-card") === card, "Refresh should reuse the original card node");
  await act(async () => nextRead.resolve([{ ...item, label: "Updated source" }]));
  assert.equal(refreshButton.disabled, false);
  assert.ok(host.querySelector(".knowledge-hub-card") === card, "Refresh should reuse the original card node");
  assert.match(card.textContent ?? "", /Updated source/);

  list.mock.mockImplementation(async () => { throw new Error("Synthetic refresh failure"); });
  await act(async () => refreshButton.click());
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Synthetic refresh failure/);
  assert.ok(host.querySelector(".knowledge-hub-card") === card);
  assert.match(card.textContent ?? "", /Updated source/);

  // An already running refresh can finish after an explicit policy update.
  const staleRead = Promise.withResolvers<Library>();
  list.mock.mockImplementation(() => staleRead.promise);
  await act(async () => refreshButton.click());
  const localItem = { ...item, contentEgressPolicy: { mode: "local_only" as const } };
  list.mock.mockImplementation(async () => [localItem]);
  context.mock.method(sourcesClient, "updateLibraryPolicy", async () => localItem);
  const tighten = [...card.querySelectorAll("button")].find(button => button.textContent?.includes("收紧为仅本机"));
  assert.ok(tighten);
  await act(async () => tighten.click());
  await act(async () => staleRead.resolve([item]));
  assert.match(card.textContent ?? "", /仅本机模型/);
  assert.doesNotMatch(card.textContent ?? "", /允许 1 个指定云端/);
});

test("Continuity Inbox prioritizes urgent opportunities, surfaces stage guidance, filters categories, and opens targeted sheet", async () => {
  setupDom("http://localhost:5173/?preview=static");
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error("unexpected network call");
  }) as unknown as typeof fetch;

  try {
    let lib = emptyOpportunityLibrary();
    const addedSaved = addOpportunity(
      lib,
      {
        company: "某科技集团",
        title: "首席系统架构师",
        location: { country: "中国", region: "上海市", city: "上海" },
        salaryText: "50-70K",
      },
      "2026-11-20T09:00:00.000Z",
    );
    lib = addedSaved.library;

    const addedUrgent = addOpportunity(
      lib,
      {
        company: "中微半导体",
        title: "上位机C#架构师",
        description: "负责半导体量测设备上位机架构设计",
        location: { country: "中国", region: "上海市", city: "上海" },
      },
      "2026-11-21T09:00:00.000Z",
    );
    lib = updateApplication(
      addedUrgent.library,
      addedUrgent.job.id,
      {
        stage: "interview",
        nextAction: "复盘二面系统设计追问",
        nextActionAt: "2020-01-01T10:00:00.000Z",
      },
      { now: "2026-11-22T09:00:00.000Z" },
    );

    for (let i = 1; i <= 3; i++) {
      lib = addOpportunity(
        lib,
        {
          company: `测试企业${i}`,
          title: `.NET 工程师 ${i}`,
        },
        `2026-11-2${i}T10:00:00.000Z`,
      ).library;
    }
    saveOpportunityLibrary(lib);

    const doc = createInitialDocument();
    const activeResume = doc.resumeViews[0]!;
    const issues = scanFactBase(doc.factBase);
    let openedJobId: string | undefined;
    let analyzedJobId: string | undefined;

    const host = dom!.document.createElement("div");
    dom!.document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(
        React.createElement(
          UiPreferencesProvider,
          null,
          React.createElement(ContinuityHomeWorkspace, {
            active: true,
            factBase: doc.factBase,
            activeResume,
            resumeCount: doc.resumeViews.length,
            issues,
            onNavigate: () => {},
            onOpenResumeDiscovery: () => {},
            onOpenJobSearch: () => {},
            onOpenInventory: () => {},
            onOpenGrowthWorkshop: () => {},
            onAnalyzeOpportunity: job => {
              analyzedJobId = job.id;
            },
            onOpenOpportunity: job => {
              openedJobId = job.id;
            },
          }),
        ),
      );
    });

    assert.equal(fetchCalls, 0);
    const inbox = host.querySelector('section[aria-label="待续接队列"]');
    assert.ok(inbox, "Expected Continuity Inbox section");
    assert.match(inbox.textContent ?? "", /5 项待处理/, "Should display true total count without pre-slice truncation");
    assert.match(inbox.textContent ?? "", /逾期跟进/, "Should highlight overdue follow-up items");
    assert.match(inbox.textContent ?? "", /尚未补充 JD 正文/, "Saved job without JD or nextAction should render actionable guidance");

    const cards = [...inbox.querySelectorAll("article.continuity-inbox-item")];
    assert.equal(cards.length, 4, "Default collapsed view shows 4 prioritized items");
    assert.match(cards[0]!.textContent ?? "", /中微半导体/, "Overdue interview opportunity should rank first");

    const expandBtn = inbox.querySelector<HTMLButtonElement>("button.continuity-inbox-more");
    assert.ok(expandBtn, "Expected expand overflow button when > 4 items exist");
    assert.match(expandBtn.textContent ?? "", /展开其余 1 项待处理/);
    await act(async () => {
      expandBtn.click();
    });
    assert.equal(inbox.querySelectorAll("article.continuity-inbox-item").length, 5);

    // Clicking "打开投递单" on the first card passes that exact job to onOpenOpportunity
    const openSheetBtn = [...cards[0]!.querySelectorAll("button")].find(btn => btn.textContent?.includes("打开投递单"));
    assert.ok(openSheetBtn);
    await act(async () => {
      openSheetBtn.click();
    });
    assert.equal(openedJobId, addedUrgent.job.id);

    // Clicking "攻防诊断" passes that exact job to onAnalyzeOpportunity
    const analyzeBtn = [...cards[0]!.querySelectorAll("button")].find(btn => btn.textContent?.includes("攻防诊断"));
    assert.ok(analyzeBtn);
    await act(async () => {
      analyzeBtn.click();
    });
    assert.equal(analyzedJobId, addedUrgent.job.id);

    // Filtering by empty category ("到期复测") shows tailored category empty state
    const retestTab = [...inbox.querySelectorAll<HTMLButtonElement>("button.bm-segmented-item")].find(btn =>
      btn.textContent?.includes("到期复测"),
    );
    assert.ok(retestTab);
    await act(async () => {
      retestTab.click();
    });
    assert.match(inbox.textContent ?? "", /暂无到期的换题复测/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
