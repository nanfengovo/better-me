import { Box, Check, CircleDashed, FileCheck, Layers, MessageSquare, Pause, ScanText, ShieldCheck, Wrench, X } from "lucide-react";
import type { AgentTask } from "@better-me/agent-contracts";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { TraceRow } from "./trace-model";
import { recovered, traceOutcome } from "./trace-layout";

export function traceGlyph({ event, lane }: TraceRow) {
  if (event.trace?.phase === "verify") return ShieldCheck;
  if (event.kind === "draft" || (event.kind === "receipt" && lane === "human")) return FileCheck;
  if (event.trace?.phase === "resume_text_plan") return ScanText;
  if (lane === "model") return Box;
  if (lane === "tool") return Wrench;
  if (lane === "human") return MessageSquare;
  return Layers;
}

export function nodeState(row: TraceRow, last: boolean, status: AgentTask["status"]) {
  const outcome = traceOutcome(row);
  if (outcome === "failed" || outcome === "incomplete" || (last && status === "failed")) return "failed";
  if (recovered(row)) return "recovered";
  if (last && (status === "awaiting_review" || status === "awaiting_answer")) return "waiting";
  if (last && status === "running") return "running";
  if (row.event.kind === "stopped" || row.event.chatActivity?.stage === "stopped") return "stopped";
  return outcome === "ok" ? "done" : "recorded";
}

type State = ReturnType<typeof nodeState>;
export function stateLabel(state: State, t: UiTranslator) {
  const labels: Record<State, [string, string]> = {
    failed: ["异常", "Failed"], recovered: ["重试成功", "Recovered"], waiting: ["待确认", "Waiting"],
    running: ["执行中", "Running"], stopped: ["已停止", "Stopped"], done: ["已返回", "Returned"], recorded: ["已记录", "Recorded"],
  };
  return t(...labels[state]);
}

export function StateMark({ state }: { state: State }) {
  const Icon = state === "failed" ? X : state === "waiting" || state === "stopped" ? Pause
    : state === "running" ? CircleDashed : Check;
  return <span className="ai-node-icon" data-state={state} aria-hidden="true"><Icon size={10} strokeWidth={3}/></span>;
}
