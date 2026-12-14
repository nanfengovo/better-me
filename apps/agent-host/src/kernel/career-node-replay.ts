import type { CareerCheckpoint, CareerTaskEvent } from "@better-me/agent-contracts";
import { digest } from "../tasks/evidence.js";
import { beyondCheckpointLimit } from "./career-checkpoints.js";
import { modelObservations } from "./context.js";
import { lastMatching, readForTrace } from "./career-execution-trace.js";
import { event, fail, type Store } from "./kernel-helpers.js";
import { sentencePolishSchema } from "./resume-source-rewrite.js";
import type { FocusedRestart } from "./focused-source-rewrite.js";

/** Only validated edits strictly before the chosen request can be reused.
 * Their text already exists in the private model receipts. A second attempt
 * supersedes the first, and the targeted field itself is always recomputed. */
function focusedRestart(parent: Store, target: CareerTaskEvent): FocusedRestart | undefined {
  const model = target.kind === "model" ? target : lastMatching(parent.task.events, item =>
    item.sequence < target.sequence && item.kind === "model" && item.trace?.generation === target.trace?.generation);
  if (!model || !["resume_sentence_target", "resume_sentence_polish"].includes(model.trace?.phase ?? "")) return;
  const cursor = parent.rewriteCursors?.[model.sequence];
  if (!cursor) fail("checkpoint_source_unavailable");
  const completed = new Map((parent.focusedRestart?.completed ?? []).map(change => [change.fieldId, change]));
  for (const row of parent.recent) {
    const receipt = row as { modelSequence?: number; runGeneration?: number; output?: string; late?: boolean };
    const sequence = receipt?.modelSequence;
    if (!sequence || sequence >= model.sequence || receipt.late || receipt.runGeneration !== model.trace?.generation) continue;
    const step = parent.rewriteCursors?.[sequence];
    if (step?.sentenceIndex === undefined || step.fieldId === cursor.fieldId) continue;
    if (!receipt.output) fail("checkpoint_source_unavailable");
    const text = receipt.output.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
    try {
      const result = sentencePolishSchema.parse(JSON.parse(text));
      completed.set(step.fieldId, { fieldId: step.fieldId, sentenceIndex: step.sentenceIndex, text: result.text });
    } catch { fail("checkpoint_source_unavailable"); }
  }
  return { cursor, completed: [...completed.values()] };
}

function restoreObservations(parent: Store, child: Store, target: CareerTaskEvent, node: CareerCheckpoint) {
  const mode = target.trace?.restartMode;
  const anchor = mode === "answer" || mode === "review" ? node.sequence : lastMatching(parent.task.events, entry =>
    entry.sequence <= target.sequence && (entry.kind === "created" || entry.kind === "started" ||
      entry.kind === "model" && entry.trace?.phase === "decision"))?.sequence;
  const point = anchor && parent.decisionCursors?.[anchor];
  if (!point || point.recent > parent.recent.length || point.evidence > parent.task.evidence.length ||
    point.exposed > (parent.exposedEvidenceIds?.length ?? 0)) fail("checkpoint_source_unavailable");
  child.task.evidence = parent.task.evidence.slice(0, point.evidence);
  child.exposedEvidenceIds = parent.exposedEvidenceIds?.slice(0, point.exposed);
  child.statements = Object.fromEntries(child.task.evidence.flatMap(item => {
    const text = parent.statements?.[item.sourceId];
    return text === undefined ? [] : [[item.sourceId, text]];
  }));
  // Old call numbers belong to the parent. They are read-only observations,
  // never new reservations, verification receipts, grants or billable calls.
  child.recent = modelObservations(parent.recent.slice(0, point.recent)).map(value => {
    if (!value || typeof value !== "object" || !("call" in value)) return value;
    const { call, ...data } = value;
    return { ...data, inheritedCall: call };
  });
  child.runGeneration = parent.runGeneration;
  if (mode === "read") {
    child.pendingRead = readForTrace(parent, target.trace!);
    if (!child.pendingRead) fail("checkpoint_source_unavailable");
  }
  if (mode === "answer") child.task.questionEvidenceIds = point.questionEvidenceIds;
}

function restoreReview(parent: Store, child: Store, node: CareerCheckpoint) {
  const history = parent.reviewHistory?.[node.sequence];
  const draft = history?.draft ?? parent.task.draft;
  if (!draft || node.draftHash !== draft.hash) fail("checkpoint_source_unavailable");
  const task = child.task;
  if (task.workflow) task.evidence = parent.task.evidence.slice(0, history?.evidenceCount ?? parent.task.evidence.length);
  const known = new Set(task.evidence.filter(item => !item.revokedSource).map(item => item.id));
  if (draft.patches.some(patch => patch.evidenceIds.some(id => !known.has(id)))) fail("checkpoint_source_unavailable");
  // A new task has its own draft identity and must obtain its own approval.
  const hash = digest([task.id, task.resume.sourceFingerprint, draft.patches, draft.unknowns]);
  const semanticReview = draft.semanticReview && { ...draft.semanticReview, draftHash: hash };
  task.draft = { ...draft, hash, semanticReview };
  task.status = "awaiting_review";
  event(task, "draft", "Restored this revision for a new review. No approvals or saved versions were replayed.");
}

export function restoreCareerNode(parent: Store, child: Store, target: CareerTaskEvent, node: CareerCheckpoint) {
  const task = child.task;
  const mode = target.trace?.restartMode;
  if (!mode || target.trace?.restartFrom !== node.sequence || beyondCheckpointLimit(parent.task, target.sequence) ||
      (target.kind === "draft" && target.sequence !== node.sequence)) fail("checkpoint_source_unavailable");
  if (!task.workflow) restoreObservations(parent, child, target, node);
  if (mode === "answer") {
    const question = parent.task.events.find(entry => entry.sequence === node.sequence && entry.kind === "question");
    const planHash = parent.questionPlanHashes?.[node.sequence];
    if (!question || task.workflow && (!parent.task.writingPlan ||
      (planHash ? planHash !== parent.task.writingPlan.hash : parent.task.evidence.some(item => item.revokedSource)))) {
      fail("checkpoint_source_unavailable");
    }
    task.status = "awaiting_answer";
    if (task.workflow) {
      task.writingPlan = parent.task.writingPlan;
      task.questionEvidenceIds = [];
      task.question = "请核对选材与实际补充；未知可以明确写未知。";
    } else task.question = question.detail;
    event(task, "question", question.detail);
  }
  if (mode === "draft" || mode === "review" && task.workflow) {
    if (!task.writingConfirmation) fail("checkpoint_source_unavailable");
    if (mode === "draft") child.focusedRestart = focusedRestart(parent, target);
  }
  if (mode === "review") restoreReview(parent, child, node);
}
