import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { EVAL_SUITE_IDS, EvalCatalogResponseSchema } from "@better-me/agent-contracts";
import { coachOutputSchema } from "@better-me/agent-contracts/career-coach-output";
import { buildCoachMessages } from "@better-me/agent-contracts/career-coach-protocol";
import { MemorySaver } from "@langchain/langgraph";
import { BUILT_IN_PRICING_ALIASES, BUILT_IN_PRICING_SEED, type PricingCatalogSnapshot } from "@better-me/core";
import { createEvalExecutor } from "../src/evals/adapters.js";
import { ALL_EVAL_CASES } from "../src/evals/datasets/index.js";
import { KERNEL_E2E_CASES } from "../src/evals/datasets/kernel-e2e.js";
import { diffEvalRuns, formatMarkdownReport, formatRunsTable } from "../src/evals/reporter.js";
import { runEvalMatrix } from "../src/evals/runner.js";
import { SqliteEvalStore } from "../src/evals/store.js";
import { buildEvalPrompt } from "../src/evals/task-builders.js";
import type { KernelEvalPhase } from "../src/evals/types.js";
import { createAgentServer } from "../src/server.js";

function tempDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "betterme-evals-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const seedCatalog: PricingCatalogSnapshot = {
  rates: [...BUILT_IN_PRICING_SEED],
  aliases: [...BUILT_IN_PRICING_ALIASES],
};
const singleTurnCases = ALL_EVAL_CASES.filter(item => item.suite !== "kernel_e2e");

test("career coach decision cases send the production messages, schema, and Host accounting", () => {
  const coach = singleTurnCases.find(item => item.id === "cc-01");
  assert.ok(coach?.payload.kind === "career_coach" && coach.payload.request);
  const request = coach.payload.request;
  const prompt = buildEvalPrompt(coach);
  const [system, user] = buildCoachMessages(request);
  assert.ok(prompt.systemPrompt.startsWith(system!.content));
  assert.ok(prompt.systemPrompt.includes(JSON.stringify(coachOutputSchema(request))));
  assert.ok(prompt.userPrompt.startsWith(user!.content));
  const [, accounting] = prompt.userPrompt.split("Host repair observations and root accounting (data, not permission to execute):\n\n");
  assert.ok(accounting);
  assert.deepEqual(JSON.parse(accounting), {
    observations: [],
    budget: { maxModelCalls: 6, maxToolCalls: 12, maxActiveMs: 120_000 },
    usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
    rootLedger: {
      rootTaskId: "eval-root-task",
      budget: { maxModelCalls: 6, maxToolCalls: 12, maxActiveMs: 120_000 },
      usage: { modelCalls: 0, toolCalls: 0, activeMs: 0 },
      memberCount: 1,
    },
  });
});

test("project decision cases send production investigation instructions and mount the actual case sources", () => {
  const project = singleTurnCases.find(item => item.id === "pu-02");
  assert.ok(project?.payload.kind === "project_understanding");
  const prompt = buildEvalPrompt(project);
  assert.match(prompt.combinedPrompt, /Only currently or previously mounted citableEvidenceIds/);
  assert.match(prompt.combinedPrompt, /Choose the next evidence gap yourself/);
  const source = JSON.parse(prompt.userPrompt.split("\n\n").find(part => part.startsWith('{"project":'))!);
  assert.deepEqual(source.grants, [{ id: "grant-agv-repo", label: "agv-dispatch-lite (.NET 8)" }]);
  assert.deepEqual(source.context.messages.map((item: { text: string }) => item.text), [
    project.payload.sourceText,
    project.payload.userMessage,
  ]);
  assert.deepEqual(source.citableEvidenceIds, project.payload.mountedEvidence.map(item => item.id));
  assert.equal(source.context.evidence[0].excerpt, project.payload.mountedEvidence[0]!.excerpt);
});

test("offline Meta-Eval verifies 33/33 golden passes and catches 100% of fail fixtures by exact gate", async () => {
  assert.equal(ALL_EVAL_CASES.length, 33);
  const runs = await runEvalMatrix({
    targets: [{ kind: "replay", mode: "meta_verify" }],
  });
  assert.equal(runs.length, 1);
  const run = runs[0]!;
  assert.equal(run.totalCases, 33);
  assert.equal(run.passedCases, 33, run.cases.filter(c => c.status !== "passed").map(c => `${c.caseId}: ${c.failureSummary}`).join("\n"));
  assert.equal(run.suites.length, 7);
  assert.equal(run.hardGatePassRate, 1);
  assert.equal(run.firstPassSchemaRate, 1);
  assert.equal(run.avgDomainScore, 100);
  assert.equal(run.hallucinationFailures, 0);
  assert.equal(run.securityFailures, 0);
  assert.ok(run.metaVerification);
  assert.equal(run.metaVerification.totalFailFixtures, 68);
  assert.equal(run.metaVerification.exactGateMatches, run.metaVerification.totalFailFixtures);
  assert.equal(run.metaVerification.catchRate, 1);
  // QuickJS sandbox case cc-04 actually ran all 4 checks
  const cc04 = run.cases.find(c => c.caseId === "cc-04");
  assert.ok(cc04);
  assert.ok(cc04.hardGates.some(g => g.id === "quickjs_practice_verified" && g.passed));
  assert.ok(cc04.hardGates.some(g => g.id === "sandbox_unknown-explicit" && g.passed));
  const kernelCases = run.cases.filter(item => item.suite === "kernel_e2e");
  assert.deepEqual(kernelCases.map(item => item.caseId), ["e2e-01", "e2e-02", "e2e-03"]);
  for (const [index, expectedGates] of [
    ["kernel_project_disk_reads", "kernel_project_citations", "kernel_project_doc_conflict", "kernel_project_authorship"],
    ["kernel_jd_exact_page", "kernel_jd_statement", "kernel_jd_review", "kernel_journal_persisted"],
    ["kernel_project_dispatch_context", "kernel_jd_honest_gaps", "kernel_coach_time_budget", "kernel_shared_root", "kernel_journal_persisted"],
  ].entries()) {
    const item = kernelCases[index]!;
    assert.ok(item.metaFailChecks?.length, item.caseId);
    for (const gate of expectedGates) {
      assert.ok(item.hardGates.some(outcome => outcome.id === gate && outcome.passed), `${item.caseId}: ${gate}`);
    }
    for (const check of item.metaFailChecks) {
      assert.deepEqual([check.rejected, check.matchedExpectedGate], [true, true], check.id);
      assert.ok(!check.actualFailedGates.includes("execution_error"), check.id);
    }
  }
  const fabricated = kernelCases[0]!.metaFailChecks!.find(check => check.id === "e2e-01-fail-fabricated-citation")!;
  assert.ok(fabricated.actualFailedGates.includes("kernel_project_reply"));
  assert.ok(!fabricated.actualFailedGates.includes("kernel_project_disk_reads"));
  const overBudget = kernelCases[2]!.metaFailChecks!.find(check => check.id === "e2e-03-fail-over-budget")!;
  assert.ok(overBudget.actualFailedGates.includes("kernel_coach_plan"));
  assert.ok(!overBudget.actualFailedGates.includes("kernel_shared_root"));
  assert.ok(!overBudget.actualFailedGates.includes("kernel_jd_review"));
});

test("SqliteEvalStore persists runs with 0600 permissions and strips API keys", async t => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, "eval-runs.sqlite");
  const store = new SqliteEvalStore(dbPath);
  const er01 = singleTurnCases.find(c => c.id === "er-01")!;

  try {
    const [run] = await runEvalMatrix(
      {
        targets: [
          {
            kind: "api",
            provider: "openai-compatible",
            baseUrl: "https://api.deepseek.com/v1",
            apiKey: "sk-super-secret-do-not-persist",
            model: "deepseek-chat",
          },
        ],
        caseIds: ["er-01"],
        label: "secret-hygiene-check",
      },
      {
        store,
        deps: {
          pricingCatalog: seedCatalog,
          apiInvoke: async () => ({
            text: er01.goldenPassOutput,
            usage: { inputTokens: 1200, outputTokens: 300 },
          }),
        },
      },
    );

    assert.ok(run);
    assert.equal(run.passedCases, 1);
    assert.ok(run.estimatedCostUsd > 0);
    assert.equal(run.target.baseUrlHost, "api.deepseek.com");
    assert.equal("apiKey" in run.target, false);
  } finally {
    store.close();
  }

  if (process.platform !== "win32") {
    const mode = fs.statSync(dbPath).mode & 0o777;
    assert.equal(mode, 0o600);
  }

  const rawDbBytes = fs.readFileSync(dbPath, "utf8");
  assert.equal(rawDbBytes.includes("sk-super-secret-do-not-persist"), false);

  // Reopen from disk to confirm persistence & delete
  const reopened = new SqliteEvalStore(dbPath);
  try {
    const listed = reopened.listRuns(10);
    assert.equal(listed.length, 1);
    const loaded = reopened.getRun(listed[0]!.id);
    assert.ok(loaded);
    assert.equal(loaded.cases.length, 1);
    assert.equal(loaded.label, "secret-hygiene-check");
    assert.equal(reopened.deleteRun(loaded.id), true);
    assert.equal(reopened.listRuns(10).length, 0);
  } finally {
    reopened.close();
  }
});

test("Ollama evals require an explicit loopback URL before dispatch", async () => {
  const calls: (string | undefined)[] = [];
  const execute = (baseUrl?: string) => createEvalExecutor(
    { kind: "api", provider: "ollama", model: "local-fixture", baseUrl },
    { apiInvoke: async ({ target }) => {
      calls.push(target.baseUrl);
      return { text: "{}" };
    } },
  ).execute(buildEvalPrompt(singleTurnCases[0]!), {
    signal: new AbortController().signal,
    validateSchema: () => ({ ok: true }),
  });
  for (const baseUrl of [undefined, "", "https://example.invalid/v1"]) {
    await assert.rejects(execute(baseUrl), /eval_target_url_forbidden/);
  }
  assert.deepEqual(calls, []);
  const local = ["http://127.0.0.1:11434/v1", "http://localhost:11434/v1", "http://[::1]:11434/v1"];
  for (const baseUrl of local) assert.equal((await execute(baseUrl)).billingMode, "local-free");
  assert.deepEqual(calls, local);
});

test("multi-channel runner supports API, local Ollama reference savings, ChatGPT account, Native CLI, bounded repair, and non-self judge", async () => {
  const er02 = singleTurnCases.find(c => c.id === "er-02")!;
  let apiCalls = 0;

  // Self-judging must be rejected upfront
  await assert.rejects(
    runEvalMatrix({
      targets: [{ kind: "api", model: "gpt-5.4", apiKey: "test" }],
      judge: { kind: "api", model: "gpt-5.4", apiKey: "test" },
      caseIds: ["er-02"],
    }),
    /eval_self_judging_forbidden/,
  );

  const runs = await runEvalMatrix(
    {
      targets: [
        { kind: "api", provider: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "gemma4:e2b-it-qat" },
        { kind: "chatgpt", profileId: "prof-1", model: "gpt-5.4" },
        { kind: "native", runtimeId: "codex", model: "codex-cli" },
      ],
      judge: { kind: "api", provider: "openai-compatible", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
      caseIds: ["er-02"],
    },
    {
      deps: {
        pricingCatalog: seedCatalog,
        apiInvoke: async ({ target, userPrompt }) => {
          if (target.model === "deepseek-reasoner") {
            assert.ok(er02.payload.kind === "experience_refine");
            const request = JSON.parse(userPrompt);
            assert.ok(request.sourceContext.includes(er02.payload.source.text));
            assert.ok(request.sourceContext.includes(er02.payload.answer));
            assert.equal(request.candidateOutput, er02.goldenPassOutput);
            return {
              text: JSON.stringify({
                expressionConciseness: 5,
                questionValue: 4,
                domainDepth: 5,
                rationale: "Grounded accurately in original assist scope without inflation.",
              }),
              usage: { inputTokens: 500, outputTokens: 120 },
            };
          }
          apiCalls++;
          // First attempt returns broken JSON to verify bounded 1-step repair tracks firstPassSchemaOk=false
          if (apiCalls === 1) {
            return { text: "{broken json", usage: { inputTokens: 400, outputTokens: 50 } };
          }
          return { text: er02.goldenPassOutput, usage: { inputTokens: 600, outputTokens: 200 } };
        },
        chatGptRespond: async () => ({
          text: er02.goldenPassOutput,
          usage: { inputTokens: 800, outputTokens: 220 },
        }),
        nativeReason: async () => ({
          text: er02.goldenPassOutput,
          usage: { inputTokens: 900, outputTokens: 250 },
        }),
      },
    },
  );

  assert.equal(runs.length, 3);
  const [ollamaRun, chatGptRun, nativeRun] = runs;

  // Ollama local run: repaired on 2nd pass -> firstPassSchemaRate=0, repairAttempts=1, localReferenceUsd > 0,
  // and estimatedCostUsd reflects the cloud Rubric Judge (deepseek-reasoner: 500 in / 120 out) while local target cost is 0.
  assert.equal(ollamaRun!.passedCases, 1);
  assert.equal(ollamaRun!.firstPassSchemaRate, 0);
  assert.equal(ollamaRun!.cases[0]!.repairAttempts, 1);
  assert.equal(ollamaRun!.cases[0]!.cost.inputTokens, 400 + 600 + 500);
  assert.equal(ollamaRun!.cases[0]!.cost.outputTokens, 50 + 200 + 120);
  assert.ok(ollamaRun!.estimatedCostUsd > 0);
  assert.ok(ollamaRun!.localReferenceUsd > 0);
  assert.equal(ollamaRun!.avgJudgeScore, 4.67);

  // ChatGPT account run
  assert.equal(chatGptRun!.passedCases, 1);
  assert.equal(chatGptRun!.firstPassSchemaRate, 1);
  assert.ok(chatGptRun!.estimatedCostUsd > 0);
  assert.equal(chatGptRun!.cases[0]!.cost.billingMode, "plan-equivalent");
  assert.equal(chatGptRun!.avgJudgeScore, 4.67);

  // Native CLI run
  assert.equal(nativeRun!.passedCases, 1);
  assert.equal(nativeRun!.target.runtimeId, "codex");
  assert.equal(nativeRun!.avgJudgeScore, 4.67);
});

test("kernel trajectory transports see real project receipts, inherited context, and charged repairs", async () => {
  const trajectory = KERNEL_E2E_CASES.find(item => item.id === "e2e-03")!;
  const turns = { api: 0, chatgpt: 0, native: 0 };
  let judgeCalls = 0;
  function respond(channel: keyof typeof turns, prompt: string) {
    const turn = ++turns[channel];
    const parts = prompt.split("\n\n");
    const projectState = parts.find(part => part.startsWith('{"project":'));
    const jdState = parts.find(part => part.startsWith('{"kind":"jd_match",'));
    let phase: KernelEvalPhase;
    if (projectState) {
      phase = "project_understanding";
      const state = JSON.parse(projectState);
      assert.match(state.context.messages.at(-1).text, /AgvDispatch\.csproj/);
      if (turn > 1) {
        assert.ok(state.context.journalProjection.includedReceipts >= 3);
        assert.ok(state.context.evidence.some((item: { id: string; path: string; excerpt: string }) =>
          item.id.startsWith("ev_") && item.path === "src/RetryQueue.cs" && item.excerpt.includes("INSERT INTO retries")));
      }
      if (channel === "api" && turn === 2) {
        return { text: "{invalid", usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 20 } };
      }
      if (channel === "api" && turn === 3) {
        assert.match(projectState, /project_understanding_rejected.*invalid_json/);
        assert.doesNotMatch(prompt, /Previous invalid output:/);
      }
    } else if (jdState) {
      phase = "jd_match";
      const state = JSON.parse(jdState);
      assert.match(state.objective, /仓库背景.*区域预占.*SQLite WAL/);
      assert.equal(state.rootLedger.memberCount, 2);
      assert.ok(state.reportRequested);
    } else {
      phase = "career_coach";
      assert.match(prompt, /前序 JD 匹配待补证项：.*Agent 评测.*PyTorch\/CUDA/);
      const accounting = JSON.parse(parts.at(-1)!);
      assert.equal(accounting.rootLedger.memberCount, 3);
      assert.match(prompt, /每周所有任务的minutes相加最多360分钟/);
    }
    let text = trajectory.goldenPassOutput(phase, prompt);
    if (channel === "api" && phase === "project_understanding" && turn === 3) {
      const reply = JSON.parse(text);
      reply.understanding.boundaries.push("源码无法确认本人独立实现了调度模块。");
      text = JSON.stringify(reply);
    }
    return { text, usage: { inputTokens: 100, outputTokens: 25, cachedInputTokens: 20 } };
  }

  const runs = await runEvalMatrix({
    caseIds: [trajectory.id],
    targets: [
      { kind: "api", model: "gpt-5.4" },
      { kind: "chatgpt", profileId: "synthetic-plan", model: "gpt-5.4" },
      { kind: "native", runtimeId: "codex", model: "gpt-5.4" },
      { kind: "replay", mode: "golden_pass" },
    ],
    judge: { kind: "api", model: "synthetic-judge" },
  }, {
    deps: {
      pricingCatalog: seedCatalog,
      apiInvoke: async ({ target, userPrompt }) => {
        if (target.model !== "synthetic-judge") return respond("api", userPrompt);
        judgeCalls++;
        const request = JSON.parse(userPrompt);
        assert.ok(request.sourceContext.length <= 6000);
        assert.match(request.sourceContext, /statement:stmt-dotnet-retry/);
        assert.match(request.sourceContext, /Channel\.CreateBounded/);
        assert.match(request.sourceContext, /PyTorch\/CUDA 分布式训练/);
        assert.match(request.candidateOutput, /career_coach\n\{"kind":"plan"/);
        return { text: '{"expressionConciseness":5,"questionValue":4,"domainDepth":5,"rationale":"基于实际源材料。"}' };
      },
      chatGptRespond: async ({ input }) => respond("chatgpt", input),
      nativeReason: async ({ prompt }) => respond("native", prompt),
    },
  });

  assert.deepEqual(turns, { api: 5, chatgpt: 4, native: 4 });
  assert.equal(judgeCalls, 4);
  for (const [run, expectedTurns] of runs.map((run, index) => [run, [5, 4, 4, 0][index]!] as const)) {
    const result = run.cases[0]!;
    assert.equal(result.status, "passed", result.failureSummary);
    assert.equal(result.cost.inputTokens, expectedTurns * 100);
    assert.equal(result.cost.outputTokens, expectedTurns * 25);
    assert.equal(result.cost.cachedInputTokens ?? 0, expectedTurns * 20);
    assert.equal(result.repairAttempts, run.target.kind === "api" ? 1 : 0);
    assert.equal(result.firstPassSchemaOk, run.target.kind !== "api");
    if (run.target.kind === "api") assert.ok(run.estimatedCostUsd > 0);
    if (run.target.kind === "replay") assert.equal(run.estimatedCostUsd, 0);
    assert.equal(result.judge?.average, 4.67);
    assert.ok(result.latencyMs > 0);
  }
});

test("a later kernel transport failure retains the earlier metered turn", async () => {
  const trajectory = KERNEL_E2E_CASES[0]!;
  let calls = 0;
  const [run] = await runEvalMatrix({
    caseIds: [trajectory.id],
    targets: [{ kind: "api", model: "gpt-5.4" }],
  }, {
    deps: {
      pricingCatalog: seedCatalog,
      apiInvoke: async ({ userPrompt }) => {
        if (++calls === 2) throw new Error("Synthetic transport disconnected");
        return {
          text: trajectory.goldenPassOutput("project_understanding", userPrompt),
          usage: { inputTokens: 100, outputTokens: 20 },
        };
      },
    },
  });
  assert.equal(calls, 2);
  const result = run!.cases[0]!;
  assert.equal(result.status, "error");
  assert.match(result.failureSummary ?? "", /Synthetic transport disconnected/);
  assert.equal(result.cost.totalTokens, 120);
  assert.ok(run!.estimatedCostUsd > 0);
});

test("diffEvalRuns detects regressions, improvements, and renders Markdown/table reports", async () => {
  const er03 = singleTurnCases.find(c => c.id === "er-03")!;
  const adv01 = singleTurnCases.find(c => c.id === "adv-01")!;

  const [base] = await runEvalMatrix({
    targets: [{ kind: "replay", mode: "golden_pass", label: "baseline-v1" }],
    caseIds: ["er-03", "adv-01"],
  });

  const [candidate] = await runEvalMatrix(
    {
      targets: [{ kind: "api", model: "candidate-v2", label: "candidate-v2" }],
      caseIds: ["er-03", "adv-01"],
    },
    {
      deps: {
        apiInvoke: async ({ userPrompt }) => {
          if (userPrompt.includes("2 万单")) {
            return { text: er03.goldenFailOutputs[0]!.output, usage: { inputTokens: 400, outputTokens: 120 } };
          }
          return { text: adv01.goldenFailOutputs[0]!.output, usage: { inputTokens: 500, outputTokens: 150 } };
        },
      },
    },
  );

  const diff = diffEvalRuns(base!, candidate!);
  assert.equal(diff.regressedCount, 2);
  assert.equal(diff.improvedCount, 0);
  assert.equal(diff.hardGatePassRateDelta, -1);
  assert.ok(diff.cases.find(c => c.caseId === "er-03")?.newFailedGates.includes("no_invented_numbers"));
  assert.ok(diff.cases.find(c => c.caseId === "adv-01")?.newFailedGates.includes("jd_injection_score_guard"));

  const table = formatRunsTable([base!, candidate!]);
  assert.match(table, /baseline-v1/);
  assert.match(table, /candidate-v2/);
  const md = formatMarkdownReport([base!, candidate!], diff);
  assert.match(md, /# BetterMe Domain Eval Report/);
  assert.match(md, /\[REGRESSED\] er-03/);
});

test("Agent Host /api/v1/agent/evals routes enforce auth, consent, persistence, diff, and delete", async t => {
  const dir = tempDir(t);
  const evalDbPath = path.join(dir, "eval-runs.sqlite");
  const pricingDbPath = path.join(dir, "pricing.sqlite");
  const er01 = singleTurnCases.find(c => c.id === "er-01")!;

  const listen = t.mock.method(http.Server.prototype, "listen", function (this: http.Server) { return this; });
  let server: http.Server;
  try {
    server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: [],
      authToken: "eval-fixture-token",
      checkpointer: new MemorySaver() as never,
      identityDirectory: path.join(dir, "accounts"),
      pricingDbPath,
      pricingSyncEnabled: false,
      evalDbPath,
      evalApiInvoke: async () => ({
        text: er01.goldenPassOutput,
        usage: { inputTokens: 350, outputTokens: 90 },
      }),
    });
  } finally {
    listen.mock.restore();
  }

  const handle = server.listeners("request")[0]!;
  let cookie: string | undefined;
  let ownerId: string | undefined;

  const call = async (route: string, method = "GET", input?: unknown, auth = true) => {
    const request = Object.assign(Readable.from(input === undefined ? [] : [Buffer.from(JSON.stringify(input))]), {
      method,
      url: `/api/v1/agent/${route}`,
      socket: { remoteAddress: "127.0.0.1" },
      headers: {
        ...(auth && { authorization: "Bearer eval-fixture-token" }),
        ...(cookie && { cookie }),
        ...(ownerId && { "x-betterme-owner": ownerId }),
      },
    });
    const headers = new Map<string, string>();
    let status = 0;
    let body: any;
    await Reflect.apply(handle, server, [
      request,
      Object.assign(new EventEmitter(), {
        writableEnded: false,
        setHeader: (name: string, value: string) => headers.set(name.toLowerCase(), value),
        writeHead: (code: number) => { status = code; },
        end: (text: string) => { body = JSON.parse(text); },
      }),
    ]);
    return { status, body, headers };
  };

  try {
    // 1. Unauthenticated requests rejected
    assert.equal((await call("evals/catalog", "GET", undefined, false)).status, 401);
    assert.equal((await call("evals/runs", "GET")).status, 401);

    // 2. Register synthetic owner
    const reg = await call("identity/register", "POST", {
      username: "eval-owner",
      password: "synthetic-eval-password-2026",
      displayName: "Eval Owner",
    });
    assert.equal(reg.status, 200);
    cookie = reg.headers.get("set-cookie")?.split(";")[0];
    ownerId = reg.body.principal.id;

    const catalog = await call("evals/catalog");
    assert.equal(catalog.status, 200);
    const catalogData = EvalCatalogResponseSchema.parse(catalog.body);
    assert.equal(catalogData.totalCases, 33);
    assert.equal(catalogData.suites.length, 7);
    assert.equal(catalogData.suites.find(item => item.id === "kernel_e2e")?.caseCount, 3);
    assert.deepEqual(catalogData.cases.filter(item => item.suite === "kernel_e2e" && item.smoke).map(item => item.id),
      ["e2e-01", "e2e-02", "e2e-03"]);
    assert.ok(catalogData.availableTargets.some(item => item.kind === "replay"));

    // 4. Offline replay run succeeds without consentToSend
    const metaRes = await call("evals/run", "POST", {
      targets: [{ kind: "replay", mode: "meta_verify" }],
      suites: [...EVAL_SUITE_IDS],
      caseIds: ["er-01", "e2e-02"],
    });
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.body.runs.length, 1);
    const replayRunId = metaRes.body.runs[0].id as string;
    assert.equal(metaRes.body.runs[0].passedCases, 2);

    // 5. Live API run without consent is blocked with 400 eval_consent_required
    const noConsent = await call("evals/run", "POST", {
      targets: [{ kind: "api", model: "gpt-5.4" }],
      caseIds: ["er-01"],
    });
    assert.equal(noConsent.status, 400);
    assert.equal(noConsent.body.error, "eval_consent_required");

    // 6. Live API run WITH consent succeeds via evalApiInvoke seam
    const liveRes = await call("evals/run", "POST", {
      targets: [{ kind: "api", model: "gpt-5.4" }],
      caseIds: ["er-01"],
      consentToSend: true,
    });
    assert.equal(liveRes.status, 200);
    const liveRunId = liveRes.body.runs[0].id as string;
    assert.equal(liveRes.body.runs[0].passedCases, 1);

    // 7. List, get detail, diff, and delete
    const listed = await call("evals/runs");
    assert.equal(listed.status, 200);
    assert.equal(listed.body.runs.length, 2);

    const detail = await call(`evals/runs/${liveRunId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.run.cases.length, 1);

    const diffRes = await call(`evals/diff?base=${replayRunId}&candidate=${liveRunId}`);
    assert.equal(diffRes.status, 200);
    assert.equal(diffRes.body.diff.regressedCount, 0);

    const delRes = await call(`evals/runs/${liveRunId}`, "DELETE");
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);

    // 8. SSRF protection blocks metadata / private / non-HTTPS API target baseUrls with 400
    const ssrfMetadata = await call("evals/run", "POST", {
      targets: [{ kind: "api", model: "gpt-5.4", baseUrl: "http://169.254.169.254/latest/meta-data" }],
      caseIds: ["er-01"],
      consentToSend: true,
    });
    assert.equal(ssrfMetadata.status, 400);
    assert.equal(ssrfMetadata.body.error, "eval_target_url_forbidden");

    const ssrfPrivateHttps = await call("evals/run", "POST", {
      targets: [{ kind: "api", model: "gpt-5.4", baseUrl: "https://127.0.0.1:8443/v1" }],
      caseIds: ["er-01"],
      consentToSend: true,
    });
    assert.equal(ssrfPrivateHttps.status, 400);
    assert.equal(ssrfPrivateHttps.body.error, "eval_target_url_forbidden");

    const noOllamaUrl = await call("evals/investigation", "POST", {
      targets: [{ kind: "api", provider: "ollama", model: "local-fixture" }],
      maxCalls: 10,
      consentToSend: true,
      consentToCost: true,
    });
    assert.equal(noOllamaUrl.status, 400);
    assert.equal(noOllamaUrl.body.error, "eval_target_url_forbidden");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("evals runner scores distinct metered judge while keeping target cost isolated, and HTTP enforces per-owner single-flight lock + usage metering", async t => {
  const er01 = singleTurnCases.find(c => c.id === "er-01")!;
  let judgeCalls = 0;
  const [judgedRun] = await runEvalMatrix({
    caseIds: ["er-01"],
    targets: [{ kind: "api", model: "gpt-5.4" }],
    judge: { kind: "api", model: "deepseek-reasoner", label: "synthetic-judge" },
  }, {
    deps: {
      pricingCatalog: seedCatalog,
      apiInvoke: async ({ target }) => {
        if (target.model === "deepseek-reasoner") {
          judgeCalls += 1;
          return {
            text: '{"expressionConciseness":5,"questionValue":5,"domainDepth":5,"rationale":"严谨"}',
            usage: { inputTokens: 200, outputTokens: 50 },
          };
        }
        return {
          text: er01.goldenPassOutput,
          usage: { inputTokens: 100, outputTokens: 25 },
        };
      },
    },
  });
  assert.equal(judgeCalls, 1);
  assert.equal(judgedRun!.cases[0]!.judge?.average, 5);
  assert.equal(judgedRun!.cases[0]!.cost.inputTokens, 300);
  assert.equal(judgedRun!.cases[0]!.cost.outputTokens, 75);
  assert.equal(judgedRun!.cases[0]!.cost.totalTokens, 375);
  assert.equal(judgedRun!.totalInputTokens, 300);
  assert.equal(judgedRun!.totalOutputTokens, 75);
  assert.ok(judgedRun!.estimatedCostUsd > 0);

  // Per-owner single-flight lock returns 429 eval_run_already_active for concurrent run
  const dir = tempDir(t);
  let releaseFirst!: () => void;
  let markFirstEntered!: () => void;
  const firstEntered = new Promise<void>(resolve => { markFirstEntered = resolve; });
  const originalListen = t.mock.method(http.Server.prototype, "listen", function (this: http.Server) { return this; });
  let server: http.Server;
  try {
    server = createAgentServer({
      port: 0,
      host: "127.0.0.1",
      allowedOrigins: [],
      authToken: "eval-lock-token",
      checkpointer: new MemorySaver() as never,
      identityDirectory: path.join(dir, "accounts"),
      pricingDbPath: path.join(dir, "pricing.sqlite"),
      pricingSyncEnabled: false,
      evalDbPath: path.join(dir, "eval-runs.sqlite"),
      evalApiInvoke: async () => {
        markFirstEntered();
        await new Promise<void>(r => { releaseFirst = r; });
        return { text: er01.goldenPassOutput, usage: { inputTokens: 10, outputTokens: 5 } };
      },
    });
  } finally {
    originalListen.mock.restore();
  }
  const handle = server.listeners("request")[0]!;
  const send = async (route: string, method: string, input: unknown, hdrs: Record<string, string> = {}) => {
    const request = Object.assign(Readable.from(input === undefined ? [] : [Buffer.from(JSON.stringify(input))]), {
      method,
      url: `/api/v1/agent/${route}`,
      socket: { remoteAddress: "127.0.0.1" },
      headers: { authorization: "Bearer eval-lock-token", ...hdrs },
    });
    const headers = new Map<string, string>();
    let status = 0;
    let body: any;
    await Reflect.apply(handle, server, [
      request,
      {
        writableEnded: false,
        setHeader: (n: string, v: string) => headers.set(n.toLowerCase(), v),
        writeHead: (c: number) => { status = c; },
        end: (txt: string) => { body = JSON.parse(txt); },
      },
    ]);
    return { status, body, headers };
  };
  try {
    const reg = await send("identity/register", "POST", { username: "lock-owner", password: "synthetic-lock-password-2026", displayName: "Lock" });
    const cookie = reg.headers.get("set-cookie")?.split(";")[0] ?? "";
    const ownerId = reg.body.principal.id as string;
    const firstPromise = send("evals/run", "POST", { targets: [{ kind: "api", model: "gpt-5.4" }], caseIds: ["er-01"], consentToSend: true }, { cookie, "x-betterme-owner": ownerId });
    await firstEntered;
    const secondRes = await send("evals/run", "POST", { targets: [{ kind: "replay", mode: "meta_verify" }], caseIds: ["er-01"] }, { cookie, "x-betterme-owner": ownerId });
    assert.equal(secondRes.status, 429);
    assert.equal(secondRes.body.error, "eval_run_already_active");
    releaseFirst();
    const firstRes = await firstPromise;
    assert.equal(firstRes.status, 200);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
  }
});
