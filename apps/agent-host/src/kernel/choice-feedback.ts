import type { InteractiveUiPropValue } from "@better-me/agent-contracts";

const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").trim();

/** Compare the two submissions after removing the answer the user already
 * supplied. Prefixes, quotation marks, a display label in place of the ID or
 * a fixed explanation cannot by themselves demonstrate evaluation. */
export function distinctChoiceFeedback(
  before: string[], after: string[], options: InteractiveUiPropValue | undefined,
  original: unknown, alternate: unknown,
): boolean {
  const values = new Set([String(original), String(alternate)]);
  const aliases = new Set(values);
  if (Array.isArray(options)) {
    for (const [index, option] of options.entries()) {
      if (!option || typeof option !== "object" || Array.isArray(option)) continue;
      if (!values.has(String("value" in option ? option.value : index))) continue;
      if ("label" in option && typeof option.label === "string") aliases.add(option.label);
    }
  }
  const literals = [...aliases].map(fold).filter(Boolean).sort((a, b) => b.length - a.length);
  const signature = (lines: string[]) => {
    let text = fold(lines.join("\n"));
    // Literal replacement only. Never interpret submitted content as a pattern.
    for (const literal of literals) text = text.replaceAll(literal, " ");
    return text.replace(/[\s\p{P}]+/gu, " ").trim();
  };
  const first = signature(before), second = signature(after);
  return !!first && !!second && first !== second;
}
