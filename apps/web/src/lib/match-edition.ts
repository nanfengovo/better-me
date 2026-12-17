import { addsUnsupportedJobTool, careerTaskSourceFingerprint, createCareerTaskResume, projectResume, resolveResumeFactBase, type CareerTaskResumePatch } from "@better-me/core";
import { unsupportedResumeWording, verifyGroundedRewrite } from "@better-me/core/writing-grounding";
import { inventoryDigest, type JdMatchTask } from "@better-me/agent-contracts";
import type { BetterMeDocument } from "@better-me/storage";
import { reviewedResumeFingerprint, type ReviewedMatchPacket } from "./reviewed-match";
import { jdMatchResumeMaterial } from "../services/jd-match-task-client";
import { addOpportunity, findMatchingOpportunity, freezeOpportunityJd, readOpportunityLibrary, saveOpportunityLibrary } from "./opportunities";
import { emitShellEvent } from "./shell-bus";
import { preparationJob } from "./job-journey";

export function bindMatchTarget(packet: ReviewedMatchPacket) {
  const { job } = packet;
  const { library, error } = readOpportunityLibrary();
  if (error) throw Error(error);
  const input = {
    title: packet.targetJobTitle, company: packet.targetCompany, description: job.description,
    sourcePlatform: job.sourcePlatform, sourceJobId: job.id, sourceUrl: job.sourceUrl,
  };
  const saved = job.opportunityId || job.id;
  const exact = library.jobs.find(row => row.id === saved);
  if (job.opportunityId && !exact) throw Error("岗位已移除，请重新核对。");
  const current = exact ?? findMatchingOpportunity(library.jobs, input);
  const next = current ? { job: current, library } : addOpportunity(library, input);
  if (next.job.title !== input.title || next.job.company !== input.company) throw Error("来源对应另一岗位，请先核对。");
  const frozen = freezeOpportunityJd(next.library, next.job.id);
  const record = frozen.library.jobs.find(row => row.id === next.job.id)!;
  if (record.description !== input.description && record.description.length <= 64000) throw Error("岗位描述已更新，请按新版核对。");
  const { id, title, company, version } = preparationJob(record, input.description, frozen.jdSnapshotId);
  if (frozen.library !== library) {
    saveOpportunityLibrary(frozen.library);
    emitShellEvent("betterme:opportunities-updated");
  }
  return { id, title, company, version };
}

/** Recheck the exact decisions and their mounted sources before creating a local edition. */
export function inspectMatchEdition(doc: BetterMeDocument, packet: ReviewedMatchPacket, task: JdMatchTask | undefined, ownerId: string) {
  const view = doc.resumeViews.find(item => item.id === doc.activeResumeId);
  if (!view || packet.documentId && packet.documentId !== doc.documentId || packet.sourceResumeId && packet.sourceResumeId !== view.id) {
    throw Error("底稿已切换，请回到原简历核对。");
  }
  const projected = projectResume(doc.factBase, view);
  if (packet.locale !== projected.locale || reviewedResumeFingerprint(projected) !== packet.resumeFingerprint) {
    throw Error("简历原文已更新，请按新版本核对。");
  }
  if (task && (task.ownerId !== ownerId || task.id !== packet.threadId || task.status !== "completed" ||
    task.matching.rawJd !== packet.job.description || !task.review || !task.result)) {
    throw Error("岗位分析回执已失效，请重新核对。");
  }
  const facts = resolveResumeFactBase(doc.factBase, view);
  const current = jdMatchResumeMaterial(projected, doc.factBase.personalStatements);
  const patches = new Map<string, CareerTaskResumePatch>();
  const issues = new Map<string, string>();
  for (const row of packet.reviews) {
    if (row.status === "rejected") continue;
    const id = row.profileEntryId;
    const decision = task?.review?.[row.proposalId];
    const original = task?.result?.proposals.find(item => item.id === row.proposalId);
    const problem = (detail: string) => issues.set(row.proposalId, detail);
    if (!id || row.evidenceType === "gap" || !task || !original || !row.evidenceIds.length) {
      problem("缺少可核对的经历原句，保留原文。");
      continue;
    }
    if (original.profileEntryId !== id || original.jdItem !== row.jdItem || !task.matching.rawJd.includes(row.jdItem)
      || original.suggestion !== row.suggestion || original.evidenceType !== row.evidenceType
      || JSON.stringify(original.evidenceIds) !== JSON.stringify(row.evidenceIds)
      || decision?.status !== row.status || (decision.status === "edited" ? decision.editedSuggestion : original.suggestion) !== row.chosenText) {
      problem("建议或手改内容与回执不一致。");
      continue;
    }
    const owners = facts.experiences.filter(exp => exp.claims.some(claim => claim.id === id));
    const claim = owners[0]?.claims.find(item => item.id === id);
    if (owners.length !== 1 || !claim || !current.allowedProfileEntryIds.includes(id)
      || current.sessionClaims[id] !== row.originalText || task.matching.sessionClaims[id] !== row.originalText) {
      problem("经历原文或引用范围已变化。");
      continue;
    }
    const citations = row.evidenceIds.map(key => task.evidence.find(item => item.id === key));
    if (!citations.some(source => source?.sourceId === "claim:" + id) || citations.some(source => {
      if (!source) return true;
      const key = source.kind === "user_statement" ? source.label : source.sourceId.slice(6);
      if (source.kind !== "user_statement" && !source.sourceId.startsWith("claim:")) return true;
      return current.sessionClaims[key] !== task.matching.sessionClaims[key] || !current.sessionClaims[key]?.includes(source.excerpt);
    })) {
      problem("证据已撤回或变化，请重新核对这一条。");
      continue;
    }
    const supported = citations.flatMap(source => source?.sourceId === "claim:" + id ? [source.excerpt] : []);
    if (!supported.includes(row.originalText)) {
      problem("当前引用仅包含原句片段，不能替换整条经历。");
      continue;
    }
    if (row.chosenText.trim() === row.originalText.trim() || unsupportedResumeWording(row.chosenText, supported)
      || addsUnsupportedJobTool(row.chosenText, supported) || !verifyGroundedRewrite(row.chosenText, [row.originalText], supported).ok) {
      problem("缺少有效改写，或新指标、职责和结果超出这条经历。");
      continue;
    }
    const locale = view.locale === "en" && claim.text.en?.trim() ? "en" : "zh";
    patches.set(row.proposalId, {
      targetRef: { kind: "claim_text", experienceId: owners[0]!.id, claimId: id, locale },
      originalText: row.originalText, proposedText: row.chosenText, evidenceIds: row.evidenceIds,
    });
  }
  return { patches, issues };
}

export async function makeMatchEdition(doc: BetterMeDocument, packet: ReviewedMatchPacket, task: JdMatchTask,
  ownerId: string, selected: readonly string[], target: { id?: string; title: string; company: string; version?: string }) {
  const source = doc.resumeViews.find(view => view.id === doc.activeResumeId);
  if (source?.targetJdId && source.targetJdId !== target.id) throw Error("底稿属于其他岗位，请切换到通用简历。");
  const { patches } = inspectMatchEdition(doc, packet, task, ownerId);
  const picked = [...patches].filter(([id]) => selected.includes(id));
  if (!picked.length || picked.length !== selected.length) throw Error("所选建议已变化，请重新核对。");
  const approvedPatchIds = picked.map(([id]) => id);
  const sourceFingerprint = await careerTaskSourceFingerprint(doc, doc.activeResumeId);
  const key = inventoryDigest([packet.threadId, target, sourceFingerprint, approvedPatchIds]);
  return createCareerTaskResume(doc, {
    taskId: "jd-review-" + key, sourceResumeId: doc.activeResumeId, sourceFingerprint,
    name: packet.customResumeName.slice(0, 500), job: target, approvedPatchIds,
    patches: picked.map(([, patch]) => patch),
  });
}
