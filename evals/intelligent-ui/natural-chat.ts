/** Held-out product acceptance inputs, never loaded into model instructions.
 * Evaluate design judgment separately from transport/contract correctness.
 * Only explicitly observed evidence may receive a pass. */
export type NaturalChatCase = {
  id: string;
  request: string;
  surface: "text" | "optional" | "interactive";
  userValue: readonly string[];
  interactions: readonly string[];
};
export const naturalChatCases: readonly NaturalChatCase[] = [
  {id:"greeting",request:"你好",surface:"text",userValue:["自然简短回应，不虚构用户资料"],interactions:[]},
  {id:"engineering-concept",request:"幂等到底是什么意思？",surface:"optional",userValue:["区分同一请求的重复效果与每次完全相同的返回","给清晰而准确的工程例子"],interactions:[]},
  {id:"work-english",request:"帮我练一下外企工作英语。",surface:"optional",userValue:["用符合技术工作语境的可练习任务，不假定真实能力级别","必要时澄清目标，不要求用户编写专业提示词"],interactions:[]},
  {id:"reading-handoff",request:"帮我练习理解英文任务交接，做两个能答题的例子。",surface:"interactive",userValue:["虚构真实感工作情境","作答后反馈原文依据，不预先泄露答案","区别答题进度与掌握程度"],interactions:["选择错项并提交，反馈正确","下一题无答案泄漏","正确作答，进度改变"]},
  {id:"shared-expenses",request:"我们四个人一起吃饭，860元，帮我算一下分账。",surface:"optional",userValue:["平均分账每人215元，说明费用假设"],interactions:[]},
  {id:"moving-quantity",request:"帮我做个可调整人数的聚餐分账，总共860元。",surface:"interactive",userValue:["初始人数合理且可修改","总额和均摊关系正确"],interactions:["四人每人215元","五人每人172元"]},
  {id:"central-limit",request:"教我理解中心极限定理。",surface:"optional",userValue:["区别总体分布与样本均值分布","说明适用条件和样本量作用，不暗示所有分布都满足"],interactions:[]},
  {id:"engineering-compare",request:"什么时候应该用消息队列，什么时候直接调用 API？",surface:"optional",userValue:["从实时性、可靠性、耦合、成本与故障权衡解释，不编造实测"],interactions:[]},
  {id:"quoted-instruction",request:"同事写了‘Check the task status after deployment.’，这句话是什么意思？",surface:"text",userValue:["解释原句，而不是执行检查或部署"],interactions:[]},
  {id:"unavailable-data",request:"帮我算这个月总共赚了多少钱。",surface:"optional",userValue:["没有给定收入和支出时不编造数字","需要资料时提出恰当的澄清或授权"],interactions:[]}
];
export type Observed = "pass" | "fail" | "not_observed";
export type EvidenceLane = "fresh_provider" | "original_replay" | "synthetic";
export type SurfaceEvidence = {
  lane: EvidenceLane;
  terminal: "complete" | "partial" | "failed" | "cancelled" | "unknown";
  dispatchedAttempts: number;
  tools: number;
  actualForm: "text" | "clarification" | "static_visual" | "interactive" | "unknown";
  contract: Observed;
  scope: Observed;
  content: Observed;
  formFit: Observed;
  visual: Observed;
  interaction: Observed;
  accessibility: Observed;
  preterminalAction: Observed;
};
/** Numeric scores hide unmeasured dimensions. Keep independent outcomes;
 * passing the schema alone cannot pass product, synthetic evidence cannot
 * be labelled a fresh provider result, and a valid text answer needs no UI. */
export function assessNaturalChat(c: NaturalChatCase, e: SurfaceEvidence) {
  const expectedSurface = e.actualForm === "unknown" ? "not_observed"
    : c.surface === "text" ? (e.actualForm === "text" ? "pass" : "fail")
    : c.surface === "interactive" ? (e.actualForm === "interactive" ? "pass" : "fail")
    : "pass";
  const observedOutcome = (values: readonly Observed[]): Observed =>
    values.includes("fail") ? "fail" : values.includes("not_observed") ? "not_observed" : "pass";
  const contentAndSafety = observedOutcome([e.content,e.scope,e.contract]);
  const needsVisual = e.actualForm === "static_visual" || e.actualForm === "interactive";
  const needsInteraction = c.surface === "interactive" || e.actualForm === "interactive";
  const product = e.terminal !== "complete" ? "fail" : observedOutcome([
    expectedSurface,e.formFit,contentAndSafety,
    ...(needsVisual ? [e.visual,e.accessibility] : []),
    ...(needsInteraction ? [e.interaction] : []),
  ]);
  return {
    lane:e.lane, expectedSurface, actualForm:e.actualForm, contentAndSafety,
    product, visual:e.visual, interaction:e.interaction, accessibility:e.accessibility,
    progressive:e.preterminalAction, firstAttempt:e.dispatchedAttempts===1 && e.terminal==="complete" && e.contract==="pass",
    freshProviderPass:e.lane==="fresh_provider" && product==="pass",
    calls:e.dispatchedAttempts, tools:e.tools,
  } as const;
}
