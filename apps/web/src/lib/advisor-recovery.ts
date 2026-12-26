import { z } from "zod";
import { RefactorBindingSchema } from "./refactor-plan-source";
import {
  ReplyDocumentBlocksSchema, ReplyDocumentOrderSchema, ReplyDocumentFailureSchema,
  AdaptiveBlocksSchema, InteractiveUiModeSchema,
  A2uiCardSchema,
  AgentActionTypeSchema,
  AgentExecutionSummarySchema,
  ConversationRunTraceSchema,
  AssistantTextReferenceSchema,
  InterviewBriefingRefSchema,
  AgentMessageReasoningEffortSchema,
  AgentMessageMetaSchema,
  careerJobSnapshotVersion,
  CompanionInterviewNoteSchema,
  FactOwnershipLevelSchema,
  inventoryDigest,
  ResumeProposalTargetSchema,
  ResumeRefactorModuleItemSchema,
  ResumeShareRequestCardSchema,
  VisualArtifactCardSchema,
} from "@better-me/agent-contracts";
import { LlmConfigSchema, type PersonalStatement, type ProjectedResume } from "@better-me/core";
import type { ChatMessage, MatchProposal, ProposalDecision, StructuredJd } from "../services/agent-client";
import { jdMatchResumeMaterial } from "../services/jd-match-task-client";

export const RecoveryJobSchema = z.object({ opportunityId: z.string().optional(), id: z.string().optional(), sourceSnapshotId: z.string().optional(), title: z.string(), company: z.string(), description: z.string(),
  salary: z.string().optional(), location: z.string().optional(), sourceUrl: z.string().optional(), sourcePlatform: z.string().optional() }).strict();
export const RecoveryReferenceSchema = z.union([
  z.object({ type: z.literal("resume_text"), text: z.string(), sourceLabel: z.string() }).strict(),
  AssistantTextReferenceSchema,
]);
export const RecoveryImageSchema = z.object({ name: z.string(), mimeType: z.string(), dataUrl: z.string() }).strict();
const RecoveryClarificationOptionSchema = z.object({ id: z.string(), label: z.string() }).strict();
const RecoveryClarificationQuestionSchema = z.object({
  id: z.string(), prompt: z.string(), whyItMatters: z.string().optional(),
  recommendedOptionId: z.string().optional(),
  selection: z.enum(["single", "multiple"]), options: z.array(RecoveryClarificationOptionSchema),
  allowFreeText: z.boolean(), placeholder: z.string().optional(), canSkip: z.boolean(),
}).strict();
const RecoveryNextStepItemSchema = z.object({
  id: z.string(), label: z.string(), description: z.string().optional(), prompt: z.string(),
}).strict();
const RecoveryStrategyAnchorSchema = z.object({
  label: z.string(), value: z.string(), detail: z.string(),
}).strict();
const RecoveryBilingualScriptSchema = z.object({
  scenario: z.string(), en: z.string(), zh: z.string(), note: z.string().optional(),
}).strict();
const RecoveryPathTierSchema = z.object({
  tier: z.string(), targetProfile: z.string(), salaryRange: z.string(), workMode: z.string(), tactic: z.string(),
}).strict();
const RecoveryResumeRefactorSchema = z.object({
  section: z.string(), issue: z.string(), action: z.string(),
}).strict();
const RecoveryStrategyPhaseSchema = z.object({
  window: z.string(), title: z.string(), actions: z.string(), gate: z.string().optional(),
}).strict();
const RecoveryHeadlineProposalSchema = z.object({
  originalText: z.string().optional(),
  zh: z.string(),
  en: z.string().optional(),
  rationale: z.string(),
}).strict();
const RecoveryBoundRefactorModuleSchema = ResumeRefactorModuleItemSchema.extend({
  sourceVerified: z.boolean().optional(),
  sourceIssue: z.enum(["missing_target", "not_shared", "original_mismatch"]).optional(),
}).strict();
export const RecoveryMessageSchema: z.ZodType<ChatMessage> = z.object({
  id: z.string(), role: z.enum(["user", "assistant", "system"]), content: z.string(), createdAt: z.string().optional(),
  phoneCollectionSessionId: z.string().min(1).max(160).optional(),
  hostTaskId: z.string().regex(/^ct_[a-f0-9]{32}$/).optional(),
  submittedA2ui: z.literal(true).optional(),
  interviewBriefing: InterviewBriefingRefSchema.optional(),
  requestedAction: AgentActionTypeSchema.optional(),
  adaptiveUi: z.literal(true).optional(),
  adaptive: AdaptiveBlocksSchema.optional(),
  uiMode: InteractiveUiModeSchema.optional(),
  blocks: ReplyDocumentBlocksSchema.optional(),
  documentOrder:ReplyDocumentOrderSchema.optional(),documentFailure:ReplyDocumentFailureSchema.optional(),
  attachments: z.array(RecoveryImageSchema).optional(), references: z.array(RecoveryReferenceSchema).optional(),
  actions: z.array(z.union([A2uiCardSchema, z.object({ type: z.literal("a2ui") }).strict(), VisualArtifactCardSchema, ResumeShareRequestCardSchema, z.object({ type: z.enum(["company_card", "resume_proposal", "job_match", "interview_defense", "badge_3d", "clarification_bundle", "next_steps", "strategy_briefing", "resume_refactor_plan"]),
    targetRef: ResumeProposalTargetSchema.optional(), sourceVerified: z.boolean().optional(),
    sourceIssue: z.enum(["missing_target", "not_shared", "original_mismatch"]).optional(),
    style: z.enum(["quantum_prism", "cyber_neon", "sunset_solitude"]).optional(),
    companyName: z.string().optional(), ownership: z.string().optional(),
    claimOwnership: FactOwnershipLevelSchema.optional(), companionInterviewNote: CompanionInterviewNoteSchema.optional(),
    jurisdiction: z.string().optional(), summary: z.string().optional(),
    verified: z.boolean().optional(), officialUrl: z.string().optional(), targetSection: z.string().optional(), originalText: z.string().optional(),
    proposedText: z.string().optional(), rationale: z.string().optional(), jobId: z.string().optional(), title: z.string().optional(),
    subtitle: z.string().optional(), executiveSummary: z.string().optional(),
    anchors: z.array(RecoveryStrategyAnchorSchema).optional(), riskChecklist: z.array(z.string()).optional(),
    bilingualScripts: z.array(RecoveryBilingualScriptSchema).optional(), pathMatrix: z.array(RecoveryPathTierSchema).optional(),
    resumeRefactor: z.array(RecoveryResumeRefactorSchema).optional(), phases: z.array(RecoveryStrategyPhaseSchema).optional(),
    targetPageBudget: z.number().optional(), headlineProposal: RecoveryHeadlineProposalSchema.optional(),
    refactorBinding: RefactorBindingSchema.optional(),
    modules: z.array(RecoveryBoundRefactorModuleSchema).optional(),
    company: z.string().optional(), salary: z.string().optional(), location: z.string().optional(), highlight: z.string().optional(),
    gapItem: z.string().optional(), strategy: z.string().optional(), sampleAnswer: z.string().optional(), imageUrl: z.string().optional(), renderDurationMs: z.number().optional(),
    questions: z.array(RecoveryClarificationQuestionSchema).optional(), submitLabel: z.string().optional(), items: z.array(RecoveryNextStepItemSchema).optional(),
  }).strict()])).optional(),
  meta: z.object({
    localInvestigation: z.literal(true).optional(),
    provider: z.union([LlmConfigSchema.shape.provider.removeDefault(), z.literal("antigravity")]),
    providerLabel: z.string(),
    model: z.string(),
    modelReport: AgentMessageMetaSchema.shape.modelReport,
    source: z.enum(["agent-host", "browser-direct"]),
    status: z.enum(["ready", "fallback", "error", "truncated"]),
    completeness: z.enum(["complete", "partial", "truncated", "empty"]).optional(),
    observedAt: z.string(),
    finishReason: z.string().optional(),
    warning: z.string().optional(),
    taskId: z.string().regex(/^ct_[a-f0-9]{32}$/).optional(),
    effort: AgentMessageReasoningEffortSchema.optional(),
    durationMs: z.number().nonnegative().optional(),
    executionSummary: AgentExecutionSummarySchema.optional(),
    runTrace: ConversationRunTraceSchema.optional(),
  }).strict().optional(),
}).strict();
const ProposalSchema: z.ZodType<MatchProposal> = z.object({ id: z.string(), jdItem: z.string(), evidenceType: z.enum(["verified", "claimed", "gap"]),
  profileEntryId: z.string().optional(), suggestion: z.string(), rationale: z.string(),evidenceIds:z.array(z.string()).optional() }).strict();
const DecisionSchema: z.ZodType<ProposalDecision> = z.discriminatedUnion("status", [z.object({ status: z.literal("accepted") }).strict(),
  z.object({ status: z.literal("rejected"), reason: z.string().optional() }).strict(), z.object({ status: z.literal("edited"), editedSuggestion: z.string() }).strict()]);
const StructuredSchema: z.ZodType<StructuredJd> = z.object({ title: z.string(), company: z.string(), location: z.string(), requirements: z.array(z.string()),
  responsibilities: z.array(z.string()).optional(), qualifications: z.array(z.string()).optional(), preferences: z.array(z.string()), compensationRaw: z.string().nullable(), techStack: z.array(z.string()) }).strict();
const AdvisorMatchSchema = z.object({
  threadId: z.string(), structuredJd: StructuredSchema.nullable(), proposals: z.array(ProposalSchema),
  decisions: z.record(z.string(), DecisionSchema), editedText: z.string(), editingProposalId: z.string().nullable(),
}).strict();
export const emptyAdvisorMatch: z.infer<typeof AdvisorMatchSchema> = {
  threadId: "", structuredJd: null, proposals: [], decisions: {}, editedText: "", editingProposalId: null,
};
export type AdvisorMatch = z.infer<typeof AdvisorMatchSchema>;
const JobDraftFieldsSchema = z.object({
  inputTitle: z.string(), inputCompany: z.string(), inputSalary: z.string(), inputLocation: z.string(), inputDescription: z.string(),
  sourceUrl: z.string().optional(), sourcePlatform: z.string().optional(), isEditingJob: z.boolean(), linkInputValue: z.string(),
}).strict();
const JobDraftSchema = JobDraftFieldsSchema.extend({ beforeBrowserImport: JobDraftFieldsSchema.optional() });
const AdvisorConversationSchema = z.object({
  messages: z.array(RecoveryMessageSchema), inputMessage: z.string(), pendingReferences: z.array(RecoveryReferenceSchema),
  pendingAttachments: z.array(RecoveryImageSchema), pendingChatId: z.string().optional(),
}).strict();
export const ChatThreadSnapshotSchema = z.object({
  id: z.string(),
  scopeTag: z.string().default("unassigned"),
  title: z.string(),
  updatedAt: z.string(),
  messages: z.array(RecoveryMessageSchema),
  inputMessage: z.string().default(""),
  pendingAction: AgentActionTypeSchema.optional(),
  pendingReferences: z.array(RecoveryReferenceSchema).default([]),
  pendingAttachments: z.array(RecoveryImageSchema).default([]),
}).strict();
export type ChatThreadSnapshot = z.infer<typeof ChatThreadSnapshotSchema>;
const emptyConversation: z.infer<typeof AdvisorConversationSchema> = {
  messages: [], inputMessage: "", pendingReferences: [], pendingAttachments: [], pendingChatId: undefined,
};
export const BrowserJobSchema = RecoveryJobSchema.extend({ syncedAt: z.number().finite() });
export const AdvisorRecoverySchema = z.object({
  jobSeed: RecoveryJobSchema.nullable(), currentJob: RecoveryJobSchema.nullable(), ...JobDraftSchema.shape,
  jobDrafts: z.record(z.string(), JobDraftSchema).default({}),
  browserJob: BrowserJobSchema.optional(),
  lastBrowserSyncAt: z.number().finite().optional(),
  ...AdvisorConversationSchema.shape,
  conversations: z.record(z.string(), AdvisorConversationSchema).default({}),
  activeThreadId: z.string().optional(),
  activeThreadIds: z.record(z.string(), z.string()).default({}),
  threads: z.array(ChatThreadSnapshotSchema).default([]),
  // Keep pre-scope records recoverable in the journal. Their JD and résumé provenance cannot be proven.
  ...AdvisorMatchSchema.shape,
  drawerMatchKey: z.string().optional(),
  matches: z.record(z.string(), AdvisorMatchSchema).default({}),
  taskView: z.enum(["job", "resume", "career", "learning", "practice", "handoff"]), showCareerCoach: z.boolean(),
  globalAdvisorMode: z.boolean().default(false),
}).strict();

type RecoveryJob = z.infer<typeof RecoveryJobSchema>;
export function advisorJobKey(job: RecoveryJob | null) {
  return job ? inventoryDigest([careerJobSnapshotVersion(job), job.salary ?? null, job.location ?? null,
    ...(job.opportunityId ? [job.opportunityId] : []), ...(job.sourceSnapshotId ? [job.sourceSnapshotId] : [])]) : "unassigned";
}

export function advisorMatchKey(job: RecoveryJob | null, resume: ProjectedResume | null, documentKey?: string, personalStatements?: readonly PersonalStatement[]) {
  if (!job?.description) return undefined;
  const basis = [advisorJobKey(job), documentKey ?? null, Boolean(resume)];
  try {
    return inventoryDigest([...basis, jdMatchResumeMaterial(resume, personalStatements)]);
  } catch {
    // Invalid résumé sources have a UI scope for the validation error, but cannot start a match.
    return inventoryDigest([...basis, "invalid-resume"]);
  }
}

export function advisorJobDraft(job: RecoveryJob | null) {
  return { inputTitle: job?.title ?? "", inputCompany: job?.company ?? "", inputSalary: job?.salary ?? "", inputLocation: job?.location ?? "", inputDescription: job?.description ?? "",
    sourceUrl: job?.sourceUrl, sourcePlatform: job?.sourcePlatform, isEditingJob: false, linkInputValue: "", beforeBrowserImport: undefined };
}

export function switchAdvisorJob(state: z.infer<typeof AdvisorRecoverySchema>, job: RecoveryJob | null) {
  const outgoing = advisorJobKey(state.currentJob), incoming = advisorJobKey(job);
  if (outgoing === incoming) return { ...state, jobSeed: job, currentJob: job };
  const jobDrafts = { ...state.jobDrafts };
  const draft = JobDraftSchema.strip().parse(state);
  if (JSON.stringify(draft) !== JSON.stringify(advisorJobDraft(state.currentJob))) jobDrafts[outgoing] = draft;
  const next = jobDrafts[incoming] ?? advisorJobDraft(job);
  delete jobDrafts[incoming];
  return {
    ...switchAdvisorConversation(state, job), ...next, beforeBrowserImport: next.beforeBrowserImport,
    jobSeed: job, currentJob: job, jobDrafts,
    ...(job?.description ? { globalAdvisorMode: false } : {}),
  };
}

export function switchAdvisorConversation(state: z.infer<typeof AdvisorRecoverySchema>, job: RecoveryJob | null) {
  const outgoing = advisorJobKey(state.currentJob), incoming = advisorJobKey(job);
  if (outgoing === incoming) return state;
  const conversations = { ...state.conversations };
  const conversation = AdvisorConversationSchema.strip().parse(state);
  if (conversation.messages.length || conversation.inputMessage || conversation.pendingReferences.length || conversation.pendingAttachments.length || conversation.pendingChatId) {
    conversations[outgoing] = conversation;
  }
  const activeThreadIds = { ...(state.activeThreadIds ?? {}) };
  if (state.activeThreadId) activeThreadIds[outgoing] = state.activeThreadId;
  else delete activeThreadIds[outgoing];
  const nextThreadId = activeThreadIds[incoming];
  delete activeThreadIds[incoming];
  const next = conversations[incoming] ?? emptyConversation;
  delete conversations[incoming];
  return { ...state, ...next, pendingChatId: next.pendingChatId, activeThreadId: nextThreadId, activeThreadIds, conversations };
}

export function initialAdvisorRecovery(job: RecoveryJob | null): z.infer<typeof AdvisorRecoverySchema> {
  return { jobSeed: job, currentJob: job, ...advisorJobDraft(job), jobDrafts: {}, ...emptyConversation, conversations: {},
    activeThreadId: undefined, activeThreadIds: {}, threads: [],
    ...emptyAdvisorMatch, matches: {}, taskView: "job", showCareerCoach: false, globalAdvisorMode: false };
}

export function captureAdvisorJobDraft(state: z.infer<typeof AdvisorRecoverySchema>) {
  return JobDraftFieldsSchema.strip().parse(state);
}
export const CompanionRecoverySchema = z.object({ messages: z.array(RecoveryMessageSchema), draft: z.string(),
  pendingAction: AgentActionTypeSchema.optional(),
  references: z.array(RecoveryReferenceSchema), attachments: z.array(RecoveryImageSchema), prompt: z.string(), pending: z.boolean(),
  activeThreadId: z.string().optional(),
  threads: z.array(ChatThreadSnapshotSchema).default([]) }).strict();

export const MAX_SAVED_CHAT_THREADS = 30;

export function createChatThreadId(): string {
  return `th_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function deriveChatThreadTitle(messages: readonly ChatMessage[], fallback = "新对话"): string {
  const firstUser = messages.find((msg) => msg.role === "user" && msg.content.trim().length > 0);
  const raw = firstUser?.content ?? messages.find((msg) => msg.content.trim().length > 0)?.content ?? "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return fallback;
  return compact.length > 28 ? `${compact.slice(0, 28)}…` : compact;
}

// A replay has its own local draft/thread but shares the Host workspace and
// root budget of the original session, including after reload.
const replayThread = /^replay:(ct_[a-f0-9]{32}):(.+)$/;
export function isReplayThread(threadId?: string) {
  return Boolean(threadId && replayThread.test(threadId));
}
function ledgerThreadId(threadId?: string) {
  return threadId?.match(replayThread)?.[2] ?? threadId;
}

export function resolveSessionRootScopeKey(baseScopeKey: string, threadId?: string): string {
  const session = ledgerThreadId(threadId);
  return session && session !== "legacy" ? `${baseScopeKey}:session:${session}` : baseScopeKey;
}

export function resolveSessionWorkspaceKey(prefix: string, threadId?: string): string {
  const session = ledgerThreadId(threadId);
  return session && session !== "legacy" ? `${prefix}:${session}` : prefix;
}

export function replayThreadId(task: { id: string; workspaceKey: string; rootScopeKey?: string }, workspaceKey: string, baseScopeKey: string) {
  const prefix = "companion:" + workspaceKey;
  const session = task.workspaceKey === prefix ? "legacy" : task.workspaceKey.slice(prefix.length + 1);
  const threadId = `replay:${task.id}:${session}`;
  if (!isReplayThread(threadId) || task.workspaceKey !== resolveSessionWorkspaceKey(prefix, threadId) ||
      task.rootScopeKey !== resolveSessionRootScopeKey(baseScopeKey, threadId)) return;
  return threadId;
}

function upsertThreadSnapshot(
  threads: ChatThreadSnapshot[],
  snapshot: ChatThreadSnapshot,
): ChatThreadSnapshot[] {
  const filtered = threads.filter((item) => !(item.id === snapshot.id && item.scopeTag === snapshot.scopeTag));
  const next=[snapshot,...filtered];
  // Account-synced companion history must never evict another device’s local-only draft or transcript. Advisor retains its existing limit.
  return snapshot.scopeTag==="companion"?next:next.slice(0,MAX_SAVED_CHAT_THREADS);
}

export function archiveAndStartNewThread(params: {
  currentThreadId?: string;
  scopeTag: string;
  messages: ChatMessage[];
  inputMessage: string;
  pendingAction?: ChatMessage["requestedAction"];
  pendingReferences: ChatMessage["references"];
  pendingAttachments: ChatMessage["attachments"];
  threads: ChatThreadSnapshot[];
  preserveDraft?: boolean;
  continueLastUserText?: boolean;
  fallbackTitle?: string;
  nextThreadId?: string;
}) {
  // An answer and its source question form one draft in the originating thread.
  const preserveDraft = (params.preserveDraft ?? true) && !params.pendingAction && !params.pendingReferences?.some(ref => ref.type === "assistant_text");
  let nextDraft = preserveDraft ? params.inputMessage : "";
  if (preserveDraft && params.continueLastUserText && !nextDraft.trim() && !params.pendingReferences?.length && !params.pendingAttachments?.length) {
    const lastUser = params.messages.slice().reverse().find((message) => message.role === "user");
    // Copy only the user's text for review. Archived quotes, attachments, and replies stay in the old scope.
    nextDraft = lastUser?.content ?? nextDraft;
  }
  let nextThreads = params.threads;
  if (params.messages.length > 0 || params.pendingAction || (!preserveDraft && isReplayThread(params.nextThreadId)
    && (params.inputMessage || params.pendingReferences?.length || params.pendingAttachments?.length))) {
    nextThreads = upsertThreadSnapshot(nextThreads, {
      id: params.currentThreadId ?? "legacy",
      scopeTag: params.scopeTag,
      title: deriveChatThreadTitle(params.messages, params.fallbackTitle),
      updatedAt: new Date().toISOString(),
      messages: params.messages,
      inputMessage: preserveDraft ? "" : params.inputMessage,
      pendingAction: params.pendingAction,
      pendingReferences: preserveDraft ? [] : (params.pendingReferences ?? []),
      pendingAttachments: preserveDraft ? [] : (params.pendingAttachments ?? []),
    });
  }
  return {
    activeThreadId: params.nextThreadId ?? createChatThreadId(),
    messages: [] as ChatMessage[],
    inputMessage: nextDraft,
    pendingReferences: preserveDraft ? (params.pendingReferences ?? []) : [],
    pendingAttachments: preserveDraft ? (params.pendingAttachments ?? []) : [],
    threads: nextThreads,
  };
}

type CompanionRecovery = z.infer<typeof CompanionRecoverySchema>;
const sameRecoveryValue = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);

/** Explicit +New chat is a local thread operation, not a global Agent ledger
 * archive. Combine only compatible snapshots by their original thread IDs. */
export function reconcileCompanionNewThread(local: CompanionRecovery, saved: CompanionRecovery, options: {
  preserveDraft: boolean; continueLastUserText?: boolean; fallbackTitle?: string;
}): CompanionRecovery {
  const localId = local.activeThreadId ?? "legacy", savedId = saved.activeThreadId ?? "legacy";
  if (local.pending && local.messages.at(-1)?.role === "user") throw new Error("原任务尚未核对，请先恢复或暂停原任务。");
  if (saved.pending && saved.messages.at(-1)?.role === "user" && !(savedId === localId && local.messages.at(-1)?.role === "assistant"
      && saved.messages.every((message, index) => sameRecoveryValue(message, local.messages[index])))) {
    throw new Error("另一窗口仍有未核对任务，已保留双方记录，请先核对原任务。");
  }
  const next = archiveAndStartNewThread({
    currentThreadId: local.activeThreadId, scopeTag: "companion", messages: local.messages,
    inputMessage: local.draft, pendingAction: local.pendingAction, pendingReferences: local.references,
    pendingAttachments: local.attachments, threads: [], ...options,
  });
  const snapshots = new Map<string, ChatThreadSnapshot>();
  const add = (snapshot: ChatThreadSnapshot) => {
    const key = JSON.stringify([snapshot.scopeTag, snapshot.id]);
    const existing = snapshots.get(key);
    if (!existing) { snapshots.set(key, snapshot); return; }
    const existingPrefix = existing.messages.every((message, index) => sameRecoveryValue(message, snapshot.messages[index]));
    const snapshotPrefix = snapshot.messages.every((message, index) => sameRecoveryValue(message, existing.messages[index]));
    if (!existingPrefix && !snapshotPrefix) throw new Error("同一会话存在不同记录，未覆盖任何原稿，请先备份并核对。");
    const chosen = existingPrefix ? snapshot : existing;
    const draft = (thread: ChatThreadSnapshot) => [thread.inputMessage, thread.pendingAction, thread.pendingReferences, thread.pendingAttachments];
    const hasDraft = (thread: ChatThreadSnapshot) => Boolean(thread.inputMessage || thread.pendingAction || thread.pendingReferences.length || thread.pendingAttachments.length);
    if (hasDraft(existing) && hasDraft(snapshot) && !sameRecoveryValue(draft(existing), draft(snapshot))) {
      throw new Error("同一会话存在不同草稿，未覆盖任何原稿，请先备份并核对。");
    }
    const preserved = hasDraft(existing) ? existing : snapshot;
    snapshots.set(key, { ...chosen, inputMessage: preserved.inputMessage, pendingAction: preserved.pendingAction,
      pendingReferences: preserved.pendingReferences, pendingAttachments: preserved.pendingAttachments });
  };
  const active = (record: CompanionRecovery): ChatThreadSnapshot | undefined => {
    if (!record.messages.length && !record.draft && !record.pendingAction && !record.references.length && !record.attachments.length) return;
    return { id: record.activeThreadId ?? "legacy", scopeTag: "companion", title: deriveChatThreadTitle(record.messages, options.fallbackTitle),
      updatedAt: new Date().toISOString(), messages: record.messages, inputMessage: record.draft, pendingAction: record.pendingAction,
      pendingReferences: record.references, pendingAttachments: record.attachments };
  };
  for (const thread of saved.threads) add(thread);
  for (const thread of local.threads) add(thread);
  const savedActive = active(saved); if (savedActive) add(savedActive);
  const localActive = active(local);
  if (localActive) {
    // If this exact active thread also exists in the winning window, its
    // independent draft stays there. A plain local draft can safely move to
    // the brand-new thread (including its references/attachments) rather than
    // overwriting the other window's draft. Anchored draft conflicts still fail.
    const winner = snapshots.get(JSON.stringify([localActive.scopeTag, localActive.id]));
    const carried = options.preserveDraft && !local.pendingAction && !local.references.some(ref => ref.type === "assistant_text");
    const otherDraft = winner && (winner.inputMessage || winner.pendingAction || winner.pendingReferences.length || winner.pendingAttachments.length);
    const localDraft = localActive.inputMessage || localActive.pendingAction || localActive.pendingReferences.length || localActive.pendingAttachments.length;
    add(carried && winner && otherDraft && localDraft && !sameRecoveryValue(
      [winner.inputMessage, winner.pendingAction, winner.pendingReferences, winner.pendingAttachments],
      [localActive.inputMessage, localActive.pendingAction, localActive.pendingReferences, localActive.pendingAttachments],
    ) ? { ...localActive, inputMessage: "", pendingAction: undefined, pendingReferences: [], pendingAttachments: [] } : localActive);
  }
  // Companion histories may exceed the former per-browser 30-thread cap.
  // The recovery CAS/quota error retains both histories rather than evicting.
  const threads = [...snapshots.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { ...saved, activeThreadId: next.activeThreadId, messages: [], draft: next.inputMessage, pendingAction: undefined,
    references: next.pendingReferences ?? [], attachments: next.pendingAttachments ?? [], pending: false,
    threads };
}

export function selectArchivedThread(params: {
  targetThreadId: string;
  currentThreadId?: string;
  scopeTag: string;
  messages: ChatMessage[];
  inputMessage: string;
  pendingAction?: ChatMessage["requestedAction"];
  pendingReferences: ChatMessage["references"];
  pendingAttachments: ChatMessage["attachments"];
  threads: ChatThreadSnapshot[];
  fallbackTitle?: string;
}) {
  const activeId = params.currentThreadId ?? "legacy";
  if (params.targetThreadId === activeId) return undefined;
  const target = params.threads.find(
    (item) => item.id === params.targetThreadId && item.scopeTag === params.scopeTag,
  );
  if (!target) return undefined;
  let nextThreads = params.threads.filter(
    (item) => !(item.id === target.id && item.scopeTag === params.scopeTag),
  );
  if (params.messages.length || params.pendingAction || params.inputMessage ||
      params.pendingReferences?.length || params.pendingAttachments?.length) {
    nextThreads = upsertThreadSnapshot(nextThreads, {
      id: activeId,
      scopeTag: params.scopeTag,
      title: deriveChatThreadTitle(params.messages, params.fallbackTitle),
      updatedAt: new Date().toISOString(),
      messages: params.messages,
      inputMessage: params.inputMessage,
      pendingAction: params.pendingAction,
      pendingReferences: params.pendingReferences ?? [],
      pendingAttachments: params.pendingAttachments ?? [],
    });
  }
  const anchoredDraft = params.pendingAction || target.pendingAction || params.pendingReferences?.some(ref => ref.type === "assistant_text");
  // Switching to an existing companion thread must never attach another
  // conversation's failed send, draft, references or files to its composer.
  const restoreTarget = params.scopeTag === "companion" || isReplayThread(activeId) || isReplayThread(target.id) ||
    anchoredDraft || target.pendingReferences.some(ref => ref.type === "assistant_text");
  return {
    activeThreadId: target.id === "legacy" ? undefined : target.id,
    messages: target.messages,
    inputMessage: restoreTarget ? target.inputMessage : target.inputMessage || params.inputMessage,
    ...(target.pendingAction ? { pendingAction: target.pendingAction } : {}),
    pendingReferences: restoreTarget || target.pendingReferences.length ? target.pendingReferences : (params.pendingReferences ?? []),
    pendingAttachments: restoreTarget || target.pendingAttachments.length ? target.pendingAttachments : (params.pendingAttachments ?? []),
    threads: nextThreads,
  };
}

export function removeArchivedThread(
  threads: ChatThreadSnapshot[],
  targetThreadId: string,
  scopeTag: string,
): ChatThreadSnapshot[] {
  return threads.filter((item) => !(item.id === targetThreadId && item.scopeTag === scopeTag));
}
