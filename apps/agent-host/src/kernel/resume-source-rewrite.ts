import { z } from "zod";
import type { CareerSemanticReview, CareerTask, CareerTaskDecision } from "@better-me/agent-contracts";
import { CareerTaskError, digest, splitSentences, validateDraft } from "../tasks/evidence.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { groundedEditChoices, groundedEditsSchema, materializeGroundedEdits, originalFieldEvidence } from "./resume-text-grounded.js";

type Draft = NonNullable<CareerTask["draft"]>;
type Patch = Extract<CareerTaskDecision, { kind: "draft" }>["patches"][number];
type Choices = ReturnType<typeof groundedEditChoices>;
const keepOriginal = /^(?:保持原文|保留原文|不改)(?:$|[。！!\s])|^keep (?:the )?original\b/iu;
const qualifiers = /(?:明确计划|计划|参与|协助|配合|仅限|仅在|仅|只在|尚未|未曾|未经|未|不负责|没有|团队|本机|本地|测试环境|生产环境|压测|预估|推测|可能|预计|约|最多|至少|\b(?:only|not|never|no|yet|unverified|planned|assisted|team|local|test|production|prototype|estimated|approximately|up to|at least)\b|\d+(?:[.,]\d+)*(?:\s*(?:%|QPS\b|TPS\b|ms\b|GB\b|MB\b|年|月|天|小时|秒|倍|万|亿))?)/giu;

export function sourceRewriteFieldIds(task: CareerTask, choices: Choices): string[] {
  const withSupplement = new Set(choices.map(choice => choice.fieldId));
  const preserve = new Set(task.writingConfirmation?.answers
    .filter(answer => keepOriginal.test(answer.text.trim()))
    .map(answer => task.writingPlan?.questions.find(q => q.id === answer.questionId)?.fieldId));
  return (task.writingConfirmation?.selectedFieldIds ?? []).filter(id => !withSupplement.has(id) && !preserve.has(id));
}

export function sourceRewritesSchema(fieldIds: string[], choiceIds: string[]) {
  return groundedEditsSchema(choiceIds).extend({
    kind: z.literal("source_rewrites"),
    rewrites: z.array(z.object({
      fieldId: fieldIds.length ? z.enum(fieldIds) : z.string().min(1).max(300),
      sentenceIndex: z.number().int().nonnegative().max(79),
      text: z.string().trim().min(1).max(12000),
    }).strict()).max(Math.min(fieldIds.length, Math.max(0, 100 - choiceIds.length))),
  });
}

function anchors(text: string) {
  return (text.match(qualifiers) ?? []).map(term => term.toLowerCase().replace(/\s/g, "")).join("\0");
}

export function materializeSourceRewrites(task: CareerTask, choices: Choices, raw: unknown): Draft {
  const fieldIds = sourceRewriteFieldIds(task, choices);
  const decoded = sourceRewritesSchema(fieldIds, choices.map(choice => choice.id)).safeParse(raw);
  if (!decoded.success) throw new CareerTaskError("invalid_source_rewrite", 422);
  const parsed = decoded.data;
  const base = materializeGroundedEdits(task, choices, { kind: "grounded_edits", selectedIds: parsed.selectedIds });
  const approved = new Set<string>();
  const kept = new Set<string>();
  const rewrites: Patch[] = [];
  for (const change of parsed.rewrites) {
    if (!fieldIds.includes(change.fieldId) || approved.has(change.fieldId) || kept.has(change.fieldId)) {
      throw new CareerTaskError("invalid_source_rewrite_target", 422);
    }
    const field = task.resume.fields.find(item => item.id === change.fieldId)!;
    const sentences = splitSentences(field.originalText);
    const before = sentences[change.sentenceIndex];
    let start = 0;
    for (const sentence of sentences.slice(0, change.sentenceIndex)) start = field.originalText.indexOf(sentence, start) + sentence.length;
    const offset = before ? field.originalText.indexOf(before, start) : -1;
    if (!before || offset < 0 || change.text === before || splitSentences(change.text).length !== 1
      || containsGitEvidenceSecret(change.text) || anchors(before) !== anchors(change.text)) {
      kept.add(change.fieldId);
      continue;
    }
    const original = originalFieldEvidence(task, field);
    const patch: Patch = {
      fieldId: field.id, targetRef: field.targetRef, originalText: field.originalText,
      proposedText: field.originalText.slice(0, offset) + change.text + field.originalText.slice(offset + before.length),
      evidenceIds: [original.id],
      sentences: sentences.map((text, index) => ({ text: index === change.sentenceIndex ? change.text : text, evidenceIds: [original.id] })),
      rationale: field.targetRef.locale === "en"
        ? "Reword one sentence using its original evidence."
        : "只依据本字段原句改写一句，保留原有事实和限定。",
    };
    try {
      validateDraft(task, { kind: "draft", patches: [patch], unknowns: [] });
      rewrites.push(patch);
      approved.add(field.id);
    } catch (error) {
      if (!(error instanceof CareerTaskError && error.status === 422)) throw error;
      kept.add(field.id);
    }
  }
  const handled = [...approved, ...kept];
  const unknowns = base.unknowns.filter(message => !handled.some(id => message.startsWith(`字段「${id}」`)));
  for (const id of kept) unknowns.push(`字段「${id}」的改写未通过原文或事实校验，保留原文。`);
  return validateDraft(task, { kind: "draft", patches: [...base.patches, ...rewrites], unknowns });
}

/** Retain valid proposals when a separate sentence fails semantic verification. */
export function finalizeSourceRewrite(task: CareerTask, draft: Draft, review: CareerSemanticReview): Draft {
  const contradicted = new Set(review.findings.filter(item => item.verdict === "contradicted").map(item => item.patchId));
  const unknowns = [...draft.unknowns];
  const patches = draft.patches.filter(patch => {
    if (!contradicted.has(patch.id)) return true;
    unknowns.push(`字段「${patch.fieldId}」的改写与原句冲突，保留原文。`);
    return false;
  });
  const hash = contradicted.size ? digest([task.id, task.resume.sourceFingerprint, patches, unknowns]) : draft.hash;
  const findings = review.findings.filter(item => !contradicted.has(item.patchId));
  const flaggedPatchIds = [...new Set(findings.filter(item => item.verdict !== "supported").map(item => item.patchId))];
  return { hash, patches, unknowns, semanticReview: { ...review, draftHash: hash, findings, flaggedPatchIds } };
}
