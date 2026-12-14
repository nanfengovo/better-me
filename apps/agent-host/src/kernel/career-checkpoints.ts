import {
  CareerCheckpointSchema, type CareerCheckpoint, type CareerTask, type CareerTaskEvent, type CareerTaskEventTrace,
} from "@better-me/agent-contracts";
import { digest } from "../tasks/evidence.js";
import { interruptedCall, lastMatching, readForTrace } from "./career-execution-trace.js";
import type { Store } from "./kernel-helpers.js";
import { applyTraceDigest } from "./trace-digest.js";

export function confirmedPlanHash(task: CareerTask): string | undefined {
  if (!task.writingPlan || !task.writingConfirmation) return undefined;
  return digest([task.writingPlan, task.writingConfirmation]);
}

function parentOf(s: Store, entry: CareerTaskEvent, trace: CareerTaskEventTrace) {
  const events = s.task.events;
  const previous = (kind: CareerTaskEvent["kind"], phase?: CareerTaskEventTrace["phase"]) =>
    lastMatching(events, item => item.sequence < entry.sequence && item.kind === kind && (!phase || item.trace?.phase === phase));
  if (entry.kind === "created") return;
  if (entry.kind === "answer") return previous("question")?.sequence;
  if (entry.kind === "started") return previous("answer")?.sequence ?? previous("created")?.sequence;
  if (entry.kind === "receipt" || entry.kind === "draft" && previous("draft")) return previous("draft")?.sequence;
  const started = previous("started");
  const model = previous("model");
  const parent = model && started && model.sequence > started.sequence ? model : started;
  if (trace.phase === "tool_source" || trace.phase === "verify") {
    const tool = previous("tool_call", "tool");
    if (tool && started && tool.sequence > started.sequence && !events.some(item => item.trace?.resultOf === tool.sequence)) return tool.sequence;
  }
  if (entry.kind === "model") {
    const cursor = s.rewriteCursors?.[entry.sequence];
    if (cursor && model && model.trace?.generation === trace.generation &&
      s.rewriteCursors?.[model.sequence]?.fieldId === cursor.fieldId) return model.sequence;
    return started?.sequence;
  }
  return parent?.sequence ?? previous("created")?.sequence;
}

const MAX_CAREER_CHECKPOINTS = 200;

export function beyondCheckpointLimit(task: CareerTask, sequence: number) {
  const points = task.checkpoints;
  return !!points && points.length >= MAX_CAREER_CHECKPOINTS && sequence > points.at(-1)!.sequence;
}

/** An event selects a pre-action state. The visible checkpoint is only its
 * authorization boundary. Ordinary and focused requests also have private cursors. */
function bindRestart(s: Store, entry: CareerTaskEvent, trace: CareerTaskEventTrace) {
  const task = s.task;
  // An event past the retained boundary cannot inherit the last saved draft.
  if (s.grants.length || task.directories.length || task.sourceHistoryRevoked || beyondCheckpointLimit(task, entry.sequence)) return;
  const checkpoints = task.checkpoints!;
  const latest = (kind: CareerCheckpoint["kind"]) => lastMatching(checkpoints, point => point.kind === kind && point.sequence <= entry.sequence);
  const created = checkpoints[0];
  if (!created) return;
  const draft = latest("draft");
  const question = latest("question");
  const answer = latest("answer");
  if ((entry.kind === "answer" || entry.kind === "question") && question) {
    trace.restartMode = "answer";
    trace.restartFrom = question.sequence;
    if (entry.kind === "question" && task.writingPlan) (s.questionPlanHashes ??= {})[question.sequence] = task.writingPlan.hash;
  } else if (draft && !["model", "started"].includes(entry.kind)) {
    trace.restartMode = "review";
    trace.restartFrom = draft.sequence;
  } else if (task.workflow) {
    const confirmed = answer ?? (created.confirmationHash ? created : undefined);
    trace.restartMode = confirmed ? "draft" : "plan";
    trace.restartFrom = (confirmed ?? created).sequence;
  } else {
    trace.restartMode = readForTrace(s, trace) ? "read" : "decision";
    trace.restartFrom = (answer ?? created).sequence;
  }
  if (!task.workflow && (entry.kind === "created" || entry.kind === "started" ||
      entry.kind === "question" || entry.kind === "draft" || entry.kind === "model" && trace.phase === "decision")) {
    (s.decisionCursors ??= {})[entry.sequence] = {
      recent: s.recent.length, evidence: task.evidence.length, exposed: s.exposedEvidenceIds?.length ?? 0,
      questionEvidenceIds: entry.kind === "question" ? task.questionEvidenceIds : undefined,
    };
  }
}

export function recordCareerCheckpoint(s: Store): void {
  const task = s.task;
  if (task.status === "revoked") return;
  const checkpoints = task.checkpoints ??= [];
  const lastSaved = checkpoints.at(-1)?.sequence ?? 0;
  const lastTraced = s.lastTracedSequence ?? lastSaved;
  const confirmationHash = confirmedPlanHash(task);
  // A transaction may commit several events, including an answer before a run
  // start or a draft before a subsequent decision event.
  for (const entry of task.events) {
    if (entry.sequence <= lastTraced) continue;
    const status = entry.kind === "created" ? "ready" : entry.kind === "answer" ? "running"
      : entry.kind === "question" ? "awaiting_answer" : entry.kind === "draft" ? "awaiting_review"
      : entry.kind === "receipt" ? "completed" : entry.kind === "stopped" ? task.status : undefined;
    if (status && checkpoints.length < MAX_CAREER_CHECKPOINTS && entry.sequence > lastSaved) {
      checkpoints.push(CareerCheckpointSchema.parse({
        sequence: entry.sequence, parentSequence: checkpoints.at(-1)?.sequence,
        at: entry.at, kind: entry.kind, status,
        confirmationHash: entry.kind === "question" ? undefined : confirmationHash,
        draftHash: entry.kind === "draft" ? task.draft?.hash : undefined,
      }));
    }
    const interrupted = entry.kind === "stopped" ? interruptedCall(task, entry) : undefined;
    const trace = entry.trace ?? interrupted ?? { generation: s.runGeneration };
    trace.parentSequence ??= parentOf(s, entry, trace);
    bindRestart(s, entry, trace);
    applyTraceDigest(s, entry, trace);
    entry.trace = trace;
    s.lastTracedSequence = entry.sequence;
  }
}

export function careerCheckpoints(task: CareerTask): CareerCheckpoint[] {
  if (task.checkpoints?.length) return task.checkpoints;
  const created = task.events.find(entry => entry.kind === "created");
  if (!created) return [];
  const parsed = CareerCheckpointSchema.safeParse({ sequence: created.sequence, at: created.at, kind: created.kind, status: "ready" });
  return parsed.success ? [parsed.data] : [];
}
