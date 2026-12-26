import { z } from "zod";
import { CareerRuntimeBindingSchema, type CareerRuntimeBinding } from "./career-task.js";
import {
  ContentEgressPolicySchema,
  ReadCoverageSchema,
  RemoteSourceScopeSchema,
  SnapshotStatusSchema,
  SourceKindSchema,
  SourceProviderSchema,
  SourceReadModeSchema,
  SourceVisibilitySchema,
  VerificationBasisSchema,
  type ContentEgressPolicy,
  type ReadCoverage,
  type RemoteSourceScope,
  type SnapshotStatus,
  type SourceKind,
  type SourceProvider,
  type SourceReadMode,
  type SourceVisibility,
  type VerificationBasis,
} from "./remote-sources.js";

/** A project consensus is context, never proof of the user's personal contribution. */
export const UnderstandingQuestionSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().min(1).max(2000),
  why: z.string().max(1000),
  options: z.array(z.object({ id: z.string().min(1).max(120), label: z.string().min(1).max(500) })).max(8),
  allowMultiple: z.boolean().default(false),
  scope: z.enum(["project_fact", "exploration"]).optional(),
});
export type UnderstandingQuestion = z.infer<typeof UnderstandingQuestionSchema>;

const personalQuestion = /(?:你的|你负责|你实现|你用的|个人贡献|本人职责|亲自|your|did you|you (?:own|implement|build|deploy))/iu;
const databaseChoice = /^(?:microsoft )?(?:sql server|mysql|postgres(?:ql)?|oracle|sqlite|mariadb|mongodb|redis)$/iu;
export function isProjectFactOther(label: string) {
  return /^(?:其他|其它|other(?:\b|$)|something else|none of (?:these|the above))/iu.test(label.trim());
}
function asksDatabaseName(text: string) {
  return !personalQuestion.test(text) && /(?:数据库|database)/iu.test(text)
    && /(?:是什[么麼]|哪个|哪种|哪[个一种].{0,12}(?:用|选)|(?:which|what).{0,55}database)/iu.test(text);
}
export function canRecordProjectFact(question: UnderstandingQuestion): boolean {
  if (personalQuestion.test(question.text)) return false;
  if (question.scope) return question.scope === "project_fact";
  // Compatibility with saved, untyped questions: only an unambiguous database
  // identity question with multiple recognizable product choices.
  return asksDatabaseName(question.text)
    && question.options.filter(option => databaseChoice.test(option.label.trim())).length >= 2;
}
function comparableQuestion(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu, "");
}
export function mirrorsProjectFact(lead: ContributionLead, question: UnderstandingQuestion) {
  if (personalQuestion.test(lead.question)) return false;
  return comparableQuestion(lead.question) === comparableQuestion(question.text)
    || (asksDatabaseName(lead.question) && asksDatabaseName(question.text)
      && lead.options.filter(label => databaseChoice.test(label.trim())).length >= 2
      && lead.options.filter(label => question.options.some(option => comparableQuestion(option.label) === comparableQuestion(label))).length >= 2);
}

export const RecordProjectFactSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  questionId: z.string().min(1).max(120),
  answer: z.string().max(2000).default(""),
  selectedOptionIds: z.array(z.string().min(1).max(120)).max(8).default([]),
}).strict();
export type RecordProjectFactInput = z.infer<typeof RecordProjectFactSchema>;
const RecordedProjectFactSchema = z.object({
  question: UnderstandingQuestionSchema,
  answer: z.string().min(1).max(6500),
  sourceMessageId: z.string().min(1),
});
export type RecordedProjectFact = z.infer<typeof RecordedProjectFactSchema>;

/** Suggestions are questions, never claims of authorship or permission to disclose clients. */
export const ContributionLeadSchema = z.object({
  id: z.string().min(1).max(120), title: z.string().min(1).max(200),
  hypothesis: z.string().min(1).max(1500),
  category: z.enum(["responsibility", "customer", "deployment", "challenge", "outcome"]),
  evidenceIds: z.array(z.string()).min(1).max(12),
  question: z.string().min(1).max(1500), options: z.array(z.string().min(1).max(500)).max(6),
});
export type ContributionLead = z.infer<typeof ContributionLeadSchema>;
export const UnderstandingCheckpointSchema = z.object({
  turn: z.number().int().nonnegative(), status: z.enum(["reading", "synthesizing", "partial", "complete"]),
  used: z.number().int().nonnegative(), budget: z.number().int().positive(),
  evidenceIds: z.array(z.string()).max(2000), reusedDirectories: z.number().int().nonnegative(),
  closingReserve: z.object({ modelCalls: z.number().int().nonnegative(), toolCalls: z.number().int().nonnegative() }).optional(),
  confirmationTools: z.number().int().nonnegative().optional(),
  stopReason: z.enum(["closing_reserve", "insufficient_budget", "unknown_outcome"]).optional(),
  pendingSteps: z.number().int().nonnegative().optional(),
  deferredSteps: z.number().int().nonnegative().optional(),
  modelOutcomeUnknown: z.boolean().optional(),
});
export const UnderstandingExecutionBudgetSchema = z.object({
  usage: z.object({modelCalls:z.number().int().nonnegative(),toolCalls:z.number().int().nonnegative(),activeMs:z.number().nonnegative()}),
  budget: z.object({maxModelCalls:z.number().int().positive(),maxToolCalls:z.number().int().positive(),maxActiveMs:z.number().positive()}),
});
/** File type is only a provenance boundary; code is not proof of deployment or authorship. */
export function isImplementationEvidencePath(file: string): boolean {
  return /\.(?:tsx?|jsx?|mjs|cjs|cs|fs|vb|py|go|rs|java|kt|swift|c|h|cpp|hpp|vue|svelte|html|css|scss)$/i.test(file);
}

export const ProjectUnderstandingSchema = z.object({
  summary: z.string().min(1).max(8000),
  terms: z.array(z.object({ term: z.string().min(1).max(200), meaning: z.string().min(1).max(2000), evidenceIds: z.array(z.string()).max(30) })).max(80),
  boundaries: z.array(z.string().max(2000)).max(40),
  claims: z.array(z.object({ id: z.string().min(1).max(120), text: z.string().min(1).max(3000), kind: z.enum(["source", "documentation", "design", "user", "inference", "unknown"]), evidenceIds: z.array(z.string()).max(30) })).max(100),
  unknowns: z.array(z.string().max(2000)).max(40),
  // Optional (not defaulted) so loading legacy confirmed records never changes their hash.
  contributionLeads: z.array(ContributionLeadSchema).max(6).optional(),
});
export type ProjectUnderstanding = z.infer<typeof ProjectUnderstandingSchema>;

export const UnderstandingGrantSchema = z.object({
  id: z.string(),
  path: z.string(),
  label: z.string(),
  createdAt: z.string(),
  revokedAt: z.string().optional(),
  sourceKind: SourceKindSchema.optional(),
  provider: SourceProviderSchema.optional(),
  readMode: SourceReadModeSchema.optional(),
  visibility: SourceVisibilitySchema.optional(),
  scope: RemoteSourceScopeSchema.optional(),
  contentEgressPolicy: ContentEgressPolicySchema.optional(),
  libraryItemId: z.string().optional(),
  purgedAt: z.string().optional(),
  lastOnlineCheckedAt: z.string().optional(),
});
export type UnderstandingGrant = {
  id: string;
  path: string;
  label: string;
  createdAt: string;
  revokedAt?: string;
  sourceKind?: SourceKind;
  provider?: SourceProvider;
  readMode?: SourceReadMode;
  visibility?: SourceVisibility;
  scope?: RemoteSourceScope;
  contentEgressPolicy?: ContentEgressPolicy;
  libraryItemId?: string;
  purgedAt?: string;
  lastOnlineCheckedAt?: string;
};
export const UnderstandingEvidenceSchema = z.object({
  id: z.string(),
  grantId: z.string(),
  path: z.string(),
  hash: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  excerpt: z.string(),
  collectedAt: z.string(),
  startOffset: z.number().int().nonnegative().optional(),
  endOffset: z.number().int().nonnegative().optional(),
  sourceLength: z.number().int().nonnegative().optional(),
  offlineVerifiable: z.boolean().optional(),
  snapshotStatus: SnapshotStatusSchema.optional(),
  verificationBasis: VerificationBasisSchema.optional(),
  pinnedCommitSha: z.string().optional(),
  branch: z.string().optional(),
  pageNumber: z.number().int().positive().optional(),
  sectionTitle: z.string().optional(),
  readCoverage: ReadCoverageSchema.optional(),
  revokedSource: z.boolean().optional(),
});
export type UnderstandingEvidence = {
  id: string;
  grantId: string;
  path: string;
  hash: string;
  startLine: number;
  endLine: number;
  excerpt: string;
  collectedAt: string;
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
export type UnderstandingEvent = { sequence: number; at: string; label: string; kind: "reading" | "thinking" | "waiting" | "completed" | "error" | "cancelled" };
export type UnderstandingMessage = { id: string; role: "user" | "agent" | "system"; text: string; at: string; question?: UnderstandingQuestion; selectedOptionIds?: string[]; supersedesSourceId?: string; projectFact?: RecordedProjectFact };
export const projectSourceUpdatePrefix = "用户更新了项目原文：\n";

/** The initial field and explicit replacements form one history. Older hosts wrote
 * replacements with a reserved prefix; ordinary turns always store their option array. */
export function projectSourceHistory(messages: readonly UnderstandingMessage[]) {
  let currentId: string | undefined;
  const supersededIds = new Set<string>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== "user") continue;
    const legacyReplacement = message.selectedOptionIds === undefined && message.text.startsWith(projectSourceUpdatePrefix);
    if (index !== 0 && message.supersedesSourceId === undefined && !legacyReplacement) continue;
    if (currentId !== undefined) supersededIds.add(currentId);
    currentId = message.id;
  }
  return { currentId, supersededIds };
}
export type UnderstandingSession = {
  version: 1;
  id: string;
  workspaceKey: string;
  projectKey: string;
  label: string;
  sourceText: string;
  revision: number;
  phase: "idle" | "running" | "awaiting-answer" | "awaiting-confirmation" | "confirmed" | "error" | "cancelled";
  turnCount: number;
  createdAt: string;
  updatedAt: string;
  grants: UnderstandingGrant[];
  evidence: UnderstandingEvidence[];
  messages: UnderstandingMessage[];
  events: UnderstandingEvent[];
  understanding?: ProjectUnderstanding;
  checkpoint?: z.infer<typeof UnderstandingCheckpointSchema>;
  executionBudget?: z.infer<typeof UnderstandingExecutionBudgetSchema>;
  /** Public projection of the already-dispatched task's immutable model, not a default. */
  executionRuntimeBinding?: CareerRuntimeBinding;
  summaryHash?: string;
  question?: UnderstandingQuestion;
  confirmation?: { revision: number; summaryHash: string; confirmedAt: string };
  error?: { code: string; message: string; recoverable: boolean };
};
export const UnderstandingCapabilityCodeSchema = z.enum([
  "ready", "needs_authorization", "needs_verification", "authorization_pending",
  "not_installed", "adapter_missing", "sandbox_unavailable",
  "protocol_check_pending", "protocol_check_timeout", "protocol_incompatible",
  "managed_policy_unavailable", "runtime_terminated",
]);
export type UnderstandingCapability = {
  id: string; name: string; available: boolean; supported: boolean; reason?: string;
  code?: z.infer<typeof UnderstandingCapabilityCodeSchema>;
  authMethods?: ("device" | "browser" | "api-key")[]; authorized?: boolean; model?: string; verifiedAt?: string; authorizationMode?: "native" | "api-key";
};

/** Validate persisted / HTTP state before rendering it or reusing its consensus. */
export const UnderstandingSessionSchema = z.object({
  version: z.literal(1), id: z.string().min(1), workspaceKey: z.string(), projectKey: z.string(),
  label: z.string(), sourceText: z.string(), revision: z.number().int().nonnegative(),
  phase: z.enum(["idle", "running", "awaiting-answer", "awaiting-confirmation", "confirmed", "error", "cancelled"]),
  turnCount: z.number().int().nonnegative(), createdAt: z.string(), updatedAt: z.string(),
  grants: z.array(UnderstandingGrantSchema),
  evidence: z.array(UnderstandingEvidenceSchema),
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "agent", "system"]), text: z.string(), at: z.string(), question: UnderstandingQuestionSchema.optional(), selectedOptionIds: z.array(z.string()).optional(), supersedesSourceId: z.string().min(1).optional(), projectFact: RecordedProjectFactSchema.optional() })),
  events: z.array(z.object({ sequence: z.number().int(), at: z.string(), label: z.string(), kind: z.enum(["reading", "thinking", "waiting", "completed", "error", "cancelled"]) })),
  understanding: ProjectUnderstandingSchema.optional(), summaryHash: z.string().optional(), question: UnderstandingQuestionSchema.optional(),
  checkpoint: UnderstandingCheckpointSchema.optional(), executionBudget: UnderstandingExecutionBudgetSchema.optional(), executionRuntimeBinding:CareerRuntimeBindingSchema.optional(),
  confirmation: z.object({ revision: z.number().int(), summaryHash: z.string(), confirmedAt: z.string() }).optional(),
  error: z.object({ code: z.string(), message: z.string(), recoverable: z.boolean() }).optional(),
});

export const UnderstandingCreateSchema = z.object({
  workspaceKey: z.string().min(1).max(200),
  projectKey: z.string().min(1).max(200),
  label: z.string().min(1).max(300),
  sourceText: z.string().min(1).max(16000),
});
export const UnderstandingTurnSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(200),
  answer: z.string().max(16000).default(""),
  selectedOptionIds: z.array(z.string().min(1).max(120)).max(8).default([]),
  consentToSend: z.literal(true),
  resumeCheckpoint: z.object({ turn: z.number().int().positive(), mode: z.enum(["continue", "summarize"]) }).strict().optional(),
});
export type UnderstandingTurnInput = z.infer<typeof UnderstandingTurnSchema>;
export const UnderstandingConfirmSchema = z.object({ expectedRevision: z.number().int().nonnegative(), summaryHash: z.string().min(1).max(128) });

/** Model output may request only these broker operations, never a shell command. */
export const UnderstandingDecisionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read"), requests: z.array(z.object({
    grantId: z.string().min(1).max(120), operation: z.enum(["list", "search", "read"]),
    path: z.string().max(2000).default(""), query: z.string().max(200).optional(),
    startLine: z.number().int().min(1).optional(), endLine: z.number().int().min(1).optional(),
  })).min(1).max(8) }),
  z.object({ kind: z.literal("reply"), message: z.string().min(1).max(8000), understanding: ProjectUnderstandingSchema,
    question: UnderstandingQuestionSchema.optional(), readyForConfirmation: z.boolean(),
  }),
]);
export type UnderstandingDecision = z.infer<typeof UnderstandingDecisionSchema>;
export type UnderstandingReasoner = (prompt: string, signal: AbortSignal) => Promise<string>;

// Minimal view for the per-turn picker. Never serialize a project transcript,
// remote source scopes, evidence, or a directory outside the selected scope.
export const InvestigationFolderSchema = z.object({
  sessionId: z.string().min(1), revision: z.number().int().positive(),
  grantId: z.string().min(1), path: z.string(), label: z.string(),
  project: z.string(), selectable: z.boolean(),
}).strict();
export type InvestigationFolder = z.infer<typeof InvestigationFolderSchema>;

export function investigationFolders(session: Pick<UnderstandingSession, "grants" | "projectKey" | "id" | "revision" | "label">): InvestigationFolder[] {
  return session.grants.flatMap(grant => {
    if (grant.revokedAt || grant.purgedAt || grant.scope || (grant.provider && grant.provider !== "local") ||
        (grant.readMode && grant.readMode !== "local")) return [];
    const selectable = grant.id.startsWith("grant_") && (!grant.sourceKind || grant.sourceKind === "local_directory");
    // A mistakenly granted file must remain visible for revocation.
    if (!selectable && !(grant.id.startsWith("file_grant_") && session.projectKey.startsWith("chat-folders:"))) return [];
    return [{ sessionId: session.id, revision: session.revision, grantId: grant.id, path: grant.path,
      label: grant.label, project: session.label, selectable }];
  });
}
