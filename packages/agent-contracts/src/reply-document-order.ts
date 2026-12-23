import { z } from "zod";
import { ReplyDataReferenceSchema, resolveReplyDataReference } from "./reply-data-model.js";
import type { ReplyUiBlock } from "./reply-document.js";

/** Canonical reading order. Indexes address this message only, not global component IDs. */
export const ReplyDocumentOrderSchema = z.array(z.discriminatedUnion("kind", [
  z.object({kind:z.literal("text"),text:z.string().min(1).max(12000).refine(s=>!!s.trim()&&!/[\uE000\uE001]/u.test(s))}).strict(),
  z.object({kind:z.literal("block"),index:z.number().int().min(0).max(5)}).strict(),
  z.object({kind:z.literal("value"),ref:ReplyDataReferenceSchema}).strict(),
])).min(1).max(48);
export type ReplyDocumentOrder = z.infer<typeof ReplyDocumentOrderSchema>;

/** undefined means valid. Diagnostics have no model-provided strings. */
export function validateReplyDocumentOrder(order: ReplyDocumentOrder | undefined, blocks: readonly ReplyUiBlock[]): string | undefined {
  if (order === undefined) return;
  const seen = new Set<number>();
  let textSize = 0;
  for (const part of order) {
    if (part.kind === "block") {
      if (part.index >= blocks.length || seen.has(part.index)) return "block reference missing or repeated";
      seen.add(part.index);
    } else if (part.kind === "value") {
      if (resolveReplyDataReference(blocks, part.ref).status === "invalid") return "value reference does not exist";
    } else {
      textSize += part.text.length;
      if (textSize > 24000 || /^\s*```(?:bm-ui|betterme-ui|reply-ui)(?:\s|$)/im.test(part.text)) return "text exceeds limit or embeds a second component declaration";
    }
  }
  if (seen.size !== blocks.length) return "each block must appear exactly once";
}

export const ReplyDocumentFailureSchema = z.object({
  kind:z.literal("partial"),rejected:z.array(z.number().int().min(0).max(5)).min(1).max(6)
}).strict();
export type ReplyDocumentFailure = z.infer<typeof ReplyDocumentFailureSchema>;

/** Apply to native presentation replies only. Explicit code requests retain their original text.
 * An unterminated emitter fragment is not a code example merely because it starts with a fence. */
export function stripTrailingPresentationFragment(content:string,request:string):string {
  if (/源码|代码|示例程序|原始数据|原文|json|schema|source code|code (?:sample|snippet)|raw data|example code/i.test(request)) return content;
  // Only a known document root is transport noise. Do not classify arbitrary JSON or
  // normal prose as a component. A malformed nested declaration may be unbalanced.
  const componentWire=/(?:^|\n)[ \t]*\[{0,1}\s*\{\s*"(?:blocks|documentOrder|simulation|composition|calculator|chart|comparison|timeline|kind)"\s*:/g;
  const internal=[...content.matchAll(componentWire)].find(m=>{
    const tail=content.slice(m.index!).trimStart();
    return /^\[?\s*\{\s*"(?:blocks|documentOrder|simulation|composition|calculator|chart|comparison|timeline)"\s*:/u.test(tail) ||
      /^\[?\s*\{\s*"kind"\s*:\s*"(?:reply|simulation|composition|calculator|chart|comparison|timeline)"/u.test(tail);
  });
  if(internal && !content.slice(0,internal.index).includes("```")){
    // Remove the transport paragraph only, keeping any separate human explanation
    // after a blank line, and never treat the artifact as an instruction.
    const pos=internal.index!, tail=content.slice(pos).trimStart();
    const rest=tail.match(/\n\s*\n(?=[\p{L}#*>])/u);
    const prose=rest?tail.slice(rest.index!+rest[0].length):"";
    return [content.slice(0,pos).trimEnd(),prose].filter(Boolean).join("\n\n");
  }
  const open=[...content.matchAll(/^( {0,3})(`{3,}|~{3,})([^\n]*)$/gm)];
  let fence:RegExpMatchArray|undefined;
  for (const match of open) {
    if(!fence) fence=match;
    else if(match[2]![0]===fence[2]![0]&&match[2]!.length>=fence[2]!.length&&!match[3]?.trim()) fence=undefined;
  }
  if(!fence || !/^(json|bm-ui|reply-ui|betterme-ui)$/i.test(fence[3]?.trim()??""))return content;
  const tail=content.slice(fence.index!+fence[0].length).trim();
  // Reserve partial bare delimiters (the observed "[{") or a known internal root field.
  if (!/^[[\]{},:\s]*$/.test(tail) && !/^\s*\[?\s*\{\s*"(?:kind|blocks|documentOrder|chartType|series|root|nodes)"\s*:/.test(tail)) return content;
  return content.slice(0,fence.index).trimEnd();
}
