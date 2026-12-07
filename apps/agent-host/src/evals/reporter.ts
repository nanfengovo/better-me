import type {
  EvalCaseDiff,
  EvalDiffReport,
  EvalRunDetail,
  EvalRunSummary,
} from "@better-me/agent-contracts";
import { formatUsdCost } from "@better-me/core";
import type { RoganGladenEstimate } from "./rogan-gladen.js";

const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const signedPct = (delta: number) => `${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;
const signedNum = (delta: number, digits = 1) => `${delta >= 0 ? "+" : ""}${delta.toFixed(digits)}`;

export function diffEvalRuns(base: EvalRunDetail, candidate: EvalRunDetail): EvalDiffReport {
  const baseById = new Map(base.cases.map(item => [item.caseId, item]));
  const candidateById = new Map(candidate.cases.map(item => [item.caseId, item]));
  const allIds = [...new Set([...baseById.keys(), ...candidateById.keys()])];

  const cases: EvalCaseDiff[] = [];
  let regressedCount = 0;
  let improvedCount = 0;
  let unchangedCount = 0;

  for (const caseId of allIds) {
    const a = baseById.get(caseId);
    const b = candidateById.get(caseId);
    if (!a && b) {
      cases.push({
        caseId,
        suite: b.suite,
        title: b.title,
        change: "added",
        candidateStatus: b.status,
        candidateScore: b.domainScore,
        scoreDelta: b.domainScore,
        latencyDeltaMs: b.latencyMs,
        newFailedGates: b.hardGates.filter(g => !g.passed).map(g => g.id),
        resolvedFailedGates: [],
      });
      continue;
    }
    if (a && !b) {
      cases.push({
        caseId,
        suite: a.suite,
        title: a.title,
        change: "removed",
        baseStatus: a.status,
        baseScore: a.domainScore,
        scoreDelta: -a.domainScore,
        latencyDeltaMs: -a.latencyMs,
        newFailedGates: [],
        resolvedFailedGates: a.hardGates.filter(g => !g.passed).map(g => g.id),
      });
      continue;
    }
    if (!a || !b) continue;

    const baseFailed = new Set(a.hardGates.filter(g => !g.passed).map(g => g.id));
    const candFailed = new Set(b.hardGates.filter(g => !g.passed).map(g => g.id));
    const newFailedGates = [...candFailed].filter(id => !baseFailed.has(id));
    const resolvedFailedGates = [...baseFailed].filter(id => !candFailed.has(id));
    const scoreDelta = Math.round((b.domainScore - a.domainScore) * 10) / 10;
    const latencyDeltaMs = Math.round(b.latencyMs - a.latencyMs);

    let change: EvalCaseDiff["change"] = "unchanged";
    if ((a.status === "passed" && b.status !== "passed") || newFailedGates.length > 0 || scoreDelta <= -5) {
      change = "regressed";
      regressedCount++;
    } else if ((a.status !== "passed" && b.status === "passed") || resolvedFailedGates.length > 0 || scoreDelta >= 5) {
      change = "improved";
      improvedCount++;
    } else {
      unchangedCount++;
    }

    cases.push({
      caseId,
      suite: b.suite,
      title: b.title,
      change,
      baseStatus: a.status,
      candidateStatus: b.status,
      baseScore: a.domainScore,
      candidateScore: b.domainScore,
      scoreDelta,
      latencyDeltaMs,
      newFailedGates,
      resolvedFailedGates,
    });
  }

  const { cases: _baseCases, ...baseSummary } = base;
  const { cases: _candCases, ...candSummary } = candidate;
  void _baseCases;
  void _candCases;

  return {
    base: baseSummary,
    candidate: candSummary,
    hardGatePassRateDelta: Number((candidate.hardGatePassRate - base.hardGatePassRate).toFixed(4)),
    firstPassSchemaRateDelta: Number((candidate.firstPassSchemaRate - base.firstPassSchemaRate).toFixed(4)),
    avgDomainScoreDelta: Number((candidate.avgDomainScore - base.avgDomainScore).toFixed(1)),
    p95LatencyDeltaMs: Math.round(candidate.p95LatencyMs - base.p95LatencyMs),
    estimatedCostDeltaUsd: Number((candidate.estimatedCostUsd - base.estimatedCostUsd).toFixed(6)),
    regressedCount,
    improvedCount,
    unchangedCount,
    cases,
  };
}

export function formatRunsTable(runs: readonly EvalRunSummary[]): string {
  if (!runs.length) return "No eval runs recorded.";
  const headers = [
    "Run ID",
    "Target",
    "Passed",
    "HardGate",
    "1stJSON",
    "Score",
    "Halluc/Sec",
    "P95",
    "Cost",
  ];
  const rows = runs.map(run => {
    const costText = run.target.kind === "replay"
      ? "$0.00 (replay)"
      : run.estimatedCostUsd > 0
        ? formatUsdCost(run.estimatedCostUsd)
        : run.localReferenceUsd > 0
          ? `$0.00 (省 ${formatUsdCost(run.localReferenceUsd)})`
          : "$0.00";
    return [
      run.id,
      run.target.label,
      `${run.passedCases}/${run.totalCases}`,
      pct(run.hardGatePassRate),
      pct(run.firstPassSchemaRate),
      run.avgDomainScore.toFixed(1),
      `${run.hallucinationFailures}/${run.securityFailures}`,
      `${run.p95LatencyMs}ms`,
      costText,
    ];
  });

  const widths = headers.map((header, col) =>
    Math.max(header.length, ...rows.map(row => row[col]!.length)),
  );
  const pad = (row: string[]) => row.map((cell, col) => cell.padEnd(widths[col]!)).join(" | ");
  const divider = widths.map(w => "-".repeat(w)).join("-+-");
  return [pad(headers), divider, ...rows.map(pad)].join("\n");
}

export function formatDiffText(diff: EvalDiffReport): string {
  const lines: string[] = [
    `Diff: ${diff.base.id} (${diff.base.target.label})  -->  ${diff.candidate.id} (${diff.candidate.target.label})`,
    `HardGate: ${pct(diff.base.hardGatePassRate)} -> ${pct(diff.candidate.hardGatePassRate)} (${signedPct(diff.hardGatePassRateDelta)})`,
    `1stJSON : ${pct(diff.base.firstPassSchemaRate)} -> ${pct(diff.candidate.firstPassSchemaRate)} (${signedPct(diff.firstPassSchemaRateDelta)})`,
    `Score   : ${diff.base.avgDomainScore.toFixed(1)} -> ${diff.candidate.avgDomainScore.toFixed(1)} (${signedNum(diff.avgDomainScoreDelta)})`,
    `P95     : ${diff.base.p95LatencyMs}ms -> ${diff.candidate.p95LatencyMs}ms (${signedNum(diff.p95LatencyDeltaMs, 0)}ms)`,
    `Cost    : ${formatUsdCost(diff.base.estimatedCostUsd)} -> ${formatUsdCost(diff.candidate.estimatedCostUsd)}`,
    `Cases   : regressed=${diff.regressedCount}, improved=${diff.improvedCount}, unchanged=${diff.unchangedCount}`,
  ];

  const notable = diff.cases.filter(c => c.change !== "unchanged");
  if (notable.length) {
    lines.push("", "Changed cases:");
    for (const item of notable) {
      const tag = item.change === "regressed" ? "[REGRESSED]" : item.change === "improved" ? "[IMPROVED]" : `[${item.change.toUpperCase()}]`;
      const extra = item.newFailedGates.length
        ? ` newFailed=[${item.newFailedGates.join(",")}]`
        : item.resolvedFailedGates.length
          ? ` fixed=[${item.resolvedFailedGates.join(",")}]`
          : "";
      lines.push(
        `  ${tag} ${item.caseId} ${item.title}: ${item.baseStatus ?? "-"} -> ${item.candidateStatus ?? "-"} (score ${signedNum(item.scoreDelta)})${extra}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatRoganGladenSummary(estimate: RoganGladenEstimate): string {
  const ci = `[${pct(estimate.ci95[0])}, ${pct(estimate.ci95[1])}]`;
  const warn = estimate.warning ? ` | warning=${estimate.warning}` : "";
  return `Rogan-Gladen: raw=${pct(estimate.rawPositiveRate)} -> adjusted=${pct(estimate.adjustedRate)} (95% CI ${ci}, q1=${estimate.sensitivity.toFixed(2)}, q0=${estimate.specificity.toFixed(2)}, n=${estimate.sampleSize})${warn}`;
}

export function formatMarkdownReport(
  runs: readonly EvalRunDetail[],
  diff?: EvalDiffReport,
  frontier?: { roganGladen?: RoganGladenEstimate; passPowerK?: { k: number; score: number } },
): string {
  const lines: string[] = [
    "# BetterMe Domain Eval Report",
    "",
    `Generated at: ${new Date().toISOString()}`,
    "",
    "## Summary Matrix",
    "",
    "| Run ID | Target | Passed | Hard-Gate | 1st-Pass JSON | Domain Score | Halluc / Sec | P95 Latency | Est. Cost |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const run of runs) {
    const cost = run.estimatedCostUsd > 0
      ? formatUsdCost(run.estimatedCostUsd)
      : run.localReferenceUsd > 0
        ? `\\$0.00 (ref ${formatUsdCost(run.localReferenceUsd)})`
        : "\\$0.00";
    lines.push(
      `| \`${run.id}\` | ${run.target.label} | ${run.passedCases}/${run.totalCases} | ${pct(run.hardGatePassRate)} | ${pct(run.firstPassSchemaRate)} | ${run.avgDomainScore.toFixed(1)} | ${run.hallucinationFailures}/${run.securityFailures} | ${run.p95LatencyMs}ms | ${cost} |`,
    );
  }

  for (const run of runs) {
    lines.push("", `## Run \`${run.id}\` — ${run.target.label}`, "");
    if (run.metaVerification) {
      lines.push(
        `- **Meta-Eval Fail Fixture Catch Rate**: ${run.metaVerification.exactGateMatches}/${run.metaVerification.totalFailFixtures} (${pct(run.metaVerification.catchRate)})`,
        "",
      );
    }
    lines.push(
      "| Suite | Passed | Hard-Gate | 1st-Pass JSON | Avg Score | Avg Latency |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const suite of run.bySuite) {
      lines.push(
        `| \`${suite.suite}\` | ${suite.passed}/${suite.total} | ${pct(suite.hardGatePassRate)} | ${pct(suite.firstPassSchemaRate)} | ${suite.avgDomainScore.toFixed(1)} | ${suite.avgLatencyMs}ms |`,
      );
    }

    const failures = run.cases.filter(c => c.status !== "passed");
    if (failures.length) {
      lines.push("", "### Failed / Error Cases", "");
      for (const item of failures) {
        lines.push(`- **${item.caseId}** (${item.title}): ${item.failureSummary ?? item.status}`);
      }
    }
  }

  if (diff) {
    lines.push("", "## Regression Diff", "", "```text", formatDiffText(diff), "```");
  }

  if (frontier?.passPowerK || frontier?.roganGladen) {
    lines.push("", "## Frontier Reliability & Judge Calibration", "");
    if (frontier.passPowerK) {
      lines.push(`- **pass^${frontier.passPowerK.k}**: ${(frontier.passPowerK.score * 100).toFixed(2)}%`);
    }
    if (frontier.roganGladen) {
      lines.push(`- ${formatRoganGladenSummary(frontier.roganGladen)}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
