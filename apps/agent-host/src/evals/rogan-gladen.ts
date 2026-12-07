export interface RoganGladenInput {
  rawPositiveRate: number;
  sensitivity: number;
  specificity: number;
  sampleSize: number;
}

export interface RoganGladenEstimate {
  rawPositiveRate: number;
  adjustedRate: number;
  ci95: [number, number];
  sensitivity: number;
  specificity: number;
  sampleSize: number;
  informedness: number;
  uncalibrated: boolean;
  warning?: "uncalibrated_judge";
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * R-08: Unbiased combinatorial `pass^k` estimator:
 *   pass^k = C(c, k) / C(n, k)
 * where `n = trialOutcomes.length` and `c = count(true)`.
 */
export function computePassPowerK(trialOutcomes: readonly boolean[], k: number): number {
  if (!Number.isSafeInteger(k) || k < 1) {
    throw new Error("invalid_pass_power_k");
  }
  const n = trialOutcomes.length;
  if (n === 0 || k > n) return 0;
  let c = 0;
  for (const ok of trialOutcomes) {
    if (ok) c++;
  }
  if (c < k) return 0;
  let ratio = 1;
  for (let i = 0; i < k; i++) {
    ratio *= (c - i) / (n - i);
  }
  return Number(clamp01(ratio).toFixed(12));
}

/**
 * R-08: Rogan-Gladen unbiased prevalence estimator for imperfect LLM judges:
 *   adjusted = clamp_[0,1]((p_hat + q0 - 1) / (q1 + q0 - 1))
 * with 95% confidence interval and `uncalibrated_judge` warning when `q1 + q0 <= 1.05`.
 */
export function estimateRoganGladen(input: RoganGladenInput): RoganGladenEstimate {
  const pHat = clamp01(input.rawPositiveRate);
  const q1 = clamp01(input.sensitivity);
  const q0 = clamp01(input.specificity);
  const n = Math.max(1, Math.floor(Number.isFinite(input.sampleSize) ? input.sampleSize : 1));
  const informedness = Number((q1 + q0 - 1).toFixed(12));
  const uncalibrated = q1 + q0 <= 1.05;

  if (informedness <= 0) {
    return {
      rawPositiveRate: pHat,
      adjustedRate: pHat,
      ci95: [0, 1],
      sensitivity: q1,
      specificity: q0,
      sampleSize: n,
      informedness,
      uncalibrated: true,
      warning: "uncalibrated_judge",
    };
  }

  const adjustedRate = Number(clamp01((pHat + q0 - 1) / informedness).toFixed(6));
  const se = Math.sqrt((pHat * (1 - pHat)) / n) / informedness;
  const margin = 1.96 * se;
  const lower = Number(clamp01(adjustedRate - margin).toFixed(6));
  const upper = Number(clamp01(adjustedRate + margin).toFixed(6));

  return {
    rawPositiveRate: pHat,
    adjustedRate,
    ci95: [lower, upper],
    sensitivity: q1,
    specificity: q0,
    sampleSize: n,
    informedness,
    uncalibrated,
    ...(uncalibrated ? { warning: "uncalibrated_judge" as const } : {}),
  };
}
