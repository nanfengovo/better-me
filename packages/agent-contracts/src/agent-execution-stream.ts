import { z } from "zod";

/**
 * Provider-agnostic live Agent Execution Stream & Post-Run Summary contracts.
 *
 * Powers BetterMe's Live Execution Visualizer (status pulse header, Living Pixel
 * Companion HUD, collapsible streaming Reasoning Trace, and Tool Call Timeline)
 * across both Antigravity ACP (`session/update`) and standard Host task runs.
 */

export const AGENT_EXECUTION_PHASES = [
  "idle",
  "thinking",
  "reading",
  "searching",
  "executing",
  "subagent",
  "drafting",
  "completed",
  "failed",
  "cancelled",
] as const;
export const AgentExecutionPhaseSchema = z.enum(AGENT_EXECUTION_PHASES);
export type AgentExecutionPhase = z.infer<typeof AgentExecutionPhaseSchema>;

export const AGENT_TOOL_KINDS = [
  "read",
  "edit",
  "execute",
  "search",
  "fetch",
  "think",
  "subagent",
  "audit",
  "other",
] as const;
export const AgentToolKindSchema = z.enum(AGENT_TOOL_KINDS);
export type AgentToolKind = z.infer<typeof AgentToolKindSchema>;

export const AGENT_TOOL_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "failed",
  "denied",
] as const;
export const AgentToolStatusSchema = z.enum(AGENT_TOOL_STATUSES);
export type AgentToolStatus = z.infer<typeof AgentToolStatusSchema>;

export const AgentToolLocationSchema = z.object({
  path: z.string().min(1).max(2000),
  line: z.number().int().positive().optional(),
}).strict();
export type AgentToolLocation = z.infer<typeof AgentToolLocationSchema>;

export const AgentToolCallRecordSchema = z.object({
  toolCallId: z.string().min(1).max(200),
  name: z.string().min(1).max(160),
  title: z.string().min(1).max(400),
  kind: AgentToolKindSchema,
  status: AgentToolStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  locations: z.array(AgentToolLocationSchema).max(24).optional(),
  inputPreview: z.string().max(4000).optional(),
  outputPreview: z.string().max(4000).optional(),
}).strict();
export type AgentToolCallRecord = z.infer<typeof AgentToolCallRecordSchema>;

export const AgentPlanEntrySchema = z.object({
  content: z.string().min(1).max(600),
  status: z.enum(["pending", "in_progress", "completed"]),
  priority: z.enum(["high", "medium", "low"]).optional(),
}).strict();
export type AgentPlanEntry = z.infer<typeof AgentPlanEntrySchema>;

export const AgentExecutionEffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);

export const AgentExecutionSummarySchema = z.object({
  providerLabel: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  effort: AgentExecutionEffortSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  thoughtDurationMs: z.number().nonnegative().optional(),
  thoughtSummary: z.string().max(500).optional(),
  thoughtPreview: z.string().max(4000).optional(),
  thoughtTokens: z.number().int().nonnegative().optional(),
  thoughtNodeCount: z.number().int().nonnegative().optional(),
  toolCount: z.number().int().nonnegative(),
  toolCalls: z.array(AgentToolCallRecordSchema).max(100),
  contextUsedTokens: z.number().int().nonnegative().optional(),
  contextWindowTokens: z.number().int().positive().optional(),
}).strict();
export type AgentExecutionSummary = z.infer<typeof AgentExecutionSummarySchema>;

const eventEnvelope = {
  seq: z.number().int().positive(),
  timestamp: z.string(),
  taskId: z.string().min(1).max(120).optional(),
};

export const AgentExecutionEventSchema = z.discriminatedUnion("type", [
  z.object({
    ...eventEnvelope,
    type: z.literal("effort_applied"),
    // Null denotes provider default or a transport without an observable override.
    effort: AgentExecutionEffortSchema.nullable(),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("phase"),
    phase: AgentExecutionPhaseSchema,
    detail: z.string().max(400).optional(),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("thought_delta"),
    text: z.string().max(32_000),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("tool_call"),
    toolCall: AgentToolCallRecordSchema,
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("tool_call_update"),
    toolCallId: z.string().min(1).max(200),
    status: AgentToolStatusSchema,
    title: z.string().min(1).max(400).optional(),
    kind: AgentToolKindSchema.optional(),
    finishedAt: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
    locations: z.array(AgentToolLocationSchema).max(24).optional(),
    outputPreview: z.string().max(4000).optional(),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("plan_update"),
    entries: z.array(AgentPlanEntrySchema).max(50),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("usage_update"),
    usedTokens: z.number().int().nonnegative(),
    contextWindow: z.number().int().positive(),
    thoughtTokens: z.number().int().nonnegative().optional(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    cachedReadTokens: z.number().int().nonnegative().optional(),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("text_delta"),
    text: z.string().max(64_000),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("completed"),
    stopReason: z.string().max(120).optional(),
    summary: AgentExecutionSummarySchema,
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("error"),
    code: z.string().min(1).max(160),
    message: z.string().min(1).max(1000),
    retryable: z.boolean().optional(),
  }).strict(),
]);
export type AgentExecutionEvent = z.infer<typeof AgentExecutionEventSchema>;
export type AgentExecutionEventType = AgentExecutionEvent["type"];

/**
 * Normalizes raw ACP `tool_call.kind` + tool name into BetterMe's semantic
 * `AgentToolKind` for timeline icons and Living Pixel Companion stage mapping.
 */
export function inferAgentToolKind(name: string, rawKind?: string): AgentToolKind {
  const lowerName = name.toLowerCase();
  const lowerKind = rawKind?.toLowerCase();
  if (lowerKind === "subagent" || /(?:subagent|swarm|delegate|spawn_agent|worker)/.test(lowerName)) {
    return "subagent";
  }
  if (lowerKind === "audit" || /(?:review_evidence|semantic_review|grounding|audit|verify)/.test(lowerName)) {
    return "audit";
  }
  if (lowerKind === "read" || /^(?:read_|view_|list_|cat\b)/.test(lowerName)) return "read";
  if (lowerKind === "search" || /(?:grep|search|find|glob|query)/.test(lowerName)) return "search";
  if (lowerKind === "fetch" || /(?:fetch|http|web|url|browser)/.test(lowerName)) return "fetch";
  if (lowerKind === "edit" || /(?:write|edit|patch|replace|create_file)/.test(lowerName)) return "edit";
  if (lowerKind === "execute" || /(?:run_command|bash|exec|shell|terminal)/.test(lowerName)) return "execute";
  if (lowerKind === "think" || /(?:think|reason|plan)/.test(lowerName)) return "think";
  return "other";
}

/** Maps an active `AgentToolKind` to the corresponding `AgentExecutionPhase`. */
export function executionPhaseForToolKind(kind: AgentToolKind): AgentExecutionPhase {
  switch (kind) {
    case "read":
      return "reading";
    case "search":
    case "fetch":
      return "searching";
    case "subagent":
      return "subagent";
    case "think":
      return "thinking";
    default:
      return "executing";
  }
}
