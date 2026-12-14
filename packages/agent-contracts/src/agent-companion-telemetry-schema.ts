import { z } from "zod";

const count = z.number().finite().nonnegative();
const percent = z.number().finite().min(0).max(100);

export const SpeedTitleThemeSchema = z.enum(["vehicle", "cosmos", "cultivation", "rank"]);
export type SpeedTitleTheme = z.infer<typeof SpeedTitleThemeSchema>;

export const AgentCompanionTelemetrySchema = z.object({
  stage: z.enum(["starting", "thinking", "reading", "searching", "executing", "generating", "validating", "retry", "ready", "stopped"]).optional(),
  reason: z.enum(["incomplete", "invalid_reply", "budget", "cancelled", "interrupted", "provider"]).optional(),
  tool: z.string().max(64).regex(/^[\p{L}\p{N}_.:-]+$/u).optional(),
  toolStatus: z.enum(["pending", "in_progress", "completed", "failed", "denied"]).optional(),
  retries: count.optional(),
  outputTokens: count.optional(),
  tokenRate: count.optional(),
  rateKind: z.enum(["live", "last", "average"]).optional(),
  download: count.optional(),
  upload: count.optional(),
  costUsd: count.optional(),
  costKind: z.enum(["perSecond", "estimated", "local", "plan"]).optional(),
  todayUsd: count.optional(),
  partialToday: z.boolean().optional(),
  score: count.optional(),
  perfDeltaPct: z.number().finite().min(-100).max(10000).optional(),
  cacheHitPct: percent.optional(),
  firstTokenMs: count.optional(),
  modelMs: count.optional(),
  thinkingRate: count.optional(),
  speedTheme: SpeedTitleThemeSchema.optional(),
  cpuPct: percent.optional(),
  cpuCores: z.number().int().positive().max(1024).optional(),
  memPct: percent.optional(),
  memUsedBytes: count.optional(),
  memTotalBytes: count.optional(),
}).strict();

export type AgentCompanionTelemetry = z.infer<typeof AgentCompanionTelemetrySchema>;
