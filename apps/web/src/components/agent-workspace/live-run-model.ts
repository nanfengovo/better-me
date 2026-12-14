import type { CareerTaskEvent } from "@better-me/agent-contracts";
import { laneFor, type Lane } from "../agent-inspector/trace-model";

export type StripCell = { sequence: number; lane: Lane; failed: boolean };
export type StepState = "running" | "done" | "failed" | "waiting";
export type StepKind = "step" | "memory" | "compaction" | "retry" | "human";
export type StripStep = {
  sequence: number;
  event: CareerTaskEvent;
  receipt?: CareerTaskEvent;
  kind: StepKind;
  state: StepState;
  attempt: number;
  elapsedMs?: number;
  /** One line saying what actually happened, taken from the Host digest. */
  preview?: string;
};

/** Where the strip's buttons open the inspector. Waterfall is a mode of the trace tab. */
export const INSPECTOR_VIEW_TABS = {
  trace: { tab: "trace" },
  tree: { tab: "trace" },
  waterfall: { tab: "trace", traceMode: "waterfall" },
  sequence: { tab: "trace", traceMode: "sequence" },
  workflow: { tab: "workflow" },
  context: { tab: "context" },
} as const;

const failedOutcome = (event: CareerTaskEvent) => event.trace?.outcome === "failed" || event.trace?.outcome === "incomplete";

export function stripCells(events: readonly CareerTaskEvent[]): StripCell[] {
  return events.map(event => ({
    sequence: event.sequence, lane: laneFor(event),
    failed: failedOutcome(event) || event.kind === "stopped",
  }));
}

function previewOf(event: CareerTaskEvent, receipt?: CareerTaskEvent): string | undefined {
  const digest = receipt?.trace?.digest ?? event.trace?.digest;
  const request = event.trace?.digest;
  if (digest?.change) return `${digest.change.before} → ${digest.change.after}`;
  return digest?.output ?? request?.output ?? digest?.input ?? request?.input ?? digest?.intent;
}

/** Fold lifecycle noise (started, results, receipts) into the call they belong to. */
export function stripSteps(events: readonly CareerTaskEvent[], running: boolean, failedRun: boolean): StripStep[] {
  const results = new Map<number, CareerTaskEvent>();
  for (const event of events) {
    const of = event.trace?.resultOf;
    if (of !== undefined) results.set(of, event);
  }
  const latest = events.at(-1);
  const steps: StripStep[] = [];
  for (const event of events) {
    if (event.trace?.resultOf !== undefined) continue;
    const isLatest = event === latest;
    if ((event.kind === "created" || event.kind === "started") && !isLatest) continue;
    const receipt = results.get(event.sequence);
    const attempt = event.trace?.attempt ?? 1;
    let kind: StepKind = "step";
    if (event.trace?.memory) kind = "memory";
    else if (event.trace?.compaction) kind = "compaction";
    else if (attempt > 1) kind = "retry";
    else if (event.kind === "question" || event.kind === "answer") kind = "human";
    const failed = failedOutcome(event) || (receipt && failedOutcome(receipt)) || event.kind === "stopped" && failedRun;
    const open = (event.kind === "model" || event.kind === "tool_call") && !receipt;
    const state: StepState = failed ? "failed"
      : event.kind === "question" && isLatest ? "waiting"
      : open && running && isLatest ? "running" : "done";
    steps.push({
      sequence: event.sequence, event, receipt, kind, state, attempt,
      elapsedMs: receipt?.trace?.elapsedMs ?? event.trace?.elapsedMs,
      preview: previewOf(event, receipt),
    });
  }
  return steps;
}

export type RunSummary = { steps: number; changes: number; failures: number; modelCalls: number; toolCalls: number };

export function summarizeRun(events: readonly CareerTaskEvent[]): RunSummary {
  const steps = stripSteps(events, false, false);
  return {
    steps: steps.length,
    changes: events.filter(event => event.trace?.digest?.change).length,
    failures: steps.filter(step => step.state === "failed").length,
    modelCalls: events.filter(event => event.kind === "model").length,
    toolCalls: events.filter(event => event.kind === "tool_call").length,
  };
}

/** Latest window usage in tokens, when a request reported its budget. */
export function windowUsage(events: readonly CareerTaskEvent[]): { used: number; window: number; estimated: boolean } | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const budget = events[i]!.trace?.context?.budget;
    if (budget?.estimatedInputTokens !== undefined && (budget.windowTokens ?? budget.inputLimit)) {
      return { used: budget.estimatedInputTokens, window: (budget.windowTokens ?? budget.inputLimit)!, estimated: budget.counting !== "tokenizer" };
    }
  }
}
