import { TaskMemoryReference, WritingMemoryReceipt } from "./task-memory.js";
import { z } from "zod";
import hash from "hash.js";
import { ResumeProposalTargetSchema, type ResumeProposalTarget } from "./index.js";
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
  NativeRuntimeModelSchema,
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
  | { kind: "native"; runtimeId: string; model?: NativeRuntimeModel; effort?: AntigravityEffortLevel }
  | { kind: "chatgpt"; profileId: string; model: string; effort?: AntigravityEffortLevel }
  | { kind: "antigravity"; profileId?: AntigravityProfileId; model: string; effort?: AntigravityEffortLevel; permissionMode?: AntigravityPermissionMode }
  | { kind: "unified"; expectedRevision: number };
/** Display/consent identity only. Host must separately pin actual endpoint/account/auth generation. Local CLI does not mean local inference. */
export function careerRuntimeBinding(runtime: PublicRuntime, preferredRuntimeId?: string): CareerRuntimeBinding {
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
  investigation:CareerInvestigationRequestSchema.optional(),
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
export type CareerTaskEvent = { sequence: number; at: string; kind: "created"|"started"|"model"|"tool_call"|"tool_result"|"decision"|"question"|"answer"|"draft"|"stopped"|"budget"|"receipt"|"fact"; detail: string };
export type CareerTask = TaskLineage & {
  kind?:"resume_tailor";
  workflow?:"text_v1";
  writingPolicy?:"source_rewrite";
  writingMemory?: WritingMemoryReceipt;
  investigation?:z.infer<typeof CareerInvestigationSchema>;
  writingPlan?:(z.infer<typeof WritingMaterialPlanSchema>&{hash:string});
  writingConfirmation?:WritingConfirmation;
  id: string; ownerId: string; workspaceKey: string; objective: string; revision: number; status: CareerTaskStatus;
  createdAt: string; updatedAt: string; job: CareerTaskInput["job"]; resume: CareerTaskInput["resume"];
  materials: CareerTaskInput["materials"]; directories: {id:string;label:string;sourceKind?:SourceKind;provider?:SourceProvider;visibility?:SourceVisibility;pinnedCommitSha?:string;branch?:string}[]; runtimeBinding: CareerRuntimeBinding;
  budget: CareerTaskBudget; usage: {modelCalls:number;toolCalls:number;activeMs:number};
  events: CareerTaskEvent[]; evidence: CareerTaskEvidence[]; question?: string; questionEvidenceIds?: string[];
  draft?: {hash:string; patches:CareerTaskPatch[]; unknowns:string[]; semanticReview?:CareerSemanticReview};
  facts: {id:string;text:string;evidenceIds:string[];status:"proposed"|"approved"|"rejected"}[];
  toolPolicy?:z.infer<typeof CareerToolPolicySchema>;tools?:CareerToolArtifact[];toolUsage?:{builds:number;executions:number};
  receipt?: {versionId:string;receiptId?:string;draftHash:string;approvedPatchIds:string[];acknowledgedSemanticPatchIds?:string[];at:string}; error?:string;
};
export const CareerTaskMutationSchema = z.object({expectedRevision:z.number().int().positive()}).strict();
export const CareerTaskRunSchema = CareerTaskMutationSchema.extend({sourceFingerprint:id,runtimeBinding:CareerRuntimeBindingSchema,consent:z.literal(true),answer:text(12000).optional()}).strict();
export const CareerTaskReceiptSchema = CareerTaskMutationSchema.extend({draftHash:id,versionId:id,receiptId:id.optional(),approvedPatchIds:z.array(id).min(1).max(100),acknowledgedSemanticPatchIds:z.array(id).max(100).optional()}).strict();
/** Explicit, metered source check before the workspace saves these exact approved patches. */
export const CareerTaskReviewCheckSchema = CareerTaskReceiptSchema.omit({ versionId: true, receiptId: true }).extend({ consent: z.literal(true) });
export const CareerTaskSchema: z.ZodType<CareerTask> = z.object({
  kind:z.literal("resume_tailor").optional(),
  workflow:z.literal("text_v1").optional(),
  writingPolicy:z.literal("source_rewrite").optional(),
  writingMemory: WritingMemoryReceipt.optional(),
  investigation:CareerInvestigationSchema.optional(),
  writingPlan:WritingMaterialPlanSchema.extend({hash:id}).optional(),writingConfirmation:WritingConfirmationSchema.optional(),
  rootScopeKey:id.optional(),rootTaskId:id.optional(),parentTaskId:id.optional(),rootLedger:TaskRootLedgerSchema.optional(),
  id, ownerId:id, workspaceKey:id, objective:text(12000), revision:z.number().int().positive(), status:CareerTaskStatusSchema,
  createdAt:z.string(), updatedAt:z.string(), job:CareerJobSchema, resume:CareerResumeSchema, materials:z.array(CareerMaterialSchema),
  directories:z.array(z.object({id,label:text(300),sourceKind:SourceKindSchema.optional(),provider:SourceProviderSchema.optional(),visibility:SourceVisibilitySchema.optional(),pinnedCommitSha:z.string().optional(),branch:z.string().optional()})), runtimeBinding:CareerRuntimeBindingSchema, budget:CareerTaskBudgetSchema,
  usage:z.object({modelCalls:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative(),activeMs:z.number().int().nonnegative()}),
  events:z.array(z.object({sequence:z.number().int(),at:z.string(),kind:z.enum(["created","started","model","tool_call","tool_result","decision","question","answer","draft","stopped","budget","receipt","fact"]),detail:z.string()})),
  evidence:z.array(CareerTaskEvidenceSchema),
  question:z.string().optional(),questionEvidenceIds:z.array(id).optional(),error:z.string().optional(),
  draft:z.object({hash:id,patches:z.array(CareerTaskPatchSchema.extend({id})),unknowns:z.array(z.string()),semanticReview:CareerSemanticReviewSchema.optional()}).optional(),
  facts:z.array(z.object({id,text:z.string(),evidenceIds:z.array(id),status:z.enum(["proposed","approved","rejected"])})),
  toolPolicy:CareerToolPolicySchema.optional(),tools:z.array(CareerToolArtifactSchema).max(3).optional(),toolUsage:z.object({builds:z.number().int().nonnegative(),executions:z.number().int().nonnegative()}).optional(),
  receipt:z.object({versionId:id,receiptId:id.optional(),draftHash:id,approvedPatchIds:z.array(id),acknowledgedSemanticPatchIds:z.array(id).optional(),at:z.string()}).optional(),
});
