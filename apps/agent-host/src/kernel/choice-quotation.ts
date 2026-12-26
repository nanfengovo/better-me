/** Some providers put the quoted source in the explanation alone. Recover
 * only a single complete sentence from the user's own material, verbatim.
 * There is no translation, source generation or guessing at a missing key. */
export function recoverChoiceQuotation(
  request: string,
  item: {answer: string; options: readonly string[]; explanation: string},
): string | undefined {
  const quoted = [...item.explanation.matchAll(
    /“([^”\n]+)”|‘([^’\n]+)’|「([^」\n]+)」|"([^"\n]+)"|(?<![\p{L}\d])'([^'\n]+)'(?![\p{L}\d])/gu,
  )];
  if (quoted.length !== 1) return;
  const text = quoted[0]!.slice(1).find(Boolean);
  if (!text || text.length > 500 || text.trim() !== text || !/[.!?。！？]$/u.test(text)) return;
  const start = request.indexOf(text);
  if (start < 0 || request.lastIndexOf(text) !== start) return;
  if (start && !/[.!?。！？:：\n“‘「"']\s*$/u.test(request.slice(0, start))) return;
  if (/\b(?:not|no|neither|never|except|without|incorrect|wrong|[a-z]+n['’]t)\b|并非|不|没有|错误/iu.test(text)) return;

  // Require a whole answer, not part of a larger word, a negative number,
  // or a different option. Leave ambiguous quotations for explicit repair.
  const contains = (option: string) => {
    const literal = option.replace(/[.*+?^{}$()|[\]\\]/gu, "\\$&");
    return new RegExp("(?<![\\p{Script=Latin}\\p{N}_+−-])" + literal +
      "(?![\\p{Script=Latin}\\p{N}_]|[.,:/]\\d)", "iu").test(text);
  };
  if (!contains(item.answer) || item.options.some(v => v !== item.answer && contains(v))) return;
  return text;
}
