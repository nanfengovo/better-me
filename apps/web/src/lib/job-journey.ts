import { inventoryDigest } from "@better-me/agent-contracts";
import type { ResumeView } from "@better-me/core";
import { freezeOpportunityJd, readOpportunityLibrary, saveOpportunityLibrary, type Opportunity } from "./opportunities";
import { emitShellEvent } from "./shell-bus";
import { privateStorage } from "./private-storage";

/** Snapshot stays in the opportunity library. Only the user's chosen range goes into a task. */
export function preparationJob(job: Opportunity, description: string, version: string) {
  const snapshot = job.jdSnapshots?.find(item => item.id === version);
  if (!snapshot || snapshot.description !== job.description || snapshot.company !== job.company || snapshot.title !== job.title
    || !description.trim() || description.length > 64_000 || !snapshot.description.includes(description)) {
    throw new Error("岗位正文或选区已变化，请重新打开本岗位核对。");
  }
  return { id: job.id, title: job.title, company: job.company, description, version };
}

function preparationKey(workspace: string, job: Opportunity) {
  return "opportunity.prepare.v1:" + inventoryDigest([workspace, job.id, job.title, job.company, job.description]);
}

export function rememberPreparation(workspace: string, job: Opportunity, version: string) {
  try { privateStorage.setItem(preparationKey(workspace, job), version); }
  catch { /* The task remains recoverable from the Host when storage is full. */ }
}

export function hasPreparation(workspace: string, job: Opportunity): boolean {
  try {
    const version = privateStorage.getItem(preparationKey(workspace, job));
    return !!version && !!job.jdSnapshots?.some(snapshot => snapshot.id === version);
  } catch { return false; }
}

/** Source IDs are used for evidence. Only a personal job and its frozen version own the task. */
export function prepareSavedJob(workspace: string, request: { opportunityId: string; title: string; company: string; description: string }) {
  const { library, error } = readOpportunityLibrary();
  if (error) throw Error(error);
  const job = library.jobs.find(item => item.id === request.opportunityId);
  if (!job || job.company !== request.company || job.title !== request.title || job.description !== request.description && !(job.description.length > 64_000 && job.description.includes(request.description))) {
    throw Error("岗位已变化，请从机会库核对新版 JD。");
  }
  const frozen = freezeOpportunityJd(library, job.id);
  const current = frozen.library.jobs.find(item => item.id === job.id)!;
  const target = preparationJob(current, request.description, frozen.jdSnapshotId);
  if (frozen.library !== library) {
    saveOpportunityLibrary(frozen.library);
    emitShellEvent("betterme:opportunities-updated");
  }
  rememberPreparation(workspace, current, target.version);
  return target;
}

export function editionLinkKey(documentId: string, view: ResumeView) {
  return "opportunity.edition.v1:" + inventoryDigest([documentId, view.id, view.careerTaskReceipt?.contentHash, view.targetJdId]);
}

export function pinnedMaterial(job: Opportunity) {
  try {
    const id = privateStorage.getItem("opportunity.material:" + job.id);
    return job.materials.find(row => row.id === id);
  } catch { return undefined; }
}

export function rememberMaterial(jobId: string, materialId: string) {
  privateStorage.setItem("opportunity.material:" + jobId, materialId);
}

/** Read-only legacy lookup. Never rewrite a signed receipt or guess a match from a title. */
export function resolveEditionLink(view: ResumeView, jobs: readonly Opportunity[], confirmedId?: string | null): {
  linked?: string;
  candidates: string[];
} {
  const receipt = view.careerTaskReceipt?.job;
  const key = view.targetJdId ?? receipt?.id;
  const direct = key && jobs.find(job => job.id === key);
  if (direct) return { linked: direct.id, candidates: [] };
  if (!receipt) return { candidates: [] };
  const candidates = jobs.filter(job => (!key || job.sourceJobId === key)
    && job.title === receipt.title && job.company === receipt.company);
  const confirmed = candidates.find(job => job.id === confirmedId);
  if (confirmed) return { linked: confirmed.id, candidates: [] };
  if (key && receipt.version && candidates.length === 1 &&
    candidates[0]!.jdSnapshots?.some(snapshot => snapshot.id === receipt.version && snapshot.sourceJobId === key)) {
    return { linked: candidates[0]!.id, candidates: [] };
  }
  return { candidates: candidates.map(job => job.id) };
}
