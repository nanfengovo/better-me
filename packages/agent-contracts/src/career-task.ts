import { MemoryMount, TaskMemoryReference, WritingMemoryBinding } from "./task-memory.js";
import { z } from "zod";
import hash from "hash.js";
import { ConversationActivityDataSchema } from "./agent-execution-stream.js";
import { ChatHistorySelectionSchema, LocalInferenceTimingSchema, LocalWindowProfileSchema, ResumeReadingProgressSchema } from "./local-chat-context.js";
import { ResumeProposalTargetSchema, type ResumeProposalTarget } from "./resume-edit-context.js";
import {
  AntigravityEffortLevelSchema,
  AntigravityPermissionModeSchema,
  AntigravityProfileIdSchema,
  formatAntigravityRuntimeSlot,
  resolveAntigravityModelSlug,
  type AntigravityEffortLevel,
  type AntigravityPermissionMode,
  type AntigravityProfileId,
} from "./antigravity-acp.js";

import {
  NativeRuntimeModelSchema, NativeLocalRuntimeSchema, type NativeLocalRuntime,
  type NativeRuntimeModel,
} from "./multi-account-hub.js";
import {
  ReadCoverageSchema,
  RemoteGrantRequestSchema,
  SnapshotStatusSchema,
  SourceKindSchema,
  SourceProviderSchema,
  SourceVisibilitySchema,
  VerificationBasisSchema,
  type ReadCoverage,
  type SnapshotStatus,
  type SourceKind,
  type SourceProvider,
  type SourceVisibility,
  type VerificationBasis,
} from "./remote-sources.js";

/** The review preview and the Host must agree on sentence boundaries. */
export function splitCareerSentences(text: string): string[] {
  return text.split(/(?<=[。！？!?；;])\s*|(?<=\.)\s+(?=[A-Z])|\n+/u)
    .map(sentence => sentence.trim()).filter(Boolean);
}

const id = z.string().trim().min(1).max(300);
const target: z.ZodType<ResumeProposalTarget> = z.lazy(() => ResumeProposalTargetSchema);
const text = (limit: number) => z.string().min(1).max(limit);
export const CAREER_TASK_DEFAULT_BUDGET = { maxModelCalls: 12, maxToolCalls: 30, maxActiveMs: 600_000 } as const;
export const FREE_CHAT_DEFAULT_BUDGET = { maxModelCalls: 120, maxToolCalls: 240, maxActiveMs: 7_200_000 } as const;
export const CareerTaskBudgetSchema = z.object({
  maxModelCalls: z.number().int().min(1).max(10_000), maxToolCalls: z.number().int().min(1).max(50_000),
  maxActiveMs: z.number().int().min(1).max(30 * 24 * 60 * 60_000),
}).strict();
export type CareerTaskBudget = z.infer<typeof CareerTaskBudgetSchema>;
export const TaskRootLedgerSchema=z.object({rootTaskId:id,budget:CareerTaskBudgetSchema,usage:z.object({modelCalls:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative(),activeMs:z.number().int().nonnegative()}),memberCount:z.number().int().positive()}).strict();
export type TaskLineage={rootScopeKey?:string;rootTaskId?:string;parentTaskId?:string;rootLedger?:z.infer<typeof TaskRootLedgerSchema>};
export const CareerRuntimeBindingSchema = z.object({
  id,
  label: text(300),
  location: z.enum(["local", "cloud", "unknown"]),
  model: NativeRuntimeModelSchema.optional(),
  effort: AntigravityEffortLevelSchema.optional(),
}).strict();
export type CareerRuntimeBinding = z.infer<typeof CareerRuntimeBindingSchema>;
export type PublicRuntime =
  | { kind: "model"; modelSettings: { provider?: string; model: string; baseUrl?: string } }
  | NativeLocalRuntime
  | { kind: "native"; runtimeId: string; model?: NativeRuntimeModel; effort?: AntigravityEffortLevel }
  | { kind: "chatgpt"; profileId: string; model: string; effort?: AntigravityEffortLevel }
  | { kind: "antigravity"; profileId?: AntigravityProfileId; model: string; effort?: AntigravityEffortLevel; permissionMode?: AntigravityPermissionMode }
  | { kind: "unified"; expectedRevision: number };
/** Display/consent identity only. Host must separately pin actual endpoint/account/auth generation. Local CLI does not mean local inference. */
export function careerRuntimeBinding(runtime: PublicRuntime, preferredRuntimeId?: string): CareerRuntimeBinding {
  if(runtime.kind==="native-local"){
    const selected=NativeLocalRuntimeSchema.parse(runtime);
    return {id:`native-local:${selected.executorId}:${selected.model}`.slice(0,300),label:`${selected.executorId} · ${selected.model}（本地）`.slice(0,300),location:"unknown",model:selected.model};
  }
  if (runtime.kind === "native") {
    const model = runtime.model !== undefined ? NativeRuntimeModelSchema.parse(runtime.model) : undefined;
    const effort = runtime.effort !== undefined ? AntigravityEffortLevelSchema.parse(runtime.effort) : undefined;
    if (!model && !effort) {
      return { id: `native:${runtime.runtimeId}`, label: runtime.runtimeId, location: "unknown" };
    }
    const suffix = `${model ? `:${model}` : ""}${effort ? `:${effort}` : ""}`;
    const label = model ? `${runtime.runtimeId} · ${model}`.slice(0, 300) : runtime.runtimeId;
    return {
      id: `native:${runtime.runtimeId}${suffix}`.slice(0, 300),
      label,
      location: "unknown",
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    };
  }
  if (runtime.kind === "chatgpt") {
    const effort = runtime.effort !== undefined ? AntigravityEffortLevelSchema.parse(runtime.effort) : undefined;
    return {
      id: effort ? `chatgpt:${runtime.profileId}:${runtime.model}:${effort}` : `chatgpt:${runtime.profileId}:${runtime.model}`,
      label: runtime.model,
      location: "cloud",
      ...(effort ? { effort } : {}),
    };
  }
  if (runtime.kind === "antigravity") {
    const model = runtime.model.trim();
    if (!model || model.length > 120 || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(model)) {
      throw Object.assign(new Error("invalid_antigravity_model"), { code: "invalid_antigravity_model", status: 400 });
    }
    const profileId = runtime.profileId !== undefined ? AntigravityProfileIdSchema.parse(runtime.profileId) : undefined;
    const effort = runtime.effort ? AntigravityEffortLevelSchema.parse(runtime.effort) : undefined;
    const permissionMode = runtime.permissionMode ? AntigravityPermissionModeSchema.parse(runtime.permissionMode) : undefined;
    const resolvedSlug = resolveAntigravityModelSlug(model, effort);
    const modeSuffix = permissionMode && permissionMode !== "plan" ? `:${permissionMode}` : "";
    const runtimeId = formatAntigravityRuntimeSlot(profileId);
    const labelPrefix = profileId && profileId !== "default" ? `Antigravity (${profileId})` : "Antigravity";
    return { id: `${runtimeId}:${resolvedSlug}${modeSuffix}`, label: `${labelPrefix} · ${resolvedSlug}`.slice(0, 300), location: "cloud" };
  }
  if (runtime.kind === "unified") {
    if (!preferredRuntimeId) throw new Error("explicit_selected_runtime_required");
    return {id:`unified:${preferredRuntimeId}:${runtime.expectedRevision}`,label:preferredRuntimeId,location:"unknown"};
  }
  const {model,provider = "openai-compatible",baseUrl} = runtime.modelSettings;
  let location:CareerRuntimeBinding["location"] = "unknown", endpoint="", origin="";
  if (baseUrl) {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    const loopback = ["localhost","127.0.0.1","[::1]"].includes(host);
    if(url.username||url.password||url.search||url.hash||!(url.protocol==="https:"||url.protocol==="http:"&&loopback))throw Object.assign(new Error("unsafe_model_endpoint"),{code:"unsafe_model_endpoint",status:400});
    // Pin the exact transport path as well as authority BEFORE the first send.
    // Only the authority is safe to show; path segments can carry tenant/deployment IDs.
    origin=url.origin;endpoint=origin+url.pathname.replace(/\/+$/u,"");
    location = !loopback || /cloud/i.test(model) ? "cloud" : provider === "ollama" ? "local" : "unknown";
  } else if (provider==="openai-compatible" || provider==="gemini") location="cloud";
  return {id:`model:${provider}:${model}:${hash.sha256().update(endpoint).digest("hex")}`,label:origin?`${origin} · ${model}`.slice(0,300):model,location};
}
export const CareerJobSchema = z.object({ id: id.optional(), title: text(500), company: z.string().max(500), description: text(64000), version: id.optional() }).strict();
export const CareerResumeSchema = z.object({ id, name: text(500), sourceFingerprint: id, fields: z.array(z.object({
  id, targetRef: target, originalText: text(12000),
}).strict()).min(1).max(300) }).strict();
export const CareerMaterialSchema = z.object({ id, label: text(300), text: text(64000), kind: z.enum(["user_statement", "source", "design"]) }).strict();
export const WritingMaterialPlanSchema=z.object({
  kind:z.literal("material_plan"),
  selections:z.array(z.object({fieldId:id,include:z.boolean(),reason:text(2000),evidenceIds:z.array(id).min(1).max(40)}).strict()).min(1).max(300),
  questions:z.array(z.object({id,fieldId:id,question:text(2000),evidenceIds:z.array(id).min(1).max(40)}).strict()).max(5),
}).strict();
export const WritingConfirmationSchema=z.object({planHash:id,selectedFieldIds:z.array(id).min(1).max(300),answers:z.array(z.object({questionId:id,text:text(4000)}).strict()).max(5),confirmed:z.literal(true)}).strict();
export type WritingConfirmation=z.infer<typeof WritingConfirmationSchema>;
export const CareerInvestigationRequestSchema = z.object({
  workflowTaskId: id,
  draftHash: id,
  unverifiedIndexes: z.array(z.number().int().nonnegative()).min(1).max(12),
}).strict();
const CareerInvestigationSchema = CareerInvestigationRequestSchema.omit({ unverifiedIndexes: true }).extend({
  questions: z.array(text(2000)).min(1).max(12),
});
export const CareerToolPolicySchema=z.object({allowBuild:z.boolean(),installedVersionIds:z.array(z.string().regex(/^tool_[a-f0-9]{32}$/)).max(20)}).strict();
export const CareerToolArtifactSchema=z.object({versionId:z.string().regex(/^tool_[a-f0-9]{32}$/),recipeId:z.literal("material-lines-v1"),label:text(300),source:text(32000),sourceHash:z.string().regex(/^[a-f0-9]{64}$/),profile:z.literal("quickjs-wasm-json-v1"),status:z.literal("qualified"),testsPassed:z.number().int().positive(),testsTotal:z.number().int().positive(),createdAt:z.string()}).strict();
export type CareerToolArtifact=z.infer<typeof CareerToolArtifactSchema>;
export const CareerTaskCreateSchema = z.object({
  kind:z.literal("resume_tailor").optional(),
  workflow:z.literal("text_v1").optional(),
  writingPolicy:z.literal("source_rewrite").optional(),
  memoryReference: TaskMemoryReference.optional(),
  autoMemory: z.boolean().optional(),
  localModelDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  correctionCarry: z.object({ fieldId: text(300), consent: z.literal(true) }).strict().optional(),
  investigation:CareerInvestigationRequestSchema.optional(),
  sourceHistoryId: id.optional(),
  parentTaskId:id.optional(),rootScopeKey:id.optional(),
  workspaceKey: id, objective: text(12000), job: CareerJobSchema, resume: CareerResumeSchema,
  materials: z.array(CareerMaterialSchema).max(40).default([]),
  directories: z.array(z.object({ path: text(3000), label: text(300) }).strict()).max(10).default([]),
  remoteSources: z.array(RemoteGrantRequestSchema).max(10).optional(),
  runtimeBinding: CareerRuntimeBindingSchema, budget: CareerTaskBudgetSchema.default(CAREER_TASK_DEFAULT_BUDGET),
  toolPolicy:CareerToolPolicySchema.default({allowBuild:false,installedVersionIds:[]}),
  consent: z.literal(true), idempotencyKey: text(160).min(8),
}).strict().superRefine((x, ctx) => {
  if (JSON.stringify(x).length > 500000) ctx.addIssue({ code: "custom", message: "task material size exceeded" });
  if ((x.writingPolicy || x.memoryReference) && !x.workflow || x.investigation && x.workflow) {
    ctx.addIssue({ code: "custom", message: "invalid execution mode for writing or investigation" });
  }
  if (x.correctionCarry && !x.memoryReference) ctx.addIssue({ code: "custom", message: "correction reference required" });
  for (const ids of [x.materials.map(v => v.id), x.resume.fields.map(v => v.id), x.resume.fields.map(v => JSON.stringify(v.targetRef)), x.directories.map(v => v.path)]) {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "duplicate source or target" });
  }
});
export type CareerTaskCreate = z.input<typeof CareerTaskCreateSchema>;
export type CareerTaskInput = z.infer<typeof CareerTaskCreateSchema>;
export const CareerTaskStatusSchema = z.enum(["ready","running","awaiting_answer","awaiting_review","paused","interrupted","budget_exhausted","failed","revoked","completed"]);
export type CareerTaskStatus = z.infer<typeof CareerTaskStatusSchema>;
export type CareerTaskEvidence = {
  id: string;
  kind: "job"|"resume"|"user_statement"|"source"|"design";
  label: string;
  excerpt: string;
  sourceId: string;
  hash: string;
  path?: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  sourceLength?: number;
  offlineVerifiable?: boolean;
  snapshotStatus?: SnapshotStatus;
  verificationBasis?: VerificationBasis;
  pinnedCommitSha?: string;
  branch?: string;
  pageNumber?: number;
  sectionTitle?: string;
  readCoverage?: ReadCoverage;
  revokedSource?: boolean;
};
export const CareerTaskEvidenceSchema=z.object({
  id,kind:z.enum(["job","resume","user_statement","source","design"]),label:z.string(),excerpt:z.string(),sourceId:id,hash:id,
  path:z.string().optional(),startLine:z.number().int().optional(),endLine:z.number().int().optional(),
  startOffset:z.number().int().optional(),endOffset:z.number().int().optional(),sourceLength:z.number().int().optional(),
  offlineVerifiable:z.boolean().optional(),snapshotStatus:SnapshotStatusSchema.optional(),verificationBasis:VerificationBasisSchema.optional(),
  pinnedCommitSha:z.string().optional(),branch:z.string().optional(),pageNumber:z.number().int().positive().optional(),
  sectionTitle:z.string().optional(),readCoverage:ReadCoverageSchema.optional(),revokedSource:z.boolean().optional(),
});
const citations = z.array(id).min(1).max(40);
export const CareerTaskPatchSchema = z.object({ fieldId: id, targetRef: target, originalText: text(12000), proposedText: text(12000), evidenceIds: citations, rationale: text(2000),
  sentences: z.array(z.object({ text: text(12000), evidenceIds: citations }).strict()).max(80).optional(),
}).strict();
export type CareerTaskPatch = z.infer<typeof CareerTaskPatchSchema> & { id: string };
export const CareerTaskDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool"), tool: z.enum(["discover_tools","decompose_job","list_evidence","read_evidence","read_job","read_resume","search_materials","read_material","list_directory","search_directory","read_file","build_tool","use_tool","review_evidence"]),
    id: id.optional(), path: z.string().max(2000).optional(), query: text(200).optional(), startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional(),
    offset:z.number().int().nonnegative().optional(),length:z.number().int().min(1).max(4000).optional(),
    materialId:id.optional(), requirementId:id.optional(), evidenceIds:z.array(id).min(1).max(20).optional(),
  }).strict(),
  z.object({ kind: z.literal("ask_user"), question: text(2000), evidenceIds: z.array(id).max(40).default([]) }).strict(),
  z.object({ kind: z.literal("draft"), patches: z.array(CareerTaskPatchSchema).max(100), unknowns: z.array(text(2000)).max(60) }).strict(),
]);
export type CareerTaskDecision = z.infer<typeof CareerTaskDecisionSchema>;
/** Semantic review is a local-model second opinion AFTER the deterministic
 * guards. It flags wording the person's own evidence does not entail; it is
 * never a certification that a supported sentence is true. */
export const SEMANTIC_ISSUE_CATEGORIES = ["skill", "title", "responsibility", "scope", "outcome", "other"] as const;
export const SemanticIssueSchema = z.object({
  claimText: text(2000), category: z.enum(SEMANTIC_ISSUE_CATEGORIES), premiseQuote: text(2000).optional(),
}).strict();
export const SemanticFindingSchema = z.object({
  patchId: id, sentenceIndex: z.number().int().nonnegative(), claim: text(12000),
  verdict: z.enum(["supported", "not_supported", "contradicted", "unchecked"]),
  issues: z.array(SemanticIssueSchema).max(20),
  reason: z.string().min(1).max(200).optional(),
  premiseHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export const SemanticVerifierIdentitySchema = z.object({
  adapter: z.enum(["instruct-json", "minicheck"]), model: text(200), modelDigest: z.string().regex(/^[a-f0-9]{64}$/), promptVersion: id,
}).strict();
export const CareerSemanticReviewSchema = z.object({
  version: z.literal("semantic-review-v1"), draftHash: id,
  /** checked: every new sentence was judged; partial: some stayed unchecked; unavailable: no verifier ran. */
  status: z.enum(["checked", "partial", "unavailable"]),
  verifier: SemanticVerifierIdentitySchema.optional(),
  reason: z.string().min(1).max(200).optional(),
  findings: z.array(SemanticFindingSchema).max(400),
  /** Patches that need an explicit per-item human acknowledgement before adoption. */
  flaggedPatchIds: z.array(id).max(100),
}).strict();
export type SemanticIssue = z.infer<typeof SemanticIssueSchema>;
export type SemanticFinding = z.infer<typeof SemanticFindingSchema>;
export type CareerSemanticReview = z.infer<typeof CareerSemanticReviewSchema>;
/** Approved patches that a semantic review flagged but the person did not acknowledge item by item. */
export function unacknowledgedSemanticPatchIds(review: CareerSemanticReview | undefined, approvedPatchIds: readonly string[], acknowledgedPatchIds: readonly string[] = []): string[] {
  if (!review) return [];
  const acknowledged = new Set(acknowledgedPatchIds);
  return approvedPatchIds.filter(patchId => review.flaggedPatchIds.includes(patchId) && !acknowledged.has(patchId));
}
const traceCount = z.number().int().nonnegative();
const traceSequence = z.number().int().positive();
const CareerContextPartSchema = z.object({
  kind: z.enum(["rules", "job", "resume", "evidence", "memory", "history", "answers", "tools", "other"]),
  beforeBytes: traceCount,
  afterBytes: traceCount,
  sourceIds: z.array(id).max(1000),
  reason: z.enum(["source_handles", "ranked_passages", "receipt_reference", "history_window", "context_projection"]).optional(),
});
const traceText = z.string().max(600);
/** Owner-visible content summary of one execution step. The Host builds it
 * deterministically from data it already holds (no extra model call), so the
 * execution record says what was done, with which input and what came out. */
export const CareerTraceDigestSchema = z.object({
  /** Semantic step title, e.g. "读取岗位原文" instead of a lifecycle word. */
  title: z.string().max(120).optional(),
  intent: traceText.optional(),
  input: traceText.optional(),
  output: traceText.optional(),
  /** One concrete text change, e.g. a rewritten resume sentence. */
  change: z.object({
    field: z.string().max(160).optional(),
    before: traceText,
    after: traceText,
  }).optional(),
  /** Short labelled facts such as tool arguments or counts. */
  facts: z.array(z.object({ label: z.string().max(60), value: z.string().max(240) })).max(12).optional(),
});
export type CareerTraceDigest = z.infer<typeof CareerTraceDigestSchema>;
/** Which long-term memories were recalled into this request, and why. */
export const CareerTraceMemoryRecallSchema = z.object({
  recalled: traceCount,
  direct: traceCount,
  related: traceCount,
  prefixBytes: traceCount,
  budgetBytes: traceCount,
  omitted: traceCount,
  items: z.array(z.object({
    kind: z.enum(["correction", "preference", "skill", "project", "practice"]),
    label: z.string().max(240),
    match: z.enum(["direct", "related"]),
    use: z.enum(["constraint", "guidance", "relevance"]),
    included: z.boolean(),
    ref: z.string().max(160).optional(),
  })).max(40),
});
export type CareerTraceMemoryRecall = z.infer<typeof CareerTraceMemoryRecallSchema>;
/** A context reduction made before a model request: what was folded or dropped. */
export const CareerTraceCompactionSchema = z.object({
  beforeBytes: traceCount,
  afterBytes: traceCount,
  beforeTokens: traceCount.optional(),
  afterTokens: traceCount.optional(),
  dropped: z.array(z.object({
    kind: z.enum(["rules", "job", "resume", "evidence", "memory", "history", "answers", "tools", "other"]),
    label: z.string().max(240),
    bytes: traceCount,
    reason: z.enum(["history_window", "ranked_passages", "budget_overflow", "rewind", "other"]),
  })).max(40),
  summary: traceText.optional(),
});
export type CareerTraceCompaction = z.infer<typeof CareerTraceCompactionSchema>;
/** Allowlisted telemetry, never the native or model-supplied tool arguments. */
export const CareerPublicToolInvocationSchema = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("read_resume"),
    args: z.strictObject({ scope: z.enum(["selected", "granted"]) }),
  }),
  z.strictObject({
    name: z.literal("read_project_source"),
    args: z.strictObject({ operation: z.enum(["list", "search", "read", "profile"]), sample: z.boolean().optional() }),
  }),
]);
export type CareerPublicToolInvocation = z.infer<typeof CareerPublicToolInvocationSchema>;

/** Actual monotonic wall intervals measured at validation call sites. A
 * sync_wall interval does not await I/O, but may include GC/preemption; an
 * async_probe_wall interval includes sandbox setup/wait as well as execution. */
export const ConversationValidationStageSchema = z.enum([
  "wire_parse", "source_binding", "text_patch_anchor", "program_probe",
  "partial_document", "draft_normalize", "document_candidate", "document_order",
  "reply_schema", "intent_decision", "resume_read_validation", "delivery_verify",
  "delivery_draft", "delivery_plan", "free_chat_wire", "resume_scope",
  "authority_scope", "presentation_semantics", "business_contract", "chat_cards",
]);
export type ConversationValidationStage = z.infer<typeof ConversationValidationStageSchema>;
export const ConversationValidationStageTimingSchema = z.strictObject({
  stage: ConversationValidationStageSchema,
  elapsedMs: z.number().nonnegative(),
  basis: z.enum(["sync_wall", "async_probe_wall"]),
  outcome: z.enum(["returned", "threw"]),
});
export type ConversationValidationStageTiming = z.infer<typeof ConversationValidationStageTimingSchema>;

/** One speculative program probe on the same monotonic clock as the
 * reasoner invocation. These spans overlap model wall time and MUST NOT
 * be summed into ordinary post-return validation totals. */
export const ProgramCandidateTimingSchema = z.strictObject({
  basis: z.literal("monotonic_reasoner_interval_v1"),
  disposition: z.enum(["reused", "rejected", "discarded"]),
  probeStartedMs: z.number().finite().nonnegative(),
  probeFinishedMs: z.number().finite().nonnegative(),
  reasonerReturnedMs: z.number().finite().nonnegative(),
  finalTakeWaitMs: z.number().finite().nonnegative().optional(),
}).refine(t => t.probeFinishedMs >= t.probeStartedMs
  && (t.disposition === "discarded" ? t.finalTakeWaitMs === undefined : t.finalTakeWaitMs !== undefined));
export type ProgramCandidateTiming = z.infer<typeof ProgramCandidateTimingSchema>;

/** Safe local CLI process/CONNECT observations. A tunnel is not a provider result. */
export const NativeCliFailureReceiptSchema = z.strictObject({
  version: z.literal(1),
  executorId: z.enum(["opencode","codex","claude-code","gemini-cli"]),
  reason: z.enum(["timeout", "cancelled"]),
  progress: z.enum(["none","session_initialized","step_started","provider_stream_started","assistant_frame","reasoning_frame","text_frame","answer_fragment","terminal_frame"]),
  localProcessClose: z.enum(["observed", "unknown"]),
  localExitSignal: z.enum(["sigterm", "sigkill", "other", "none", "unknown"]),
  stdoutObserved: z.boolean().nullable(),
  remoteTermination: z.literal("unknown"),
  retryable: z.literal(false),
  timeoutKind: z.enum(["hard_deadline", "no_observed_progress"]).optional(),
  proxyConnect: z.enum(["no_connect_observed", "connect_requested", "tunnel_established", "blocked_non_public", "connection_failed"]).optional(),
});
export type NativeCliFailureReceipt = z.infer<typeof NativeCliFailureReceiptSchema>;
/** Finite decoder diagnosis, not a transcript or provider response. */
export const NativeCliProtocolIssueReceiptSchema=z.strictObject({
  version:z.literal(1),executorId:z.literal("claude-code"),
  stage:z.enum(["invalid_json","postterminal","invalid_session","startup_metadata","duplicate_init","init_tools","init_mcp","init_plugins","preinit_event","rate_limit_metadata","stream_event","stream_envelope","stream_payload","stream_replay","stream_sequence","stream_message_id","assistant_content","user_result","system_subtype","final_result","unknown_event","missing_initialization","missing_terminal","empty_answer"]),
  eventType:z.enum(["system","assistant","user","result","rate_limit_event","stream_event","unknown","none"]),
  systemSubtype:z.enum(["init","ui_invalidate","thinking_tokens","status","compact_boundary","unknown","none"]),
});
export type NativeCliProtocolIssueReceipt=z.infer<typeof NativeCliProtocolIssueReceiptSchema>;


/** Public telemetry plus owner-visible digests. Prompts, credentials and replay state stay on the host. */
export const CareerTaskEventTraceSchema = z.object({
  publicTool: CareerPublicToolInvocationSchema.optional(),
  digest: CareerTraceDigestSchema.optional(),
  memory: CareerTraceMemoryRecallSchema.optional(),
  compaction: CareerTraceCompactionSchema.optional(),
  localTiming: LocalInferenceTimingSchema.optional(),
  nativeFailure: NativeCliFailureReceiptSchema.optional(),
  nativeProtocolIssue: NativeCliProtocolIssueReceiptSchema.optional(),
  validationStages: z.array(ConversationValidationStageTimingSchema).max(24).optional(),
  programCandidateTiming: ProgramCandidateTimingSchema.optional(),
  validationOutcome: z.enum(["accepted", "rejected", "partial"]).optional(),
  generation: traceCount,
  turn: traceSequence.optional(),
  parentSequence: traceSequence.optional(),
  phase: z.enum([
    "resume_text_plan", "resume_text_draft", "resume_sentence_target", "resume_sentence_polish", "decision", "tool_source", "tool", "verify",
    "free_chat", "experience_refine", "job_search_comparison", "employer_discovery", "resume_replacement", "resume_candidate", "resume_candidate_bound",
    "project_understanding", "jd_match", "mock_interview", "career_coach", "jd_intake", "jd_ocr", "studio_analysis",
    "studio_committee", "career_inventory", "growth_practice",
  ]).optional(),
  attempt: traceSequence.optional(),
  call: traceSequence.optional(),
  resultOf: traceSequence.optional(),
  elapsedMs: traceCount.optional(),
  outcome: z.enum(["ok", "failed", "incomplete"]).optional(),
  inputTokens: traceCount.optional(),
  outputTokens: traceCount.optional(),
  sourceIds: z.array(id).max(1000).optional(),
  context: z.object({
    beforeBytes: traceCount, afterBytes: traceCount, parts: z.array(CareerContextPartSchema).max(9),
    budget: z.object({
      windowTokens: traceCount.optional(), estimatedInputTokens: traceCount.optional(), replyTokens: traceCount.optional(),
      inputLimit: traceCount.optional(), foldedReplies: traceCount.optional(), foldedTurns: traceCount.optional(), fits: z.boolean().optional(),
      historySelection: ChatHistorySelectionSchema.optional(),
      runtime: LocalWindowProfileSchema.optional(),
      counting: z.enum(["tokenizer", "estimate"]).optional(), reading: ResumeReadingProgressSchema.optional(),
    }).optional(),
  }).optional(),
  restartFrom: traceSequence.optional(),
  restartMode: z.enum(["plan", "answer", "draft", "review", "decision", "read"]).optional(),
});
export type CareerTaskEventTrace = z.infer<typeof CareerTaskEventTraceSchema>;
export const CareerTaskEventSchema = z.object({
  sequence: z.number().int(),
  at: z.string(),
  kind: z.enum(["created", "started", "model", "tool_call", "tool_result", "decision", "question", "answer", "draft", "stopped", "budget", "receipt", "fact"]),
  detail: z.string(),
  chatActivity: ConversationActivityDataSchema.optional(),
  trace: CareerTaskEventTraceSchema.optional(),
});
export type CareerTaskEvent = z.infer<typeof CareerTaskEventSchema>;
export const CareerCheckpointSchema = z.object({
  sequence: z.number().int().positive(),
  parentSequence: z.number().int().positive().optional(),
  at: z.string().datetime(),
  kind: z.enum(["created", "question", "answer", "draft", "stopped", "receipt"]),
  status: CareerTaskStatusSchema,
  confirmationHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  draftHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export const CareerCheckpointBranchSchema = z.object({
  checkpointSequence: z.number().int().positive(),
  eventSequence: z.number().int().positive().optional(),
  note: z.string().max(1200),
}).strict().refine(branch => branch.eventSequence !== undefined || branch.note.length > 0, { path: ["note"] });
export type CareerCheckpoint = z.infer<typeof CareerCheckpointSchema>;
export type CareerTask = TaskLineage & {
  kind?:"resume_tailor";
  workflow?:"text_v1";
  writingPolicy?:"source_rewrite";
  writingMemory?: WritingMemoryBinding;
  autoMemory?: boolean;
  localModelDigest?: string;
  memoryMount?: MemoryMount;
  investigation?:z.infer<typeof CareerInvestigationSchema>;
  writingPlan?:(z.infer<typeof WritingMaterialPlanSchema>&{hash:string});
  writingConfirmation?:WritingConfirmation;
  /** Prior suggestions for local review comparisons, separate from citable evidence. */
  reviewComparisons?: Record<string, string>;
  id: string; ownerId: string; workspaceKey: string; objective: string; revision: number; status: CareerTaskStatus;
  createdAt: string; updatedAt: string; job: CareerTaskInput["job"]; resume: CareerTaskInput["resume"];
  materials: CareerTaskInput["materials"]; directories: {id:string;label:string;sourceKind?:SourceKind;provider?:SourceProvider;visibility?:SourceVisibility;pinnedCommitSha?:string;branch?:string}[]; runtimeBinding: CareerRuntimeBinding;
  budget: CareerTaskBudget; usage: {modelCalls:number;toolCalls:number;activeMs:number};
  events: CareerTaskEvent[]; evidence: CareerTaskEvidence[]; question?: string; questionEvidenceIds?: string[];
  checkpoints?: CareerCheckpoint[];
  branch?: z.infer<typeof CareerCheckpointBranchSchema>;
  sourceHistoryId?: string;
  sharedWorkspace?: true;
  sourceHistoryReference?: string;
  sourceHistoryRevoked?: true;
  pinnedCheckpoints?: number[];
  archivedAt?: string;
  draft?: {hash:string; patches:CareerTaskPatch[]; unknowns:string[]; semanticReview?:CareerSemanticReview};
  facts: {id:string;text:string;evidenceIds:string[];status:"proposed"|"approved"|"rejected"}[];
  toolPolicy?:z.infer<typeof CareerToolPolicySchema>;tools?:CareerToolArtifact[];toolUsage?:{builds:number;executions:number};
  receipt?: {versionId:string;receiptId?:string;draftHash:string;approvedPatchIds:string[];acknowledgedSemanticPatchIds?:string[];at:string}; error?:string;
};
export const CareerTaskMutationSchema = z.object({expectedRevision:z.number().int().positive()}).strict();
export const CareerTaskForkSchema = CareerTaskMutationSchema.extend({
  ...CareerCheckpointBranchSchema.shape,
  sourceFingerprint: id,
  idempotencyKey: text(160).min(8),
}).strict().refine(branch => branch.eventSequence !== undefined || branch.note.length > 0, { path: ["note"] });
export const CareerTaskRunSchema = CareerTaskMutationSchema.extend({sourceFingerprint:id,runtimeBinding:CareerRuntimeBindingSchema,consent:z.literal(true),answer:text(12000).optional()}).strict();
export const CareerTaskReceiptSchema = CareerTaskMutationSchema.extend({draftHash:id,versionId:id,receiptId:id.optional(),approvedPatchIds:z.array(id).min(1).max(100),acknowledgedSemanticPatchIds:z.array(id).max(100).optional()}).strict();
/** Explicit, metered source check before the workspace saves these exact approved patches. */
export const CareerTaskReviewCheckSchema = CareerTaskReceiptSchema.omit({ versionId: true, receiptId: true }).extend({ consent: z.literal(true) });
export const CareerTaskSchema: z.ZodType<CareerTask> = z.object({
  kind:z.literal("resume_tailor").optional(),
  workflow:z.literal("text_v1").optional(),
  writingPolicy:z.literal("source_rewrite").optional(),
  writingMemory: WritingMemoryBinding.optional(),
  autoMemory: z.boolean().optional(), memoryMount: MemoryMount.optional(),
  localModelDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  investigation:CareerInvestigationSchema.optional(),
  writingPlan:WritingMaterialPlanSchema.extend({hash:id}).optional(),writingConfirmation:WritingConfirmationSchema.optional(),
  reviewComparisons: z.record(z.string().regex(/^ev_[a-f0-9]{28}$/), z.string().min(1).max(12000)).optional(),
  rootScopeKey:id.optional(),rootTaskId:id.optional(),parentTaskId:id.optional(),rootLedger:TaskRootLedgerSchema.optional(),
  id, ownerId:id, workspaceKey:id, objective:text(12000), revision:z.number().int().positive(), status:CareerTaskStatusSchema,
  createdAt:z.string(), updatedAt:z.string(), job:CareerJobSchema, resume:CareerResumeSchema, materials:z.array(CareerMaterialSchema),
  directories:z.array(z.object({id,label:text(300),sourceKind:SourceKindSchema.optional(),provider:SourceProviderSchema.optional(),visibility:SourceVisibilitySchema.optional(),pinnedCommitSha:z.string().optional(),branch:z.string().optional()})), runtimeBinding:CareerRuntimeBindingSchema, budget:CareerTaskBudgetSchema,
  usage:z.object({modelCalls:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative(),activeMs:z.number().int().nonnegative()}),
  events:z.array(CareerTaskEventSchema),
  checkpoints:z.array(CareerCheckpointSchema).max(200).optional(),
  branch:CareerCheckpointBranchSchema.optional(),
  sourceHistoryId: id.optional(),
  sharedWorkspace: z.literal(true).optional(),
  sourceHistoryReference: id.optional(),
  sourceHistoryRevoked: z.literal(true).optional(),
  pinnedCheckpoints: z.array(z.number().int().positive()).max(200).optional(),
  archivedAt: z.string().datetime().optional(),
  evidence:z.array(CareerTaskEvidenceSchema),
  question:z.string().optional(),questionEvidenceIds:z.array(id).optional(),error:z.string().optional(),
  draft:z.object({hash:id,patches:z.array(CareerTaskPatchSchema.extend({id})),unknowns:z.array(z.string()),semanticReview:CareerSemanticReviewSchema.optional()}).optional(),
  facts:z.array(z.object({id,text:z.string(),evidenceIds:z.array(id),status:z.enum(["proposed","approved","rejected"])})),
  toolPolicy:CareerToolPolicySchema.optional(),tools:z.array(CareerToolArtifactSchema).max(3).optional(),toolUsage:z.object({builds:z.number().int().nonnegative(),executions:z.number().int().nonnegative()}).optional(),
  receipt:z.object({versionId:id,receiptId:id.optional(),draftHash:id,approvedPatchIds:z.array(id),acknowledgedSemanticPatchIds:z.array(id).optional(),at:z.string()}).optional(),
});
