import { isCareerTask, type AgentTask, type CareerTaskEvent } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";

export const lanes = ["model", "tool", "human", "task"] as const;
export type Lane = typeof lanes[number];

export function laneFor(event: CareerTaskEvent): Lane {
  if (event.chatActivity?.stage === "generating") return "model";
  if (event.chatActivity?.stage === "skills") return "tool";
  switch (event.kind) {
    case "model": return "model";
    case "tool_call":
    case "tool_result": return "tool";
    case "answer":
    case "question":
    case "fact":
      return "human";
    case "receipt": return event.trace?.resultOf !== undefined ? "model" : "human";
    case "decision": return event.trace?.resultOf !== undefined ? "model" : "task";
    default: return "task";
  }
}

export function formatTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function eventTime(at: string): string {
  if (!Number.isFinite(Date.parse(at))) return "—";
  return new Date(at).toLocaleTimeString([], { hour12: false });
}

export function eventOutcome(event: CareerTaskEvent, t: UiTranslator): string {
  switch (event.trace?.outcome) {
    case "failed": return t("失败", "Failed");
    case "incomplete": return t("输出不完整", "Incomplete");
    case "ok": return t("已返回", "Returned");
    default: return "";
  }
}

export type TraceRow = {
  index: number;
  event: CareerTaskEvent;
  parent?: number;
  depth: number;
  lane: Lane;
  at?: number;
  duration?: number;
  result?: CareerTaskEvent;
};

/** A point without a measured span remains a point. Do not assign user think time to a tool. */
export function projectTrace(events: CareerTaskEvent[]) {
  const rows: TraceRow[] = [];
  const byId = new Map<number, TraceRow>();
  const parents = new Set<number>();
  const requests: CareerTaskEvent[] = [];
  let start = Infinity;
  let end = -Infinity;
  for (const event of events) {
    if (byId.has(event.sequence)) continue; // Reconnects can replay part of the log.
    const time = Date.parse(event.at);
    const { trace } = event;
    const resultOf = trace?.resultOf === undefined ? undefined : byId.get(trace.resultOf);
    const owner = resultOf ?? (trace?.parentSequence === undefined ? undefined : byId.get(trace.parentSequence));
    if (owner) parents.add(owner.event.sequence);
    const row: TraceRow = {
      index: rows.length, event, lane: laneFor(event), at: Number.isFinite(time) ? time : undefined,
      parent: owner?.event.sequence, depth: owner ? owner.depth + 1 : 0,
    };
    if (resultOf) {
      resultOf.result = event;
      resultOf.duration = trace?.elapsedMs ?? (resultOf.at !== undefined && time >= resultOf.at ? time - resultOf.at : undefined);
      if (trace?.context && !resultOf.event.trace?.context) {
        // Some providers attach the material manifest to the receipt after admission.
        resultOf.event = { ...resultOf.event, trace: {
          generation: trace.generation, ...resultOf.event.trace, context: trace.context,
        } };
      }
      row.lane = resultOf.lane;
    } else if (trace?.resultOf === undefined) {
      row.duration = trace?.elapsedMs;
    }
    rows.push(row);
    byId.set(event.sequence, row);
    if (row.at !== undefined) {
      start = Math.min(start, row.at);
      end = Math.max(end, row.at);
    }
  }
  for (const row of rows) {
    if (row.event.trace?.context && (row.event.trace.resultOf === undefined || !byId.has(row.event.trace.resultOf))) requests.push(row.event);
    if (row.at !== undefined && row.duration !== undefined) end = Math.max(end, row.at + row.duration);
  }
  const span = Number.isFinite(start) ? Math.max(0, end - start) : 0;
  return { rows, byId, requests, parents, start, span };
}

export type Trace = ReturnType<typeof projectTrace>;

export type InputDispatchState = "blocked_before_dispatch" | "response_received" | "unconfirmed";

/** Input accounting can be recorded before a provider call. Only a linked provider receipt can confirm a response. */
export function inputDispatchState(input: CareerTaskEvent, result?: CareerTaskEvent): InputDispatchState {
  const receipt = result?.trace;
  if (
    input.kind === "model" && result?.kind === "receipt" && receipt?.resultOf === input.sequence
    && receipt.generation === input.trace?.generation
    && (receipt.outcome === "ok" || receipt.outcome === "incomplete" || receipt.inputTokens !== undefined || receipt.outputTokens !== undefined)
  ) return "response_received";
  if (input.kind === "decision" && input.trace?.outcome === "failed" && input.trace.context?.budget?.fits === false) {
    return "blocked_before_dispatch";
  }
  return "unconfirmed";
}



/** Use a request or its own receipt. A review step refers to the last input before it. */
export function relatedRequest(trace: Trace, sequence: number) {
  const selected = trace.byId.get(sequence);
  const own = selected?.event.trace?.resultOf ?? sequence;
  if (trace.byId.get(own)?.event.trace?.context) return trace.byId.get(own)?.event;
  return [...trace.requests].reverse().find(item => item.sequence <= sequence) ?? trace.requests[0];
}

export function restorePoint(task: AgentTask, event: CareerTaskEvent) {
  if (!isCareerTask(task)) return undefined;
  const checkpoints = task.checkpoints ?? [];
  if (event.trace?.restartFrom !== undefined) {
    return checkpoints.find(checkpoint => checkpoint.sequence === event.trace?.restartFrom);
  }
  if (task.workflow !== "text_v1" || event.trace) return undefined;
  return [...checkpoints].reverse().find(item => item.sequence <= event.sequence);
}

export function branchLabel(event: CareerTaskEvent, t: UiTranslator) {
  switch (event.trace?.restartMode) {
    case "plan": return t("重新选材", "Rebuild plan");
    case "answer": return t("返回选材确认", "Return to input confirmation");
    case "draft": return t("使用已确认输入重新起草", "Draft again with confirmed input");
    case "review": return t("返回草稿审阅", "Return to draft review");
    case "read": return t("重读本次材料，保留上游证据", "Reread this material and keep upstream evidence");
    case "decision": return t("重新规划取证", "Plan evidence collection again");
    default: return t("从最近可用断点恢复", "Restore from the nearest checkpoint");
  }
}

/** Time the run spent waiting for a person: from a question to the next answer. */
export function waitingMs(trace: Trace, row: TraceRow): number | undefined {
  if (row.event.kind !== "question" || row.at === undefined) return undefined;
  for (let i = row.index + 1; i < trace.rows.length; i++) {
    const next = trace.rows[i]!;
    if (next.event.kind === "answer" && next.at !== undefined) return Math.max(0, next.at - row.at);
  }
  return undefined;
}

/** The slowest model or tool call, so it can be marked without anyone scanning the bars. */
export function slowestSequence(trace: Trace): number | undefined {
  let best: TraceRow | undefined;
  for (const row of trace.rows) {
    if (row.event.kind !== "model" && row.event.kind !== "tool_call") continue;
    if ((row.duration ?? 0) > (best?.duration ?? 0)) best = row;
  }
  return best && (best.duration ?? 0) > 0 && trace.rows.filter(item => item.duration !== undefined).length > 2 ? best.event.sequence : undefined;
}

export type TraceKpis = { inputTokens: number; outputTokens: number; failures: number; slowest?: number };

export function traceKpis(trace: Trace): TraceKpis {
  let inputTokens = 0;
  let outputTokens = 0;
  let failures = 0;
  for (const row of trace.rows) {
    // A paired receipt is already projected on its request. Orphans still count.
    const owner = row.event.trace?.resultOf;
    if (owner !== undefined && trace.byId.get(owner)?.result?.sequence === row.event.sequence) continue;
    const meta = (row.result ?? row.event).trace;
    inputTokens += meta?.inputTokens ?? row.event.trace?.inputTokens ?? 0;
    outputTokens += meta?.outputTokens ?? row.event.trace?.outputTokens ?? 0;
    if (meta?.outcome === "failed" || meta?.outcome === "incomplete") failures++;
  }
  return { inputTokens, outputTokens, failures, slowest: slowestSequence(trace) };
}
