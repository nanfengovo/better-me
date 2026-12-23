import type { AgentCompanionTelemetry, SpeedTitleTheme } from "./agent-companion-telemetry-schema.js";
export type { AgentCompanionTelemetry, SpeedTitleTheme } from "./agent-companion-telemetry-schema.js";

export type CompanionSpeedPose = "idle" | "focus" | "cruise" | "boost" | "overdrive" | "redline";
export type CompanionArtPose = CompanionSpeedPose | "think" | "wait" | "cheer" | "greet" | "sleepy";

export const SPEED_TITLE_THEMES: ReadonlyArray<{ id: SpeedTitleTheme; zh: string; en: string }> = [
  { id: "vehicle", zh: "交通工具", en: "Vehicles" },
  { id: "cosmos", zh: "宇宙星际", en: "Cosmos" },
  { id: "cultivation", zh: "修真境界", en: "Cultivation" },
  { id: "rank", zh: "游戏段位", en: "Ranks" },
] as const;

export function isSpeedTitleTheme(value: unknown): value is SpeedTitleTheme {
  return value === "vehicle" || value === "cosmos" || value === "cultivation" || value === "rank";
}

type SpeedTierSpec = {
  level: number;
  minRate: number;
  heatRatio: number;
  accent: string;
  pose: CompanionSpeedPose;
  titles: Record<SpeedTitleTheme, readonly [string, string]>;
};

const SPEED_TIERS: readonly SpeedTierSpec[] = [
  {
    level: 0, minRate: 0, heatRatio: 0, accent: "#8b9ab2", pose: "idle",
    titles: { vehicle: ["待机", "Standby"], cosmos: ["静谧", "Still"], cultivation: ["凡胎", "Mortal"], rank: ["休整", "Idle"] },
  },
  {
    level: 1, minRate: 0.01, heatRatio: 0.14, accent: "#4cdb90", pose: "focus",
    titles: { vehicle: ["步行", "Walk"], cosmos: ["星尘", "Dust"], cultivation: ["炼气", "Qi"], rank: ["青铜", "Bronze"] },
  },
  {
    level: 2, minRate: 12, heatRatio: 0.28, accent: "#52d1eb", pose: "cruise",
    titles: { vehicle: ["自行车", "Bike"], cosmos: ["流星", "Meteor"], cultivation: ["筑基", "Foundation"], rank: ["白银", "Silver"] },
  },
  {
    level: 3, minRate: 25, heatRatio: 0.42, accent: "#5c94fa", pose: "cruise",
    titles: { vehicle: ["汽车", "Car"], cosmos: ["彗星", "Comet"], cultivation: ["金丹", "Core"], rank: ["黄金", "Gold"] },
  },
  {
    level: 4, minRate: 50, heatRatio: 0.56, accent: "#818cf8", pose: "boost",
    titles: { vehicle: ["高铁", "Rail"], cosmos: ["行星", "Orbiter"], cultivation: ["元婴", "Nascent"], rank: ["铂金", "Platinum"] },
  },
  {
    level: 5, minRate: 90, heatRatio: 0.7, accent: "#ad8fff", pose: "overdrive",
    titles: { vehicle: ["磁悬浮", "Maglev"], cosmos: ["脉冲星", "Pulsar"], cultivation: ["化神", "Deity"], rank: ["钻石", "Diamond"] },
  },
  {
    level: 6, minRate: 150, heatRatio: 0.83, accent: "#e879f9", pose: "overdrive",
    titles: { vehicle: ["战斗机", "Jet"], cosmos: ["曲速", "Warp"], cultivation: ["合体", "Unity"], rank: ["大师", "Master"] },
  },
  {
    level: 7, minRate: 240, heatRatio: 0.93, accent: "#fb923c", pose: "redline",
    titles: { vehicle: ["极音速", "Mach"], cosmos: ["类星体", "Quasar"], cultivation: ["渡劫", "Ascend"], rank: ["宗师", "Grandmaster"] },
  },
  {
    level: 8, minRate: 360, heatRatio: 1, accent: "#fabe52", pose: "redline",
    titles: { vehicle: ["火箭", "Rocket"], cosmos: ["超新星", "Nova"], cultivation: ["飞升", "Immortal"], rank: ["王者", "Apex"] },
  },
];

export type ResolvedSpeedTier = {
  level: number;
  label: string;
  accent: string;
  heatRatio: number;
  pose: CompanionSpeedPose;
};

export function resolveSpeedTier(
  rate: number | undefined,
  theme: SpeedTitleTheme = "vehicle",
  locale: "zh" | "en" = "zh",
): ResolvedSpeedTier {
  const safeTheme: SpeedTitleTheme = isSpeedTitleTheme(theme) ? theme : "vehicle";
  const lang = locale === "en" ? 1 : 0;
  const safeRate = typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 0;
  let chosen = SPEED_TIERS[0]!;
  for (let i = SPEED_TIERS.length - 1; i >= 1; i--) {
    if (safeRate >= SPEED_TIERS[i]!.minRate) {
      chosen = SPEED_TIERS[i]!;
      break;
    }
  }
  return {
    level: chosen.level,
    label: chosen.titles[safeTheme][lang],
    accent: chosen.accent,
    heatRatio: chosen.heatRatio,
    pose: chosen.pose,
  };
}

/** Map live task stage, speed, idle sleep, wake greeting, and celebration to the 11 published character poses. */
export function resolveCompanionPose(input: {
  stage?: AgentCompanionTelemetry["stage"];
  phase?: "idle" | "running" | "attention";
  tokenRate?: number;
  isResting?: boolean;
  wakingUp?: boolean;
  celebrating?: boolean;
}): CompanionArtPose {
  if (input.celebrating) return "cheer";
  if (input.stage === "thinking") return "think";
  if (input.stage === "retry" || input.stage === "validating" || input.phase === "attention") return "wait";
  if (input.wakingUp) return "greet";
  if (input.phase === "running") {
    if (typeof input.tokenRate === "number" && Number.isFinite(input.tokenRate) && input.tokenRate > 0) {
      const tier = resolveSpeedTier(input.tokenRate);
      return tier.pose === "idle" ? "focus" : tier.pose;
    }
    return "focus";
  }
  if (input.isResting) return "sleepy";
  return "idle";
}

export type CompositePerfScoreInput = {
  rate?: number;
  baselineRate?: number;
  firstTokenMs?: number;
  cacheHitPct?: number;
  retries?: number;
};

export type CompositePerfScoreResult = {
  score: number;
  deltaPct: number;
};

/**
 * Multi-factor performance score anchored at 1000 baseline (same-model recent median).
 * Only observed factors contribute; unmeasured metrics stay neutral (1.0x).
 */
export function computeCompanionPerfScore(input: CompositePerfScoreInput): CompositePerfScoreResult | undefined {
  const { rate, baselineRate, firstTokenMs, cacheHitPct, retries } = input;
  if (
    typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 ||
    typeof baselineRate !== "number" || !Number.isFinite(baselineRate) || baselineRate <= 0
  ) {
    return undefined;
  }
  let multiplier = rate / baselineRate;
  if (typeof firstTokenMs === "number" && Number.isFinite(firstTokenMs) && firstTokenMs > 0) {
    if (firstTokenMs <= 1_200) {
      multiplier *= 1 + ((1_200 - firstTokenMs) / 1_200) * 0.08;
    } else if (firstTokenMs > 4_000) {
      const penalty = Math.min(0.15, ((firstTokenMs - 4_000) / 16_000) * 0.15);
      multiplier *= 1 - penalty;
    }
  }
  if (typeof cacheHitPct === "number" && Number.isFinite(cacheHitPct) && cacheHitPct > 0) {
    multiplier *= 1 + Math.min(100, cacheHitPct) * 0.001;
  }
  if (typeof retries === "number" && Number.isFinite(retries) && retries > 0) {
    multiplier *= 1 - Math.min(0.25, retries * 0.06);
  }
  const score = Math.min(9999, Math.max(100, Math.round(multiplier * 1000)));
  return { score, deltaPct: Math.round(((score - 1000) / 1000) * 100) };
}

const stages = {
  starting: ["准备请求", "Preparing request"],
  thinking: ["思考中", "Thinking"],
  reading: ["读取资料", "Reading"],
  searching: ["搜索中", "Searching"],
  executing: ["执行工具", "Running tools"],
  generating: ["生成回复", "Generating reply"],
  validating: ["校验回复", "Validating reply"],
  retry: ["正在重试", "Retrying"],
  ready: ["回复完成", "Reply ready"],
  stopped: ["执行中断", "Run stopped"],
} as const;

const reasons = {
  incomplete: ["输出不完整", "Incomplete output"],
  invalid_reply: ["回复校验失败", "Validation failed"],
  budget: ["达到预算上限", "Budget reached"],
  cancelled: ["已取消", "Cancelled"],
  interrupted: ["连接中断", "Disconnected"],
  provider: ["模型请求失败", "Provider failed"],
} as const;

const tools = {
  pending: ["等待工具", "Tool pending"],
  in_progress: ["调用工具", "Calling tool"],
  completed: ["工具完成", "Tool succeeded"],
  failed: ["工具失败", "Tool failed"],
  denied: ["工具被拒绝", "Tool denied"],
} as const;

export const companionToolPending = (status?: AgentCompanionTelemetry["toolStatus"]) =>
  status === "pending" || status === "in_progress";

export function companionRatePeriod(rate?: number) {
  return rate && rate > 0 ? Math.min(3.8, Math.max(.75, 6 / Math.sqrt(rate))) : 3.8;
}

function networkRate(bytes?: number) {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B/s`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB/s`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB/s`;
}

export function formatMemoryGb(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  const gb = bytes / (1024 ** 3);
  return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

const money = (usd: number) => {
  if (!Number.isFinite(usd) || usd < 0) return "—";
  return usd === 0 ? "$0.00" : usd < .0001 ? "<$0.0001" : `$${usd.toFixed(usd < .01 ? 4 : 2)}`;
};

function validNonNeg(value?: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function describeAgentCompanionTelemetry(value: AgentCompanionTelemetry, locale: "zh" | "en") {
  const en = locale === "en";
  const lang = en ? 1 : 0;
  const stage = value.stage ? (stages[value.stage]?.[lang] ?? value.stage) : (en ? "Standby" : "待命");
  const reason = value.reason ? (reasons[value.reason]?.[lang] ?? value.reason) : undefined;
  const tool = value.toolStatus ? [tools[value.toolStatus]?.[lang] ?? value.toolStatus, value.tool].filter(Boolean).join(" · ") : undefined;
  const retry = validNonNeg(value.retries) && value.retries > 0 ? (en ? `${Math.round(value.retries)} retries` : `重试 ${Math.round(value.retries)} 次`) : undefined;
  const speed = !validNonNeg(value.tokenRate) ? "— tok/s" : `${value.tokenRate >= 10 ? Math.round(value.tokenRate) : value.tokenRate.toFixed(1)} tok/s`;
  const tier = resolveSpeedTier(value.tokenRate, value.speedTheme ?? "vehicle", locale);
  const rateNote = value.rateKind === "live" ? (en ? "Live" : "实时")
    : value.rateKind === "last" ? (en ? "Last generation" : "上次生成")
    : value.rateKind === "average" ? (en ? "Avg (whole turn)" : "整轮均速")
    : (en ? "Output rate" : "输出速率");
  const hasScore = validNonNeg(value.score);
  const hasDelta = typeof value.perfDeltaPct === "number" && Number.isFinite(value.perfDeltaPct);
  const deltaSuffix = hasDelta && hasScore
    ? ` (${value.perfDeltaPct! >= 0 ? "+" : ""}${Math.round(value.perfDeltaPct!)}%)`
    : "";
  const perf = [
    !hasScore ? undefined : (en ? `Score ${Math.round(value.score!)}${deltaSuffix}` : `性能 ${Math.round(value.score!)}${deltaSuffix}`),
    !validNonNeg(value.firstTokenMs) ? undefined : (en ? `First token ${(value.firstTokenMs / 1000).toFixed(1)}s` : `首字 ${(value.firstTokenMs / 1000).toFixed(1)}s`),
    !validNonNeg(value.thinkingRate) ? undefined : (en ? `Think ${Math.round(value.thinkingRate)} tok/s` : `思考 ${Math.round(value.thinkingRate)} tok/s`),
    !validNonNeg(value.modelMs) ? undefined : (en ? `Model ${(value.modelMs / 1000).toFixed(1)}s` : `模型 ${(value.modelMs / 1000).toFixed(1)}s`),
  ].filter(Boolean).join(" · ");
  const perfFactors = [
    hasScore
      ? (en ? `Relative to same-model baseline (1000)` : `相对同模型近期中位基线（1000）`)
      : undefined,
    validNonNeg(value.cacheHitPct)
      ? (en ? `Cache hit ${Math.min(100, value.cacheHitPct).toFixed(1)}%` : `缓存命中 ${Math.min(100, value.cacheHitPct).toFixed(1)}%`)
      : undefined,
    validNonNeg(value.firstTokenMs)
      ? (en ? `TTFT ${(value.firstTokenMs / 1000).toFixed(2)}s` : `首字延迟 ${(value.firstTokenMs / 1000).toFixed(2)}s`)
      : undefined,
  ].filter(Boolean).join(" · ");
  const currentCost = value.costKind === "local" ? (en ? "Local $0" : "本地 $0")
    : value.costKind === "plan" ? (en ? "Plan" : "套餐")
    : !validNonNeg(value.costUsd) ? (en ? "Cost —" : "费用 —")
    : (en ? "Est. " : "估 ") + money(value.costUsd) + (value.costKind === "perSecond" ? "/s" : "");
  const today = (en ? "Today " : "今日 ") + (!validNonNeg(value.todayUsd) ? "—" : (value.partialToday ? "≥" : value.todayUsd > 0 ? "≈" : "") + money(value.todayUsd));
  const status = [
    ...(companionToolPending(value.toolStatus) && value.stage === "executing" ? [tool] : [stage, reason, tool]),
    retry,
  ].filter(Boolean).join(" · ");
  const systemParts = [
    validNonNeg(value.cpuPct) ? `CPU ${Math.round(Math.min(100, value.cpuPct))}%` : undefined,
    validNonNeg(value.memPct) ? `RAM ${Math.round(Math.min(100, value.memPct))}%` : undefined,
  ].filter(Boolean);
  return {
    status, speed, rateNote, currentCost, today,
    tierLabel: tier.level > 0 ? tier.label : undefined,
    tierColor: tier.accent,
    tierLevel: tier.level,
    heatRatio: tier.heatRatio,
    systemLabel: systemParts.length ? systemParts.join(" · ") : undefined,
    tokens: !validNonNeg(value.outputTokens) ? undefined : `${Math.round(value.outputTokens).toLocaleString(en ? "en" : "zh-CN")} tok`,
    network: `↓ ${networkRate(value.download)}  ↑ ${networkRate(value.upload)}`,
    perf: perf || (en ? "Performance —" : "性能 —"),
    networkLabel: en ? "Host download and upload" : "主机网络 · 下载 / 上传",
    todayTitle: en
      ? "Estimated total usage today (including subscription plans valued at API list rates)."
      : "今日用量估算（含套餐按 API 单价折算，与顶栏口径一致）。",
    perfLabel: perfFactors || (en ? "Relative to recent rates for the same model. Baseline 1000." : "相对于同模型近期读数，基线为 1000。请求均速与实时采样分别标识。"),
  };
}
