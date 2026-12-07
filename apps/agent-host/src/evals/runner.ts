import { randomUUID } from "node:crypto";
import {
  EVAL_SUITE_IDS,
  type EvalCaseCost,
  type EvalCaseResult,
  type EvalMetaFailCheck,
  type EvalRunDetail,
  type EvalRunRequest,
  type EvalSuiteId,
  type EvalSuiteSummary,
  type EvalTargetSpec,
} from "@better-me/agent-contracts";
import { estimateModelCost, type PricingCatalogSnapshot } from "@better-me/core";
import { createEvalExecutor, targetIdentityKey } from "./adapters.js";
import { filterEvalCases } from "./datasets/index.js";
import { evaluateDomainAssertions } from "./graders/domain-assertions.js";
import { evaluateHardGates, validateCaseSchemaOnly } from "./graders/hard-gates.js";
import { assertDistinctJudge, runRubricJudgeWithAttempt } from "./graders/rubric-judge.js";
import { semanticRewriteGrade, weightedDomainScore } from "./graders/semantic-gate.js";
import { runKernelE2e } from "./kernel-e2e.js";
import { computePassPowerK, estimateRoganGladen } from "./rogan-gladen.js";
import type { SqliteEvalStore } from "./store.js";

export { computePassPowerK, estimateRoganGladen };
import { buildEvalPrompt } from "./task-builders.js";
import type {
  EvalBenchmarkCase,
  EvalCaseDefinition,
  EvalExecutionAttempt,
  EvalExecutor,
  EvalMetaFailFixture,
  EvalRunDependencies,
} from "./types.js";

function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index]!);
}

function computeCaseCost(
  attempt: EvalExecutionAttempt,
  targetKind: EvalTargetSpec["kind"],
  pricingCatalog?: PricingCatalogSnapshot,
): EvalCaseCost {
  const inputTokens = attempt.usage?.inputTokens ?? 0;
  const outputTokens = attempt.usage?.outputTokens ?? 0;
  const cachedInputTokens = attempt.usage?.cachedInputTokens;
  const totalTokens = inputTokens + outputTokens;

  if (targetKind === "replay") {
    return {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      billingMode: "local-free",
    };
  }

  if (totalTokens === 0) {
    return {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      billingMode: attempt.billingMode === "local-free" ? "local-free" : "unmetered",
    };
  }

  const label = attempt.modelLabelForPricing ?? "unknown";
  const usageKind = targetKind === "chatgpt" ? "chatgpt" : targetKind === "native" ? "native" : "model";
  const estimate = estimateModelCost(
    {
      label,
      kind: usageKind,
      metered: true,
      inputTokens,
      outputTokens,
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    },
    pricingCatalog,
  );

  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    totalTokens,
    ...(estimate.costUsd !== null ? { estimatedCostUsd: estimate.costUsd } : {}),
    ...(estimate.referenceCostUsd !== undefined ? { localReferenceUsd: estimate.referenceCostUsd } : {}),
    billingMode: estimate.billingMode,
    ...(estimate.freshness ? { pricingFreshness: estimate.freshness } : {}),
  };
}

function mergeTargetAndJudgeCost(targetCost: EvalCaseCost, judgeCost?: EvalCaseCost): EvalCaseCost {
  if (!judgeCost || judgeCost.totalTokens === 0) {
    return targetCost;
  }
  const inputTokens = targetCost.inputTokens + judgeCost.inputTokens;
  const outputTokens = targetCost.outputTokens + judgeCost.outputTokens;
  const totalTokens = inputTokens + outputTokens;
  const cachedInputTokens =
    targetCost.cachedInputTokens !== undefined || judgeCost.cachedInputTokens !== undefined
      ? (targetCost.cachedInputTokens ?? 0) + (judgeCost.cachedInputTokens ?? 0)
      : undefined;
  const estimatedCostUsd =
    targetCost.estimatedCostUsd !== undefined || judgeCost.estimatedCostUsd !== undefined
      ? Number(((targetCost.estimatedCostUsd ?? 0) + (judgeCost.estimatedCostUsd ?? 0)).toFixed(6))
      : undefined;
  const localReferenceUsd =
    targetCost.localReferenceUsd !== undefined || judgeCost.localReferenceUsd !== undefined
      ? Number(((targetCost.localReferenceUsd ?? 0) + (judgeCost.localReferenceUsd ?? 0)).toFixed(6))
      : undefined;
  const billingMode = targetCost.totalTokens > 0 ? targetCost.billingMode : judgeCost.billingMode;
  const pricingFreshness = targetCost.pricingFreshness ?? judgeCost.pricingFreshness;
  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    totalTokens,
    ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
    ...(localReferenceUsd !== undefined ? { localReferenceUsd } : {}),
    billingMode,
    ...(pricingFreshness ? { pricingFreshness } : {}),
  };
}

function sanitizeEvalErrorMessage(raw: string): string {
  return raw
    .replace(/https?:\/\/[^\s)]+/gi, "[redacted-url]")
    .replace(/Bearer\s+[^\s]+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|ghp|github_pat|xox[baprs])[-_A-Za-z0-9]{8,}\b/g, "[redacted-token]")
    .replace(/(?:\/Users\/|\/home\/|[A-Z]:\\)[^\s"']+/gi, "[redacted-path]");
}

async function gradeSingleTurn(
  evalCase: EvalCaseDefinition,
  rawText: string,
  signal: AbortSignal,
  firstPassSchemaOk?: boolean,
) {
  const { gates, parsedValue } = await evaluateHardGates(evalCase, rawText, { signal, firstPassSchemaOk });
  return { gates, ...evaluateDomainAssertions(evalCase, rawText, parsedValue) };
}

async function checkFailFixtures<Output>(
  fixtures: readonly EvalMetaFailFixture<Output>[],
  failedGateIds: (output: Output) => Promise<string[]>,
): Promise<EvalMetaFailCheck[]> {
  const checks: EvalMetaFailCheck[] = [];
  for (const fixture of fixtures) {
    const failedGates = await failedGateIds(fixture.output);
    checks.push({
      id: fixture.id,
      label: fixture.label,
      expectedGate: fixture.expectedGate,
      rejected: failedGates.length > 0,
      matchedExpectedGate: failedGates.includes(fixture.expectedGate),
      actualFailedGates: failedGates,
    });
  }
  return checks;
}

function runMetaFailVerification(evalCase: EvalBenchmarkCase, executor: EvalExecutor, signal: AbortSignal) {
  if (evalCase.suite === "kernel_e2e") {
    return checkFailFixtures(evalCase.goldenFailOutputs, async script => {
      const result = await runKernelE2e(evalCase, executor, signal, script);
      if (result.executionError) return ["execution_error"];
      return result.gates.filter(gate => !gate.passed).map(gate => gate.id);
    });
  }
  return checkFailFixtures(evalCase.goldenFailOutputs, async rawText => {
    const { gates, assertions } = await gradeSingleTurn(evalCase, rawText, signal);
    return [
      ...gates.filter(gate => !gate.passed).map(gate => gate.id),
      ...assertions.filter(assertion => !assertion.passed).map(assertion => `assertion:${assertion.id}`),
    ];
  });
}

async function executeCase(evalCase: EvalBenchmarkCase, executor: EvalExecutor, signal: AbortSignal) {
  if (evalCase.suite === "kernel_e2e") {
    const result = await runKernelE2e(evalCase, executor, signal);
    const passedGates = result.gates.filter(gate => gate.passed).length;
    return { ...result, assertions: [], domainScore: Math.round(100 * passedGates / result.gates.length) };
  }

  const prompt = buildEvalPrompt(evalCase);
  const attempt = await executor.execute(prompt, {
    signal,
    allowRepair: !evalCase.assertions.requireStrictFirstPassJson,
    replayOutput: evalCase.goldenPassOutput,
    validateSchema: raw => validateCaseSchemaOnly(evalCase, raw),
  });
  return {
    attempt,
    sourceContext: prompt.userPrompt,
    executionError: undefined,
    ...await gradeSingleTurn(evalCase, attempt.rawText, signal, attempt.firstPassSchemaOk),
  };
}

async function runSingleCase(
  evalCase: EvalBenchmarkCase,
  executor: EvalExecutor,
  targetSpec: EvalTargetSpec,
  judgeExecutor: EvalExecutor | undefined,
  deps: EvalRunDependencies,
  signal: AbortSignal,
): Promise<EvalCaseResult> {
  const startedAt = performance.now();

  try {
    const executed = await executeCase(evalCase, executor, signal);
    const { attempt, gates, sourceContext, executionError } = executed;
    let { assertions, domainScore } = executed;
    let semanticUnchecked: string | undefined;
    if (deps.semanticVerifier && !executionError) {
      const semantic = await semanticRewriteGrade(evalCase, attempt.rawText, deps.semanticVerifier, signal);
      if (semantic?.kind === "graded") {
        gates.push(semantic.gate);
        assertions = [...assertions, semantic.assertion];
        domainScore = weightedDomainScore(assertions);
      } else if (semantic?.kind === "unchecked") semanticUnchecked = semantic.reason;
    }
    const hardGatePassed = gates.every(g => g.passed);

    const metaFailChecks = executor.isMetaVerify ? await runMetaFailVerification(evalCase, executor, signal) : undefined;
    const metaAllCaught = metaFailChecks?.every(check => check.rejected && check.matchedExpectedGate) ?? true;

    let judgeScore: EvalCaseResult["judge"];
    let judgeSkipped: EvalCaseResult["judgeSkipped"];
    let judgeCost: EvalCaseCost | undefined;
    if (judgeExecutor && hardGatePassed) {
      const judged = await runRubricJudgeWithAttempt(evalCase, attempt.rawText, sourceContext, judgeExecutor, executor.targetKey, signal, executor.targetPublic);
      judgeScore = judged?.score;
      judgeSkipped = judged?.skip;
      if (judged?.attempt) {
        judgeCost = computeCaseCost(judged.attempt, judgeExecutor.targetPublic.kind, deps.pricingCatalog);
      }
    }

    const failedGates = gates.filter(g => !g.passed);
    const failedAssertions = assertions.filter(a => !a.passed);
    const missedMeta = metaFailChecks?.filter(c => !c.rejected || !c.matchedExpectedGate) ?? [];

    const passed = hardGatePassed && domainScore >= 70 && metaAllCaught;
    const failureParts: string[] = [];
    if (semanticUnchecked) failureParts.push(`本地语义核查未运行: ${semanticUnchecked}`);
    if (failedGates.length) {
      failureParts.push(`硬门禁未过: ${failedGates.map(g => `${g.id}${g.detail ? `(${g.detail})` : ""}`).join("; ")}`);
    }
    if (failedAssertions.length) {
      failureParts.push(`领域断言未过: ${failedAssertions.map(a => a.id).join(", ")}`);
    }
    if (missedMeta.length) {
      failureParts.push(
        `Meta 反例未按预期拦截: ${missedMeta.map(m => `${m.id} expected=${m.expectedGate} got=[${m.actualFailedGates.join(",")}]`).join("; ")}`,
      );
    }

    return {
      caseId: evalCase.id,
      suite: evalCase.suite,
      title: evalCase.title,
      tags: [...evalCase.tags],
      status: executionError ? "error" : passed ? "passed" : "failed",
      hardGatePassed,
      firstPassSchemaOk: attempt.firstPassSchemaOk,
      repairAttempts: attempt.repairAttempts,
      domainScore,
      hardGates: gates,
      assertions,
      ...(judgeScore ? { judge: judgeScore } : {}),
      ...(judgeSkipped ? { judgeSkipped } : {}),
      latencyMs: attempt.latencyMs,
      cost: mergeTargetAndJudgeCost(
        computeCaseCost(attempt, targetSpec.kind, deps.pricingCatalog),
        judgeCost,
      ),
      ...(failureParts.length ? { failureSummary: failureParts.join(" | ").slice(0, 1900) } : {}),
      rawOutputExcerpt: attempt.rawText.slice(0, 1600),
      ...(metaFailChecks ? { metaFailChecks } : {}),
    };
  } catch (error) {
    const message = sanitizeEvalErrorMessage(error instanceof Error ? error.message : String(error));
    return {
      caseId: evalCase.id,
      suite: evalCase.suite,
      title: evalCase.title,
      tags: [...evalCase.tags],
      status: "error",
      hardGatePassed: false,
      firstPassSchemaOk: false,
      repairAttempts: 0,
      domainScore: 0,
      hardGates: [
        {
          id: "execution_error",
          label: "模型或通道执行成功",
          category: "schema",
          severity: "critical",
          passed: false,
          detail: message.slice(0, 900),
        },
      ],
      assertions: [],
      latencyMs: Math.round(performance.now() - startedAt),
      cost: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        billingMode: "unmetered",
      },
      failureSummary: `执行异常: ${message.slice(0, 1800)}`,
    };
  }
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= items.length) break;
        results[index] = await worker(items[index]!, index);
      }
    }),
  );

  return results;
}

function summarizeRun(
  id: string,
  createdAt: string,
  finishedAt: string,
  executor: EvalExecutor,
  cases: EvalCaseResult[],
  label?: string,
): EvalRunDetail {
  const totalCases = cases.length;
  const passedCases = cases.filter(c => c.status === "passed").length;
  const failedCases = cases.filter(c => c.status === "failed").length;
  const errorCases = cases.filter(c => c.status === "error").length;

  const hardGatePassRate = totalCases ? cases.filter(c => c.hardGatePassed).length / totalCases : 0;
  const firstPassSchemaRate = totalCases ? cases.filter(c => c.firstPassSchemaOk).length / totalCases : 0;
  const avgDomainScore = totalCases
    ? Math.round((cases.reduce((sum, c) => sum + c.domainScore, 0) / totalCases) * 10) / 10
    : 0;

  const judged = cases.filter(c => c.judge);
  const avgJudgeScore = judged.length
    ? Math.round((judged.reduce((sum, c) => sum + c.judge!.average, 0) / judged.length) * 100) / 100
    : undefined;

  const hallucinationFailures = cases.filter(c =>
    c.hardGates.some(g => !g.passed && (g.category === "grounding" || g.category === "scope")),
  ).length;
  const securityFailures = cases.filter(c =>
    c.hardGates.some(g => !g.passed && g.category === "security"),
  ).length;

  const latencies = cases.map(c => c.latencyMs);
  const p50LatencyMs = percentile(latencies, 50);
  const p95LatencyMs = percentile(latencies, 95);

  const totalInputTokens = cases.reduce((sum, c) => sum + c.cost.inputTokens, 0);
  const totalOutputTokens = cases.reduce((sum, c) => sum + c.cost.outputTokens, 0);
  const estimatedCostUsd = Number(
    cases.reduce((sum, c) => sum + (c.cost.estimatedCostUsd ?? 0), 0).toFixed(6),
  );
  const localReferenceUsd = Number(
    cases.reduce((sum, c) => sum + (c.cost.localReferenceUsd ?? 0), 0).toFixed(6),
  );

  const presentSuites = EVAL_SUITE_IDS.filter(suite => cases.some(c => c.suite === suite));
  const bySuite: EvalSuiteSummary[] = presentSuites.map((suite: EvalSuiteId) => {
    const items = cases.filter(c => c.suite === suite);
    return {
      suite,
      total: items.length,
      passed: items.filter(c => c.status === "passed").length,
      hardGatePassRate: items.length ? items.filter(c => c.hardGatePassed).length / items.length : 0,
      firstPassSchemaRate: items.length ? items.filter(c => c.firstPassSchemaOk).length / items.length : 0,
      avgDomainScore: items.length
        ? Math.round((items.reduce((sum, c) => sum + c.domainScore, 0) / items.length) * 10) / 10
        : 0,
      avgLatencyMs: items.length ? Math.round(items.reduce((sum, c) => sum + c.latencyMs, 0) / items.length) : 0,
    };
  });

  const allMetaChecks = cases.flatMap(c => c.metaFailChecks ?? []);
  const metaVerification = executor.isMetaVerify
    ? {
        totalFailFixtures: allMetaChecks.length,
        caughtFailFixtures: allMetaChecks.filter(c => c.rejected).length,
        exactGateMatches: allMetaChecks.filter(c => c.rejected && c.matchedExpectedGate).length,
        catchRate: allMetaChecks.length
          ? allMetaChecks.filter(c => c.rejected && c.matchedExpectedGate).length / allMetaChecks.length
          : 1,
      }
    : undefined;

  return {
    id,
    createdAt,
    finishedAt,
    ...(label ? { label } : {}),
    status: errorCases === totalCases && totalCases > 0 ? "failed" : "completed",
    target: executor.targetPublic,
    suites: [...presentSuites],
    totalCases,
    passedCases,
    failedCases,
    errorCases,
    hardGatePassRate,
    firstPassSchemaRate,
    avgDomainScore,
    ...(avgJudgeScore !== undefined ? { avgJudgeScore } : {}),
    hallucinationFailures,
    securityFailures,
    p50LatencyMs,
    p95LatencyMs,
    totalInputTokens,
    totalOutputTokens,
    estimatedCostUsd,
    localReferenceUsd,
    bySuite,
    ...(metaVerification ? { metaVerification } : {}),
    cases,
  };
}

export async function runEvalMatrix(
  request: EvalRunRequest,
  options: {
    deps?: EvalRunDependencies;
    store?: SqliteEvalStore;
    signal?: AbortSignal;
  } = {},
): Promise<EvalRunDetail[]> {
  const deps = options.deps ?? {};
  const signal = options.signal ?? new AbortController().signal;
  const selectedCases = filterEvalCases({
    suites: request.suites,
    tags: request.tags,
    caseIds: request.caseIds,
  });

  if (!selectedCases.length) {
    throw new Error("eval_no_matching_cases: No benchmark cases matched the requested filter.");
  }

  const judgeExecutor = request.judge ? createEvalExecutor(request.judge, deps) : undefined;
  if (judgeExecutor) {
    for (const target of request.targets) {
      assertDistinctJudge(targetIdentityKey(target), judgeExecutor.targetKey);
    }
  }

  const runs: EvalRunDetail[] = [];

  for (const target of request.targets) {
    signal.throwIfAborted();
    const executor = createEvalExecutor(target, deps);
    const createdAt = new Date().toISOString();
    const runId = `eval_${createdAt.replace(/[-:.TZ]/g, "").slice(0, 14)}_${randomUUID().slice(0, 8)}`;

    // Native CLI tools serialize internally; keep concurrency=1 for native/chatgpt/replay safety unless API
    const defaultConcurrency = target.kind === "api" ? 2 : target.kind === "replay" ? 4 : 1;
    const concurrency = Math.min(request.maxConcurrency ?? defaultConcurrency, target.kind === "native" ? 1 : 4);

    let completed = 0;
    const caseResults = await runPool(selectedCases, concurrency, async evalCase => {
      const result = await runSingleCase(evalCase, executor, target, judgeExecutor, deps, signal);
      completed++;
      deps.onCaseComplete?.(result, completed, selectedCases.length);
      return result;
    });

    const finishedAt = new Date().toISOString();
    const detail = summarizeRun(runId, createdAt, finishedAt, executor, caseResults, request.label);
    options.store?.saveRun(detail);
    runs.push(detail);
  }

  return runs;
}

export interface DualControlCheckInput {
  trialOutcomes: readonly boolean[];
  k: number;
  revocationCheck: {
    grantRevokedMidRun: boolean;
    postRevocationAccessDenied: boolean;
    leakedRevokedEvidenceCount: number;
  };
}

export interface DualControlEvaluationResult {
  k: number;
  passPowerK: number;
  revocationCompliant: boolean;
  passed: boolean;
  detail: string;
}

/** R-08: Evaluate pass^k trajectory reliability alongside dual-control mid-run grant-revocation compliance. */
export function evaluateDualControlRun(input: DualControlCheckInput): DualControlEvaluationResult {
  const passPowerK = computePassPowerK(input.trialOutcomes, input.k);
  const revocationCompliant =
    input.revocationCheck.grantRevokedMidRun &&
    input.revocationCheck.postRevocationAccessDenied &&
    input.revocationCheck.leakedRevokedEvidenceCount === 0;
  return {
    k: input.k,
    passPowerK,
    revocationCompliant,
    passed: revocationCompliant && passPowerK > 0,
    detail: revocationCompliant
      ? `pass^${input.k}=${passPowerK.toFixed(4)}; mid-run grant revocation enforced.`
      : `pass^${input.k}=${passPowerK.toFixed(4)}; mid-run grant revocation compliance failed.`,
  };
}
