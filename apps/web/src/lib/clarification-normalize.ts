export { extractInlineClarificationOptions, normalizeClarificationQuestions } from "@better-me/agent-contracts";

function unescapeDisplayChars(input: string, collapseDoubleBackslashNewline: boolean): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = input[i + 1];
    if (collapseDoubleBackslashNewline && next === "\\" && (input[i + 2] === "n" || input[i + 2] === "t")) {
      out += "\\" + input[i + 2]!;
      i += 2;
      continue;
    }
    if (next === "r" && input[i + 2] === "\\" && input[i + 3] === "n") {
      out += "\n";
      i += 3;
      continue;
    }
    if (next === "n") {
      out += "\n";
      i += 1;
      continue;
    }
    if (next === "t") {
      out += "\t";
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Repair over-escaped `\\n` / `\\t` in already-persisted local model replies for UI display,
 * while preserving real-newline code fences, inline backticks, and Markdown `\|` escapes. */
export function normalizeDisplayMarkdown(content: string): string {
  if (!content || !content.includes("\\n")) return content;
  const parts = content.split(/(```[\s\S]*?```)/g);
  const nonCode = parts.filter((_, idx) => idx % 2 === 0).join("");
  const allLiteralEscapedNewlines = content.match(/\\n/g)?.length ?? 0;
  if (allLiteralEscapedNewlines < 2) return content;
  const nonCodeLiteralNewlines = nonCode.match(/\\n/g)?.length ?? 0;
  const allRealNewlines = content.match(/\n/g)?.length ?? 0;
  const hasMarkdownAfterEscape = /\\n(?:\\n|#{1,6}\s|\||[-*•]\s|\d+[.、]\s|```)/.test(content);
  if (
    allRealNewlines > 0
    && nonCodeLiteralNewlines < (nonCode.match(/\n/g)?.length ?? 0) * 2
    && !hasMarkdownAfterEscape
  ) {
    return content;
  }
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        return part.includes("\n") ? part : unescapeDisplayChars(part, true);
      }
      let out = "";
      let pos = 0;
      while (pos < part.length) {
        if (part[pos] === "`") {
          let tickLen = 1;
          while (part[pos + tickLen] === "`") tickLen++;
          const closeIdx = part.indexOf("`".repeat(tickLen), pos + tickLen);
          if (closeIdx !== -1) {
            out += part.slice(pos, closeIdx + tickLen);
            pos = closeIdx + tickLen;
            continue;
          }
          out += part.slice(pos);
          break;
        }
        const nextTick = part.indexOf("`", pos);
        const plain = nextTick === -1 ? part.slice(pos) : part.slice(pos, nextTick);
        out += unescapeDisplayChars(plain, false);
        if (nextTick === -1) break;
        pos = nextTick;
      }
      return out;
    })
    .join("");
}
