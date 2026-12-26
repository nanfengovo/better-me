import { AdaptiveTypeSchema, AdaptiveBlockSchema } from "./adaptive-surface.js";
import { LocalInferenceTimingSchema, LocalChatBudgetReceiptSchema, ResumeReadingProgressSchema } from "./local-chat-context.js";
import { ChatSkillIdsSchema } from "./chat-skills.js";
import { z } from "zod";
import { BMUI_GRAMMAR_VERSION, BMUI_CATALOG_VERSION } from "./bmui-author-stream.js";
import { ProgramUiOutputSchema } from "./program-ui.js";
import { OfflineHtmlPreviewReadIdentitySchema } from "./offline-html-app.js";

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

/** First nonempty observations after the adapter created its recorder. This
 * includes SDK/adapter processing before the callback; never call it provider
 * socket TTFT, visibility/paint or provider thinking duration. */
export const AgentFragmentTimingSchema = z.strictObject({
  recorderStartedAt: z.string().datetime(),
  recorderElapsedMs: z.number().nonnegative(),
  firstObservedFragmentMs: z.number().nonnegative().optional(),
  firstObservedTextMs: z.number().nonnegative().optional(),
  firstObservedProvisionalProseMs: z.number().nonnegative().optional(),
  firstObservedReplyWireMs: z.number().nonnegative().optional(),
  firstObservedThoughtMs: z.number().nonnegative().optional(),
});
export type AgentFragmentTiming = z.infer<typeof AgentFragmentTimingSchema>;
export const AgentExecutionSummarySchema = z.object({
  providerLabel: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  effort: AgentExecutionEffortSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  thoughtDurationMs: z.number().nonnegative().optional(),
  fragmentTiming: AgentFragmentTimingSchema.optional(),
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

export const ConversationActivityDataSchema = z.object({
  reading: ResumeReadingProgressSchema.optional(),
  stage: z.enum(["accepted", "resumed", "generating", "validating", "skills", "retry", "stopped"]),
  // Per dispatch: a retry may have less budget or reuse guidance selected before a pause.
  skillCatalog: z.enum(["offered", "model_budget", "context_budget", "using_loaded"]).optional(),
  skills: ChatSkillIdsSchema.optional(),
  delivery: z.enum(["plan", "draft", "review"]).optional(),
  assessment: z.enum(["needs_input", "replan", "verified", "invalid_evidence"]).optional(),
  expectedItems: z.number().int().positive().optional(),
  criteriaCount: z.number().int().positive().optional(),
  reason: z.enum(["incomplete", "invalid_reply", "budget", "cancelled", "interrupted", "provider"]).optional(),
}).strict();
export type ConversationActivityData = z.infer<typeof ConversationActivityDataSchema>;
const ConversationActivitySchema = ConversationActivityDataSchema.extend({
  sequence: z.number().int().positive(),
  at: z.string().datetime(),
});
export const ConversationActivitiesSchema = z.array(ConversationActivitySchema).max(48);
export type ConversationActivity = z.infer<typeof ConversationActivitySchema>;

export function conversationStopReason(code?: string): ConversationActivityData["reason"] {
  if (!code) return undefined;
  if (code === "model_output_incomplete") return "incomplete";
  if (/invalid_.*reply|decision_repair|chat_delivery_retry_exhausted/.test(code)) return "invalid_reply";
  if (code.includes("budget") || code === "local_chat_context_limit") return "budget";
  if (/pause|cancel/.test(code)) return "cancelled";
  if (/interrupt|host_restart|host_stopped|lease|authorization/.test(code)) return "interrupted";
  if (/provider|timeout|network/.test(code)) return "provider";
  return undefined;
}

type RunEvent = { sequence: number; at: string; kind: string; chatActivity?: ConversationActivityData };

/** Full turn state, including activity before a pause and subsequent resume.
 * Limit only the serialized UI projection, never execution or accounting. */
export function conversationTurnActivities(events: readonly RunEvent[], through?: string): ConversationActivity[] {
  const cutoff = through === undefined ? Infinity : Date.parse(through);
  const steps: ConversationActivity[] = [];
  for (const event of events) {
    if (through !== undefined && Date.parse(event.at) > cutoff) continue;
    if (event.kind === "started" && event.chatActivity?.stage !== "resumed") steps.length = 0;
    const data = event.chatActivity ?? (event.kind === "started" ? { stage: "accepted" as const }
      : event.kind === "model" ? { stage: "generating" as const }
      : event.kind === "stopped" ? { stage: "stopped" as const } : undefined);
    if (data) steps.push({ ...data, sequence: event.sequence, at: event.at });
  }
  return steps;
}

export function conversationActivities(events: readonly RunEvent[], through?: string): ConversationActivity[] {
  return conversationTurnActivities(events, through).slice(-48);
}

export const ConversationRunTraceSchema = z.object({
  localTiming: LocalInferenceTimingSchema.optional(),
  startedAt: z.string().datetime(),
  modelAt: z.string().datetime().optional(),
  replyAt: z.string().datetime(),
  modelCalls: z.number().int().nonnegative(),
  modelDurationMs: z.number().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  activity: ConversationActivitiesSchema.optional(),
  contextBudget: LocalChatBudgetReceiptSchema.optional(),
}).strict();
export type ConversationRunTrace = z.infer<typeof ConversationRunTraceSchema>;

export function conversationRunTrace(
  events: readonly RunEvent[],
  replyAt: string,
): ConversationRunTrace | undefined {
  const replyTime = Date.parse(replyAt);
  const eligible = events.filter(event => Date.parse(event.at) <= replyTime);
  const start = eligible.reduce((last, event, index) => event.kind === "started" && event.chatActivity?.stage !== "resumed" ? index : last, -1);
  const started = eligible[start];
  if (!started) return undefined;
  const calls = eligible.slice(start + 1).filter(event => event.kind === "model");
  const activity = conversationTurnActivities(eligible).slice(-48);
  return { startedAt: started.at, modelAt: calls[0]?.at, replyAt,
    modelCalls: calls.length,
    ...(activity.length ? { activity } : {}),
  };
}

const eventEnvelope = {
  seq: z.number().int().positive(),
  timestamp: z.string(),
  taskId: z.string().min(1).max(120).optional(),
};

/** Volatile static author preview, never an executable program or a final
 * presentation manifest. Metadata-only replay does not confer readiness. */
export const BmuiStaticPreviewFieldsSchema=z.object({
  turnRevision:z.number().int().positive(),
  attemptId:z.string().uuid(),
  responseId:z.string().uuid(),
  surfaceId:z.string().uuid(),
  grammarVersion:z.literal(BMUI_GRAMMAR_VERSION),
  catalogVersion:z.literal(BMUI_CATALOG_VERSION),
  unitId:z.string().regex(/^unit-(?:[1-9]|1[0-6])$/u),
  unitRevision:z.number().int().min(1).max(1024),
  status:z.enum(["declared","preview","sealed","degraded","revoked"]),
  projection:ProgramUiOutputSchema.refine(output=>output.state===null&&output.draw.length===0&&
    output.view.nodes.every(node=>["stack","grid","text","metric"].includes(node.kind))).optional(),
  projectionDigest:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  reason:z.enum(["syntax","unknown_tag","invalid_prop","duplicate_key","tree_budget","invalid_projection",
    "truncated","logic_not_supported","stream_budget","superseded","lease_invalid","model_finished","task_finished","final_mismatch","provider_error"]).optional(),
}).strict();
export type BmuiStaticPreviewFields=z.infer<typeof BmuiStaticPreviewFieldsSchema>;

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
    provisionalProse: z.literal(true).optional(),
  }).strict(),
  z.object({
    ...eventEnvelope,
    type: z.literal("reply_block_progress"),
    adaptiveUserId: z.string().min(1).max(256).optional(), adaptiveType: AdaptiveTypeSchema.optional(), adaptive: AdaptiveBlockSchema.optional(),
    attemptId: z.string().regex(/^[a-f0-9-]{36}$/),
    blockIndex: z.number().int().min(0).max(5),
    status: z.enum(["declared","ready","degraded","awaiting_commit"]),
    // Only the live projection contains content; durable journal stores metadata.
    code: z.string().max(32768).optional(),
    programCandidateDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    programRegionCount: z.number().int().min(1).max(4).optional(),
  }).strict().refine(event=>(!event.adaptiveType || (!event.programCandidateDigest && event.code===undefined))
    && (!event.adaptive || event.status==="ready" && event.adaptive.type!=="app" && event.adaptiveType===event.adaptive.type)
    && (!event.programCandidateDigest || event.status==="awaiting_commit" && event.code===undefined)
    &&(event.programRegionCount===undefined||event.blockIndex===0&&event.status==="awaiting_commit"&&!!event.programCandidateDigest)),
  z.object({
    ...eventEnvelope,
    taskId:z.string().min(1).max(120),
    type:z.literal("bmui_static_preview"),
    ...BmuiStaticPreviewFieldsSchema.shape,
  }).strict().refine(event=>{
    const projected=event.status==="preview"||event.status==="sealed";
    const invalid=event.status==="degraded"||event.status==="revoked";
    return (projected?!!event.projectionDigest:!event.projectionDigest&&!event.projection)&&
      (invalid?!!event.reason:!event.reason);
  }),
  // Volatile author readiness, never contains the projection/source. Other
  // sessions receive redacted metadata for cursor continuity only.
  z.object({
    ...eventEnvelope,
    type:z.literal("offline_html_preview"),
    status:z.enum(["ready","revoked"]),
    identity:OfflineHtmlPreviewReadIdentitySchema.optional(),
  }).strict().refine(event=>!event.identity||event.status==="ready"&&event.identity.taskId===event.taskId),
  z.object({
    ...eventEnvelope,
    type: z.literal("model_finished"),
    ok: z.boolean(),
    fragmentTiming: AgentFragmentTimingSchema.optional(),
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
    fragmentTiming: AgentFragmentTimingSchema.optional(),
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
