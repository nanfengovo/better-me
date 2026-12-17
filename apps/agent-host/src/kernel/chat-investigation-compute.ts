import { generated, testDesignProtocol } from "./chat-investigation-protocol.js";
import { digest } from "../tasks/evidence.js";
import { providerJournalFields } from "../tasks/provider-observation.js";
import { executeTransform, EXECUTION_PROFILE } from "../capabilities/sandbox.js";
import { traceModelInput, traceModelReturn } from "./agent-execution-trace.js";
import type { ConversationExecutionHost } from "./conversation-executor.js";
import { event, fail, recordToolResult } from "./kernel-helpers.js";
import { modelFinishReason, modelOutputIncomplete, modelOutputText } from "./model-protocol.js";
import type { ChatInvestigationSources, ChatSourceEvidence } from "./chat-investigation-sources.js";
import type { ComputationTests, ComputationRequest } from "./chat-investigation-protocol.js";

// Candidate tools live in this turn's private journal only. A passing example is
// neither an independent semantic audit nor permission to install a tool.
export type Calculation = {
  tool: string;
  rule: string;
  unit?: string;
  source: string;
  refs: string[];
  checks: ComputationTests;
  value: string;
};

type Visible = { key: string; source: ChatSourceEvidence };
export async function runCalculation(
  host: ConversationExecutionHost, source: ChatInvestigationSources, request: ComputationRequest,
  selected: Visible[], turn: number, window: number, publicationReads: number, objective: string, previous?: Calculation,
): Promise<Calculation | string> {
  const refs = request.target.split(",").map(r => r.trim());
  const passages = refs.map(ref => selected.find(row => row.key === ref)?.source.excerpt);
  if (new Set(refs).size !== refs.length || passages.some(p => !p)) return "请仅选择本次可见的不同证据编号。";
  if (previous && request.input !== previous.tool) return "复用本轮工具时不可替换原有检查。";
  if (!previous && /^T[a-f0-9]{12}$/i.test(request.input)) return "未找到本轮已验证的工具。";
  const exhausted = "计算剩余额度不足，已保留来源复核和收尾额度。";
  let insufficient = false;
  async function generate(prompt: string, examples: boolean, reservedTools: number) {
    await source.checkExecution();
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      const available = await host.effectiveAvailable(s);
      if (available.modelCalls < (examples ? 3 : 2) || (available.toolCalls ?? 0) < publicationReads + reservedTools) {
        insufficient = true;
        return false as const;
      }
      await host.reserve(s, "model");
      event(s.task, "model", examples ? "为临时工具设计独立样例" : "为已选片段编写临时计算工具", { stage: "generating" });
      traceModelInput(s, prompt);
    });
    if (insufficient) return;
    const start = performance.now();
    const response = await host.reasoner(prompt, host.signal, "free_chat", [], undefined, {
      mode: "local_free_chat_budget", ...(examples ? { investigationExamples: true } : { investigationBuild: true }), retry: false,
      nativeWindow: window, replyTokens: Math.min(1536, Math.floor(window / 3)),
    }, undefined, source.check);
    const text = modelOutputText(response);
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      traceModelReturn(s, Math.ceil(performance.now() - start), response, prompt);
      s.recent.push({ kind: examples ? "investigation_examples" : "investigation_builder", turn, finishReason: modelFinishReason(response),
        ...providerJournalFields(response, s.task.usage.modelCalls) });
    });
    if (modelOutputIncomplete(response) || text.length > 12000) return;
    try { return JSON.parse(text) as unknown; } catch { return; }
  }

  const shape = passages.map(v => v!.slice(0,80).replace(/\p{Number}+/gu, "#").replace(/\p{Letter}+/gu, "x"));
  let checks = previous?.checks;
  let unit = previous?.unit;
  let rule = previous?.rule ?? request.input;
  if (!checks) {
    // A fresh context sees the goal and shape, not the file bodies or a
    // proposed implementation. Freeze tests before requesting any code.

    const description = passages.some(p => rule.includes(p!)) ? undefined : rule;
    // Offer small, concrete mock inputs, never solutions. The model chooses
    // the operation, derives the expectations and can design its own cases.
    const syntheticInputs = [0,1].map(index => shape.map((pattern, i) => {
      let field = i + index;
      return pattern.replace(/^(#(?:[ \t,;|，]+#){1,2})(?:[ \t,;|，]+#)+$/u, "$1")
        .replace(/[#x]/gu, c => c === "#" ? String(1 + (field++ % 5)) : index ? "xy" : "abc");
    }));
    const plan = testDesignProtocol.schema.safeParse(await generate(
      JSON.stringify({ calculation: description ?? objective.slice(0,600), syntheticInputs }), true, 5));
    if (!plan.success) return insufficient ? exhausted : "未能确定计算规则和独立样例，未执行。";
    checks = plan.data.checks;
    rule = plan.data.rule;
    unit = plan.data.unit;
  }
  if (new Set(checks.map(c => JSON.stringify(c.passages))).size !== checks.length ||
      new Set(checks.map(c => c.expected)).size < 2 ||
      checks.some(c => c.passages.some(v => passages.includes(v)))) return "需提供独立于原文、输入与输出均有区别的合成检查。";
  // Repeating the same wrong parser in two runtimes only tests determinism.
  // Check the *input layout* before admitting a parser, including on reuse.
  if (checks.some(c => c.passages.length !== passages.length))
    return "样例改变了片段边界，请按输入片段数量和内部格式重新设计。";
  const separators = new Set(shape.flatMap(s => [...s.matchAll(/#([ \t,;，|\n]+)(?=#)/gu)].map(m => m[1]!)));
  for (const separator of separators) {
    if (!checks.some(c => c.passages.some(v => v.replaceAll("#", "").replace(/\p{Number}+/gu, "#").includes("#" + separator + "#"))))
      return "样例未覆盖同一片段内的重复字段及分隔符，未执行。";
  }
  let remaining = checks.length + 2;
  let code = previous?.source;
  if (!code) {
    const generatedCode = generated.safeParse(await generate(JSON.stringify({ task: rule, inputShape: shape, example: checks[0] }), false, remaining));
    if (!generatedCode.success) return insufficient ? exhausted : "计算工具生成不完整，未执行。";
    code = generatedCode.data.source;
  }
  const tool = "T" + digest([EXECUTION_PROFILE, rule, code, checks, ...(unit ? [unit] : [])]).slice(0,12);
  if (previous && tool !== previous.tool) return "工具版本不符，不能复用。";
  async function run(input: unknown, label: string, expected?: string) {
    const admitted = await host.checkedAny(async s => {
      await source.checkInStore(s);
      const available = await host.effectiveAvailable(s);
      if (available.modelCalls < 1 || (available.toolCalls ?? 0) < publicationReads + remaining) {
        insufficient = true;
        return false as const;
      }
      await host.reserve(s, "tool");
      remaining--;
      event(s.task, "tool_call", "隔离计算 · " + label);
    });
    if (insufficient) return undefined;
    const resultOf = admitted.task.events.at(-1)!.sequence;
    const output = await executeTransform(code!, input, host.signal).catch(() => undefined);
    await source.check();
    const scalar = typeof output === "number" && Number.isFinite(output) ||
      typeof output === "boolean" || typeof output === "string" && !!output.trim() && output.length <= 480;
    const value = scalar ? String(output) : undefined;
    const matches = value !== undefined && (expected === undefined || value === expected);
    await host.checkedAny(async s => {
      await source.checkInStore(s);
      recordToolResult(s, resultOf, matches ? "ok" : "failed", value === undefined ? "未获得有效计算值。" :
        matches ? (expected === undefined ? "已返回计算值，待核对。" : "计算值与核对值一致。") : "计算值与核对值不一致。");
    });
    return matches ? value : undefined;
  }
  for (const [index, check] of checks.entries()) {
    if (await run(check.passages, "样例 " + (index + 1), check.expected) === undefined) return insufficient ? exhausted : "未通过样例 " + (index + 1) + "，已拒绝该工具。";
  }
  const value = await run(passages, "已选片段");
  if (value === undefined || await run(passages, "独立环境复算", value) === undefined) return insufficient ? exhausted : "计算结果无效或不一致，已拒绝该工具。";
  if (host.signal.aborted) fail("stale_task_turn");
  return { tool, rule, unit, source: code, refs, value, checks };
}
