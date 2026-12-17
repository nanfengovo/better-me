import { z } from "zod";
import { inventoryDigest, type HarvestedProjectEvidence, type ResumeRefactorModuleItem } from "@better-me/agent-contracts";
import { addsUnsupportedJobTool, resolveResumeFactBase, type FactBase, type ResumeView } from "@better-me/core";
import type { BetterMeDocument } from "@better-me/storage";
import type { ChatMessage } from "../services/agent-client";

// These fingerprints belong to the local review journal only. Hash both languages
// because even a single-language prompt may propose a bilingual replacement.
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const RefactorBindingSchema = z.object({
  edition: digest,
  fields: z.array(z.object({ id: z.string(), digest, projectDigest: digest.optional() }).strict()).max(25),
}).strict();
export type RefactorBinding = z.infer<typeof RefactorBindingSchema>;

export function editionDigest(documentId: string | undefined, view: ResumeView) {
  return inventoryDigest([documentId, view.id, view.targetJdId, view.locale, Boolean(view.isolatedFactBase)]);
}

// Preserve existing simple IDs. Reserve a separate namespace for hashed IDs.
export function stableId(raw: string) {
  return /^[A-Za-z0-9_-]+$/.test(raw) ? raw : "u:" + inventoryDigest(raw);
}

export function additionExperienceId(add: NonNullable<ResumeRefactorModuleItem["newAddition"]>) {
  return add.kind === "new_project" ? "exp-repo-" + stableId(add.sourceProjectId) : add.experienceId;
}

/** Never let a model turn an arbitrary path, an empty directory or another project's files into citations. */
export function refactorProject(
  mod: ResumeRefactorModuleItem, projects: readonly HarvestedProjectEvidence[] = [],
) {
  const id = mod.newAddition?.sourceProjectId;
  const matches = projects.filter(project => {
    if (id) return project.id === id;
    return mod.evidenceFiles?.length && mod.evidenceFiles.every(file =>
      project.engineeringSignals?.some(signal => signal.evidenceFiles.includes(file)));
  });
  const project = matches[0];
  if (matches.length !== 1 || !project?.sourceVerified || !project.sourceFileCount) return;
  if (mod.evidenceFiles?.some(file => !project.engineeringSignals?.some(signal => signal.evidenceFiles.includes(file)))) return;
  if (mod.newAddition) {
    const inventory = [
      ...project.detectedStack.flatMap(item => [item, ...item.split(/\s+\/\s+/)]),
      ...Object.keys(project.languageBreakdown ?? {}).filter(key => (project.languageBreakdown?.[key] ?? 0) > 0),
      ...(project.testEvidence?.frameworks ?? []),
    ];
    const technologies = new Set(inventory.map(item => item.trim().toLowerCase()));
    if (mod.newAddition.techStack?.some(item => !technologies.has(item.trim().toLowerCase()))) return;
    const sources = [...inventory, ...(project.engineeringSignals?.flatMap(signal => [signal.label, signal.summary]) ?? [])];
    if (addsUnsupportedJobTool(mod.proposedZh, sources) || (mod.proposedEn && addsUnsupportedJobTool(mod.proposedEn, sources))) return;
  }
  return project;
}

// Only the current response can supply a project grant. Never take this fingerprint
// from a model field or serialize the intermediate grant in chat history.
const pendingProjectDigests = new WeakMap<ResumeRefactorModuleItem, string>();

export function refactorProjectDigest(mod: ResumeRefactorModuleItem, project: HarvestedProjectEvidence) {
  return inventoryDigest([project, mod.evidenceFiles ?? [], mod.newAddition?.techStack ?? []]);
}

export function bindRefactorProject<T extends ResumeRefactorModuleItem>(mod: T, project?: HarvestedProjectEvidence): T {
  if (project) pendingProjectDigests.set(mod, refactorProjectDigest(mod, project));
  return mod;
}

export function fieldDigest(facts: FactBase, mod?: ResumeRefactorModuleItem) {
  const target = mod?.targetRef;
  if (!mod || target?.kind === "profile_headline") {
    return inventoryDigest([facts.profile.headline?.zh, facts.profile.headline?.en]);
  }
  const expId = target?.experienceId ?? (mod.newAddition && additionExperienceId(mod.newAddition));
  const exp = facts.experiences.find(e => e.id === expId);
  const identity = exp && [exp.id, exp.type, exp.org, exp.title, exp.projectName, exp.start, exp.end, exp.ownership];
  if (!target) return inventoryDigest([identity, mod.newAddition?.kind, mod.newAddition?.sourceProjectId]);
  const claim = exp?.claims.find(c => c.id === target.claimId);
  const note = mod.companionInterviewNote && exp?.claims.find(c => c.id === "interview-defense-" + target.claimId);
  return inventoryDigest([identity, target.claimId, claim?.kind, claim?.text.zh, claim?.text.en,
    claim?.ownership, claim?.metric, note?.text.zh, note?.text.en]);
}

/** Use the immutable document from the originating turn, never the one open when a reply arrives. */
export function bindRefactorDraft(reply: ChatMessage, doc: BetterMeDocument): ChatMessage {
  if (!reply.actions?.some(action => action.type === "resume_refactor_plan")) return reply;
  const views = doc.resumeViews.filter(v => v.id === doc.activeResumeId);
  if (views.length !== 1) return reply;
  const view = views[0]!;
  const facts = resolveResumeFactBase(doc.factBase, view);
  return { ...reply, actions: reply.actions.map(action => {
    if (action.type !== "resume_refactor_plan") return action;
    const fields: RefactorBinding["fields"] = (action.modules ?? []).map(m => {
      const projectDigest = pendingProjectDigests.get(m);
      return { id: m.id, digest: fieldDigest(facts, m), ...(projectDigest && { projectDigest }) };
    });
    if (action.headlineProposal) fields.push({ id: "__headline__", digest: fieldDigest(facts) });
    return { ...action, refactorBinding: { edition: editionDigest(doc.documentId, view), fields } };
  }) };
}
