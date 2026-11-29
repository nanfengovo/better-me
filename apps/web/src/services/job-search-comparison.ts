import {
  JobSearchComparisonRequestSchema, JobSearchComparisonResponseSchema, JobSearchComparisonProgramSchema,
  type JobSearchComparisonResponse, type JobSearchInputRow,
} from "@better-me/agent-contracts";
import { z } from "zod";
import { agentOrigin, captureIdentityLease, ownedFetch } from "../lib/identity";
import { requestJobSearchModelReply, type JobSearchModelSelection } from "../lib/job-search-intent";
import { readRuntimeConnection } from "../lib/runtime-connection";

const instructionText = z.string().trim().min(1).max(4_000);

function comparisonPrompt(instruction: string) {
  const countDifferent = /(?:不同|多种|种类|种数).{0,35}(?:越多|多少|数量|个数|多的)|(?:数量|多少|种数).{0,15}(?:排序|优先|越多)/.test(instruction);
  return [
    '返回 JSON {"source":"(rows, helpers) => ..."}。source 是一个同步 JavaScript 函数表达式，直接执行本次排序，只返回 {rows:[{id,evidence}]}。',
    'helpers.rankByTerms(rows, terms) 是已实现的纯函数，直接返回所需结果。它按每个岗位 title/description 中命中的不同词条个数降序，逐项保留原文引证、保留同分原序、未知排最后。terms 是不重复的关键词数组，不是正则或类别描述。',
        "合成示例。比较职责中的福利种类时，模型的完整输出如下：" + JSON.stringify({source:"(rows, helpers) => helpers.rankByTerms(rows, ['班车', '餐补', '健身房'], 'description')"}),
    "该函数会完整保留 sample1、sample2 等任意 ID。JSON 内的 JS 字符串字面量使用单引号。第三个参数可选：仅正文传 'description'，仅标题传 'title'，同时检查二者时省略。",
    countDifferent
      ? "本次明确比较不同种类的数量。直接用上面的一行 helper 调用，将福利示例替换为用户要求类别的具体、常见并互相独立的词条。像示例一样原样传 rows，只核对职责时第三参数为单引号字符串 'description'。不要调用 rows.map，不要在单引号词条中嵌入双引号，不要重写计数或取证。"
      : "当比较维度适用计数，可选用 helper；其余维度自行编写纯计算，根据用户指定的字段和维度比较，保留每个输入 ID 恰好一次，并保持同等证据原序。",
    "输入每行 {id:string,title:string,description:string}。输出每行只有 {id:string,evidence:string[]}。引文只能截取同一行原始 title 或 description 中的连续逐字片段，保留大小写、空白和标点。最多 4 段，每段最多 240 字。没有证据返回 [] 放在最后。不得生成分数、解释、业务操作。",
    JSON.stringify({ comparisonInstruction: instruction }),
  ].join("\n");
}

/** The model receives an instruction and a synthetic interface example. The actual batch only goes to the authenticated Host sandbox. */
export async function runJobSearchComparison(instruction: string, rows: JobSearchInputRow[], model: JobSearchModelSelection, signal: AbortSignal): Promise<JobSearchComparisonResponse> {
  const lease = captureIdentityLease();
  const assertCurrent = () => { lease.assert(); signal.throwIfAborted(); model.assertSelected?.(); };
  assertCurrent();
  if (!lease.ownerId) throw new Error("请先登录 BetterMe，再使用当前模型比较岗位。");
  const text = instructionText.safeParse(instruction);
  if (!text.success) throw new Error("请用 1 到 4000 个字描述本次临时比较的维度。");
  const sample = JobSearchComparisonRequestSchema.shape.rows.safeParse(rows);
  if (!sample.success) throw new Error("这批岗位缺少唯一编号，或超出了临时比较支持的数量和文本长度。");
  const content = await requestJobSearchModelReply(comparisonPrompt(text.data), model, signal, "job_search_comparison_v1");
  assertCurrent();
  let source: string;
  try {
    const raw: unknown = JSON.parse(content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
    source = JobSearchComparisonProgramSchema.parse(raw).source;
  } catch {
    throw new Error("模型未返回可核对的比较函数，本次结果仍使用原顺序。");
  }
  const response = await ownedFetch(agentOrigin() + "/api/v1/agent/job-search/compare", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + (readRuntimeConnection()?.agentToken ?? "better-me-agent-token") },
    body: JSON.stringify({ source, rows: sample.data }), signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  assertCurrent();
  if (!response.ok) {
    const issue = await response.json().catch(() => undefined);
    assertCurrent();
    const code = typeof issue?.error === "string" ? issue.error : "";
    if (code === "job_comparison_invalid_evidence") throw new Error("这次比较引用的文字无法与对应岗位原文逐字核对，已保留原顺序。可以换一个更具体的比较维度。");
    if (code === "job_comparison_execution_failed") throw new Error("生成的函数没有完成沙箱试算，已保留原顺序。可以缩小比较范围后重新描述。");
    throw new Error("岗位比较沙箱未完成试算（HTTP " + response.status + "），已保留原顺序。");
  }
  const result = JobSearchComparisonResponseSchema.safeParse(await response.json());
  assertCurrent();
  const originals = new Map(sample.data.map(row => [row.id, row]));
  if (!result.success || result.data.rows.length !== originals.size || !result.data.rows.every(row => {
    const original = originals.get(row.id);
    return original && row.evidence.every(quote => quote.trim().length > 0 && (original.title.includes(quote) || original.description.includes(quote)));
  })) throw new Error("临时比较的岗位编号或证据无法与原文核对，已保留原顺序。");
  return result.data;
}
