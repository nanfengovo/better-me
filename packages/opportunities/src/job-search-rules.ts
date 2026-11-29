import { z } from "zod";

export const JOB_SEARCH_PREVIEW_LIMITS = Object.freeze({
  rows: 20, rules: 12, terms: 8, termLength: 64, idLength: 300, labelLength: 120,
  titleLength: 512, descriptionLength: 16_000, quoteLength: 240, bodyBytes: 1_310_720,
});

const limits = JOB_SEARCH_PREVIEW_LIMITS;
const id = z.string().min(1).max(limits.idLength).refine(value => value.trim().length > 0);
const term = z.string().trim().min(1).max(limits.termLength);
export const JobSearchRuleSchema = z.object({
  id, label: z.string().trim().min(1).max(limits.labelLength), mode: z.enum(["exclude", "prefer", "require"]),
  match: z.array(term).min(1).max(limits.terms), exempt: z.array(term).max(limits.terms),
}).strict();
export type JobSearchRule = z.infer<typeof JobSearchRuleSchema>;

export const JobSearchInputRowSchema = z.object({
  id, title: z.string().max(limits.titleLength), description: z.string().max(limits.descriptionLength),
}).strict();
export type JobSearchInputRow = z.infer<typeof JobSearchInputRowSchema>;

export const JobSearchPreviewRowSchema = z.object({
  id, tier: z.enum(["priority", "review", "conflict"]),
  evidence: z.array(z.object({ ruleId: id, quote: z.string().min(1).max(limits.quoteLength) }).strict()).max(limits.rules * 3),
}).strict();
export type JobSearchPreviewRow = z.infer<typeof JobSearchPreviewRowSchema>;

/**
 * This function is shared by background discovery and the JSON-only QuickJS preview.
 * Keep it self-contained so the Host can pass this exact implementation to the guest.
 * All rule strings and job fields cross the boundary as data.
 */
export function evaluateJobSearchRow(row: JobSearchInputRow, rules: readonly JobSearchRule[]): JobSearchPreviewRow {
  const evidence: JobSearchPreviewRow["evidence"] = [];
  const clauses = [row.title, row.description].flatMap(field => field.split(/[。！？!?；;\r\n]+|\.(?=\s|$)/).flatMap(sentence => {
    const parts = sentence.split(/[，,]+/).filter(part => part.trim());
    return parts.map(text => ({ text, commaSeparated: parts.length > 1 }));
  }));
  const remoteTerm = /^(?:远程(?:办公|工作)?|全远程|(?:不支持|不可|不接受)远程|(?:fully\s+)?remote(?:\s+work)?)$/i;
  const remoteException = /^(?:不支持|不可|不接受)远程$/u;
  const remoteQuestion = /(?:是否|能否)(?:可(?:以)?|支持|允许|接受|提供)?\s*$/u;
  const remoteAnswer = /^\s*[:：]\s*(?:(否|不(?:支持|允许|接受|提供|可)?|no\b)|(?:是|支持|允许|可(?:以)?|yes\b))(?=\s*(?:$|[（(]))/i;
  const roleCondition = /(?:支持|允许|接受|提供|可以|可(?:选择|申请)?|(?:(?:办公|工作)(?:方式|模式|地点|安排)|岗位性质)\s*[:：]?|(?:岗位|职位)(?:为|采用)?)\s*$/u;
  const englishRoleCondition = /(?:\b(?:open to|eligible for|work(?:ing)?|position is|role is|job is|this is|offered|available|supports?|allows?|offers?|requires?|no|not|without|is|are)(?:\s+(?:a|an|fully|as|to|for))*|\b(?:work mode|work location|location)\s*:)\s*$/i;
  const remoteProduct = /^\s*(?:(?:办公|工作)?\s*(?:的\s*)?(?:(?:[a-z][a-z0-9+.#-]{1,18}\s*)?(?:软件|平台|系统|工具|产品|服务|场景|解决方案|设备|应用|功能|技术|客户)|(?:[sip]aas)\b)|(?:(?:working?|workplace|collaboration)\s+)?(?:software|platforms?|systems?|tools?|products?|services?|solutions?|technolog(?:y|ies)|features?|applications?|clients?)\b)/iu;
  let conflict = false;
  let needsReview = false;
  let preferenceCount = 0;
  let preferred = false;

  for (const rule of rules) {
    const findings: { positive?: string; negative?: string; uncertain?: string } = {};
    // A complete phrase carries more information than its substring. Equal terms favor the explicit exception.
    const terms = [
      ...rule.exempt.map(term => ({ term, opposite: true })),
      ...rule.match.map(term => ({ term, opposite: false })),
    ].map(item => ({
      ...item,
      expression: new RegExp(item.term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
    })).sort((a, b) => b.term.length - a.term.length || Number(b.opposite) - Number(a.opposite));
    for (const { text: clause, commaSeparated } of clauses) {
      const coverage: { positive?: Int32Array; negative?: Int32Array } = {};
      for (const { term, expression, opposite } of terms) {
        for (const hit of clause.matchAll(expression)) {
          const start = hit.index!;
          const end = start + hit[0].length;
          // C# and Java must not match C#Sharp or JavaScript.
          if ((/^[A-Z0-9_]/i.test(term) && /[A-Z0-9_]/i.test(clause[start - 1] ?? "")) ||
              (/[A-Z0-9_+#]$/i.test(term) && /[A-Z0-9_+#]/i.test(clause[end] ?? ""))) continue;
          const before = clause.slice(Math.max(0, start - 60), start);
          const after = clause.slice(end, end + 60);
          const remote = remoteTerm.test(term);
          const exception = remote && remoteException.test(term);
          const question = remote && remoteQuestion.test(before);
          const answer = remote ? remoteAnswer.exec(after) : null;
          const fieldResponse = remote && /^\s*[:：]/.test(after);
          const suffix = fieldResponse ? after.replace(/^\s*[:：]/, "") : after;
          if (remote) {
            // A comma can separate technical topics just as easily as employment conditions.
            const qualified = exception || question || roleCondition.test(before) || englishRoleCondition.test(before);
            if (remoteProduct.test(suffix) || (!qualified && (before.trim() || (commaSeparated && !fieldResponse)))) continue;
          }
          const opposingCoverage = opposite ? coverage.positive : coverage.negative;
          if (opposingCoverage) {
            let overlaps = false;
            for (let pos = start; pos < end; pos++) {
              if (opposingCoverage[pos]! > 0) { overlaps = true; break; }
            }
            if (overlaps) continue;
          }
          if (rule.exempt.length) {
            const covered = coverage[opposite ? "negative" : "positive"] ??= new Int32Array(clause.length);
            for (let pos = start; pos < end; pos++) covered[pos] = Math.max(covered[pos]!, end);
          }
          const unknown = !answer && (question || fieldResponse || /(?:可能(?:会|需要)?|是否(?:需要)?|不排除(?:需要)?|不一定(?:需要)?|未明确(?:要求)?|视情况(?:而定)?|待确认|\b(?:may(?: require)?|might(?: require)?|possibly))\s*$/i.test(before)
            || /^\s*(?:视情况|待确认|另议|情况不明|待定|频率待定|\bis unconfirmed\b|\bto be confirmed\b|者勿投)/i.test(suffix)
            || /(?:不|无|no\b|without\b)[^，,。;；]{1,20}(?:或|及|和|与|、|\bor|\band)\s*$/i.test(before));
          const negated = Boolean(answer?.[1]) || /(?:无需|毋须|无须|不必|不用|不需要|不要求|不涉及|不接受|不提供|不支持|不允许|不可|不含|并非|没有|禁止|非|无|不)(?:长期|短期|频繁|定期|经常|固定|强制|跨省|外地)?\s*$/i.test(before)
            || /\b(?:no|not|without|never|doesn['’]t|don['’]t)(?:\s+(?:any|require|requires|requiring|requirement|to|allow|offer|provide|regular|frequent|mandatory))*\s*$/i.test(before)
            || /^\s*(?:不(?:作(?:为)?|是)?(?:要求|必须|支持|提供)|无要求|(?:is\s+|are\s+)?not\s+(?:necessary|required|offered|available|allowed|supported)\b)/i.test(suffix);
          const side = unknown || (opposite && negated) ? "uncertain" : opposite || negated ? "negative" : "positive";
          findings[side] ??= clause.slice(Math.max(0, start - 80), Math.min(clause.length, end + 80)).trim();
        }
      }
    }
    for (const quote of new Set(Object.values(findings))) evidence.push({ ruleId: rule.id, quote });
    const ambiguous = Boolean(findings.uncertain || (findings.positive && findings.negative));
    if (rule.mode === "prefer") {
      preferenceCount++;
      if (!ambiguous && findings.positive) preferred = true;
      continue;
    }
    if (ambiguous || (!findings.positive && !findings.negative)) { needsReview = true; continue; }
    if (rule.mode === "exclude" ? findings.positive : findings.negative) conflict = true;
  }
  const priority = rules.length > 0 && !needsReview && (preferenceCount === 0 || preferred);
  return { id: row.id, tier: conflict ? "conflict" : priority ? "priority" : "review", evidence };
}
