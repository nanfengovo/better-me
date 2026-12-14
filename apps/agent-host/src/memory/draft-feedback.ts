import type { CareerTask, CareerTaskEvidence, CorrectionFocus, DraftFeedback } from "@better-me/agent-contracts";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { CareerTaskError, digest, evidence, splitSentences, validateDraft } from "../tasks/evidence.js";

const signals: Record<CorrectionFocus, RegExp> = {
  environment: /(?:未|没有|仅|只)?(?:生产环境|上线|压测|测试环境|预发布|投产|生产流量)|\b(?:non[- ]?production|not (?:in |on )?production|production|staging|live|test environment|sandbox|load[- ]test(?:ing|s)?|launched?|deployed?)\b/giu,
  ownership: /(?:只|仅)?(?:负责|主导|参与|配合|协助|独立|牵头)|仅做|只做|\b(?:only\s+)?(?:led|owned|assisted|helped|contributed|supported|independently|architected|solely|spearheaded)\b/giu,
  metric: /\d+(?:[.,]\d+)*(?:\s*(?:%|qps|tps|ms|GB|MB|[kKmM]|万|亿|人|倍))?|口径|吞吐量|百分之|[一二三四五六七八九十]+成/giu,
};

export function correctionSignals(text: string, before?: string): CorrectionFocus[] {
  return (Object.keys(signals) as CorrectionFocus[]).filter(key => {
    const hits = (value: string) => (value.match(signals[key]) ?? []).map(hit => hit.toLowerCase()).join("|");
    return before === undefined ? Boolean(hits(text)) : hits(before) !== hits(text);
  });
}

const uncertain = /[?？]|不确定|可能|好像|似乎|待核实|不清楚|想不起来|记不清|未知|建议写|也许|假如|如果|\b(?:perhaps|maybe|unsure|uncertain|probably|possibly|unknown|might|could|if|not sure)\b/iu;
const limitedEnvironment = /压测|测试环境|预发布|未上线|没有上线|未上生产|未投产|\b(?:staging|load[- ]test(?:ing|s)?|test environment|sandbox|non[- ]?production|not (?:in |on )?production)\b/iu;
const limitedRole = /(?:只|仅)(?:负责|参与|协助|做)|(?:^|我|本人|[，。；])(?:协助|参与|配合)|(?:^|[.;]\s+)(?:I\s+)?(?:only\s+)?(?:assisted|supported|helped|contributed)\b/iu;
const broaderRole = /主导|牵头|独立负责|\b(?:led|owned|spearheaded|architected|independently|solely)\b/iu;
const negatedTest = /(?:并非|不是|从未|没有|不在|不要|取消|舍弃|删除|去掉|不能).{0,8}(?:压测|测试环境|预发布)|\b(?:not|never|avoid|remove|delete|omit|without)\b[^.;!?]{0,36}\b(?:staging|load[- ]test(?:ing|s)?|test environment|sandbox)\b/iu;

/** A direct edit can narrow a future check. It never proves new achievements. */
export function directCorrection(focus: CorrectionFocus, text: string): boolean {
  if (uncertain.test(text)) return false;
  if (focus === "ownership") return limitedRole.test(text) && !broaderRole.test(text);
  const otherClaims = text.replace(/(?:并未|没有|未|不在|不是)生产环境|\b(?:non[- ]?|not (?:in |on )?)production\b/giu, "");
  const testOnly = limitedEnvironment.test(text) && !negatedTest.test(otherClaims)
    && !/生产环境|正式上线|生产流量|线上流量|\b(?:production|live traffic)\b/iu.test(otherClaims);
  if (focus === "environment") return testOnly;
  return testOnly && /\d[\d,.]*\s*(?:%|QPS\b|TPS\b|ms\b|GB\b|MB\b|万|亿|倍|人|次|毫秒)/iu.test(text);
}

export function reviewEvidence(task: CareerTask, fieldId: string, item: CareerTaskEvidence) {
  return item.sourceId.startsWith("review:" + digest([task.id, fieldId]) + ":") && !item.revokedSource;
}

export function reviseDraft(task: CareerTask, input: DraftFeedback) {
  const draft = task.draft;
  if (task.status !== "awaiting_review" || !task.workflow || task.archivedAt || task.sourceHistoryRevoked || !draft ||
      draft.hash !== input.draftHash || task.revision !== input.expectedRevision) throw new CareerTaskError("draft_changed");
  const patch = draft.patches.find(row => row.id === input.patchId);
  if (!patch || containsGitEvidenceSecret(input.text) || task.evidence.length >= 1900 ||
    patch.evidenceIds.some(id => !task.evidence.some(row => row.id === id && !row.revokedSource))) throw new CareerTaskError("invalid_review_feedback", 422);
  const editing = input.action === "edit";
  if (editing && input.text === patch.proposedText.trim()) throw new CareerTaskError("invalid_review_feedback", 422);
  const focuses = correctionSignals(input.text, editing ? patch.proposedText : undefined);
  const sourceId = ["review", digest([task.id, patch.fieldId]), input.action, focuses.join(","), digest(input), digest(patch.proposedText)].join(":");
  const note = evidence(editing ? "user_statement" : "design", sourceId, editing ? "本人审阅修改" : "驳回理由", input.text);
  // Keep the actual AI proposal in the local journal. A later edit of the user's
  // own wording must not be learned as an independent model counterexample.
  if (editing && task.autoMemory !== false && focuses.length && patch.targetRef.kind === "claim_text"
    && !containsGitEvidenceSecret(patch.proposedText)
    && !task.evidence.some(item => patch.evidenceIds.includes(item.id) && reviewEvidence(task, patch.fieldId, item))) {
    task.reviewComparisons ??= {};
    task.reviewComparisons[note.id] = patch.proposedText;
  }
  task.evidence.push(note);
  const patches = draft.patches.filter(row => row.id !== patch.id);
  const unknowns = [...draft.unknowns];
  const flaggedPatchIds = (draft.semanticReview?.flaggedPatchIds ?? []).filter(id => id !== patch.id);
  const findings = (draft.semanticReview?.findings ?? []).filter(item => item.patchId !== patch.id);
  if (editing && patch.originalText.trim() !== input.text) {
    const ids = [task.evidence.find(item => item.sourceId === "resume:" + patch.fieldId)!.id, note.id];
    const [updated] = validateDraft(task, { kind: "draft", patches: [{
      fieldId: patch.fieldId, originalText: patch.originalText, targetRef: patch.targetRef, proposedText: input.text,
      rationale: "本人审阅修改，需重新确认", evidenceIds: ids, sentences: splitSentences(input.text).map(text => ({ text, evidenceIds: ids })),
    }], unknowns: [] }, undefined, note).patches;
    patches.splice(draft.patches.indexOf(patch), 0, updated!);
    flaggedPatchIds.push(updated!.id);
    const original = splitSentences(patch.originalText);
    for (const [sentenceIndex, claim] of splitSentences(input.text).entries()) {
      if (claim !== original[sentenceIndex]) {
        findings.push({ patchId: updated!.id, sentenceIndex, claim, verdict: "unchecked", issues: [], reason: "manual_edit" });
      }
    }
  } else {
    unknowns.push("字段「" + patch.fieldId + "」已由本人选择保留原文。");
  }
  const hash = digest([task.id, task.resume.sourceFingerprint, patches, unknowns]);
  task.draft = { patches, unknowns, hash, semanticReview: { version: "semantic-review-v1", ...draft.semanticReview,
    status: "partial", draftHash: hash, findings, flaggedPatchIds } };
  return note;
}
