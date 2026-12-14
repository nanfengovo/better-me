import type { CareerTask, MemoryMount, TaskMemoryReference } from "@better-me/agent-contracts";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import { digest } from "../tasks/evidence.js";
import { reviewEvidence } from "./draft-feedback.js";

type Signal = "shown" | "accepted" | "edited" | "rejected";
type Observation = { task: string; at: string; targets: { field: string; refs: string[]; outcome: Signal }[] };
type History = Observation[];
const kind = "memory-review-outcomes";
const scopeId = (task: CareerTask) => digest([task.workspaceKey, task.resume.id]);
const refKey = (type: string, ref: TaskMemoryReference, version?: number) => digest([type, ref, version]);
const skillKey = (skill: MemoryMount["skills"][number]) => refKey("skill", skill.reference, skill.revision);

function bindings(mount: MemoryMount, field: string) {
  const row = mount.fields.find(item => item.fieldId === field);
  return [
    ...mount.skills.filter(skill => skill.fieldIds?.includes(field)).map(skillKey),
    ...(row?.corrections ?? []).map(ref => refKey("constraint", ref)),
    ...(row?.projects ?? []).map(ref => refKey("project", ref)),
  ];
}

// One observation per task, pinned to the first visible draft. Refreshing,
// editing twice and then approving the manual version are not three votes.
export function recordReviewOutcome(store: StudioArtifactStore, task: CareerTask) {
  const { draft, memoryMount } = task;
  if (!draft || !memoryMount || task.autoMemory === false || task.sourceHistoryRevoked || task.ownerId !== store.ownerId) return;
  const key = scopeId(task);
  const saved = store.get<History>(kind, key);
  const history = saved?.value ?? [];
  const id = digest(task.id);
  const prior = history.find(item => item.task === id);
  if (!prior && (task.receipt || task.evidence.some(item => item.sourceId.startsWith("review:")))) return;
  const targets = prior?.targets ?? draft.patches.map(patch => ({
    field: digest(patch.fieldId), refs: bindings(memoryMount, patch.fieldId), outcome: "shown" as Signal,
  })).filter(item => item.refs.length);
  if (!targets.length) return;
  const fields = new Map(task.resume.fields.map(field => [digest(field.id), field.id]));
  let changed = !prior;
  for (const target of targets) {
    const field = fields.get(target.field);
    if (!field) continue;
    const feedback = task.evidence.filter(item => reviewEvidence(task, field, item)).at(-1);
    const approved = draft.patches.some(p => p.fieldId === field && task.receipt?.approvedPatchIds.includes(p.id));
    const outcome = feedback ? (feedback.sourceId.split(":")[2] === "reject" ? "rejected" : "edited") :
      approved ? "accepted" : "shown";
    if (target.outcome !== outcome) {
      target.outcome = outcome;
      changed = true;
    }
  }
  if (!changed) return;
  const observation = { task: id, at: task.updatedAt, targets };
  const next = [observation, ...history.filter(row => row.task !== id)].slice(0, 100);
  // Only hashed handles and decisions are retained. Bound this optional projection
  // even for CVs containing hundreds of fields and thousands of references.
  while (next.length > 1 && Buffer.byteLength(JSON.stringify(next)) > 2_000_000) next.pop();
  if (Buffer.byteLength(JSON.stringify(next)) <= 2_000_000) store.put(kind, key, saved?.revision ?? 0, next);
}

export function usageStats(history: History, key: string, now: number) {
  const reviewed: Signal[] = [];
  let shown = 0;
  let benefit = 0;
  for (const row of history) {
    const matches = row.targets.filter(item => item.refs.includes(key));
    if (!matches.length) continue;
    shown++;
    const outcomes = new Set(matches.map(item => item.outcome));
    outcomes.delete("shown");
    if (outcomes.size !== 1) continue;
    const outcome = [...outcomes][0]!;
    const ageDays = Math.max(1, (now - Date.parse(row.at)) / 86400000);
    if (outcome === "accepted") benefit += 1 / Math.sqrt(ageDays);
    if (ageDays <= 30) reviewed.push(outcome);
  }
  // A manual edit might just fix punctuation. Only explicit rejections
  // count against optional guidance. Facts never compete on this score.
  const rejected = reviewed.slice(0, 5).filter(value => value === "rejected").length;
  return { shown, accepted: reviewed.filter(value => value === "accepted").length,
    lowerPriority: reviewed.length >= 5 && rejected >= 4, activation: Math.log1p(benefit) };
}

export function skillUsage(store: StudioArtifactStore, task: CareerTask, now = Date.now()) {
  const history = store.get<History>(kind, scopeId(task))?.value ?? [];
  return (skill: Pick<MemoryMount["skills"][number], "reference" | "revision">) =>
    usageStats(history, skillKey(skill), now);
}
