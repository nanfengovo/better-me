import type { MemoryReviewCommand, MemoryReviewView, MockInterviewTask, TrainingMockInterviewSource } from "@better-me/agent-contracts";
import type { StudioArtifactStore } from "../career-studio/storage.js";
import { containsGitEvidenceSecret } from "../evidence-harvester/git-source.js";
import { evidenceTerms, expandBilingualQuery } from "../kernel/evidence-retrieval.js";
import { CareerTaskError, digest } from "../tasks/evidence.js";

const gaps = "interview-practice-gaps";
const week = 7 * 86400000;
type Gap = {
  workspace: string;
  practiceScope?: string;
  taskId: string;
  answerId: string;
  hash: string;
  withdrawn?: boolean;
  resolved?: boolean;
  until?: string;
  cue?: string[];
};
export type ReadInterview = (taskId: string) => Promise<MockInterviewTask | undefined>;
export type ReadRetests = (taskIds: string[]) => Promise<TrainingMockInterviewSource[]>;
type Item = NonNullable<MemoryReviewView["practice"]>[number];
type Focus = MockInterviewTask["interview"]["focus"];

// The web client's interview:<digest> key identifies a single exercise.
// Only the host-validated root joins separate exercises in the same workspace.
function practiceScope(task: MockInterviewTask) {
  return task.rootScopeKey ? digest(["root", task.rootScopeKey]) : digest(["task", task.workspaceKey]);
}

// Index the topic of the question. Generic coaching language ("needs work")
// in an assessment must not link two unrelated interviews.
function cues(focus: Focus) {
  const subject = focus.gapItem.trim().normalize("NFKC").toLowerCase();
  const tokens = evidenceTerms(subject).filter(token => token.length > 1);
  const concepts = expandBilingualQuery(subject, evidenceTerms).bridges.map(row => "topic-" + row.id);
  return [digest(subject), ...new Set(concepts.map(word => "concept-" + digest(word))),
    ...new Set(tokens.slice(0, 48).map(word => digest(word)))];
}

function relevance(current: Set<string>, previous: string[]) {
  if (current.has(previous[0]!)) return 3;
  if (previous.some(token => token.startsWith("concept-") && current.has(token))) return 2;
  const shared = previous.slice(1).filter(token => current.has(token)).length;
  return shared >= 2 ? 2 : 0;
}

export function capturePractice(store: StudioArtifactStore, task: MockInterviewTask) {
  const cue = cues(task.interview.focus);
  for (const row of task.interview.receipt?.answers ?? []) {
    if (row.assessment === "clear" || !row.gap.trim() || containsGitEvidenceSecret(row.gap)) continue;
    const id = digest([task.id, row.answerId]);
    if (!store.get(gaps, id)) store.put<Gap>(gaps, id, 0, {
      workspace: task.workspaceKey, practiceScope: practiceScope(task), taskId: task.id, answerId: row.answerId, hash: digest(row), cue,
    });
  }
}

export function updatePractice(store: StudioArtifactStore, command: Extract<MemoryReviewCommand, { action: "practice_state" }>, now = Date.now()) {
  const saved = store.get<Gap>(gaps, command.id);
  if (!saved || saved.value.withdrawn || saved.revision !== command.expectedRevision) {
    throw new CareerTaskError("task_memory_revision_conflict", 409);
  }
  store.put(gaps, command.id, saved.revision, { ...saved.value,
    resolved: command.state === "resolved", until: command.state === "snoozed" ? new Date(now + week).toISOString() : undefined });
}

export function withdrawPractice(store: StudioArtifactStore, id: string) {
  const row = store.get<Gap>(gaps, id);
  if (row && !row.value.withdrawn) store.put(gaps, id, row.revision, { ...row.value, withdrawn: true });
}

// A single hop via the precise interview and answer handles. Training can
// retire a practice reminder, never substantiate personal work on a résumé.
export async function practiceGaps(store: StudioArtifactStore, read: ReadInterview, task?: MockInterviewTask,
  readRetests?: ReadRetests, now = Date.now()): Promise<Item[]> {
  const current = task && new Set(cues(task.interview.focus));
  const sources = new Map<string, MockInterviewTask | undefined>();
  const scope = task && practiceScope(task);
  const rows = store.practiceReferences<Gap>(scope).filter(({ value }) =>
    !task || (task.id !== value.taskId && !value.resolved && !(value.until && Date.parse(value.until) > now)
      && (!value.cue || relevance(current!, value.cue) > 0)));
  if (!rows.length) return [];
  // V6 pointers have only a task-specific key. Resolve their scope from the
  // original owner-bound journal before looking up a connected training kit.
  const approved = [];
  for (const row of rows) {
    const { value } = row;
    if (!sources.has(value.taskId)) sources.set(value.taskId, await read(value.taskId));
    const source = sources.get(value.taskId);
    if (!source || source.ownerId !== store.ownerId || source.workspaceKey !== value.workspace ||
        (scope && practiceScope(source) !== scope)) continue;
    approved.push(row);
  }
  const taskIds = [...new Set(approved.map(row => row.value.taskId))];
  const retests = taskIds.length ? await readRetests?.(taskIds) ?? [] : [];
  const ranked: Array<{ item: Item; score: number }> = [];
  for (const { id, value, revision } of approved) {
    const source = sources.get(value.taskId);
    if (source?.status !== "completed" || source.id !== value.taskId || id !== digest([source.id, value.answerId])) continue;
    const answer = source.interview.receipt?.answers.find(item => item.answerId === value.answerId);
    if (!answer || digest(answer) !== value.hash || answer.assessment === "clear") continue;
    const score = current ? relevance(current, cues(source.interview.focus)) : 0;
    if (current && !score) continue;
    const retested = retests.some(result => result.taskId === source.id && result.answerId === value.answerId &&
      result.gap === answer.gap.trim().slice(0, 600) && result.quote === answer.quote.trim().slice(0, 1600) &&
      result.assessment === answer.assessment && result.focusQuestion === source.interview.focus.question.trim().slice(0, 600) &&
      result.gapItem === source.interview.focus.gapItem.trim().slice(0, 400));
    const state = retested ? "retested" : value.resolved ? "resolved" :
      value.until && Date.parse(value.until) > now ? "snoozed" : "open";
    if (task && state !== "open") continue;
    ranked.push({ item: { id, revision, gap: answer.gap.slice(0, 400), assessment: answer.assessment, state,
      ...(state === "snoozed" ? { until: value.until } : {}) }, score });
  }
  if (!task) return ranked.map(row => row.item);
  const distinct = new Set<string>();
  return ranked.sort((a, b) => b.score - a.score).flatMap(({ item }) => {
    if (distinct.has(item.gap)) return [];
    distinct.add(item.gap);
    return [item];
  }).slice(0, 3);
}
