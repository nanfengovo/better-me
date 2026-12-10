import type { CareerTaskDecision } from "@better-me/agent-contracts";
import { canonicalJson } from "@better-me/core/career-intelligence";
import { digest } from "../tasks/evidence.js";
import { event, hold, type Store } from "./kernel-helpers.js";

type Tool = Extract<CareerTaskDecision, {kind: "tool"}>;
type Progress = {
  kind: "career_tool_progress";
  runGeneration: number;
  signature: string;
  tool: Tool["tool"];
  result: "advanced" | "unchanged" | "contract_error";
};

function attempts(state: Store): Progress[] {
  return state.recent.filter((row): row is Progress => {
    const record = row as Partial<Progress> | null;
    return record?.kind === "career_tool_progress" && record.runGeneration === state.runGeneration;
  });
}

const signature = (request: Tool) => digest(canonicalJson(request));

function stop(state: Store, code: string) {
  state.task.question = "连续操作没有取得足够的新进展。请补充要核对的资料，或指定下一步。已有证据已保留。";
  state.task.questionEvidenceIds = [];
  hold(state, "awaiting_answer", code);
  event(state.task, "question", state.task.question);
}

export function guardCareerToolRequest(state: Store, request: Tool): boolean {
  const history = attempts(state);
  const latest = history.at(-1);
  if (latest && latest.signature === signature(request) && latest.result !== "advanced") {
    stop(state, "career_tool_repeated");
    return false;
  }
  return true;
}

export function recordCareerToolProgress(state: Store, request: Tool, result: Progress["result"]) {
  const history = attempts(state);
  state.recent.push({ kind: "career_tool_progress", runGeneration: state.runGeneration,
    signature: signature(request), tool: request.tool, result } satisfies Progress);
  if (result === "advanced") return;
  if (result === "contract_error" && history.slice(-2).length === 2 &&
      history.slice(-2).every(row => row.result === "contract_error" && row.tool === request.tool)) {
    stop(state, "career_tool_repair_exhausted");
  } else if (history.slice(-3).length === 3 && history.slice(-3).every(row => row.result !== "advanced")) {
    stop(state, "career_stagnation");
  }
}
