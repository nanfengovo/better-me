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
  const contains = (option: string) => hasWholeOption(text, option);
  if (!contains(item.answer) || item.options.some(v => v !== item.answer && contains(v))) return;
  return text;
}

const digit = /[\p{N}零〇一二两三四五六七八九十百千万亿]/u;
const boundary = /[\p{Script=Latin}\p{M}\p{N}_]/u;
const fold = (text: string) => text.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase();

function hasWholeOption(text: string, option: string): boolean {
  const source = fold(text);
  const value = fold(option);
  if (!value) return false;
  const numericStart = digit.test(value[0]!);
  const numericEnd = digit.test(value.at(-1)!);
  for (let at = source.indexOf(value); at >= 0; at = source.indexOf(value, at + 1)) {
    const left = source.slice(Math.max(0, at - 6), at);
    const right = source.slice(at + value.length, at + value.length + 6);
    if (boundary.test(left.at(-1) ?? "") || boundary.test(right[0] ?? "")) continue;
    // Spaces can group digits, separate a unary sign or surround a date
    // separator. Reject ambiguous fragments rather than guessing a unit.
    if (numericStart && (/[+−–—.负点-] ?$/u.test(left) ||
      digit.test(left.replace(/ ?(?:[.,:/'’] ?)?$/u, "").at(-1) ?? ""))) continue;
    if (numericEnd && (/^ ?[点%‰]/u.test(right) ||
      digit.test(right.replace(/^ ?(?:[.,:/'’] ?)?/u, "")[0] ?? ""))) continue;
    return true;
  }
  return false;
}
