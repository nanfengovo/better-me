import { createHash } from "node:crypto";

// Keep literals and token boundaries. A comment marker inside a string is data.
function tokens(text: string, path: string) {
  const slash = /\.(?:[cm]?[jt]sx?|cs|java|go|rs|kt|swift|c|cpp|h|php|scala)$/i.test(path);
  const hash = /\.(?:py|rb|sh|yaml|yml)$/i.test(path);
  const pattern = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#[^\r\n]*|[\p{L}\p{N}_$]+|[^\s]/gu;
  const out: { value: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(pattern)) {
    const value = match[0];
    if (slash && (value.startsWith("//") || value.startsWith("/*")) || hash && value.startsWith("#")) continue;
    out.push({ value, start: match.index, end: match.index + value.length });
    if (out.length > 120000) return [];
  }
  return out;
}

export function snippetFingerprint(excerpt: string, path: string) {
  return createHash("sha256").update(JSON.stringify(tokens(excerpt, path).map(t => t.value))).digest("hex");
}

export function relocateSnippet(original: string, current: string, path: string) {
  if (current.length > 1_000_000) return;
  const needle = tokens(original, path);
  const body = tokens(current, path);
  if (!needle.length || !body.length) return;
  // KMP avoids quadratic work on generated files with repeated lines.
  const failure = new Int32Array(needle.length);
  for (let i = 1, j = 0; i < needle.length; i++) {
    while (j && needle[i]!.value !== needle[j]!.value) j = failure[j - 1]!;
    if (needle[i]!.value === needle[j]!.value) j++;
    failure[i] = j;
  }
  let match: { start: number; end: number } | undefined;
  for (let i = 0, j = 0; i < body.length; i++) {
    while (j && body[i]!.value !== needle[j]!.value) j = failure[j - 1]!;
    if (body[i]!.value === needle[j]!.value) j++;
    if (j === needle.length) {
      if (match) return; // Ambiguous relocation needs a person.
      match = { start: body[i - j + 1]!.start, end: body[i]!.end };
      j = failure[j - 1]!;
    }
  }
  if (!match) return;
  const excerpt = current.slice(match.start, match.end);
  const startLine = current.slice(0, match.start).split("\n").length;
  return { excerpt, startLine, endLine: startLine + excerpt.split("\n").length - 1 };
}
