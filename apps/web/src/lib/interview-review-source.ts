import { z } from "zod";
import { inventoryDigest } from "@better-me/agent-contracts";
import { careerTaskSourceFingerprint, projectResume, projectedResumeToMarkdown, type ResumeView } from "@better-me/core";
import { hashCommitteeText, OutcomeFeedbackReportSchema, OutcomeFeedbackSnapshotSchema } from "@better-me/core/career-intelligence";
import type { BetterMeDocument, DocumentVersion } from "@better-me/storage";
import type { InterviewInvitation, Opportunity } from "./opportunities";
import type { InterviewNote } from "./interview-notes";
import { resolveEditionLink } from "./job-journey";
import { createCareerStudioClient } from "../services/career-studio-client";

type Claim = { id: string; text: string; studioId: string };
export type InterviewSource = { materialLabel: string; claims: Claim[]; resumeId: string; fingerprint: string };

/** Match what was actually submitted, even if a different resume is active now. */
export async function resolveInterviewSource(document: BetterMeDocument, job: Opportunity, round: InterviewInvitation,
  history: () => Promise<DocumentVersion[]>,
  { jobs, confirmedLink }: { jobs: readonly Opportunity[]; confirmedLink?: (view: ResumeView) => string | null } = { jobs: [job] },
): Promise<InterviewSource> {
  const submission = job.application.applications?.find(row => row.id === round.applicationId);
  const material = job.materials.find(row => row.id === submission?.materialId);
  const unknown = { materialLabel: "所投版本待核对", claims: [], resumeId: "", fingerprint: "" };
  if (round.jobId !== job.id || (round.applicationId && submission?.jobId !== job.id) || (submission?.materialId && !material)) return unknown;
  if (material?.officialVersion && material.officialVersion.documentId !== document.documentId) return unknown;
  const resumeId = material?.resumeViewId ?? document.resumeViews.find(row => !row.targetJdId && !row.careerTaskReceipt)?.id;
  if (!resumeId) return unknown;
  async function match(source: BetterMeDocument) {
    if (source.documentId !== document.documentId) return;
    const view = source.resumeViews.find(row => row.id === resumeId);
    if (!view) return;
    const receipt = view.careerTaskReceipt;
    if (receipt && (receipt.resumeId !== view.id || !view.isolatedFactBase
      || (view.targetJdId && receipt.job.id && receipt.job.id !== view.targetJdId))) return;
    // Older approvals used an upstream ID. Apply the same scoped link rules as the submission picker.
    if ((view.targetJdId || receipt) && resolveEditionLink(view, jobs, confirmedLink?.(view)).linked !== job.id) return;
    const projected = projectResume(source.factBase, view);
    if (material && (material.locale !== projected.locale || projectedResumeToMarkdown(projected) !== material.markdown)) return;
    const fingerprint = await careerTaskSourceFingerprint(source, resumeId!);
    if (material?.officialVersion && fingerprint !== material.officialVersion.contentHash) return;
    const claims = projected.experiences.flatMap((exp, ei) => exp.claims.map((claim, ci) => ({
      id: claim.id, studioId: `claim-${ei}-${ci}`, text: claim.text,
    })));
    return { claims, resumeId: view.id, fingerprint,
      materialLabel: material ? `${material.resumeName} · ${material.locale.toUpperCase()}` : "所投版本未知 · 可手动关联通用简历" };
  }
  const live = await match(document);
  if (live) return live;
  if (material) {
    for (const version of await history()) {
      if (material.officialVersion && version.id !== material.officialVersion.versionId) continue;
      const historical = await match(version.document);
      if (historical) return historical;
    }
    return { ...unknown, materialLabel: material.resumeName + " · 原版已变化，暂留原笔记" };
  }
  return unknown;
}

const identitySchema = z.object({
  workspaceKey: z.string(), resumeId: z.string(), versionId: z.string(), contentHash: z.string(),
  claims: z.array(z.object({ id: z.string(), text: z.string(), hash: z.string() })),
});

export function linkedQuestions(note: InterviewNote, source: InterviewSource) {
  return note.questions.flatMap(question => {
    const claim = source.claims.find(item => item.id === question.claimId);
    return claim && question.claimHash === inventoryDigest(claim.text) ? [{ question, claim }] : [];
  });
}

/** Authorize only linked original questions and the matching claim excerpts for the local Studio. */
export async function analyzeInterviewNote(note: InterviewNote, source: InterviewSource, round: InterviewInvitation,
  signal: AbortSignal, assertCurrent: () => void,
  client: Pick<ReturnType<typeof createCareerStudioClient>, "context" | "request"> = createCareerStudioClient()) {
  const linked = linkedQuestions(note, source);
  if (!linked.length || note.status !== "committed" || note.interviewId !== round.id || note.jobId !== round.jobId) {
    throw Error("请先保存问题并核对所关联的原句。");
  }
  const guard = () => { signal.throwIfAborted(); assertCurrent(); };
  const claims = [...new Map(linked.map(({ claim }) => [claim.id, claim])).values()];
  const canonical = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,129}$/.test(id) ? id : "ref-" + inventoryDigest(id);
  const workspaceKey = canonical(note.workspace), resumeId = canonical(source.resumeId);
  guard();
  const { context } = await client.context({
    workspaceKey, resumeId, sourceFingerprint: source.fingerprint, jobs: [], consent: true,
    claims: claims.map(claim => ({ id: claim.studioId, text: claim.text, skillIds: [], confirmedByUser: false,
      contribution: "unknown", confirmedNumericTokens: [] })),
  });
  guard();
  const contextId = context.id;
  const identity = identitySchema.parse(await client.request("/feedback/identity", { contextId }, signal));
  if (identity.workspaceKey !== workspaceKey || identity.resumeId !== resumeId || identity.contentHash !== source.fingerprint) {
    throw Error("复盘版本与选择的简历不一致。");
  }
  const notes = await Promise.all(linked.map(async ({ question, claim }) => {
    const text = question.question;
    const bound = identity.claims.find(item => item.id === claim.studioId);
    if (!bound || bound.text !== claim.text.trim() || bound.hash !== await hashCommitteeText(bound.text)) throw Error("关联的原句已更新。");
    const key = inventoryDigest([note.jobId, note.interviewId, question.id]);
    return {
      id: "note-" + key, sourceId: "question-" + key, kind: "note", text,
      applicationId: round.applicationId ?? null, happenedAt: new Date(note.occurredAt).toISOString(),
      resumeVersionId: identity.versionId, resumeContentHash: identity.contentHash,
      verification: "user_reviewed", originalAudioSourceId: null, originalAudioSha256: null,
      originalAudioDurationMs: null, timestampCorrectionMs: 0,
      segments: [{ id: "seg-" + key, text, startMs: 0, endMs: 0 }],
      claimLinks: [{ segmentId: "seg-" + key, claimId: bound.id, claimHash: bound.hash,
        confirmedByUser: true, kind: "questioned", topic: question.topic ?? "clarity" }],
    };
  }));
  const asOf = new Date(note.updatedAt).toISOString();
  const sources = await Promise.all(notes.map(async item => ({ id: item.sourceId, hash: await hashCommitteeText(item.text), capturedAt: asOf })));
  const payload = { asOf, sources, events: [], notes };
  guard();
  const saved = z.object({ id: z.string(), snapshot: OutcomeFeedbackSnapshotSchema }).parse(await client.request(
    "/feedback/save", { contextId, consent: true, idempotencyKey: "notes-" + inventoryDigest(payload), payload }, signal));
  guard();
  if (saved.snapshot.resumes[0]?.contentHash !== identity.contentHash || saved.snapshot.notes.length !== notes.length) {
    throw Error("保存回执与本轮复盘不一致。");
  }
  const { report } = z.object({ report: OutcomeFeedbackReportSchema }).parse(await client.request(
    "/feedback/analyze", { contextId, feedbackId: saved.id, consent: true }, signal));
  guard();
  if (report.status !== "completed" || report.snapshotFingerprint !== saved.snapshot.fingerprint) throw Error("本次复盘已过期，请重新核对。");
  return report.evolutionPatches.map(patch => {
    const row = notes.find(item => item.id === patch.source.noteId && item.claimLinks[0]?.claimHash === patch.claimHash
      && item.claimLinks[0].claimId === patch.claimId && item.sourceId === patch.source.sourceId);
    if (!row) throw Error("分析返回的依据已变化。");
    return { id: patch.id, original: row.text, prompt: patch.question, rule: patch.suggestedRuleCode };
  });
}
