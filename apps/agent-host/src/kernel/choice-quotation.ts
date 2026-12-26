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
  const prefix = request.slice(0, start);
  if (start && !/(?:[!?。！？:：\n“‘「"']\s*|\.\s+)$/u.test(prefix)) return;
  if (/\p{N}[:：]$/u.test(prefix) && /^\p{N}/u.test(text)) return;
  if (text.endsWith(".") && /^[\p{L}\p{N}]/u.test(request.slice(start + text.length))) return;
  if (/\b(?:not|no|neither|never|except|without|incorrect|wrong|[a-z]+n['’]t)\b|并非|不|没有|错误/iu.test(text)) return;

  // Require a whole answer, not part of a larger word, a negative number,
  // or a different option. Leave ambiguous quotations for explicit repair.
  // Normalize only for boundary checks. Recovery still requires and returns
  // the original bytes. A decimal point, time separator or Chinese numeral
  // must never turn part of a value into a standalone answer.
  const normalized = text.normalize("NFKC");
  const contains = (option: string) => {
    const value = option.normalize("NFKC");
    const literal = value.replace(/[.*+?^{}$()|[\]\\]/gu, "\\$&");
    const numericStart = /^[\p{N}零〇一二两三四五六七八九十百千万亿]/u.test(value);
    const numericEnd = /[\p{N}零〇一二两三四五六七八九十百千万亿]$/u.test(value);
    const left = numericStart ? "(?<!\\p{N}[.,:/]|[零〇一二两三四五六七八九十百千万亿点负])" : "";
    const right = numericEnd ? "(?![零〇一二两三四五六七八九十百千万亿点%‰]|[.,:/]\\p{N})" : "";
    return new RegExp("(?<![\\p{Script=Latin}\\p{N}_+−-])" + left + literal + right +
      "(?![\\p{Script=Latin}\\p{N}_])", "iu").test(normalized);
  };
  if (!contains(item.answer) || item.options.some(v => v !== item.answer && contains(v))) return;
  return text;
}
