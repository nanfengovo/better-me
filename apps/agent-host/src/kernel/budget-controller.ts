import type { AgentTask, CareerTaskBudget, CareerTaskEvidence } from "@better-me/agent-contracts";

type Usage = AgentTask["usage"];
export type ClosingReservation = { modelCalls: number; toolCalls: number };
export type DecisionLoopKind="jd_match"|"mock_interview"|"studio_committee";
export type BudgetShortfall="model"|"tool"|"time";
export function usesDecisionReservation(kind:AgentTask["kind"]){return !kind||kind==="resume_tailor"||kind==="jd_match"||kind==="mock_interview"||kind==="studio_committee";}

/** Minimum capacity is a forecast/hold, not an admission or a new ledger. */
export function decisionBudgetShortfall(remaining:Usage,cost:ClosingReservation,estimatedModelMs?:number):BudgetShortfall|undefined{
  if(remaining.modelCalls<cost.modelCalls)return "model";
  if(remaining.toolCalls<cost.toolCalls)return "tool";
  if(remaining.activeMs<=0||estimatedModelMs!==undefined&&remaining.activeMs<cost.modelCalls*estimatedModelMs)return "time";
}
export type DecisionBudgetHint={mode:"explore"|"closing";remainingModelCallsAfterThisCall:number;remainingToolCalls:number;remainingActiveMsBeforeCall:number;estimatedDecisionMs?:number};
/** One page is only useful if the following decision can still finish the
 * current authorized turn. A valid direct decision never needs a second call. */
export function pagedDecisionPlan(remaining:Usage,estimatedModelMs?:number){
  const missing=decisionBudgetShortfall(remaining,{modelCalls:1,toolCalls:0},estimatedModelMs);
  const followup=!decisionBudgetShortfall(remaining,{modelCalls:2,toolCalls:0},estimatedModelMs);
  const explore=!decisionBudgetShortfall(remaining,{modelCalls:2,toolCalls:1},estimatedModelMs);
  const reserve:ClosingReservation={modelCalls:followup?2:1,toolCalls:explore?1:0};
  const hint:DecisionBudgetHint={mode:explore?"explore":"closing",remainingModelCallsAfterThisCall:Math.max(0,remaining.modelCalls-1),remainingToolCalls:remaining.toolCalls,remainingActiveMsBeforeCall:remaining.activeMs,estimatedDecisionMs:estimatedModelMs};
  return {missing,reserve,hint};
}

/** The committee wire requires an initial fixed evidence request followed by
 * an assessment. Every real model wire also needs pre/post source checks. */
export function committeeDecisionCost(sourceVersions:number,mandatoryPages:number):ClosingReservation{
  const modelCalls=mandatoryPages>0?2:1;
  return {modelCalls,toolCalls:2*sourceVersions*modelCalls+mandatoryPages};
}

export function committeeRemainingCost(
  sourceVersions: number,
  roleCost: ClosingReservation,
  futureRoles: number,
  current: ClosingReservation,
  readSourcesAtEntry: boolean,
): ClosingReservation {
  // In addition to the live role wires, the Host verifies the report before
  // completion and the normal client readback verifies it once more.
  const boundaryReads = sourceVersions * (readSourcesAtEntry ? 3 : 2);
  return {
    modelCalls: current.modelCalls + futureRoles * roleCost.modelCalls,
    toolCalls: current.toolCalls + futureRoles * roleCost.toolCalls + boundaryReads,
  };
}

/** Reservations are derived from the existing task journal, not a second usage counter. */
export function protectedBudget(members: Iterable<{ task: AgentTask; careerClosingReserve?: ClosingReservation }>, exceptId: string): ClosingReservation {
  const result = { modelCalls: 0, toolCalls: 0 };
  for (const { task, careerClosingReserve } of members) {
    if (task.id === exceptId || !["running", "awaiting_review"].includes(task.status)) continue;
    const reserve = task.kind === "project_understanding" ? task.project.checkpoint?.closingReserve
      : task.status === "running" ? careerClosingReserve : undefined;
    if (!reserve) continue;
    result.modelCalls += task.status === "running" ? reserve.modelCalls : 0;
    result.toolCalls += reserve.toolCalls;
  }
  return result;
}

/** Protect the current verified decision and one feasible following decision.
 * While the first is in flight, another root member cannot claim the second. */
export function careerDecisionReservation(remaining: Usage, sourceVersions: number, estimatedModelMs?:number): ClosingReservation {
  const modelCalls = Math.min(estimatedModelMs!==undefined&&remaining.activeMs<estimatedModelMs*2?1:2, remaining.modelCalls);
  return { modelCalls, toolCalls: Math.min(remaining.toolCalls, sourceVersions * modelCalls + (modelCalls > 1 ? 1 : 0)) };
}

/** Recent completed Host/provider observations, never a fabricated token cost
 * or an SLA. Runtime identity is pinned across this task's explicit resumes. */
export function decisionTimeEstimate(recent:unknown[],kind:"career"|"project"|DecisionLoopKind="career"):number|undefined{
  const samples:number[]=[];
  for(let i=recent.length-1;i>=0&&samples.length<3;i--){
    const row=recent[i] as {kind?:string;phase?:string;late?:boolean;providerObservation?:{wallMs?:number};observedWallMs?:number}|null;
    if(!row||(kind==="career"?(row.kind!=="career_model_receipt"||row.phase!=="decision"||row.late!==false):kind==="project"?row.kind!=="project_understanding_output":row.kind!==`${kind}_output`||row.late===true))continue;
    const ms=row.providerObservation?.wallMs??row.observedWallMs;
    if(typeof ms==="number"&&Number.isFinite(ms)&&ms>0)samples.push(Math.ceil(ms));
  }
  return samples.length?Math.max(...samples):undefined;
}

export function availableBudget(budget: CareerTaskBudget, usage: Usage, other: ClosingReservation = { modelCalls: 0, toolCalls: 0 }): Usage {
  return { modelCalls: Math.max(0, budget.maxModelCalls - usage.modelCalls - other.modelCalls),
    toolCalls: Math.max(0, budget.maxToolCalls - usage.toolCalls - other.toolCalls), activeMs: Math.max(0, budget.maxActiveMs - usage.activeMs) };
}

/** A source version is revalidated once, even when multiple passages cite it. */
export function careerSourceVersions(evidence: CareerTaskEvidence[]): number {
  return new Set(evidence.filter(item => item.sourceId.startsWith("dir:")).map(item => JSON.stringify([item.sourceId, item.path, item.hash]))).size;
}

/** The ordinary career loop needs a future MODEL decision after investigation.
 * A tool choice is not a final deliverable. Keep its actual cost separate from
 * the minimum capacity needed to revalidate sources and finish next time. */
export function careerClosingPlan(remaining: Usage, sourceVersions: number, estimatedModelMs?:number) {
  const timeFits=remaining.activeMs>0&&(estimatedModelMs===undefined||remaining.activeMs>=estimatedModelMs);
  return { requiredTools: sourceVersions, canFinishNext: remaining.modelCalls >= 1 && remaining.toolCalls >= sourceVersions && timeFits,
    closingOnly: remaining.modelCalls === 0 || remaining.toolCalls <= sourceVersions || !timeFits };
}

export function careerToolAllowance(remaining: Usage, sourceVersions: number, cost: ClosingReservation, newSourceVersions = 0, estimatedModelMs?:number) {
  return remaining.activeMs > 0 && (estimatedModelMs===undefined||remaining.activeMs>=(cost.modelCalls+1)*estimatedModelMs) && remaining.modelCalls >= cost.modelCalls + 1 && remaining.toolCalls >= cost.toolCalls + sourceVersions + newSourceVersions;
}

/** The current source policy rereads every distinct active file before model send
 * and again before human confirmation. Neither check is free. */
export function projectClosingPlan(available: Usage, fileVersions: number, forceSynthesis: boolean, modelMs?: number) {
  const requiredTools = fileVersions;
  const timeFits=available.activeMs>0&&(modelMs===undefined||available.activeMs>=modelMs);
  const canSummarize = available.modelCalls >= 1 && available.toolCalls >= requiredTools && timeFits;
  const synthesize = forceSynthesis || available.modelCalls <= 1 || available.toolCalls < 3 * fileVersions + 1
    || modelMs !== undefined && available.activeMs < modelMs * 2;
  const reserve: ClosingReservation = { modelCalls: Math.min(available.modelCalls, synthesize ? 1 : 2), toolCalls: Math.min(available.toolCalls, (synthesize ? 2 : 3) * fileVersions) };
  return { canSummarize, timeFits, synthesize, reserve, requiredTools, confirmationTools: fileVersions };
}

/** Admit one member of a batch against worst-case new file versions. Search is
 * bounded by the broker to the returned number of distinct files; never count
 * an unbounded result as affordable on the basis of a model estimate. */
export function projectReadAllowance(available: Usage, fileVersions: number, operation: "list" | "search" | "read" | "read_evidence", conversation: boolean, searchFileLimit = 20) {
  const room = Math.floor((available.toolCalls - 1) / 2) - fileVersions;
  const newFiles = conversation || operation === "list" || operation === "read_evidence" ? 0 : operation === "search" ? Math.min(searchFileLimit, Math.max(0, room)) : 1;
  const allowed = available.modelCalls >= 1 && available.activeMs > 0 && room >= newFiles && (operation !== "search" || conversation || newFiles > 0);
  return { allowed, maxEvidenceFiles: operation === "search" && !conversation ? newFiles : undefined,
    reserve: { modelCalls: 1, toolCalls: 2 * (fileVersions + newFiles) } };
}
