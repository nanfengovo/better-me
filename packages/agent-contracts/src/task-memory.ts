import { z } from "zod";
import { ResumeProposalTargetSchema, type ResumeProposalTarget } from "./resume-edit-context.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const TaskMemoryReference = z.object({
  id: hash,
  revision: z.number().int().positive(),
}).strict();
export type TaskMemoryReference = z.infer<typeof TaskMemoryReference>;

export const TaskMemoryScope = z.object({
  workspaceKey: z.string().min(1).max(160),
  resumeId: z.string().min(1).max(160),
  sourceFingerprint: z.string().min(1).max(160),
}).strict();
export type TaskMemoryScope = z.infer<typeof TaskMemoryScope>;

export const WritingMemoryReceipt = z.object({
  reference: TaskMemoryReference,
  purpose: z.literal("verify_experience"),
  procedureVersion: z.literal(1),
  kitId: z.string().uuid(),
  kitVersion: hash,
  retestAt: z.string().datetime(),
  assessment: z.enum(["met", "retry"]),
  claimHashes: z.array(hash).min(1).max(500),
}).strict();
export type WritingMemoryReceipt = z.infer<typeof WritingMemoryReceipt>;

export const CorrectionFocus = z.enum(["environment", "ownership", "metric"]);
export type CorrectionFocus = z.infer<typeof CorrectionFocus>;
export const CorrectionMemoryReceipt = z.object({
  reference: TaskMemoryReference,
  purpose: z.literal("recheck_correction"),
  focus: CorrectionFocus,
  fieldHash: hash,
  carriedFieldId: z.string().min(1).max(300).optional(),
  skillVersion: hash.optional(),
  skillSelectionRevision: z.number().int().positive().optional(),
}).strict();
export const ProjectWritingMemoryReceipt = z.object({
  reference: TaskMemoryReference,
  purpose: z.literal("recheck_project_evidence"),
  fieldHash: hash,
  sourceTaskId: z.string().regex(/^ct_[a-f0-9]{32}$/),
  drift: z.literal(true).optional(),
}).strict();
export type ProjectWritingMemoryReceipt = z.infer<typeof ProjectWritingMemoryReceipt>;
export const WritingMemoryBinding = z.discriminatedUnion("purpose", [WritingMemoryReceipt, CorrectionMemoryReceipt, ProjectWritingMemoryReceipt]);
export type WritingMemoryBinding = z.infer<typeof WritingMemoryBinding>;

export const MEMORY_PREFIX_BYTES = 5000;

export const MemoryMount = z.object({
  fields: z.array(z.object({
    fieldId: z.string(), corrections: z.array(TaskMemoryReference), projects: z.array(TaskMemoryReference),
    drift: z.boolean(), focuses: z.array(CorrectionFocus),
    reusedOwnership: TaskMemoryReference.optional(),
    reviewHint: z.literal(true).optional(),
    highlight: TaskMemoryReference.optional(),
  }).strict()).max(300),
  preferences: z.array(z.string()).max(3),
  skills: z.array(z.object({
    reference: TaskMemoryReference, revision: z.number().int().positive(),
    fieldIds: z.array(z.string()).max(300).optional(),
  }).strict()),
  practiceIds: z.array(hash).max(3).optional(),
  deprioritizedSkills: z.array(TaskMemoryReference).max(1000).optional(),
  prefixBytes: z.number().int().nonnegative().max(MEMORY_PREFIX_BYTES),
}).strict();
export type MemoryMount = z.infer<typeof MemoryMount>;
export const DraftFeedback = z.object({
  taskId: z.string().regex(/^ct_[a-f0-9]{32}$/), expectedRevision: z.number().int().positive(),
  draftHash: hash, patchId: z.string().min(1).max(300), action: z.enum(["edit", "reject"]),
  text: z.string().trim().min(1).max(4000), consent: z.literal(true),
}).strict();
export type DraftFeedback = z.infer<typeof DraftFeedback>;

export const CorrectionMemoryItem = z.object({
  reference: TaskMemoryReference,
  sourceTaskId: z.string().regex(/^ct_[a-f0-9]{32}$/),
  evidenceId: z.string().min(1).max(300),
  origin: z.enum(["edit", "reject", "answer"]).optional(),
  activation: z.enum(["direct", "reviewed"]).optional(),
  focus: CorrectionFocus,
  status: z.enum(["pending", "active", "revoked"]),
  scope: TaskMemoryScope.optional(),
  updatedAt: z.string().optional(),
  source: z.object({ field: z.string().max(12000), quote: z.string().max(12000),
    previousProposal: z.string().min(1).max(12000).optional(),
    target: z.lazy((): z.ZodType<ResumeProposalTarget> => ResumeProposalTargetSchema).optional(),
  }).strict().optional(),
}).strict();
export type CorrectionMemoryItem = z.infer<typeof CorrectionMemoryItem>;

export const CorrectionMemoryCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), sourceTaskId: z.string().regex(/^ct_[a-f0-9]{32}$/),
    expectedRevision: z.number().int().nonnegative(), evidenceId: z.string().min(1).max(300),
    focus: CorrectionFocus }).strict(),
  z.object({ action: z.enum(["approve", "revoke"]), reference: TaskMemoryReference, consent: z.literal(true) }).strict(),
]);
export type CorrectionMemoryCommand = z.infer<typeof CorrectionMemoryCommand>;

export const ProjectMemoryScope = z.object({
  workspaceKey: z.string().min(1).max(200), projectKey: z.string().min(1).max(200),
}).strict();
export type ProjectMemoryScope = z.infer<typeof ProjectMemoryScope>;
export function projectMemoryFieldKey(target: ResumeProposalTarget, isolatedResumeId?: string) {
  const key = JSON.stringify(target.kind === "claim_text"
    ? [target.kind, target.experienceId, target.claimId, target.locale]
    : [target.kind, target.locale]);
  return isolatedResumeId ? `isolated:${isolatedResumeId}:${key}` : key;
}
export function projectMemoryEntity(project: ProjectMemoryScope) {
  const [workspaceKey, resumeId, job] = project.workspaceKey.split(":", 3);
  if (!workspaceKey || !resumeId || job === undefined) return;
  const prefix = "isolated:" + resumeId + ":";
  const key = project.projectKey.startsWith(prefix) ? project.projectKey.slice(prefix.length) : project.projectKey;
  try {
    const parts = JSON.parse(key);
    if (Array.isArray(parts) && parts.length === 4 && parts[0] === "claim_text" &&
      parts.slice(1).every(value => typeof value === "string" && value.length)) {
      return { workspaceKey, resumeId, projectId: parts[1] as string, claimId: parts[2] as string };
    }
  } catch { return; }
}
export function isProjectMemoryFieldScope(project: ProjectMemoryScope, scope: Pick<TaskMemoryScope, "workspaceKey" | "resumeId">,
  target: ResumeProposalTarget) {
  const entity = projectMemoryEntity(project);
  return target.kind === "claim_text" && entity?.workspaceKey === scope.workspaceKey &&
    entity.resumeId === scope.resumeId && entity.projectId === target.experienceId;
}
export const ProjectMemoryItem = z.object({
  reference: TaskMemoryReference, scope: ProjectMemoryScope, label: z.string().max(300),
  drift: z.literal(true).optional(),
  highlight: z.string().max(240).optional(),
  sourceTaskId: z.string(), status: z.enum(["active", "revoked"]), updatedAt: z.string(),
  source: z.object({ path: z.string(), startLine: z.number().int(), endLine: z.number().int(), hash: hash, excerpt: z.string() }).optional(),
}).strict();
export type ProjectMemoryItem = z.infer<typeof ProjectMemoryItem>;
export const ProjectMemoryCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("highlight"), reference: TaskMemoryReference, workspaceKey: z.string().min(1).max(160),
    resumeId: z.string().min(1).max(160), projectId: z.string().min(1).max(300) }).strict(),
  z.object({ action: z.literal("save"), sourceTaskId: z.string().regex(/^ct_[a-f0-9]{32}$/), evidenceId: z.string().min(1).max(300),
    expectedRevision: z.number().int().nonnegative(), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("search"), scope: ProjectMemoryScope, query: z.string().trim().max(300) }).strict(),
  z.object({ action: z.literal("revoke"), reference: TaskMemoryReference, consent: z.literal(true) }).strict(),
]);
export type ProjectMemoryCommand = z.infer<typeof ProjectMemoryCommand>;

export const MemoryPreferenceTopic = z.enum(["cities", "role", "work_mode"]);
export const MemoryPreferenceRevision = z.object({
  topic: MemoryPreferenceTopic, value: z.string().max(500).nullable(), effectiveAt: z.iso.datetime(), recordedAt: z.iso.datetime(), validUntil: z.iso.datetime().optional(),
}).strict();
export const MemoryPreferencesView = z.object({
  revision: z.number().int().nonnegative(),
  effectiveAt: z.iso.datetime(), knownAt: z.iso.datetime(),
  current: z.array(MemoryPreferenceRevision), history: z.array(MemoryPreferenceRevision),
}).strict();
export const MemoryPreferencesCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read"), effectiveAt: z.iso.datetime().optional(), knownAt: z.iso.datetime().optional() }).strict(),
  z.object({ action: z.literal("save"), topic: MemoryPreferenceTopic, value: z.string().trim().min(1).max(500).nullable(),
    expectedRevision: z.number().int().nonnegative(), effectiveAt: z.iso.datetime().optional(), consent: z.literal(true) }).strict(),
]);
export type MemoryPreferencesCommand = z.infer<typeof MemoryPreferencesCommand>;

export const MemoryReviewCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("read") }).strict(),
  z.object({ action: z.literal("forget_practice"), id: hash, consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("practice_state"), id: hash, expectedRevision: z.number().int().positive(),
    state: z.enum(["open", "snoozed", "resolved"]), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("review"), consent: z.literal(true), recompile: z.object({
    workspaceKey: z.string().min(1).max(200), resumeId: z.string().min(1).max(200),
    projectId: z.string().min(1).max(300), sourceDigest: hash,
  }).strict().optional() }).strict(),
  z.object({ action: z.literal("schedule"), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("cancel"), expectedRevision: z.number().int().positive(), consent: z.literal(true) }).strict(),
]);
export type MemoryReviewCommand = z.infer<typeof MemoryReviewCommand>;
export const MemoryWiki = z.object({
  projectId: z.string(), workspaceKey: z.string(), resumeId: z.string(), markdown: z.string(),
  sourceDigest: hash, mode: z.enum(["model", "local"]), updatedAt: z.string(),
  compiledByModel: z.string().min(1).max(256).optional(),
  highlights: z.array(z.object({ text: z.string().min(1).max(240), reference: TaskMemoryReference }).strict()).max(12).optional(),
}).strict();
export type MemoryWiki = z.infer<typeof MemoryWiki>;
export const MemoryReviewView = z.object({
  revision: z.number().int().nonnegative(),
  status: z.enum(["ready", "waiting", "reviewed", "cancelled"]),
  dueAt: z.iso.datetime().optional(),
  pages: z.array(MemoryWiki).optional(),
  practice: z.array(z.object({ id: z.string(), gap: z.string(), assessment: z.string(),
    revision: z.number().int().positive().optional(),
    state: z.enum(["open", "snoozed", "resolved", "retested"]).optional(),
    until: z.iso.datetime().optional(),
  })).optional(),
  suggestions: z.array(z.object({
    kind: z.enum(["duplicate", "possible_conflict", "source_unavailable", "semantic_conflict"]),
    references: z.array(TaskMemoryReference).min(1),
    scope: TaskMemoryScope.optional(),
  }).strict()),
}).strict();
export type MemoryReviewView = z.infer<typeof MemoryReviewView>;

export const MemorySkillDocument = z.object({
  name: z.string().min(1).max(80), description: z.string().min(1).max(240),
  trigger: z.enum(["resume_tailor", "mock_interview"]), locale: z.enum(["zh", "en", "*"]),
  projectId: z.string().min(1).max(180).optional(), instructions: z.string().min(1).max(900),
  counterexamples: z.array(z.string().min(1).max(240)).min(1).max(8),
  examples: z.array(z.string().min(1).max(240)).max(6).optional(),
}).strict();
export type MemorySkillDocument = z.infer<typeof MemorySkillDocument>;
export const MemorySkillItem = z.object({
  reference: TaskMemoryReference, group: hash, scope: TaskMemoryScope.optional(),
  document: MemorySkillDocument.optional(),
  sourceReferences: z.array(TaskMemoryReference).length(3).optional(),
  sourceReference: TaskMemoryReference.optional(), status: z.enum(["candidate", "active", "archived"]),
  source: CorrectionMemoryItem.shape.source,
  tests: z.array(z.object({ name: z.string(), passed: z.boolean() })).max(20),
}).strict();
export type MemorySkillItem = z.infer<typeof MemorySkillItem>;
export const MemorySkillCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("import"), markdown: z.string().min(1).max(8000), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("disable"), reference: TaskMemoryReference, expectedGroupRevision: z.number().int().nonnegative(), consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("prepare"), reference: TaskMemoryReference, consent: z.literal(true) }).strict(),
  z.object({ action: z.literal("activate"), reference: TaskMemoryReference, expectedGroupRevision: z.number().int().nonnegative(), consent: z.literal(true) }).strict(),
]);
export type MemorySkillCommand = z.infer<typeof MemorySkillCommand>;
export const MemorySkillView = MemorySkillItem.extend({ groupRevision: z.number().int().nonnegative() });
export type MemorySkillView = z.infer<typeof MemorySkillView>;

export const WritingMemoryOption = z.object({
  receipt: WritingMemoryReceipt,
  quote: z.string().min(1).max(8000),
  happenedAt: z.string().datetime(),
}).strict();
