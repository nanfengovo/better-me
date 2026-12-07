export type ModelTier = 0 | 1 | 2;
export type PrivacyMode = "local_only" | "hybrid" | "cloud_allowed";
export type TaskComplexity = "low" | "medium" | "high";

export interface ParetoModelCandidate {
  id: string;
  tier: ModelTier;
  endpoint: string;
  estimatedCostUsd: number;
  estimatedLatencyMs: number;
  qualityScore: number;
  isLocalLoopback?: boolean;
}

export interface ParetoRouteChainResult {
  privacyMode: PrivacyMode;
  taskComplexity: TaskComplexity;
  budgetRemainingUsd: number;
  chain: ParetoModelCandidate[];
  excludedCloudCount: number;
  excludedOverBudgetCount: number;
  blockedReason?: "no_verified_local_candidate" | "no_candidate_within_budget";
}

export interface HardGateValidationResult {
  ok: boolean;
  reason?: string;
}

export interface CascadeAttemptRecord {
  candidateId: string;
  tier: ModelTier;
  costUsd: number;
  gatePassed: boolean;
  reason?: string;
}

export interface HardGateCascadeResult<TOutput> {
  ok: boolean;
  selectedCandidate?: ParetoModelCandidate;
  output?: TOutput;
  escalations: number;
  totalCostUsd: number;
  remainingBudgetUsd: number;
  attempts: CascadeAttemptRecord[];
  blockedReason?: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * Hard Privacy Invariant check: verifies that a candidate is a Tier-0 local
 * loopback endpoint (`http://127.0.0.1` / `localhost` / `[::1]`).
 */
export function isVerifiedLoopbackCandidate(candidate: ParetoModelCandidate): boolean {
  if (candidate.tier !== 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(candidate.endpoint);
  } catch {
    return false;
  }
  const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(cleanHost) && !parsed.username && !parsed.password;
}

function dominates(a: ParetoModelCandidate, b: ParetoModelCandidate): boolean {
  const noWorse =
    a.estimatedCostUsd <= b.estimatedCostUsd &&
    a.estimatedLatencyMs <= b.estimatedLatencyMs &&
    a.qualityScore >= b.qualityScore;
  const strictlyBetter =
    a.estimatedCostUsd < b.estimatedCostUsd ||
    a.estimatedLatencyMs < b.estimatedLatencyMs ||
    a.qualityScore > b.qualityScore;
  return noWorse && strictlyBetter;
}

function computeParetoFrontier(pool: readonly ParetoModelCandidate[]): ParetoModelCandidate[] {
  return pool.filter((candidate, idx) =>
    !pool.some((other, otherIdx) => idx !== otherIdx && dominates(other, candidate)),
  );
}

/**
 * R-06: Privacy-Bounded 3-Tier Pareto Router.
 * - When `privacyMode === "local_only"`, ONLY verified loopback Tier-0 models enter the pool (`0` cloud candidates).
 * - Otherwise constructs a Pareto-efficient escalation chain `Tier-0 -> Tier-1 -> Tier-2` within `budgetRemainingUsd`.
 */
export function selectParetoRouteChain(input: {
  candidates: readonly ParetoModelCandidate[];
  privacyMode: PrivacyMode;
  taskComplexity: TaskComplexity;
  budgetRemainingUsd: number;
}): ParetoRouteChainResult {
  const budget = Math.max(0, Number.isFinite(input.budgetRemainingUsd) ? input.budgetRemainingUsd : 0);
  let excludedCloudCount = 0;

  const privacyFiltered = input.candidates.filter((candidate) => {
    if (input.privacyMode === "local_only") {
      const local = isVerifiedLoopbackCandidate(candidate);
      if (!local) excludedCloudCount++;
      return local;
    }
    if (candidate.tier === 0 && !isVerifiedLoopbackCandidate(candidate)) {
      return false;
    }
    return true;
  });

  if (privacyFiltered.length === 0) {
    return {
      privacyMode: input.privacyMode,
      taskComplexity: input.taskComplexity,
      budgetRemainingUsd: budget,
      chain: [],
      excludedCloudCount,
      excludedOverBudgetCount: 0,
      blockedReason: input.privacyMode === "local_only" ? "no_verified_local_candidate" : "no_candidate_within_budget",
    };
  }

  let excludedOverBudgetCount = 0;
  const affordable = privacyFiltered.filter((c) => {
    if (c.estimatedCostUsd > budget) {
      excludedOverBudgetCount++;
      return false;
    }
    return true;
  });

  if (affordable.length === 0) {
    return {
      privacyMode: input.privacyMode,
      taskComplexity: input.taskComplexity,
      budgetRemainingUsd: budget,
      chain: [],
      excludedCloudCount,
      excludedOverBudgetCount,
      blockedReason: "no_candidate_within_budget",
    };
  }

  // Pick Pareto-efficient representative(s) per tier in strict Tier-0 -> Tier-1 -> Tier-2 order.
  const chain: ParetoModelCandidate[] = [];
  for (const tier of [0, 1, 2] as const) {
    const tierCandidates = affordable.filter((c) => c.tier === tier);
    if (tierCandidates.length === 0) continue;
    const frontier = computeParetoFrontier(tierCandidates);
    frontier.sort((a, b) => {
      if (input.taskComplexity === "high") {
        return b.qualityScore - a.qualityScore || a.estimatedCostUsd - b.estimatedCostUsd || a.estimatedLatencyMs - b.estimatedLatencyMs || a.id.localeCompare(b.id);
      }
      return a.estimatedCostUsd - b.estimatedCostUsd || a.estimatedLatencyMs - b.estimatedLatencyMs || b.qualityScore - a.qualityScore || a.id.localeCompare(b.id);
    });
    chain.push(frontier[0]!);
  }

  return {
    privacyMode: input.privacyMode,
    taskComplexity: input.taskComplexity,
    budgetRemainingUsd: budget,
    chain,
    excludedCloudCount,
    excludedOverBudgetCount,
  };
}

/**
 * R-06: Execute `Tier 0 -> Tier 1 -> Tier 2` cascade, escalating to Tier `i + 1`
 * ONLY when deterministic hard gates (Zod / `grounding.ts`) fail and remaining budget permits.
 */
export async function executeWithHardGateCascade<TOutput>(input: {
  candidates: readonly ParetoModelCandidate[];
  privacyMode: PrivacyMode;
  taskComplexity: TaskComplexity;
  budgetRemainingUsd: number;
  invoke: (candidate: ParetoModelCandidate) => Promise<TOutput>;
  validate: (output: TOutput, candidate: ParetoModelCandidate) => Promise<HardGateValidationResult> | HardGateValidationResult;
}): Promise<HardGateCascadeResult<TOutput>> {
  const plan = selectParetoRouteChain({
    candidates: input.candidates,
    privacyMode: input.privacyMode,
    taskComplexity: input.taskComplexity,
    budgetRemainingUsd: input.budgetRemainingUsd,
  });

  if (plan.chain.length === 0) {
    return {
      ok: false,
      escalations: 0,
      totalCostUsd: 0,
      remainingBudgetUsd: plan.budgetRemainingUsd,
      attempts: [],
      blockedReason: plan.blockedReason,
    };
  }

  let remainingBudget = plan.budgetRemainingUsd;
  let totalCostUsd = 0;
  const attempts: CascadeAttemptRecord[] = [];

  for (let idx = 0; idx < plan.chain.length; idx++) {
    const candidate = plan.chain[idx]!;
    if (input.privacyMode === "local_only" && !isVerifiedLoopbackCandidate(candidate)) {
      return {
        ok: false,
        escalations: Math.max(0, attempts.length - 1),
        totalCostUsd,
        remainingBudgetUsd: remainingBudget,
        attempts,
        blockedReason: "privacy_invariant_violation",
      };
    }
    if (candidate.estimatedCostUsd > remainingBudget + 1e-12) {
      return {
        ok: false,
        escalations: Math.max(0, attempts.length - 1),
        totalCostUsd,
        remainingBudgetUsd: remainingBudget,
        attempts,
        blockedReason: "budget_exhausted_before_escalation",
      };
    }

    const output = await input.invoke(candidate);
    totalCostUsd = Number((totalCostUsd + candidate.estimatedCostUsd).toFixed(6));
    remainingBudget = Math.max(0, Number((remainingBudget - candidate.estimatedCostUsd).toFixed(6)));

    const gate = await input.validate(output, candidate);
    attempts.push({
      candidateId: candidate.id,
      tier: candidate.tier,
      costUsd: candidate.estimatedCostUsd,
      gatePassed: gate.ok,
      ...(gate.reason ? { reason: gate.reason } : {}),
    });

    if (gate.ok) {
      return {
        ok: true,
        selectedCandidate: candidate,
        output,
        escalations: idx,
        totalCostUsd,
        remainingBudgetUsd: remainingBudget,
        attempts,
      };
    }
  }

  return {
    ok: false,
    escalations: Math.max(0, attempts.length - 1),
    totalCostUsd,
    remainingBudgetUsd: remainingBudget,
    attempts,
    blockedReason: attempts.at(-1)?.reason ?? "hard_gate_failed_all_tiers",
  };
}
