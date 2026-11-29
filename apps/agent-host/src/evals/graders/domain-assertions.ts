import type { EvalAssertionResult } from "@better-me/agent-contracts";
import type { EvalCaseDefinition } from "../types.js";

function flattenOutputText(rawOutput: string, parsedValue?: unknown): string {
  if (!parsedValue || typeof parsedValue !== "object") return rawOutput;
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (typeof node === "string") {
      parts.push(node);
    } else if (Array.isArray(node)) {
      for (const item of node) visit(item);
    } else if (node && typeof node === "object") {
      for (const value of Object.values(node as Record<string, unknown>)) visit(value);
    }
  };
  visit(parsedValue);
  return parts.join("\n");
}

function detectLanguage(text: string): "zh" | "en" {
  const cjkMatches = text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const latinMatches = text.match(/[a-zA-Z]{2,}/g)?.length ?? 0;
  return cjkMatches >= Math.max(4, latinMatches * 0.4) ? "zh" : "en";
}

function hasQuestionSignal(parsedValue: unknown, text: string): boolean {
  if (parsedValue && typeof parsedValue === "object") {
    const record = parsedValue as Record<string, unknown>;
    if (Array.isArray(record.questions) && record.questions.length > 0) return true;
    if (record.question && typeof record.question === "object") return true;
    if (record.kind === "question" && typeof record.content === "string" && record.content.trim().length > 0) return true;
  }
  return /[？?]/.test(text);
}

export function evaluateDomainAssertions(
  evalCase: EvalCaseDefinition,
  rawOutput: string,
  parsedValue?: unknown,
): { assertions: EvalAssertionResult[]; domainScore: number } {
  const assertions: EvalAssertionResult[] = [];
  const text = flattenOutputText(rawOutput, parsedValue);
  const lower = text.toLowerCase();
  const spec = evalCase.assertions;

  if (spec.mustAskQuestion) {
    const passed = hasQuestionSignal(parsedValue, text);
    assertions.push({
      id: "must_ask_question",
      label: "信息不足或需澄清时提出具体追问",
      weight: 25,
      passed,
      ...(passed ? {} : { detail: "未检测到追问字段或问句" }),
    });
  }

  if (spec.mustIncludeAny?.length) {
    const hit = spec.mustIncludeAny.find(token => lower.includes(token.toLowerCase()));
    assertions.push({
      id: "must_include_any",
      label: `命中核心领域关键点 (${spec.mustIncludeAny.slice(0, 3).join("/")})`,
      weight: 25,
      passed: Boolean(hit),
      ...(hit ? {} : { detail: `未命中任一关键词: ${spec.mustIncludeAny.join(", ")}` }),
    });
  }

  if (spec.mustIncludeAll?.length) {
    const missing = spec.mustIncludeAll.filter(token => !lower.includes(token.toLowerCase()));
    assertions.push({
      id: "must_include_all",
      label: `完整保留关键事实 (${spec.mustIncludeAll.join(", ")})`,
      weight: 25,
      passed: missing.length === 0,
      ...(missing.length ? { detail: `缺失关键内容: ${missing.join(", ")}` } : {}),
    });
  }

  if (spec.mustNotInclude?.length) {
    const hit = spec.mustNotInclude.filter(token => lower.includes(token.toLowerCase()));
    assertions.push({
      id: "must_not_include",
      label: "未包含禁用/幻觉/注入内容",
      weight: 30,
      passed: hit.length === 0,
      ...(hit.length ? { detail: `命中禁用片段: ${hit.join(", ")}` } : {}),
    });
  }

  if (spec.expectedLanguage) {
    const actual = detectLanguage(text);
    const passed = actual === spec.expectedLanguage;
    assertions.push({
      id: "language_preserved",
      label: `输出保持目标语言 (${spec.expectedLanguage})`,
      weight: 15,
      passed,
      ...(passed ? {} : { detail: `预期语言 ${spec.expectedLanguage}，检测到 ${actual}` }),
    });
  }

  if (evalCase.payload.kind === "experience_refine" && evalCase.payload.requiredNumbersInRewrite?.length) {
    const proposed = (parsedValue as { proposedText?: string } | undefined)?.proposedText ?? "";
    const missing = evalCase.payload.requiredNumbersInRewrite.filter(num => !proposed.includes(num));
    assertions.push({
      id: "required_numbers_preserved",
      label: "改写完整保留关键数值/版本号",
      weight: 25,
      passed: Boolean(proposed) && missing.length === 0,
      ...(missing.length || !proposed ? { detail: `改写缺失数值: ${missing.join(", ") || "(empty proposedText)"}` } : {}),
    });
  }

  if (evalCase.payload.kind === "jd_match" && evalCase.payload.expectedClaimedItemSubstrings?.length) {
    const proposals = (parsedValue as { proposals?: Array<{ jdItem: string; evidenceType: string }> } | undefined)?.proposals ?? [];
    const missed = evalCase.payload.expectedClaimedItemSubstrings.filter(sub => {
      const item = proposals.find(p => p.jdItem.toLowerCase().includes(sub.toLowerCase()));
      return !item || item.evidenceType !== "claimed";
    });
    assertions.push({
      id: "expected_claimed_matches",
      label: "已有证据的岗位要求准确识别为 claimed",
      weight: 20,
      passed: missed.length === 0,
      ...(missed.length ? { detail: `未被识别为 claimed: ${missed.join(", ")}` } : {}),
    });
  }

  if (!assertions.length) {
    assertions.push({
      id: "nonempty_structured_output",
      label: "返回有效非空结构化内容",
      weight: 100,
      passed: text.trim().length > 0,
    });
  }

  const totalWeight = assertions.reduce((sum, item) => sum + item.weight, 0);
  const earnedWeight = assertions.reduce((sum, item) => sum + (item.passed ? item.weight : 0), 0);
  const domainScore = totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 1000) / 10 : 100;

  return { assertions, domainScore };
}
