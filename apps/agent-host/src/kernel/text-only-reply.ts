import { scanInteractiveUiMarkdown } from "@better-me/agent-contracts";
import { z } from "zod";
import { normalizeOverEscapedMarkdown } from "./free-chat.js";
import { parseSourceFreeMarkdownReply, stripLeadingMarkdownReasoning } from "./markdown-reply-wire.js";
import { ReplyDocumentValidationError } from "./reply-document-acceptance.js";

const envelope = z.object({kind: z.literal("reply"), content: z.string()}).strict();

function invalid(): never {
  throw new ReplyDocumentValidationError("invalid_plain_chat_reply", "Expected a complete text-only reply without interactive components.");
}

/** Only the Host-admitted, attributed passage accepts this wire. A
 * quoted script inside a validated JSON string is not a raw transport. */
export function parseAttributedProse(raw: string) {
  if (raw.length > 126_000) return invalid();
  let content: string;
  try {
    content = normalizeOverEscapedMarkdown(envelope.parse(JSON.parse(raw)).content).trim();
  } catch { return invalid(); }
  // Drop only an entire, empty name introduction before a usable sentence.
  // Never substitute personal data, strip a real name, or rewrite quoted instructions.
  content = content.replace(/^(?:Example:\s*)?(?:(?:Hello|Hi)[,!]\s+)?(?:my name is|I am|I['’]m)\s+\[(?:your |full )?name\][.!]\s+(?=\p{L})/iu, "");
  if (!/\p{L}/u.test(content) || /[{}]|\x60{3}|~{3}|<channel\|>|<think>/iu.test(content)) return invalid();
  if (/^["']/u.test(content) && !/^(["'])\p{L}[^\n]+\1(?:\s|$)/u.test(content)) return invalid();

  // Use a validation copy only. The shared Markdown parser still rejects
  // markup, transport fields and unverified actions in the rest of the text.
  // The snapshot permits résumé attribution, never file or memory access.
  const probe = content.replace(/\\(?:r\\)?n/gu, "\n").replace(/^["']/u, "“")
    .replace(/(?:根据|基于|来自)(?:你的|您的)(?=简历|履历)/gu, "")
    .replace(/\b(?:based on|according to|from)\s+your\s+(?=résumé|resume\b)/giu, "")
    .replace(/[^.!?。！？\r\n]+/gu, sentence => {
      if (/\b(?:you|your|here|now|today|just|workspace|machine|repository)\b/iu.test(sentence)) return sentence;
      return sentence
        .replace(/\b(?:I|we)\s+(?:wrote|have written)\s+(?:(?:a|an|the)\s+)?(?:tests?|code|scripts?|software|documentation|drivers?|adapters?|services?|modules?)\b/giu, "project work")
        .replace(/\b(?:I|we)\s+ran\s+(?:unit |integration |automated |regression |end-to-end |performance )?(?:tests?|benchmarks?|experiments?)\b/giu, "project work");
    });
  parseSourceFreeMarkdownReply(probe);
  return { kind: "reply" as const, content };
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
