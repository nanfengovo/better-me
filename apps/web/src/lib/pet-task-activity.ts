import type { AgentExecutionEvent, AgentMessageReasoningEffort, AgentTask, CareerRuntimeBinding } from "@better-me/agent-contracts";
import { currentPrincipal, subscribeIdentityChange } from "./identity";

type Activity = {
  id: string;
  revision: number;
  scopeKey: string;
  startedAt: string;
  phase: "running" | "attention" | "settled";
  binding: CareerRuntimeBinding;
  confirmedEffort?: AgentMessageReasoningEffort;
  effortSequence?: number;
  expiresAt: number;
};

const observations = new Map<string, Activity>();
const listeners = new Set<() => void>();
const empty: readonly Activity[] = [];
let snapshot = empty;
let expiryTimer: number | undefined;

function publishActivity() {
  snapshot = observations.size ? [...observations.values()] : empty;
  for (const listener of listeners) listener();
}

function scheduleExpiry() {
  if (expiryTimer !== undefined || !observations.size) return;
  const nextExpiry = Math.min(...Array.from(observations.values(), entry => entry.expiresAt));
  expiryTimer = window.setTimeout(() => {
    expiryTimer = undefined;
    const now = Date.now();
    const before = observations.size;
    for (const [id, entry] of observations) {
      if (entry.expiresAt <= now) observations.delete(id);
    }
    if (observations.size !== before) publishActivity();
    scheduleExpiry();
  }, Math.max(0, nextExpiry - Date.now()));
}

subscribeIdentityChange(() => {
  if (!observations.size) return;
  observations.clear();
  if (expiryTimer !== undefined) window.clearTimeout(expiryTimer);
  expiryTimer = undefined;
  publishActivity();
});

export function subscribePetTaskActivity(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getPetTaskActivity() { return snapshot; }
export function getEmptyPetTaskActivity() { return empty; }

export function isPetTaskRunOperation(suffix: string) {
  return suffix === "/start" || suffix === "/resume" || suffix === "/answer";
}

/** Record host-confirmed activity without retaining task materials, prompts, or responses. */
export function recordPetTaskActivity(task: AgentTask, dispatched: boolean) {
  if (typeof window === "undefined" || typeof window.setTimeout !== "function" || currentPrincipal()?.id !== task.ownerId) return;
  const previous = observations.get(task.id);
  if (previous && task.revision < previous.revision) return;
  if (!dispatched && !previous && task.status !== "running") return;

  const waitingForUser = task.status === "awaiting_answer" && task.kind !== "free_chat"
    && (task.kind === "mock_interview" || ("question" in task && Boolean(task.question)));
  const phase = task.status === "running" ? "running"
    : waitingForUser || task.status === "awaiting_review" || task.status === "failed"
      || task.status === "interrupted" || task.status === "budget_exhausted" ? "attention" : "settled";
  const startedAt = task.events.filter(event => event.kind === "started").at(-1)?.at ?? previous?.startedAt ?? task.updatedAt;
  const scopeKey = task.rootScopeKey ?? task.workspaceKey;
  const unchanged = previous?.phase === phase && previous.startedAt === startedAt && previous.scopeKey === scopeKey
    && previous.binding.id === task.runtimeBinding.id;
  if (unchanged && phase !== "running" && previous.revision === task.revision) return;
  observations.set(task.id, {
    id: task.id, revision: task.revision, scopeKey, startedAt, phase, binding: task.runtimeBinding,
    confirmedEffort: unchanged && phase === "running" ? previous.confirmedEffort : undefined,
    effortSequence: previous?.effortSequence,
    expiresAt: Date.now() + (phase === "running" ? 15_000 : 45_000),
  });
  while (observations.size > 64) observations.delete(observations.keys().next().value!);
  if (!unchanged) publishActivity();
  scheduleExpiry();
}

/** An owner-checked Host execution stream can update the active task's confirmed effort. */
export function recordPetTaskEffort(taskId: string, event: Extract<AgentExecutionEvent, { type: "effort_applied" }>) {
  const task = observations.get(taskId);
  if (event.taskId !== taskId || task?.phase !== "running" || event.seq <= (task.effortSequence ?? 0)) return;
  const confirmedEffort = event.effort ?? undefined;
  observations.set(taskId, { ...task, confirmedEffort, effortSequence: event.seq });
  if (confirmedEffort !== task.confirmedEffort) publishActivity();
}
