import { scanInteractiveUiMarkdown } from "@better-me/agent-contracts";
import { z } from "zod";
import { normalizeOverEscapedMarkdown } from "./free-chat.js";
import { parseSourceFreeMarkdownReply, stripLeadingMarkdownReasoning } from "./markdown-reply-wire.js";
import { ReplyDocumentValidationError } from "./reply-document-acceptance.js";

const envelope = z.object({kind: z.literal("reply"), content: z.string()}).strict();

function invalid(): never {
  throw new ReplyDocumentValidationError("invalid_plain_chat_reply", "Expected a complete text-only reply without interactive components.");
}

/** The text-only lane has no authoring capability. Drop one unsolicited
 * terminal UI fence only after a complete sentence. Never parse its source
 * as JSX or take any text from the fence. Validate the retained prose anew. */
export function parseTextOnlyReply(raw: string) {
  if (raw.length > 126_000) return invalid();
  const text = stripLeadingMarkdownReasoning(raw).trim();
  const json = /^\x60{3}json[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/iu.exec(text);
  let content = text;
  if (json || text.startsWith("{")) {
    try {
      content = normalizeOverEscapedMarkdown(envelope.parse(JSON.parse(json?.[1] ?? text)).content).trim();
    } catch { return invalid(); }
  }
  const marker = /(?:\x60{3}|~{3})[ \t]*(?:(?:bm|betterme)-(?:ui|html|form)|reply-ui)\b/iu.exec(content);
  if (marker) {
    const prefix = content.slice(0, marker.index).trimEnd();
    const suffix = content.slice(marker.index);
    const tail = /^(\x60{3}|~{3})(?:bm-(?:ui|html|form)|betterme-(?:ui|html)|reply-ui)[ \t]*\r?\n([\s\S]+)\r?\n\1$/iu.exec(suffix);
    if (!tail || /(?:\x60{3}|~{3})/u.test(tail[2]!) || !/[。！？.!?]$/u.test(prefix) || !/\p{L}/u.test(prefix)) return invalid();
    content = prefix;
  }
  if (scanInteractiveUiMarkdown(content).some(part => part.kind !== "prose")) return invalid();
  return parseSourceFreeMarkdownReply(content);
}
