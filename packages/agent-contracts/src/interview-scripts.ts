import { z } from "zod";

// Retain the original on-disk source reference for existing conversation histories.
export const InterviewBriefingRefSchema = z.object({
  messageId: z.string().trim().min(1),
  actionIndex: z.number().int().nonnegative(),
}).strict();
export type InterviewBriefingRef = z.infer<typeof InterviewBriefingRefSchema>;

export function isPlaceholderScript(value: string): boolean {
  // A syntactically complete paragraph can still contain fields to fill in.
  const normalized = value.normalize("NFKC");
  if (/(?:项目|公司)\s*[AXY](?![a-zA-Z])|\b(?:[Pp]roject|[Cc]ompany) [AXY]\b/u.test(normalized)) return true;
  if (/\((?:approx\.?|about)\s*\d+\s*(?:characters|words)/i.test(normalized)) return true;
  if (/\[(?:[^\]\n]*[\s\u3400-\u9fff][^\]\n]*|x+|name|company|role|project|tbd)\]|\{\{[^}\n]+\}\}|[<【][^>】\n]*(?:你的|您的|填写|待生成|your |insert |xxx)[^>】\n]*[>】]/iu.test(normalized)) return true;
  if (/\bx+\s*(?:年|%|years?\b)|(?:待生成|待补充|待填写|请填入|请替换为)/iu.test(normalized)) return true;
  const text = normalized.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
  return !text || /^(?:(?:话术|回答|内容|逐字稿|脚本)?(?:待生成|待填写|待补充|待定|待完善|待提供|待填|未生成|稍后生成|生成中|占位符?)|tbd|todo|tba|pending|placeholder|tobegenerated|tobefilled|comingsoon|notyetgenerated|na|xxx+)$/.test(text);
}
