import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { registerHooks } from "node:module";
import { Window } from "happy-dom";
import "fake-indexeddb/auto";
import type {
  EvalCatalogResponse,
  EvalDiffReport,
  EvalRunDetail,
  EvalRunRequest,
  EvalRunSummary,
} from "@better-me/agent-contracts";
import type { EvalClient } from "../src/services/eval-client";

registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context);
  },
});

const dom = new Window({ url: "http://eval-settings-fixture.invalid" });
const React = await import("react");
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
  CustomEvent: dom.CustomEvent,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  React,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}

const { createRoot } = await import("react-dom/client");
const { activatePrincipal, privateStorage } = await import("../src/lib/identity");
const { UiPreferencesProvider } = await import("../src/lib/ui-preferences");
const { DesktopEvalSettings } = await import("../src/components/desktop/DesktopEvalSettings");

let root: ReturnType<typeof createRoot> | undefined;

async function flush(action: () => void = () => {}) {
  await React.act(async () => {
    action();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

function makeCatalog(): EvalCatalogResponse {
  return {
    ownerId: "owner-1",
    version: "betterme-domain-eval-v2",
    totalCases: 3,
    suites: [
      { id: "experience_refine", title: "简历伴写与经历精修", titleEn: "Experience Refine", description: "desc", caseCount: 1 },
      { id: "jd_match", title: "JD 拆解与岗位匹配", titleEn: "JD Match", description: "desc", caseCount: 1 },
      { id: "kernel_e2e", title: "内核多轮轨迹", titleEn: "Kernel E2E", description: "desc", caseCount: 1 },
    ],
    cases: [
      { id: "er-01", suite: "experience_refine", title: "缺数据只追问禁编造", description: "desc", tags: ["smoke"], smoke: true, metaFailCount: 2 },
      { id: "jm-01", suite: "jd_match", title: "JD 匹配", description: "desc", tags: [], smoke: false, metaFailCount: 2 },
      { id: "e2e-03", suite: "kernel_e2e", title: ".NET 全栈开发 → AI Engineer", description: "desc", tags: ["smoke"], smoke: true, metaFailCount: 2 },
    ],
    availableTargets: [
      { id: "replay:meta_verify", kind: "replay", label: "离线 Meta-Eval", detail: "零费用", ready: true, requiresConsent: false },
      { id: "chatgpt:prof-1", kind: "chatgpt", label: "ChatGPT 账号 · demo@example.com", detail: "已登录", ready: true, requiresConsent: true, profileId: "prof-1", models: ["gpt-5.4", "gpt-5.6-sol"], defaultModel: "gpt-5.4" },
      { id: "native:codex", kind: "native", label: "本机 CLI · Codex", detail: "已就绪", ready: true, requiresConsent: true, runtimeId: "codex", defaultModel: "codex-cli" },
    ],
  };
}

function makeRun(id: string, label: string, passedCases: number, hardGatePassRate: number): EvalRunDetail {
  return {
    id,
    createdAt: "2026-11-24T15:00:00.000Z",
    finishedAt: "2026-11-24T15:00:01.000Z",
    status: "completed",
    target: { kind: "replay", label, model: "replay:meta-verify", mode: "meta_verify" },
    suites: ["experience_refine"],
    totalCases: 33,
    passedCases,
    failedCases: 33 - passedCases,
    errorCases: 0,
    hardGatePassRate,
    firstPassSchemaRate: 1,
    avgDomainScore: passedCases === 33 ? 100 : 88.5,
    hallucinationFailures: 33 - passedCases,
    securityFailures: 0,
    p50LatencyMs: 1,
    p95LatencyMs: 2,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    estimatedCostUsd: 0,
    localReferenceUsd: 0,
    bySuite: [
      { suite: "experience_refine", total: 6, passed: 6, hardGatePassRate: 1, firstPassSchemaRate: 1, avgDomainScore: 100, avgLatencyMs: 1 },
    ],
    metaVerification: { totalFailFixtures: 68, caughtFailFixtures: 68, exactGateMatches: 68, catchRate: 1 },
    cases: [
      {
        caseId: "er-01",
        suite: "experience_refine",
        title: "缺数据只追问禁编造",
        tags: ["smoke"],
        status: passedCases === 33 ? "passed" : "failed",
        hardGatePassed: passedCases === 33,
        firstPassSchemaOk: true,
        repairAttempts: 0,
        domainScore: passedCases === 33 ? 100 : 60,
        hardGates: [{ id: "no_rewrite_without_supplement", label: "禁编造改写", category: "scope", severity: "critical", passed: passedCases === 33 }],
        assertions: [{ id: "must_ask_question", label: "提出追问", weight: 100, passed: true }],
        latencyMs: 1,
        cost: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0, billingMode: "local-free" },
        metaFailChecks: [{ id: "er-01-fail", label: "反例", expectedGate: "no_rewrite_without_supplement", rejected: true, matchedExpectedGate: true, actualFailedGates: ["no_rewrite_without_supplement"] }],
      },
    ],
  };
}

afterEach(async () => {
  await flush(() => root?.unmount());
  root = undefined;
  activatePrincipal(undefined);
  dom.document.body.replaceChildren();
  dom.localStorage.clear();
});

after(() => {
  dom.happyDOM.abort();
  for (const [key, value] of originals) {
    if (value) Object.defineProperty(globalThis, key, value);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("DesktopEvalSettings loads catalog, runs offline Meta-Eval, enforces live consent, and renders Diff", async () => {
  const runA = makeRun("eval_run_a", "离线 Meta-Eval", 33, 1);
  const runB = makeRun("eval_run_b", "Ollama · gemma4", 31, 31 / 33);
  const storedRuns: EvalRunDetail[] = [runB];
  const runRequests: EvalRunRequest[] = [];
  let resolveCatalog!: (value: EvalCatalogResponse) => void;
  const catalog = new Promise<EvalCatalogResponse>(resolve => { resolveCatalog = resolve; });

  const mockClient: EvalClient = {
    getCatalog: () => catalog,
    listRuns: async (): Promise<EvalRunSummary[]> => storedRuns.map(({ cases: _c, ...summary }) => summary),
    getRun: async id => storedRuns.find(r => r.id === id) ?? runA,
    deleteRun: async id => {
      const idx = storedRuns.findIndex(r => r.id === id);
      if (idx >= 0) storedRuns.splice(idx, 1);
    },
    runEval: async req => {
      runRequests.push(req);
      storedRuns.unshift(runA);
      return { runs: [runA] };
    },
    diffRuns: async (): Promise<EvalDiffReport> => {
      const { cases: _a, ...baseSummary } = runA;
      const { cases: _b, ...candSummary } = runB;
      return {
        base: baseSummary,
        candidate: candSummary,
        hardGatePassRateDelta: 31 / 33 - 1,
        firstPassSchemaRateDelta: 0,
        avgDomainScoreDelta: -11.5,
        p95LatencyDeltaMs: 120,
        estimatedCostDeltaUsd: 0,
        regressedCount: 1,
        improvedCount: 0,
        unchangedCount: 32,
        cases: [
          {
            caseId: "er-01",
            suite: "experience_refine",
            title: "缺数据只追问禁编造",
            change: "regressed",
            baseStatus: "passed",
            candidateStatus: "failed",
            baseScore: 100,
            candidateScore: 60,
            scoreDelta: -40,
            latencyDeltaMs: 120,
            newFailedGates: ["no_rewrite_without_supplement"],
            resolvedFailedGates: [],
          },
        ],
      };
    },
  };

  const main = dom.document.createElement("main");
  dom.document.body.append(main);
  root = createRoot(main as unknown as Element);

  await flush(() =>
    root!.render(
      <React.StrictMode>
        <UiPreferencesProvider>
          <DesktopEvalSettings client={mockClient} />
        </UiPreferencesProvider>
      </React.StrictMode>,
    ),
  );

  assert.match(main.textContent ?? "", /33 道领域基准题/);
  assert.match(main.textContent ?? "", /7 大核心套件/);
  await flush(() => resolveCatalog(makeCatalog()));
  assert.match(main.textContent ?? "", /3 道领域基准题/);
  assert.match(main.textContent ?? "", /3 大核心套件/);
  assert.match(main.textContent ?? "", /全部 3 题/);
  assert.match(main.textContent ?? "", /Smoke 快速冒烟（2 题）/);
  assert.match(main.textContent ?? "", /内核多轮轨迹/);
  assert.match(main.textContent ?? "", /ChatGPT 账号 · demo@example.com/);
  assert.match(main.textContent ?? "", /本机 CLI · Codex/);

  // 1. Click quick offline Meta-Eval button
  const metaBtn = [...main.querySelectorAll("button")].find(b => b.textContent?.includes("运行离线 Meta-Eval"));
  assert.ok(metaBtn);
  await flush(() => metaBtn.click());

  assert.equal(runRequests.length, 1);
  assert.equal(runRequests[0]!.targets[0]!.kind, "replay");
  assert.match(main.textContent ?? "", /反例精准拦截 68\/68/);
  assert.match(main.textContent ?? "", /no_rewrite_without_supplement/);

  // 2. Select ChatGPT live channel -> Start button must require consent checkbox
  const chatGptCheckbox = [...main.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input =>
    input.closest("label")?.textContent?.includes("ChatGPT 账号"),
  );
  assert.ok(chatGptCheckbox);
  await flush(() => chatGptCheckbox.click());

  const startBtn = [...main.querySelectorAll("button")].find(b => b.textContent?.includes("启动评测"));
  assert.ok(startBtn);
  assert.equal(startBtn.hasAttribute("disabled"), true, "live target must remain disabled until consent is checked");

  const consentCheckbox = main.querySelector<HTMLInputElement>(".eval-consent-label input[type='checkbox']");
  assert.ok(consentCheckbox);
  await flush(() => consentCheckbox.click());
  assert.equal(startBtn.hasAttribute("disabled"), false);

  // 3. Trigger Run-vs-Run Regression Diff
  const diffBtn = [...main.querySelectorAll("button")].find(b => b.textContent?.includes("对比回归 Diff"));
  assert.ok(diffBtn);
  await flush(() => diffBtn.click());
  assert.match(main.textContent ?? "", /退化 \/ 提升/);
  assert.match(main.textContent ?? "", /新增失败门禁: no_rewrite_without_supplement/);
});

test("DesktopEvalSettings isolates LLM_CONFIG_KEY per privateStorage owner, refreshes on config save, and avoids re-fetch storm on row click", async () => {
  const alice = { id: "11111111-1111-4111-8111-111111111111", username: "alice", displayName: "Alice" };
  const bob = { id: "22222222-2222-4222-8222-222222222222", username: "bob", displayName: "Bob" };

  // Unscoped legacy key and Alice's scoped key must never leak into Bob's Eval Settings
  dom.localStorage.setItem("better-me:llm-config", JSON.stringify({ provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "legacy-leaked-model", temperature: 0.2 }));
  activatePrincipal(alice);
  privateStorage.setItem("better-me:llm-config", JSON.stringify({ provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "alice-gemma4", temperature: 0.2 }));
  activatePrincipal(bob);

  const runA = makeRun("eval_run_a", "离线 Meta-Eval", 33, 1);
  const runB = makeRun("eval_run_b", "Ollama · gemma4", 31, 31 / 33);
  let catalogCalls = 0;
  let listRunsCalls = 0;
  const getRunIds: string[] = [];

  const mockClient: EvalClient = {
    getCatalog: async () => {
      catalogCalls += 1;
      return makeCatalog();
    },
    listRuns: async () => {
      listRunsCalls += 1;
      return [runA, runB].map(({ cases: _c, ...summary }) => summary);
    },
    getRun: async id => {
      getRunIds.push(id);
      return id === runB.id ? runB : runA;
    },
    deleteRun: async () => {},
    runEval: async () => ({ runs: [runA] }),
    diffRuns: async () => { throw new Error("unused"); },
  };

  const main = dom.document.createElement("main");
  dom.document.body.append(main);
  root = createRoot(main as unknown as Element);

  await flush(() =>
    root!.render(
      <UiPreferencesProvider>
        <DesktopEvalSettings client={mockClient} />
      </UiPreferencesProvider>,
    ),
  );

  // Initial mount must fetch catalog + runs only once, not re-fetch after default selectedRunId is chosen
  assert.equal(catalogCalls, 1, "getCatalog called once on mount");
  assert.equal(listRunsCalls, 1, "listRuns called once on mount");
  assert.match(main.textContent ?? "", /当前 API \/ Ollama 配置（未配置）/);
  assert.doesNotMatch(main.textContent ?? "", /legacy-leaked-model|alice-gemma4/);

  // Saving Bob's model config immediately updates Eval Settings without remounting
  privateStorage.setItem("better-me:llm-config", JSON.stringify({ provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "bob-qwen3:8b", temperature: 0.1 }));
  await flush(() => {
    dom.dispatchEvent(new dom.CustomEvent("betterme:llm-config-changed"));
  });
  assert.match(main.textContent ?? "", /当前 API \/ Ollama 配置 · bob-qwen3:8b/);

  // Clicking a historical run row only loads that run's detail without re-fetching catalog or runs
  const rows = [...main.querySelectorAll<HTMLTableRowElement>(".eval-table tbody tr")];
  assert.equal(rows.length, 2);
  await flush(() => rows[1]!.click());
  assert.equal(catalogCalls, 1, "clicking a run row must not re-fetch catalog");
  assert.equal(listRunsCalls, 1, "clicking a run row must not re-fetch listRuns");
  assert.equal(getRunIds.at(-1), "eval_run_b");
});
