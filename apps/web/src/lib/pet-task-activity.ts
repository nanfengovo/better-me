import { conversationActivities, conversationStopReason, type AgentExecutionEvent, type AgentMessageReasoningEffort, type AgentTask, type CareerRuntimeBinding, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { companionToolPending, type AgentCompanionTelemetry } from "@better-me/agent-contracts/agent-companion-telemetry";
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
  progress: AgentCompanionTelemetry;
  executionSequence?: number;
  chatCursor?: number;
  toolId?: string;
  outputSample?: { at: number; tokens: number };
  modelAt?: number;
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
      || task.status === "interrupted" || task.status === "budget_exhausted" || task.status === "paused" ? "attention" : "settled";
  const startedAt = task.events.filter(event => event.kind === "started").at(-1)?.at ?? previous?.startedAt ?? task.updatedAt;
  const scopeKey = task.rootScopeKey ?? task.workspaceKey;
  const sameRun = previous && previous.startedAt === startedAt && previous.scopeKey === scopeKey
    && previous.binding.id === task.runtimeBinding.id;
  if (sameRun && phase !== "running" && previous.phase === phase && previous.revision === task.revision) return;
  const activity = task.kind === "free_chat" ? conversationActivities(task.events) : [];
  const chatStep = activity.at(-1);
  const old = sameRun ? previous : undefined;
  const modelAt = old?.modelAt ?? Date.parse(activity.find(step => step.stage === "generating")?.at ?? "");
  const progress: AgentCompanionTelemetry = { ...old?.progress };
  if (!old || (chatStep && chatStep.sequence > (old.chatCursor ?? 0))) {
    progress.stage = translateStage(chatStep?.stage) ?? "starting";
    progress.reason = chatStep?.reason;
    progress.retries = activity.filter(step => step.stage === "retry").length;
  }
  if (phase !== "running") {
    progress.stage = phase === "attention" ? "stopped" : "ready";
    progress.reason = phase === "attention" ? conversationStopReason(task.error) ?? progress.reason : undefined;
    if (companionToolPending(progress.toolStatus)) {
      delete progress.tool;
      delete progress.toolStatus;
    }
    const trace = task.kind === "free_chat" ? task.reply?.meta?.runTrace : undefined;
    if (trace?.startedAt === startedAt) {
      progress.outputTokens = trace.outputTokens ?? progress.outputTokens;
      const elapsed = trace.modelDurationMs ?? (trace.modelCalls === 1 ? Date.parse(trace.replyAt) - Date.parse(trace.modelAt ?? "") : NaN);
      if (elapsed > 0) {
        progress.modelMs = elapsed;
        if (trace.outputTokens) {
          progress.tokenRate = trace.outputTokens * 1000 / elapsed;
          progress.rateKind = "average";
        }
      }
    }
    if (progress.rateKind === "live") progress.rateKind = "last";
  }
  const next: Activity = {
    ...old,
    id: task.id, revision: task.revision, scopeKey, startedAt, phase, binding: task.runtimeBinding,
    chatCursor: Math.max(chatStep?.sequence ?? 0, old?.chatCursor ?? 0),
    modelAt: Number.isFinite(modelAt) ? modelAt : undefined, progress,
    expiresAt: Date.now() + (phase === "running" ? 15_000 : 45_000),
  };
  observations.set(task.id, next);
  while (observations.size > 64) observations.delete(observations.keys().next().value!);
  if (!old || old.phase !== phase || JSON.stringify(old.progress) !== JSON.stringify(progress)) publishActivity();
  scheduleExpiry();
}

/** An owner-checked Host execution stream can update the active task's confirmed effort. */
export function recordPetTaskEffort(taskId: string, event: Extract<AgentExecutionEvent, { type: "effort_applied" }>) {
  const task = observations.get(taskId);
  if (event.taskId !== taskId || task?.phase !== "running" || event.seq <= (task.effortSequence ?? 0)
    || !(Date.parse(event.timestamp) >= Date.parse(task.startedAt))) return;
  const confirmedEffort = event.effort ?? undefined;
  observations.set(taskId, { ...task, confirmedEffort, effortSequence: event.seq });
  if (confirmedEffort !== task.confirmedEffort) publishActivity();
}


function translateStage(stage?: TaskAgUiProjection["chatStage"]): AgentCompanionTelemetry["stage"] {
  if (stage === "skills") return "reading";
  return stage === "accepted" || stage === "resumed" ? "starting" : stage;
}

export function recordPetChatProgress(state: TaskAgUiProjection) {
  const task = observations.get(state.taskId);
  if (!task || task.phase !== "running" || state.revision < task.revision || state.cursor < (task.chatCursor ?? 0)) return;
  // The execution stream can report thinking within the broader AG-UI generation step.
  const step = state.chatActivity?.at(-1);
  if (step && step.sequence <= (task.chatCursor ?? 0)) return;
  const stage = translateStage(state.chatStage);
  if (!stage) return;
  const retries = state.chatActivity?.filter(entry => entry.stage === "retry").length;
  const modelAt = Date.parse(state.chatActivity?.find(entry => entry.stage === "generating")?.at ?? "");
  observations.set(state.taskId, {
    ...task,
    chatCursor: step?.sequence ?? state.cursor,
    modelAt: task.modelAt ?? (Number.isFinite(modelAt) ? modelAt : undefined),
    progress: { ...task.progress, stage, reason: step?.reason, retries: retries ?? task.progress.retries },
    expiresAt: Date.now() + 15_000,
  });
  publishActivity();
}

export function recordPetExecutionProgress(taskId: string, event: AgentExecutionEvent) {
  const task = observations.get(taskId);
  const at = Date.parse(event.timestamp);
  if (!task || task.phase !== "running" || event.seq <= (task.executionSequence ?? 0)
    || (event.taskId && event.taskId !== taskId) || !(at >= Date.parse(task.startedAt))) return;
  const progress = { ...task.progress };
  const next = { ...task, executionSequence: event.seq, progress };
  switch (event.type) {
    case "phase":
      switch (event.phase) {
        case "thinking":
          progress.stage = task.binding.location === "local" ? "generating" : "thinking";
          break;
        case "reading": case "searching": case "executing": progress.stage = event.phase; break;
        case "subagent": progress.stage = "executing"; break;
        case "drafting": progress.stage = "generating"; break;
        case "failed": case "cancelled": progress.stage = "stopped"; break;
      }
      break;
    case "thought_delta":
      progress.stage = "thinking";
      break;
    case "tool_call": {
      const { toolCallId, name, status, kind } = event.toolCall;
      next.toolId = toolCallId;
      progress.tool = /^[\p{L}\p{N}_.:-]{1,64}$/u.test(name) ? name : kind;
      progress.toolStatus = status;
      if (companionToolPending(status)) progress.stage = "executing";
      break;
    }
    case "tool_call_update":
      if (event.toolCallId === task.toolId) progress.toolStatus = event.status;
      break;
    case "text_delta":
      progress.stage = "generating";
      // Host structured/buffered providers emit no incremental text event.
      if (progress.firstTokenMs === undefined && task.modelAt !== undefined && at >= task.modelAt) {
        progress.firstTokenMs = at - task.modelAt;
      }
      break;
    case "usage_update": {
      const tokens = event.outputTokens;
      if (tokens === undefined) break;
      progress.outputTokens = tokens;
      const previous = task.outputSample;
      if (!previous || tokens < previous.tokens) {
        next.outputSample = { at, tokens };
        delete progress.tokenRate;
        delete progress.rateKind;
      } else if (at - previous.at >= 400 && tokens > previous.tokens) {
        next.outputSample = { at, tokens };
        progress.tokenRate = (tokens - previous.tokens) * 1000 / (at - previous.at);
        progress.rateKind = "live";
      }
      break;
    }
    case "completed":
      if (event.summary.thoughtTokens !== undefined && event.summary.thoughtDurationMs) {
        progress.thinkingRate = event.summary.thoughtTokens * 1000 / event.summary.thoughtDurationMs;
      }
      progress.modelMs = event.summary.durationMs ?? progress.modelMs;
      break;
    case "error":
      progress.stage = "stopped";
      break;
    default:
      return;
  }
  next.expiresAt = Date.now() + 15_000;
  observations.set(taskId, next);
  if (JSON.stringify(task.progress) !== JSON.stringify(progress)) publishActivity();
}
