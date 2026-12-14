import { z } from "zod";
import type { CareerSemanticReview, CareerTask, CareerTaskDecision } from "@better-me/agent-contracts";
import { CareerTaskError, digest, evidence, splitSentences, validateDraft } from "../tasks/evidence.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { includesBothSources, sourceIdentifiers } from "../tasks/claim-bindings.js";
import { groundedEditChoices, groundedEditsSchema, materializeGroundedEdits, originalFieldEvidence } from "./resume-text-grounded.js";

type Draft = NonNullable<CareerTask["draft"]>;
type Patch = Extract<CareerTaskDecision, { kind: "draft" }>["patches"][number];
type Choices = ReturnType<typeof groundedEditChoices>;
const keepOriginal = /^(?:保持原文|保留原文|不改)(?:$|[。！!\s])|^keep (?:the )?original\b/iu;
const qualifiers = /(?:明确计划|计划|参与|协助|配合|仅限|仅在|仅|只在|尚未|未曾|未经|未|不负责|没有|团队|本机|本地|测试环境|生产环境|压测|预估|推测|可能|预计|约|最多|至少|\b(?:only|not|never|no|yet|without|unverified|planned|assisted|supported|contributed|helped|team|local|test|staging|sandbox|non[- ]production|production|prototype|estimated|approximately|up to|at least|led|owned|deployed|launched|independently|solely)\b|\d+(?:[.,]\d+)*(?:\s*(?:%|QPS\b|TPS\b|ms\b|GB\b|MB\b|年|月|天|小时|秒|倍|万|亿))?)/giu;

export const sentenceTargetSchema = (count: number) =>
  z.object({ sentenceIndex: z.number().int().min(0).max(count - 1) }).strict();
export const sentencePolishSchema = z.object({ text: z.string().trim().min(1).max(12000) }).strict();

export function sourceRewriteFieldIds(task: CareerTask, choices: Choices): string[] {
  // Only an unambiguous English supplement bound to this exact field
  // participates in a one-sentence synthesis. Other answers stay verbatim.
  const withSupplement = new Set(choices.filter(choice =>
    choice.patch.targetRef.locale !== "en" || !/[a-z]/iu.test(choice.supplement)
    || /\p{Script=Han}/u.test(choice.supplement)
    || choices.some(other => other !== choice && other.fieldId === choice.fieldId)).map(choice => choice.fieldId));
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
export function wordingLocks(text: string) {
  return [...new Set([...sourceIdentifiers(text), ...(text.match(qualifiers) ?? [])])];
}

function reasonForKeeping(issue: string | undefined) {
  switch (issue) {
    case "no_editorial_change": return "没有找到比原文更清楚的表达";
    case "missing_identifier":
    case "unsupported_technology_or_entity": return "的建议增删了原文中的技术名或实体";
    case "unsupported_personal_contribution":
    case "unsupported_scope_upgrade":
    case "qualifier_sequence_changed": return "的建议改变了分工、环境或指标限定";
    case "unsupported_number":
    case "metric_subject_mismatch": return "的指标与对象或原始数值不一致";
    default: return "的改写未通过原文或事实校验";
  }
}

/** Grammar-only fallback. Leave the entire prefix and predicate in place:
 * no qualifier, collaborator, object, negation or measurement can disappear. */
function removeFirstPerson(source: string) {
  const match = source.match(/^([^,\n]{1,150},\s+)?I\s+((?:[a-z]+ed|built|wrote|led|ran|made)\b.*)$/u);
  if (!match) return;
  const [, prefix, action] = match;
  return prefix ? prefix + action : action![0]!.toUpperCase() + action!.slice(1);
}

export function materializeSourceRewrites(task: CareerTask, choices: Choices, raw: unknown, feedback?: Map<string, string>): Draft {
  const issues = feedback ?? new Map<string, string>();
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
    const option = choices.find(item => item.fieldId === field.id);
    // A provider may join an edited source and the *verbatim* confirmed
    // clause with a semicolon. Keep one reviewable sentence only in that
    // narrowly provable case. Both sides still pass every check below.
    const parts = change.text.split(/;\s+/u);
    if (option && parts.length === 2 && parts[1]!.toLowerCase() === option.supplement.toLowerCase()) {
      change.text = parts[0] + ", and " + parts[1];
    }
    if (!before || offset < 0 || splitSentences(change.text).length !== 1 || containsGitEvidenceSecret(change.text)) {
      issues.set(field.id, "one_sentence_change_per_patch");
      kept.add(change.fieldId);
      continue;
    }
    const sources = option ? [before, option.supplement] : [before];
    // During the retry loop return the precise failure to the model. Only
    // consider a local format correction once all attempts have finished.
    const fallback = !feedback && !option && !task.branch?.note && field.targetRef.locale === "en"
      && /ATS|精简|动词开头|concise|condense|action verbs?/iu.test(task.objective)
      ? removeFirstPerson(before) : undefined;
    const alternatives = fallback && fallback !== change.text ? [change.text, fallback] : [change.text];
    for (const candidate of alternatives) {
      let issue: string | undefined;
      if (candidate === before) issue = "no_editorial_change";
      else if (anchors(sources.join("\n")) !== anchors(candidate)) issue = "qualifier_sequence_changed";
      else if (sources.flatMap(sourceIdentifiers).some(term => !candidate.includes(term))) issue = "missing_identifier";
      else if (option && !includesBothSources(candidate, before, option.supplement)) issue = "incomplete_synthesis";
      if (issue) {
        issues.set(field.id, issue);
        kept.add(change.fieldId);
        continue;
      }
      const original = originalFieldEvidence(task, field);
      const refs = option?.patch.evidenceIds ?? [original.id];
      const patch: Patch = {
        fieldId: field.id, targetRef: field.targetRef, originalText: field.originalText,
        proposedText: field.originalText.slice(0, offset) + candidate + field.originalText.slice(offset + before.length),
        evidenceIds: refs,
        sentences: sentences.map((text, index) => index === change.sentenceIndex
          ? { text: candidate, evidenceIds: refs } : { text, evidenceIds: [original.id] }),
        rationale: candidate !== change.text ? "规则轻编辑，仅去掉第一人称，保留原始限定和分工。" : option ? "合并原句与本条本人补充，请核对分工与条件。"
          : before.replace(/^I\s+/u, "").toLowerCase() === candidate.toLowerCase()
            ? "仅精简第一人称，保留原有技术表述。"
            : "调整动作与表达顺序，请核对原有事实和限定。",
      };
      try {
        // The original field is the persistent citation. Narrow the validation
        // view so adjacent sentences cannot lend entities or actions to this one.
        if (sentences.length > 1) {
          const source = evidence("resume", original.sourceId, original.label, before);
          const isolated = {
            ...task, resume: { ...task.resume, fields: [{ ...field, originalText: before }] },
            evidence: [...task.evidence.filter(item => item.kind === "job" || item.kind === "user_statement" && refs.includes(item.id)), source],
          };
          const isolatedRefs = refs.map(id => id === original.id ? source.id : id);
          validateDraft(isolated, { kind: "draft", patches: [{
            ...patch, originalText: before, proposedText: candidate,
            evidenceIds: isolatedRefs, sentences: [{ text: candidate, evidenceIds: isolatedRefs }],
          }], unknowns: [] });
        }
        validateDraft(task, { kind: "draft", patches: [patch], unknowns: [] });
        rewrites.push(patch);
        approved.add(field.id);
        kept.delete(field.id);
        break;
      } catch (error) {
        if (!(error instanceof CareerTaskError && error.status === 422)) throw error;
        issues.set(field.id, error.code);
        kept.add(field.id);
      }
    }
  }
  const handled = [...approved, ...kept];
  const unknowns = base.unknowns.filter(message => !handled.some(id => message.startsWith(`字段「${id}」`)));
  for (const id of kept) {
    if (!base.patches.some(patch => patch.fieldId === id)) {
      unknowns.push(`字段「${id}」${reasonForKeeping(issues.get(id))}，保留原文。`);
    }
  }
  const fallback = base.patches.filter(patch => !approved.has(patch.fieldId));
  return validateDraft(task, { kind: "draft", patches: [...fallback, ...rewrites], unknowns });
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
