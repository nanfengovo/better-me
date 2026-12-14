import { digest } from "../tasks/evidence.js";

// Host-only runtime option. Never accept a free-form instruction from chat input.
export type InvestigationTrial = Readonly<{ taskId: string; instruction: string }>;
export const proposals = Object.freeze({
  answer_repair: "作答前检查结论引用是否来自本次可见片段。证据不足时标明缺口。",
  tool_repair: "再次调用前核对目标是否存在、是否已经查过。若没有新信息，换一个可验证的问题。",
});

export const methodReceipt = (taskId: string, instruction?: string) =>
  digest(["investigation-method-v1", taskId, instruction ?? null]);

// A partial or mixed trial (including a resume without its method) is inconclusive.
export function appliedMethod(rows: unknown[], turn: number, modelCalls: number) {
  const samples = rows.filter((r): r is Record<string, unknown> =>
    !!r && typeof r === "object" && "kind" in r && r.kind === "investigation_output" &&
    "turn" in r && r.turn === turn);
  const receipt = samples[0]?.methodReceipt;
  if (typeof receipt === "string" && samples.length === modelCalls && samples.every(r => r.methodReceipt === receipt)) {
    return receipt;
  }
}
