import type { IosSearchEditKey } from "./driver.js";

type SearchEdit = { expected: string } & (
  | { kind: "text"; text: string }
  | { kind: "key"; key: IosSearchEditKey }
);

/**
 * Replay once, only for the observed Pinyin transformations of short ASCII
 * technology names. A space commits a composing word. A second space inserts
 * the requested separator. The temporary digit forces a decimal point.
 */
export function planIosSearchRepair(query: string, observed: string): SearchEdit[] | undefined {
  const original = query.toUpperCase();
  if (original.length > 32 || !/^\.?[A-Z0-9+#]+(?:[. ][A-Z0-9+#]+){0,4}$/u.test(original)) return;
  const parts = original.split(".");
  if (parts.length > 3) return;
  const actual = observed.toUpperCase();
  if (actual === original || actual.replace(/[。．]/gu, ".").replaceAll(" ", "") !== original.replaceAll(" ", "")) return;

  const edits: SearchEdit[] = [];
  let prefix = "";
  for (const [index, part] of parts.entries()) {
    prefix += part;
    const text = part ? part.replaceAll(" ", "  ") + " " : "";
    if (index === parts.length - 1) {
      edits.push({ kind: "text", text, expected: prefix });
      break;
    }
    const decimal = prefix + "1.";
    prefix += ".";
    edits.push(
      { kind: "text", text: text + "1.", expected: decimal },
      { kind: "key", key: "ArrowLeft", expected: decimal },
      { kind: "key", key: "Backspace", expected: prefix },
      { kind: "key", key: "ArrowRight", expected: prefix },
    );
  }
  return edits;
}

export function isExpectedCandidate(label: string, expected: string): boolean {
  const first = /^1\s+(.+)$/u.exec(label)?.[1]?.toLowerCase();
  if (!first) return false;
  const query = expected.toLowerCase();
  // An inline strip can show just the composing word after a committed prefix.
  return first === query || query.endsWith(" " + first) || query.endsWith("." + first);
}
